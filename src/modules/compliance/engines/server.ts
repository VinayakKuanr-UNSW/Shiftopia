/**
 * Compliance Server Engine Adapter (`eba_check_assignment` RPC)
 *
 * Moved from `src/modules/rosters/services/compliance.service.ts` in Phase 1 Step 3.
 *
 * Asks the database's EBA engine, `eba_check_assignment` — the same rules every
 * shift write answers to at commit (trg_shift_eba_compliance). It reads the
 * person's whole schedule itself, RLS-blind, and answers only callers who may
 * already see that person's shifts (can_view_employee_schedule).
 *
 * If the engine cannot be reached, a local check that sees only the shift
 * itself runs instead, and the result says so (`engineReached: false`).
 */

import { supabase } from '@/platform/supabase/client';
import { isValidUuid } from '../utils';
import { runHardValidation } from '../prevalidation';

// ── Types ──────────────────────────────────────────────────────────────────

export type ServerComplianceStatus =
    | 'passed'       // All checks passed — safe to save
    | 'violated'     // Hard violation — save MUST be blocked
    | 'warned'       // Soft warning — save can proceed with acknowledgment
    | 'unavailable'; // Engine unreachable — surface to UI, NEVER treat as passed

export interface QualificationViolation {
    type: 'ROLE_MISMATCH' | 'LICENSE_MISSING' | 'LICENSE_EXPIRED' | 'SKILL_MISSING' | 'SKILL_EXPIRED';
    message: string;
    role_id?: string;
    license_id?: string;
    license_name?: string;
    skill_id?: string;
    skill_name?: string;
    expiration_date?: string;
}

export interface ServerComplianceResult {
    /** Overall result status */
    status: ServerComplianceStatus;
    /** Hard violations — present when status = 'violated' */
    violations: string[];
    /** Soft warnings — may be present alongside any status */
    warnings: string[];
    /** Projected weekly hours after this shift is added */
    weeklyHours: number;
    /** Configured maximum weekly hours */
    maxWeeklyHours: number;
    /** Which checks actually ran successfully */
    checksPerformed: string[];
    /** Which checks could not reach the database */
    checksSkipped: string[];
    /** Structured qualification violations (role/license/skill) */
    qualificationViolations: QualificationViolation[];
    /** Structured violation/warning rows returned by `compliance_check`. */
    hits?: EbaCheckRow[];
}

export type ComplianceResult = ServerComplianceResult;

export interface EbaCheckRow {
    is_compliant: boolean;
    rule_id: string | null;
    rule_name: string | null;
    tier: string | null;
    summary: string | null;
    details: string | null;
    payload: Record<string, any> | null;
    layer?: string | null;
    decided_by?: string | null;
    citation?: string | null;
    shift_id?: string | null;
    employee_id?: string | null;
}

const MAX_WEEKLY_HOURS = 48;

/** `checksSkipped` marker: the database engine never answered; any verdict is local. */
export const REMOTE_ENGINE_SKIPPED = 'remote_evaluate_compliance';

export function mapEbaRowsToComplianceResult(data: EbaCheckRow | EbaCheckRow[]): ServerComplianceResult {
    const rows = Array.isArray(data) ? data : (data ? [data] : []);
    const violations: string[] = [];
    const warnings: string[] = [];
    const qualificationViolations: QualificationViolation[] = [];
    const hitRows: EbaCheckRow[] = [];
    let weeklyHours = 0;

    for (const row of rows) {
        if (!row || (!row.rule_id && row.is_compliant)) {
            continue;
        }
        const message = row.details || row.summary || row.rule_name || 'Compliance rule violation';
        if (row.tier === 'BLOCKING' || row.is_compliant === false) {
            violations.push(message);
            hitRows.push(row);
            if (
                row.rule_id === 'V8_QUALIFICATIONS' ||
                row.rule_id === 'V8_QUALIFICATION_EXPIRED' ||
                row.payload?.skill_id ||
                row.payload?.license_id
            ) {
                const isExpired = row.rule_id === 'V8_QUALIFICATION_EXPIRED' || Boolean(row.payload?.expiration_date);
                const isSkill = Boolean(row.payload?.skill_id);
                qualificationViolations.push({
                    type: isSkill
                        ? (isExpired ? 'SKILL_EXPIRED' : 'SKILL_MISSING')
                        : (isExpired ? 'LICENSE_EXPIRED' : 'LICENSE_MISSING'),
                    message,
                    role_id: row.payload?.role_id,
                    license_id: row.payload?.license_id,
                    license_name: row.payload?.license_name,
                    skill_id: row.payload?.skill_id,
                    skill_name: row.payload?.skill_name,
                    expiration_date: row.payload?.expiration_date,
                });
            }
        } else if (row.tier === 'WARNING') {
            warnings.push(message);
            hitRows.push(row);
        }

        if (row.payload?.total_hours != null) {
            weeklyHours = Number(row.payload.total_hours);
        }
    }

    let status: ServerComplianceStatus = 'passed';
    if (violations.length > 0) {
        status = 'violated';
    } else if (warnings.length > 0) {
        status = 'warned';
    }

    return {
        status,
        violations,
        warnings,
        weeklyHours,
        maxWeeklyHours: MAX_WEEKLY_HOURS,
        checksPerformed: ['compliance_check'],
        checksSkipped: [],
        qualificationViolations,
        hits: hitRows,
    };
}

function parseMinutes(timeStr?: string | null): number {
    if (!timeStr) return 0;
    const parts = timeStr.split(':');
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
}

function calculateUnpaidBreakMinutes(
    startTime?: string | null,
    endTime?: string | null,
    netLengthMinutes?: number | null,
    explicitUnpaid?: number | null,
): number {
    if (typeof explicitUnpaid === 'number' && !isNaN(explicitUnpaid)) {
        return explicitUnpaid;
    }
    if (!startTime || !endTime || netLengthMinutes == null) {
        return 0;
    }
    let gross = parseMinutes(endTime) - parseMinutes(startTime);
    if (gross < 0) gross += 24 * 60;
    return Math.max(0, gross - Number(netLengthMinutes));
}

export interface ServerComplianceInput {
    employeeId: string;
    shiftDate: string;
    startTime: string;
    endTime: string;
    netLengthMinutes: number;
    excludeV8ShiftId?: string;
    /** The shift ID (UUID) — required for qualification compliance check */
    shiftId?: string;
    /** Optional override for required role */
    overrideV8RoleId?: string;
    /** Optional override for required skills */
    overrideSkillIds?: string[];
    /** Optional override for required licenses */
    overrideLicenseIds?: string[];
    /** Optional explicit unpaid break minutes */
    unpaidBreakMinutes?: number;
    /** Front-door stage forwarded to `public.compliance_check(stage, changes)`. Defaults to `'assign'`. */
    stage?: string;
    /** Organization owning this shift (required by `compliance_check` when `shiftId` is absent). */
    organizationId?: string | null;
    /** Contract governing this shift (optional per-contract agreement scoping). */
    userContractId?: string | null;
    /** A manager's change: turns on notice rules. The database times it by its own clock. */
    proposedAt?: string;
    /** The change is made in an emergency (notice rules). */
    emergency?: boolean;
}

const UNAVAILABLE_RESULT: ServerComplianceResult = {
    status: 'unavailable',
    violations: [],
    warnings: ['Cannot validate compliance without a valid employee assignment'],
    weeklyHours: 0,
    maxWeeklyHours: MAX_WEEKLY_HOURS,
    checksPerformed: [],
    checksSkipped: ['overlap', 'weekly_hours', 'rest_period', 'qualification'],
    qualificationViolations: [],
};

/**
 * Run EBA compliance checks via the eba_check_assignment RPC, falling back to a local check.
 */
export async function validateCompliance(input: ServerComplianceInput): Promise<ServerComplianceResult> {
    if (!isValidUuid(input.employeeId)) {
        return UNAVAILABLE_RESULT;
    }

    const unpaidBreakMins = calculateUnpaidBreakMinutes(
        input.startTime,
        input.endTime,
        input.netLengthMinutes,
        input.unpaidBreakMinutes,
    );
    const targetShiftId = isValidUuid(input.shiftId)
        ? input.shiftId
        : (isValidUuid(input.excludeV8ShiftId) ? input.excludeV8ShiftId : null);

    // 1. Direct database RPC via SECURITY DEFINER public.compliance_check(stage, changes)
    if (typeof (supabase as any)?.rpc === 'function') {
        try {
            const stage = input.stage ?? 'assign';
            const change: Record<string, unknown> = {
                shift_id: targetShiftId,
                employee_id: input.employeeId,
                shift_date: input.shiftDate,
                start_time: input.startTime,
                end_time: input.endTime,
                unpaid_break_minutes: unpaidBreakMins,
                role_id: isValidUuid(input.overrideV8RoleId) ? input.overrideV8RoleId : null,
            };
            if (isValidUuid(input.organizationId)) {
                change.organization_id = input.organizationId;
            }
            if (isValidUuid(input.userContractId)) {
                change.user_contract_id = input.userContractId;
            }
            if (input.proposedAt) {
                change.proposed_at = input.proposedAt;
                change.emergency = input.emergency === true;
            }

            const { data, error } = await (supabase as any).rpc('compliance_check', {
                p_stage: stage,
                p_changes: [change],
            });

            if (!error && data) {
                return mapEbaRowsToComplianceResult(data);
            }
            if (error) {
                console.warn('[validateCompliance] supabase.rpc(compliance_check) error, performing local fallback check:', error);
            }
        } catch (rpcErr) {
            console.warn('[validateCompliance] supabase.rpc(compliance_check) threw, performing local fallback check:', rpcErr);
        }
    }

    // Graceful local client-side hard-validation fallback
    try {
        const hv = runHardValidation({
            shift_date: input.shiftDate,
            start_time: input.startTime,
            end_time: input.endTime,
            employee_id: input.employeeId,
            existing_shifts: [],
            current_time: new Date(),
            is_template: false,
        });

        return {
            status: hv.passed ? 'passed' : 'violated',
            violations: hv.errors.map(e => e.message),
            warnings: [],
            weeklyHours: 0,
            maxWeeklyHours: MAX_WEEKLY_HOURS,
            checksPerformed: ['local_hard_validation'],
            checksSkipped: [REMOTE_ENGINE_SKIPPED],
            qualificationViolations: [],
        };
    } catch {
        return {
            status: 'unavailable',
            violations: [],
            warnings: ['Compliance engine unreachable — checks could not be performed'],
            weeklyHours: 0,
            maxWeeklyHours: MAX_WEEKLY_HOURS,
            checksPerformed: [],
            checksSkipped: [REMOTE_ENGINE_SKIPPED, 'overlap', 'weekly_hours', 'rest_period', 'qualification'],
            qualificationViolations: [],
        };
    }
}

/** Legacy adapter retained until Step 5 moves shifts.commands.ts and Step 8 deletes compliance.service.ts. */
export const complianceService = {
    async validateShiftCompliance(
        employeeId: string,
        shiftDate: string,
        startTime: string,
        endTime: string,
        netLengthMinutes: number,
        excludeV8ShiftId?: string,
    ) {
        const result = await validateCompliance({
            employeeId,
            shiftDate,
            startTime,
            endTime,
            netLengthMinutes,
            excludeV8ShiftId,
        });
        return {
            isValid: result.status === 'passed' || result.status === 'warned',
            status: result.status,
            engineReached: !(result.checksSkipped ?? []).includes(REMOTE_ENGINE_SKIPPED),
            violations: result.violations,
            warnings: result.warnings,
            weeklyHours: result.weeklyHours,
            maxWeeklyHours: result.maxWeeklyHours,
        };
    },
};
