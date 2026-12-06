/**
 * Compliance Front Door — `checkCompliance`
 *
 * Single entry point for every workflow in the application. Looks up the
 * stage in `STAGE_POLICY`, loads any missing employee/history/availability
 * context, dispatches to the engine `stage-policy` names, and returns a
 * unified `Verdict`.
 *
 * `checkCompliance.sync` runs the exact same dispatch table synchronously for
 * pure callers that already hold all facts in memory (shift-form `useMemo`,
 * template authoring/application, AutoScheduler's inner validation loop).
 */

import { evaluateShiftShape } from '../shape/evaluate';
import type { ShapeConfig, ShapeEmploymentTarget, ShapeHit, ShapeInput } from '../shape/types';
import { runHardValidation, type HardValidationResult } from '../prevalidation';
import { isSecurityRole } from '../security-role';
import { ORD_CYCLE_ANCHOR_DEFAULT, ORD_CYCLE_WEEKS_DEFAULT } from '../ordinary-hours-cycle';
import {
    buildAssignInput,
    buildBidInput,
    buildSkeletonInput,
    buildSwapInputs,
    computeComplianceHistoryRange,
    fetchComplianceAvailability,
    fetchComplianceRuleSet,
    fetchEmployeeShiftsV2,
    fetchV8EmployeeContext,
    getCachedComplianceRuleSet,
    resetComplianceSecurityRoleCache,
    resolveShiftIsSecurity,
    resolveShiftJurisdiction,
} from '../context';
import { REMOTE_ENGINE_SKIPPED, validateCompliance } from '../engines/server';
import { getOrganizationJurisdiction } from '@/modules/core/lib/jurisdiction-registry';
import {
    assignmentEvaluator,
    runSwapGuards,
    runV8Orchestrator,
    SwapGuardError,
    swapEvaluator,
} from '../v8';
import type { V8Config, V8ContractType, V8Hit } from '../v8/types';
import { shapeConfigFromRuleSet, v8ConfigFromRuleSet } from '../registry/config-builders';
import { listConsents } from './consents.api';
import { RuleSetError, type ComplianceRuleSet } from '../registry/param-schemas';
import type {
    V8AvailabilityData,
    V8EmployeeContext,
    V8OrchestratorInput,
    V8OrchestratorResult,
    V8OrchestratorShift,
} from '../v8/orchestrator/types';
import type { RosterShift, SolverConfig, SolverResult } from '../v8/swap-engine/types';

import { STAGE_POLICY } from './stage-policy';
import type {
    CheckRequest,
    ComplianceEngineId,
    ComplianceThresholds,
    ProposedChange,
    ServerVerdictRaw,
    ShiftFacts,
    Stage,
    Verdict,
    VerdictHit,
    VerdictStatus,
} from './types';

export { resetComplianceSecurityRoleCache };

// =============================================================================
// NORMALISERS & CONVERTERS
// =============================================================================

function normaliseTarget(value: string | null | undefined): ShapeEmploymentTarget {
    return value === 'FT' || value === 'PT' || value === 'Casual' ? value : 'Casual';
}

function calcNetMinutes(shift: ShiftFacts): number {
    if (typeof shift.netLengthMinutes === 'number' && Number.isFinite(shift.netLengthMinutes)) {
        return shift.netLengthMinutes;
    }
    const toMins = (t: string) => {
        const [h, m] = (t || '00:00').split(':').map(Number);
        return (h || 0) * 60 + (m || 0);
    };
    const s = toMins(shift.startTime);
    const e = toMins(shift.endTime);
    const gross = e > s ? e - s : (e === s ? 0 : e + 1440 - s);
    return Math.max(0, gross - (shift.unpaidBreakMinutes ?? 0));
}

function isOrchestratorShift(s: ShiftFacts | V8OrchestratorShift): s is V8OrchestratorShift {
    return 'date' in s && 'start_time' in s;
}

function toOrchestratorShift(s: ShiftFacts | V8OrchestratorShift, fallbackId: string): V8OrchestratorShift {
    if (isOrchestratorShift(s)) return s;
    const reqQuals = s.requiredQualifications ?? [
        ...(s.requiredSkills ?? []),
        ...(s.requiredLicenses ?? []),
    ];
    return {
        id: s.id ?? fallbackId,
        date: s.shiftDate,
        shift_date: s.shiftDate,
        start_time: s.startTime,
        end_time: s.endTime,
        organization_id: s.organizationId ?? undefined,
        department_id: s.departmentId ?? undefined,
        sub_department_id: s.subDepartmentId ?? undefined,
        jurisdiction: s.jurisdiction ?? undefined,
        role_id: s.roleId ?? '',
        user_contract_id: s.userContractId ?? null,
        required_qualifications: reqQuals,
        is_training: s.isTraining ?? false,
        is_sunday: s.isSunday ?? undefined,
        is_public_holiday: s.isPublicHoliday ?? undefined,
        break_minutes: s.unpaidBreakMinutes ?? 0,
        unpaid_break_minutes: s.unpaidBreakMinutes ?? 0,
        paid_break_minutes: s.paidBreakMinutes ?? 0,
        break_start: s.breakStart ?? null,
        break_end: s.breakEnd ?? null,
        unpaid_breaks: s.unpaidBreaks ?? null,
        target_employment_type: (s.targetEmploymentType as V8OrchestratorShift['target_employment_type']) ?? null,
        target_requires_flexible: s.targetRequiresFlexible ?? false,
        shift_type: s.shiftType,
    };
}

function toRosterShift(s: ShiftFacts | V8OrchestratorShift, fallbackId: string): RosterShift {
    if (isOrchestratorShift(s)) {
        return {
            ...s,
            date: s.date || s.shift_date || '',
            shift_date: s.shift_date || s.date || '',
        };
    }
    const reqQuals = s.requiredQualifications ?? [
        ...(s.requiredSkills ?? []),
        ...(s.requiredLicenses ?? []),
    ];
    return {
        id: s.id ?? fallbackId,
        date: s.shiftDate,
        shift_date: s.shiftDate,
        start_time: s.startTime,
        end_time: s.endTime,
        unpaid_break_minutes: s.unpaidBreakMinutes ?? 0,
        paid_break_minutes: s.paidBreakMinutes ?? 0,
        break_start: s.breakStart ?? null,
        break_end: s.breakEnd ?? null,
        unpaid_breaks: s.unpaidBreaks ?? null,
        role_id: s.roleId ?? undefined,
        sub_department_id: s.subDepartmentId ?? null,
        user_contract_id: s.userContractId ?? null,
        ...(reqQuals.length > 0 ? { required_qualifications: reqQuals } : {}),
        is_training: s.isTraining ?? false,
        is_sunday: s.isSunday ?? undefined,
        is_public_holiday: s.isPublicHoliday ?? undefined,
        jurisdiction: s.jurisdiction ?? undefined,
        shift_type: s.shiftType,
        target_employment_type: (s.targetEmploymentType as RosterShift['target_employment_type']) ?? null,
        target_requires_flexible: s.targetRequiresFlexible ?? false,
    };
}

function toSwapContractType(
    t: 'FT' | 'PT' | 'CASUAL' | 'FLEXI_PART_TIME' | V8ContractType | null | undefined,
): 'FT' | 'PT' | 'CASUAL' | 'FLEXI_PART_TIME' | null {
    switch (t) {
        case 'FULL_TIME':
        case 'FT':
            return 'FT';
        case 'PART_TIME':
        case 'PT':
            return 'PT';
        case 'FLEXI_PART_TIME':
            return 'FLEXI_PART_TIME';
        case 'CASUAL':
            return 'CASUAL';
        default:
            return null;
    }
}

function thresholdsToSolverConfig(
    v8Config: V8Config,
    thresholds?: ComplianceThresholds,
    actionType?: SolverConfig['action_type'],
): SolverConfig {
    const cfg: SolverConfig = { v8Config };
    if (thresholds?.restGapHours != null) cfg.rest_gap_hours = thresholds.restGapHours;
    else if (thresholds?.restGapAgreement) cfg.rest_gap_hours = v8Config.agreement_rest_gap_minutes / 60;
    if (thresholds?.averagingCycleWeeks != null) cfg.averaging_cycle_weeks = thresholds.averagingCycleWeeks;
    if (thresholds?.studentVisaEnforcement != null) cfg.student_visa_enforcement = thresholds.studentVisaEnforcement;
    if (thresholds?.publicHolidayDates != null) cfg.public_holiday_dates = thresholds.publicHolidayDates;
    if (thresholds?.candidateIsTraining != null) cfg.candidate_is_training = thresholds.candidateIsTraining;
    if (thresholds?.enforceFtDaysOff != null) cfg.enforce_ft_days_off = thresholds.enforceFtDaysOff;
    if (actionType) cfg.action_type = actionType;
    return cfg;
}

// =============================================================================
// RULE SET → ENGINE CONFIGS
// =============================================================================

interface EngineConfigs {
    ruleSet: ComplianceRuleSet;
    shape: ShapeConfig;
    v8: V8Config;
    ruleSetCode: string;
}

/** The organization and date whose rule set governs this request. */
function ruleSetLookup(request: CheckRequest): { organizationId: string | null; onDate: string | null } {
    // A trade preview can carry a placeholder shift with no organization, so
    // take the first shift that names one.
    const shifts = request.changes.flatMap(c => (c.givenShift ? [...c.gains, c.givenShift] : c.gains));
    const owned = shifts.find(s => s.organizationId);
    return {
        organizationId: request.organizationId ?? owned?.organizationId ?? null,
        onDate: (owned ?? shifts[0])?.shiftDate || null,
    };
}

function buildEngineConfigs(
    ruleSet: ComplianceRuleSet,
    request: CheckRequest,
    consents: CheckRequest['consents'] = request.consents,
): EngineConfigs {
    const v8 = v8ConfigFromRuleSet(ruleSet);
    return {
        ruleSet,
        shape: shapeConfigFromRuleSet(ruleSet),
        v8: {
            ...v8,
            context: {
                proposedAt: request.proposedAt,
                emergency: request.emergency,
                timezone: request.timezone,
                consentsByEmployee: consents ?? {},
            },
        },
        ruleSetCode: ruleSet.code,
    };
}

/** Whether the set enables any of the Phase 4 kinds, which read consents. */
function readsConsents(ruleSet: ComplianceRuleSet): boolean {
    return Object.values(v8ConfigFromRuleSet(ruleSet).extended ?? {}).some(p => p != null);
}

/** The request's consents, loaded for its employees when it brought none and the set reads them. */
async function consentsFor(request: CheckRequest, ruleSet: ComplianceRuleSet): Promise<CheckRequest['consents']> {
    if (request.consents || !readsConsents(ruleSet)) return request.consents;
    return listConsents(request.changes.map(c => c.employeeId), ruleSetLookup(request).organizationId);
}

function missingRuleSetError(organizationId: string | null, onDate: string | null): RuleSetError {
    return new RuleSetError(
        organizationId
            ? `No compliance rule set loaded for organization ${organizationId}${onDate ? ` on ${onDate}` : ''}`
            : 'Cannot resolve a compliance rule set: neither the request nor its shift names an organization',
    );
}

/** Sync callers read the loader's cache; they cannot wait for the RPC. */
function engineConfigsSync(request: CheckRequest): EngineConfigs {
    const { organizationId, onDate } = ruleSetLookup(request);
    const ruleSet = request.ruleSet ?? getCachedComplianceRuleSet(organizationId, onDate);
    if (!ruleSet) throw missingRuleSetError(organizationId, onDate);
    return buildEngineConfigs(ruleSet, request);
}

async function engineConfigsAsync(request: CheckRequest): Promise<EngineConfigs> {
    const { organizationId, onDate } = ruleSetLookup(request);
    const ruleSet = request.ruleSet ?? (await fetchComplianceRuleSet(organizationId, onDate));
    return buildEngineConfigs(ruleSet, request, await consentsFor(request, ruleSet));
}

/**
 * A request whose rule set cannot be resolved is not checked. It is never
 * checked against another organization's numbers instead.
 */
function ruleSetUnchecked(request: CheckRequest, engine: ComplianceEngineId, err: unknown): Verdict {
    const message = err instanceof Error ? err.message : String(err);
    const perEmployee: Record<string, VerdictStatus> = {};
    for (const change of request.changes) {
        if (change.employeeId) perEmployee[change.employeeId] = 'UNCHECKED';
    }
    return { status: 'UNCHECKED', hits: [], perEmployee, engine, ruleSetError: message };
}

function withRuleSetCode(verdict: Verdict, configs: EngineConfigs): Verdict {
    return { ...verdict, ruleSetCode: configs.ruleSetCode };
}

function v8HitsToVerdictHits(hits: V8Hit[], employeeId?: string): VerdictHit[] {
    return hits.map(h => ({
        ruleId: h.rule_id,
        ruleName: h.rule_name,
        tier: h.status === 'BLOCKING' || h.blocking ? 'BLOCKING' : 'WARNING',
        message: h.summary,
        details: h.details,
        ...(h.citation ? { citation: h.citation } : {}),
        employeeId,
        shiftIds: h.affected_shifts ?? [],
        calculation: h.calculation,
    }));
}

function shapeHitsToVerdictHits(hits: ShapeHit[], shiftId?: string): VerdictHit[] {
    return hits.map(h => ({
        ruleId: h.rule_id,
        ruleName: h.rule_name,
        tier: h.blocking ? 'BLOCKING' : 'WARNING',
        message: h.summary,
        details: h.details,
        ...(h.citation ? { citation: h.citation } : {}),
        shiftIds: shiftId ? [shiftId] : [],
        field: h.field,
        fix: h.fix,
        calculation: h.calculation,
    }));
}

function statusFromHits(hits: VerdictHit[]): VerdictStatus {
    if (hits.some(h => h.tier === 'BLOCKING')) return 'BLOCKING';
    if (hits.some(h => h.tier === 'WARNING')) return 'WARNING';
    return 'PASS';
}

function worstStatus(statuses: VerdictStatus[]): VerdictStatus {
    if (statuses.includes('UNCHECKED')) return 'UNCHECKED';
    if (statuses.includes('BLOCKING')) return 'BLOCKING';
    if (statuses.includes('WARNING')) return 'WARNING';
    return 'PASS';
}

function buildShapeInput(shift: ShiftFacts, resolvedIsSecurity: boolean, resolvedJurisdiction?: string): ShapeInput {
    return {
        shift_date: shift.shiftDate,
        start_time: shift.startTime,
        end_time: shift.endTime,
        unpaid_break_minutes: shift.unpaidBreakMinutes ?? 0,
        paid_break_minutes: shift.paidBreakMinutes ?? 0,
        break_start: shift.breakStart ?? null,
        break_end: shift.breakEnd ?? null,
        unpaid_breaks: shift.unpaidBreaks ?? null,
        is_training: shift.isTraining ?? false,
        target_employment_type: normaliseTarget(shift.targetEmploymentType),
        target_requires_flexible: shift.targetRequiresFlexible ?? false,
        is_security: resolvedIsSecurity,
        ...(shift.isSunday !== undefined && shift.isSunday !== null ? { is_sunday: shift.isSunday } : {}),
        ...(shift.isPublicHoliday !== undefined && shift.isPublicHoliday !== null
            ? { is_public_holiday: shift.isPublicHoliday }
            : {}),
        jurisdiction: resolvedJurisdiction,
        ...(shift.isSalaried != null ? { is_salaried: shift.isSalaried } : {}),
        ...(shift.payBasis !== undefined ? { pay_basis: shift.payBasis } : {}),
    };
}

// =============================================================================
// ENGINE RUNNERS (SYNC)
// =============================================================================

function runShapePathSync(
    request: CheckRequest,
    configs: EngineConfigs,
    isSecurity: boolean,
    jurisdiction?: string,
): Verdict {
    const policy = STAGE_POLICY[request.stage];
    const change = request.changes[0];
    const shift = change?.gains[0];
    if (!shift) {
        return { status: 'PASS', hits: [], perEmployee: {}, engine: 'shape' };
    }

    const shapeResult = evaluateShiftShape(buildShapeInput(shift, isSecurity, jurisdiction), configs.shape);
    const hits: VerdictHit[] = shapeHitsToVerdictHits(shapeResult.hits, shift.id);

    let hardValidation: HardValidationResult | undefined;
    if (request.hardValidation) {
        hardValidation = runHardValidation({
            shift_date: shift.shiftDate,
            start_time: shift.startTime,
            end_time: shift.endTime,
            employee_id: change.employeeId || null,
            existing_shifts: (change.prefetched?.existingShifts ?? []).map(s => {
                if (isOrchestratorShift(s)) {
                    return {
                        shift_id: s.id,
                        shift_date: s.date,
                        start_time: s.start_time,
                        end_time: s.end_time,
                        unpaid_break_minutes: s.unpaid_break_minutes ?? 0,
                        paid_break_minutes: s.paid_break_minutes ?? 0,
                        user_contract_id: s.user_contract_id ?? null,
                    };
                }
                return {
                    shift_id: s.id,
                    shift_date: s.shiftDate,
                    start_time: s.startTime,
                    end_time: s.endTime,
                    unpaid_break_minutes: s.unpaidBreakMinutes ?? 0,
                    paid_break_minutes: s.paidBreakMinutes ?? 0,
                    user_contract_id: s.userContractId ?? null,
                };
            }),
            current_time: request.hardValidation.currentTime,
            is_template: request.hardValidation.isTemplate ?? request.stage === 'template_save',
            shift_id: request.hardValidation.shiftId ?? shift.id,
            target_employment_type: shift.targetEmploymentType ?? null,
            rule_set: configs.ruleSet,
        });
        for (const err of hardValidation.errors) {
            hits.push({
                ruleId: err.rule,
                ruleName: err.rule,
                tier: 'BLOCKING',
                message: err.message,
                details: err.message,
                employeeId: change.employeeId || undefined,
                shiftIds: shift.id ? [shift.id] : [],
            });
        }
    }

    let v8Raw: Record<string, V8OrchestratorResult> | undefined;
    if (policy.includeV8Skeleton) {
        const candidateShift = toOrchestratorShift(
            shift,
            `synth-${shift.roleId ?? 'role'}-${shift.startTime}-${shift.endTime}`,
        );
        const skeletonResult = runV8Orchestrator(
            buildSkeletonInput({
                candidateShift,
                stage: request.v8StageOverride ?? policy.v8Stage ?? 'DRAFT',
                config: configs.v8,
            }),
        );
        v8Raw = { skeleton: skeletonResult };
        hits.push(...v8HitsToVerdictHits(skeletonResult.hits, 'skeleton'));
    }

    const status = statusFromHits(hits);
    const perEmployee: Record<string, VerdictStatus> = change.employeeId
        ? { [change.employeeId]: status }
        : {};

    return {
        status,
        hits,
        perEmployee,
        engine: 'shape',
        raw: {
            shape: shapeResult,
            ...(hardValidation ? { hardValidation } : {}),
            ...(v8Raw ? { v8: v8Raw } : {}),
        },
    };
}

function runSwapEngineSync(request: CheckRequest, configs: EngineConfigs): Verdict {
    const policy = STAGE_POLICY[request.stage];
    const actionType = request.actionTypeOverride ?? policy.swapActionType ?? 'assign';
    const solverConfig = thresholdsToSolverConfig(configs.v8, request.thresholds, actionType);

    if (request.changes.length === 2 && actionType === 'swap') {
        const [changeA, changeB] = request.changes;
        const shiftAGiven = changeA.givenShift ?? changeB.gains[0];
        const shiftBGiven = changeB.givenShift ?? changeA.gains[0];

        const makeParty = (change: ProposedChange, givenShift: ShiftFacts | undefined, fallbackName: string) => {
            const ctx = change.prefetched?.employeeContext;
            const prof = change.prefetched?.employeeProfile;
            const history = (change.prefetched?.existingShifts ?? []).map((s, idx) =>
                toRosterShift(s, `hist-${idx}`),
            );
            const given: RosterShift = givenShift
                ? toRosterShift(givenShift, 'given')
                : {
                    id: 'given',
                    date: '',
                    shift_date: '',
                    start_time: '',
                    end_time: '',
                    unpaid_break_minutes: 0,
                };
            return {
                employee_id: change.employeeId,
                name: change.employeeName ?? fallbackName,
                current_shifts: history,
                shift_to_give: given,
                contract_type: toSwapContractType(ctx?.contract_type ?? prof?.contractType),
                contracted_weekly_hours: (ctx?.contracted_weekly_hours || prof?.contractedWeeklyHours) || undefined,
                ordinary_hours_cycle_weeks: ctx?.ordinary_hours_cycle_weeks ?? prof?.ordinaryHoursCycleWeeks,
                ordinary_hours_cycle_anchor: ctx?.ordinary_hours_cycle_anchor ?? prof?.ordinaryHoursCycleAnchor,
                leave_days: ctx?.leave_days ?? prof?.leaveDays,
                employment_statuses: ctx?.employment_statuses ?? prof?.employmentStatuses,
                is_security_role: ctx?.is_security_role ?? prof?.isSecurityRole,
                is_student_visa: ctx?.is_student_visa ?? prof?.isStudentVisa,
                is_salaried: ctx?.is_salaried ?? prof?.isSalaried,
                pay_basis: ctx?.pay_basis ?? prof?.payBasis,
                contracts: ctx?.contracts ?? prof?.contracts,
                qualifications: ctx?.qualifications ?? prof?.qualifications,
            };
        };

        const solverResult: SolverResult = swapEvaluator.evaluate({
            partyA: makeParty(changeA, shiftAGiven, 'Requester'),
            partyB: makeParty(changeB, shiftBGiven, 'Offerer'),
            config: solverConfig,
        });

        return solverResultToVerdict(solverResult, [changeA.employeeId, changeB.employeeId]);
    }

    // Single-party assignment/bid via assignmentEvaluator
    const change = request.changes[0];
    if (!change || change.gains.length === 0) {
        return { status: 'PASS', hits: [], perEmployee: {}, engine: 'swap-engine' };
    }

    const candidate = toRosterShift(change.gains[0], 'candidate');
    const currentShifts = (change.prefetched?.existingShifts ?? [])
        .filter(s => {
            const id = isOrchestratorShift(s) ? s.id : s.id;
            return !id || !change.loses.includes(id);
        })
        .map((s, idx) => toRosterShift(s, `existing-${idx}`));

    const ctx = change.prefetched?.employeeContext;
    const prof = change.prefetched?.employeeProfile;
    const employeeContext = (ctx || prof)
        ? {
            contract_type: toSwapContractType(ctx?.contract_type ?? prof?.contractType),
            contracted_weekly_hours: (ctx?.contracted_weekly_hours || prof?.contractedWeeklyHours) || undefined,
            ordinary_hours_cycle_weeks: ctx?.ordinary_hours_cycle_weeks ?? prof?.ordinaryHoursCycleWeeks,
            ordinary_hours_cycle_anchor: ctx?.ordinary_hours_cycle_anchor ?? prof?.ordinaryHoursCycleAnchor,
            leave_days: ctx?.leave_days ?? prof?.leaveDays,
            employment_statuses: ctx?.employment_statuses ?? prof?.employmentStatuses,
            is_security_role: ctx?.is_security_role ?? prof?.isSecurityRole,
            is_student_visa: ctx?.is_student_visa ?? prof?.isStudentVisa,
            is_salaried: ctx?.is_salaried ?? prof?.isSalaried,
            pay_basis: ctx?.pay_basis ?? prof?.payBasis,
            contracts: ctx?.contracts ?? prof?.contracts,
        }
        : undefined;

    const singleAction = actionType === 'bid' ? 'bid' : actionType === 'add' ? 'add' : 'assign';
    const solverResult = assignmentEvaluator.evaluate({
        employee_id: change.employeeId,
        name: change.employeeName ?? change.employeeId,
        current_shifts: currentShifts,
        candidate_shift: candidate,
        action_type: singleAction,
        config: solverConfig,
        ...(employeeContext ? { employee_context: employeeContext } : {}),
    });

    return solverResultToVerdict(solverResult, [change.employeeId]);
}

function solverResultToVerdict(solverResult: SolverResult, employeeIds: string[]): Verdict {
    const hits: VerdictHit[] = [];
    for (const v of solverResult.violations) {
        hits.push({
            ruleId: v.constraint_id,
            ruleName: v.constraint_name || v.name || v.constraint_id,
            tier: v.blocking ? 'BLOCKING' : 'WARNING',
            message: v.summary,
            details: v.details,
            ...(v.citation ? { citation: v.citation } : {}),
            employeeId: v.employee_id,
            employeeName: v.employee_name,
            shiftIds: [],
            calculation: v.calculation,
        });
    }
    for (const w of solverResult.warnings) {
        hits.push({
            ruleId: w.constraint_id,
            ruleName: w.constraint_name || w.name || w.constraint_id,
            tier: 'WARNING',
            message: w.summary,
            details: w.details,
            ...(w.citation ? { citation: w.citation } : {}),
            employeeId: w.employee_id,
            employeeName: w.employee_name,
            shiftIds: [],
            calculation: w.calculation,
        });
    }

    const perEmployee: Record<string, VerdictStatus> = {};
    for (const id of employeeIds) {
        const empHits = hits.filter(h => h.employeeId === id);
        perEmployee[id] = statusFromHits(empHits);
    }

    return {
        status: statusFromHits(hits),
        hits,
        perEmployee,
        engine: 'swap-engine',
        raw: { swap: solverResult },
    };
}

function runV8PathSync(
    request: CheckRequest,
    configs: EngineConfigs,
    resolved: Array<{
        change: ProposedChange;
        employeeContext: V8EmployeeContext;
        existingShifts: V8OrchestratorShift[];
        availabilityData?: V8AvailabilityData;
    }>,
): Verdict {
    const policy = STAGE_POLICY[request.stage];
    const stage = request.v8StageOverride ?? policy.v8Stage ?? 'PUBLISH';
    const opType = request.operationTypeOverride ?? policy.operationType ?? 'ASSIGN';

    const v8Results: Record<string, V8OrchestratorResult> = {};
    const allHits: VerdictHit[] = [];
    const perEmployee: Record<string, VerdictStatus> = {};

    if (resolved.length === 2 && opType === 'SWAP') {
        const [a, b] = resolved;
        const partyAShift = toOrchestratorShift(a.change.givenShift ?? b.change.gains[0], a.change.loses[0] ?? 'shift-a');
        const partyBShift = toOrchestratorShift(b.change.givenShift ?? a.change.gains[0], b.change.loses[0] ?? 'shift-b');

        const { inputA, inputB } = buildSwapInputs({
            partyAEmployeeId: a.change.employeeId,
            partyAContext: a.employeeContext,
            partyAExistingShifts: a.existingShifts,
            partyAShift,
            partyBEmployeeId: b.change.employeeId,
            partyBContext: b.employeeContext,
            partyBExistingShifts: b.existingShifts,
            partyBShift,
            stage,
            config: configs.v8,
        });

        const resA = runV8Orchestrator(inputA, { stage });
        const resB = runV8Orchestrator(inputB, { stage });
        v8Results[a.change.employeeId] = resA;
        v8Results[b.change.employeeId] = resB;

        const hitsA = v8HitsToVerdictHits(resA.hits, a.change.employeeId);
        const hitsB = v8HitsToVerdictHits(resB.hits, b.change.employeeId);
        allHits.push(...hitsA, ...hitsB);
        perEmployee[a.change.employeeId] = statusFromHits(hitsA);
        perEmployee[b.change.employeeId] = statusFromHits(hitsB);
    } else {
        for (const item of resolved) {
            const candidate = item.change.gains[0];
            if (!candidate) {
                perEmployee[item.change.employeeId] = 'PASS';
                continue;
            }
            const candidateShift = toOrchestratorShift(candidate, 'candidate');
            const input: V8OrchestratorInput =
                opType === 'BID'
                    ? buildBidInput({
                        employeeId: item.change.employeeId,
                        employeeContext: item.employeeContext,
                        existingShifts: item.existingShifts,
                        candidateShift,
                        stage,
                        config: configs.v8,
                    })
                    : buildAssignInput({
                        employeeId: item.change.employeeId,
                        employeeContext: item.employeeContext,
                        existingShifts: item.existingShifts,
                        candidateShift,
                        stage,
                        operationType: opType,
                        availabilityData: item.availabilityData,
                        removeShiftIds: item.change.loses,
                        config: configs.v8,
                    });

            const res = runV8Orchestrator(input, { stage });
            v8Results[item.change.employeeId] = res;
            const hits = v8HitsToVerdictHits(res.hits, item.change.employeeId);

            if (policy.includeShape) {
                const isSecurity =
                    candidate.isSecurity !== undefined && candidate.isSecurity !== null
                        ? candidate.isSecurity
                        : Boolean(item.employeeContext.is_security_role) ||
                          isSecurityRole({
                              compliance_overlays: candidate.roleOverlays,
                              name: candidate.roleName,
                          });
                const jurisdiction =
                    candidate.jurisdiction ??
                    (candidate.organizationId ? getOrganizationJurisdiction(candidate.organizationId) : undefined);
                const shapeInput: ShapeInput = {
                    shift_date: candidate.shiftDate,
                    start_time: candidate.startTime,
                    end_time: candidate.endTime,
                    unpaid_break_minutes: candidate.unpaidBreakMinutes ?? 0,
                    paid_break_minutes: candidate.paidBreakMinutes ?? 0,
                    break_start: candidate.breakStart ?? null,
                    break_end: candidate.breakEnd ?? null,
                    unpaid_breaks: candidate.unpaidBreaks ?? null,
                    target_employment_type: normaliseTarget(candidate.targetEmploymentType),
                    is_training: candidate.isTraining ?? false,
                    is_security: isSecurity,
                    is_salaried: candidate.isSalaried ?? item.employeeContext.is_salaried ?? false,
                    pay_basis: candidate.payBasis ?? item.employeeContext.pay_basis ?? null,
                    jurisdiction,
                };
                const shapeRes = evaluateShiftShape(shapeInput, configs.shape);
                hits.push(
                    ...shapeHitsToVerdictHits(shapeRes.hits, candidate.id).map(h => ({
                        ...h,
                        employeeId: item.change.employeeId,
                    })),
                );
            }

            allHits.push(...hits);
            perEmployee[item.change.employeeId] = statusFromHits(hits);
        }
    }

    return {
        status: worstStatus(Object.values(perEmployee)),
        hits: allHits,
        perEmployee,
        engine: 'v8',
        raw: { v8: v8Results },
    };
}

// =============================================================================
// ENGINE RUNNER (SERVER RPC)
// =============================================================================

async function runServerPath(request: CheckRequest): Promise<Verdict> {
    const change = request.changes[0];
    const shift = change?.gains[0];
    if (!change || !shift) {
        return { status: 'PASS', hits: [], perEmployee: {}, engine: 'server' };
    }

    const res = await validateCompliance({
        employeeId: change.employeeId,
        shiftDate: shift.shiftDate,
        startTime: shift.startTime,
        endTime: shift.endTime,
        netLengthMinutes: calcNetMinutes(shift),
        excludeV8ShiftId: request.excludeShiftId ?? change.loses[0] ?? undefined,
        shiftId: shift.id,
        unpaidBreakMinutes: shift.unpaidBreakMinutes ?? undefined,
        overrideV8RoleId: request.serverOverrides?.roleId,
        overrideSkillIds: request.serverOverrides?.skillIds,
        overrideLicenseIds: request.serverOverrides?.licenseIds,
        stage: request.stage,
        organizationId: shift.organizationId ?? request.organizationId ?? null,
        userContractId: shift.userContractId ?? null,
        proposedAt: request.proposedAt,
        emergency: request.emergency,
    });

    const engineReached = !(res.checksSkipped ?? []).includes(REMOTE_ENGINE_SKIPPED);
    const hits: VerdictHit[] = res.hits && res.hits.length > 0
        ? res.hits.map(row => {
            const isBlocking = row.tier === 'BLOCKING' || row.is_compliant === false;
            const msg = row.details || row.summary || row.rule_name || 'Compliance rule violation';
            return {
                ruleId: row.rule_id || (isBlocking ? 'SERVER_VIOLATION' : 'SERVER_WARNING'),
                ruleName: row.rule_name || 'Compliance',
                tier: isBlocking ? ('BLOCKING' as const) : ('WARNING' as const),
                message: row.summary || msg,
                details: msg,
                ...(row.citation ? { citation: row.citation } : {}),
                ...(row.layer ? { layer: row.layer } : {}),
                ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
                employeeId: row.employee_id || change.employeeId,
                shiftIds: (row.shift_id || shift.id) ? [row.shift_id || shift.id!] : [],
            };
        })
        : [
            ...res.violations.map(msg => ({
                ruleId: 'SERVER_VIOLATION',
                ruleName: 'Compliance',
                tier: 'BLOCKING' as const,
                message: msg,
                details: msg,
                employeeId: change.employeeId,
                shiftIds: shift.id ? [shift.id] : [],
            })),
            ...res.warnings.map(msg => ({
                ruleId: 'SERVER_WARNING',
                ruleName: 'Compliance',
                tier: 'WARNING' as const,
                message: msg,
                details: msg,
                employeeId: change.employeeId,
                shiftIds: shift.id ? [shift.id] : [],
            })),
        ];

    // Step 6: "never answered" is never a pass. When the remote engine was not
    // reached, the local fallback sees only past dates and zero-length shifts,
    // so the front-door verdict is always UNCHECKED (never PASS).
    let status: VerdictStatus = 'PASS';
    if (!engineReached || res.status === 'unavailable') status = 'UNCHECKED';
    else if (res.status === 'violated') status = 'BLOCKING';
    else if (res.status === 'warned') status = 'WARNING';

    const serverRaw: ServerVerdictRaw = {
        ...res,
        engineReached,
    };

    return {
        status,
        hits,
        perEmployee: { [change.employeeId]: status },
        engine: 'server',
        raw: { server: serverRaw },
    };
}

// =============================================================================
// ASYNC ENTRY POINT
// =============================================================================

function applyStageDowngrade(verdict: Verdict, stage: Stage): Verdict {
    const downgrade = STAGE_POLICY[stage].downgradeTo;
    if (!downgrade || verdict.status === 'UNCHECKED') return verdict;
    const hits: VerdictHit[] = verdict.hits.map(h => ({ ...h, tier: downgrade }));
    const perEmployee: Record<string, VerdictStatus> = {};
    for (const empId of Object.keys(verdict.perEmployee)) {
        const empHits = hits.filter(h => h.employeeId === empId);
        perEmployee[empId] = statusFromHits(empHits);
    }
    return {
        ...verdict,
        status: statusFromHits(hits),
        hits,
        perEmployee,
    };
}

async function _checkCompliance(request: CheckRequest): Promise<Verdict> {
    const policy = STAGE_POLICY[request.stage];
    const engine: ComplianceEngineId = request.engineOverride ?? policy.engine;

    // The server engine resolves the rule set itself, in the database.
    if (engine === 'server') {
        return applyStageDowngrade(await runServerPath(request), request.stage);
    }

    let configs: EngineConfigs;
    try {
        configs = await engineConfigsAsync(request);
    } catch (err) {
        return ruleSetUnchecked(request, engine, err);
    }
    return applyStageDowngrade(
        withRuleSetCode(await runClientEngine(request, engine, policy, configs), configs),
        request.stage,
    );
}

async function runClientEngine(
    request: CheckRequest,
    engine: ComplianceEngineId,
    policy: (typeof STAGE_POLICY)[keyof typeof STAGE_POLICY],
    configs: EngineConfigs,
): Promise<Verdict> {
    if (engine === 'shape') {
        const shift = request.changes[0]?.gains[0];
        if (!shift) {
            return { status: 'PASS', hits: [], perEmployee: {}, engine: 'shape' };
        }
        const [isSecurity, jurisdiction] = await Promise.all([
            resolveShiftIsSecurity({
                isSecurity: shift.isSecurity,
                complianceOverlays: shift.roleOverlays,
                roleName: shift.roleName,
                roleId: shift.roleId,
            }),
            resolveShiftJurisdiction({
                jurisdiction: shift.jurisdiction,
                organizationId: shift.organizationId,
            }),
        ]);

        return runShapePathSync(request, configs, isSecurity, jurisdiction);
    }

    if (engine === 'swap-engine') {
        const isTwoPartySwap =
            request.changes.length === 2 &&
            (request.actionTypeOverride ?? policy.swapActionType) === 'swap';

        if (isTwoPartySwap) {
            const [changeA, changeB] = request.changes;
            const windowDays = request.historyWindowDays ?? policy.historyWindowDays ?? 30;
            const centerDate =
                changeA.givenShift?.shiftDate ??
                changeB.gains[0]?.shiftDate ??
                changeA.gains[0]?.shiftDate ??
                '';
            const range = computeComplianceHistoryRange(centerDate, windowDays, configs.v8.extended);

            const [rosterA, rosterB, ctxA, ctxB] = await Promise.all([
                changeA.prefetched?.existingShifts
                    ? Promise.resolve(changeA.prefetched.existingShifts)
                    : fetchEmployeeShiftsV2(changeA.employeeId, centerDate, windowDays, null, range),
                changeB.prefetched?.existingShifts
                    ? Promise.resolve(changeB.prefetched.existingShifts)
                    : fetchEmployeeShiftsV2(changeB.employeeId, centerDate, windowDays, null, range),
                changeA.prefetched?.employeeContext
                    ? Promise.resolve(changeA.prefetched.employeeContext)
                    : fetchV8EmployeeContext(changeA.employeeId),
                changeB.prefetched?.employeeContext
                    ? Promise.resolve(changeB.prefetched.employeeContext)
                    : fetchV8EmployeeContext(changeB.employeeId),
            ]);

            if (policy.runSwapGuards) {
                const shiftIds = [
                    changeA.givenShift?.id ?? changeB.gains[0]?.id,
                    changeB.givenShift?.id ?? changeA.gains[0]?.id,
                ].filter((id): id is string => Boolean(id));
                const guardResult = await runSwapGuards({
                    shiftIds,
                    employeeIds: [changeA.employeeId, changeB.employeeId],
                    currentSwapId: request.swapId,
                });
                if (!guardResult.passed) throw new SwapGuardError(guardResult);
            }

            return runSwapEngineSync({
                ...request,
                changes: [
                    {
                        ...changeA,
                        prefetched: {
                            ...changeA.prefetched,
                            employeeContext: ctxA,
                            existingShifts: rosterA,
                        },
                    },
                    {
                        ...changeB,
                        prefetched: {
                            ...changeB.prefetched,
                            employeeContext: ctxB,
                            existingShifts: rosterB,
                        },
                    },
                ],
            }, configs);
        }

        // Single-party swap-engine (AutoScheduler / BidComplianceModal / useComplianceRunner)
        const change = request.changes[0];
        if (!change) {
            return { status: 'PASS', hits: [], perEmployee: {}, engine: 'swap-engine' };
        }
        const needsCtx = !change.prefetched?.employeeContext && !change.prefetched?.employeeProfile;
        const needsHistory = !change.prefetched?.existingShifts;
        if (!needsCtx && !needsHistory) {
            return runSwapEngineSync(request, configs);
        }
        const windowDays = request.historyWindowDays ?? policy.historyWindowDays ?? 28;
        const centerDate = change.gains[0]?.shiftDate ?? '';
        const range = computeComplianceHistoryRange(centerDate, windowDays, configs.v8.extended);
        const [ctx, history] = await Promise.all([
            needsCtx ? fetchV8EmployeeContext(change.employeeId) : Promise.resolve(change.prefetched?.employeeContext),
            needsHistory
                ? fetchEmployeeShiftsV2(change.employeeId, centerDate, windowDays, request.excludeShiftId ?? null, range)
                : Promise.resolve(change.prefetched?.existingShifts ?? []),
        ]);
        return runSwapEngineSync({
            ...request,
            changes: [
                {
                    ...change,
                    prefetched: {
                        ...change.prefetched,
                        ...(ctx ? { employeeContext: ctx } : {}),
                        existingShifts: history,
                    },
                },
            ],
        }, configs);
    }

    // Default: V8 orchestrator
    const windowDays = request.historyWindowDays ?? policy.historyWindowDays ?? 35;
    const resolved = await Promise.all(
        request.changes.map(async (change) => {
            const candidate = change.gains[0];
            const centerDate = candidate?.shiftDate ?? change.givenShift?.shiftDate ?? '';
            const excludeId = request.excludeShiftId ?? candidate?.id ?? null;

            const emptyCtx: V8EmployeeContext = {
                employee_id: change.employeeId,
                contract_type: 'CASUAL',
                contracted_weekly_hours: 0,
                ordinary_hours_cycle_weeks: ORD_CYCLE_WEEKS_DEFAULT,
                ordinary_hours_cycle_anchor: ORD_CYCLE_ANCHOR_DEFAULT,
                assigned_role_ids: [],
                contracts: [],
                qualifications: [],
            };

            const [employeeContext, existingShiftsRaw, availabilityData] = await Promise.all([
                change.prefetched?.employeeContext
                    ? Promise.resolve(change.prefetched.employeeContext)
                    : change.employeeId
                        ? fetchV8EmployeeContext(change.employeeId)
                        : Promise.resolve(emptyCtx),
                change.prefetched?.existingShifts
                    ? Promise.resolve(change.prefetched.existingShifts)
                    : change.employeeId
                        ? fetchEmployeeShiftsV2(
                            change.employeeId,
                            centerDate,
                            windowDays,
                            excludeId,
                            computeComplianceHistoryRange(centerDate, windowDays, configs.v8.extended),
                        )
                        : Promise.resolve([]),
                change.prefetched?.availabilityData
                    ? Promise.resolve(change.prefetched.availabilityData)
                    : request.includeAvailability && change.employeeId && centerDate
                        ? fetchComplianceAvailability({
                            employeeId: change.employeeId,
                            shiftDate: centerDate,
                            excludeShiftId: candidate?.id ?? null,
                            subDepartmentId: request.availabilitySubDepartmentId,
                        })
                        : Promise.resolve(undefined),
            ]);

            const existingShifts = existingShiftsRaw.map((s, idx) =>
                toOrchestratorShift(s, `existing-${idx}`),
            );

            return { change, employeeContext, existingShifts, availabilityData };
        }),
    );

    return runV8PathSync(request, configs, resolved);
}

// =============================================================================
// SYNCHRONOUS VARIANT (pure callers with all facts already in memory)
// =============================================================================

function _checkComplianceSync(request: CheckRequest): Verdict {
    const policy = STAGE_POLICY[request.stage];
    const engine: ComplianceEngineId = request.engineOverride ?? policy.engine;

    if (engine === 'server') {
        throw new Error(`checkCompliance.sync cannot run server stage "${request.stage}" synchronously; await checkCompliance() instead.`);
    }

    let configs: EngineConfigs;
    try {
        configs = engineConfigsSync(request);
    } catch (err) {
        return ruleSetUnchecked(request, engine, err);
    }
    return applyStageDowngrade(
        withRuleSetCode(runClientEngineSync(request, engine, configs), configs),
        request.stage,
    );
}

function runClientEngineSync(request: CheckRequest, engine: ComplianceEngineId, configs: EngineConfigs): Verdict {

    if (engine === 'shape') {
        const shift = request.changes[0]?.gains[0];
        if (!shift) {
            return { status: 'PASS', hits: [], perEmployee: {}, engine: 'shape' };
        }
        const isSecurity =
            shift.isSecurity !== undefined && shift.isSecurity !== null
                ? shift.isSecurity
                : isSecurityRole({
                    compliance_overlays: shift.roleOverlays,
                    name: shift.roleName,
                });
        const jurisdiction =
            shift.jurisdiction ??
            (shift.organizationId ? getOrganizationJurisdiction(shift.organizationId) : undefined);
        return runShapePathSync(request, configs, isSecurity, jurisdiction);
    }

    if (engine === 'swap-engine') {
        return runSwapEngineSync(request, configs);
    }

    if (engine === 'v8') {
        const resolved = request.changes.map(change => {
            const employeeContext: V8EmployeeContext = change.prefetched?.employeeContext ?? {
                employee_id: change.employeeId,
                contract_type: 'CASUAL',
                contracted_weekly_hours: 0,
                ordinary_hours_cycle_weeks: ORD_CYCLE_WEEKS_DEFAULT,
                ordinary_hours_cycle_anchor: ORD_CYCLE_ANCHOR_DEFAULT,
                assigned_role_ids: [],
                contracts: [],
                qualifications: [],
            };
            const existingShifts = (change.prefetched?.existingShifts ?? []).map((s, idx) =>
                toOrchestratorShift(s, `existing-${idx}`),
            );
            return {
                change,
                employeeContext,
                existingShifts,
                availabilityData: change.prefetched?.availabilityData,
            };
        });
        return runV8PathSync(request, configs, resolved);
    }

    throw new Error(`checkCompliance.sync has no engine "${engine}"`);
}

export type CheckComplianceFn = ((request: CheckRequest) => Promise<Verdict>) & {
    sync: (request: CheckRequest) => Verdict;
};

/**
 * The compliance front door.
 *
 * - `await checkCompliance(request)` for all stages (loads context / calls RPC as needed).
 * - `checkCompliance.sync(request)` for pure synchronous callers with all facts in memory.
 */
export const checkCompliance: CheckComplianceFn = Object.assign(_checkCompliance, {
    sync: _checkComplianceSync,
});
