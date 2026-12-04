/**
 * ComplianceEvaluator — labour compliance via the V8 constraint engine.
 *
 * Delegates to AssignmentEvaluator (the same engine used by the
 * EnhancedAddShiftModal, the bid modal and the swap modals) and reports
 * WHATEVER IT RAISES, verbatim. This evaluator deliberately keeps no list of
 * the rules it expects: V8 owns that set, and any list kept here is a second
 * copy that silently goes stale.
 *
 * It used to keep one. `CONSTRAINT_TO_VIOLATION` mapped V8 rule ids onto a local
 * `ViolationType` enum and dropped anything unmapped with a bare `continue`, so
 * a rule missing from the table was indistinguishable from a rule that passed.
 * Three BLOCKING rules were being discarded that way — the 20-in-28 cap, the
 * student-visa limit, and the casual two-shifts-a-day cap. See `ViolationCode`
 * in ../types for the detail.
 *
 * Since this evaluator is the AutoScheduler's compliance gate — called once to
 * build the preview and again as the pre-commit concurrency recheck — a dropped
 * rule there is a rule that never reaches an operator at all.
 *
 * The SimulatedRoster (existingShifts + proposedAssignments) is passed as
 * `current_shifts` so each new candidate is validated against the
 * incrementally-growing schedule — not just the DB state.
 */

import {
    checkCompliance,
    type ComplianceRuleSet,
    type ComplianceThresholds,
    type ShiftFacts,
    type VerdictHit,
} from '@/modules/compliance';
import type {
    CandidateShift,
    ComplianceConfigInput,
    EmployeeInfo,
    ShiftViolation,
    SimulatedRoster,
} from '../types';

/**
 * Shape rules are absent here by design, not by omission. Assignment places
 * EXISTING shifts, whose shape was validated at creation by
 * `@/modules/compliance` — minimum engagement, meal break and the rest
 * cannot change because a different person was chosen for an unchanged shift.
 * V8 does not emit them either; the two modules agree on the boundary.
 */

// =============================================================================
// ADAPTER
// =============================================================================

function candidateToShiftFacts(s: CandidateShift): ShiftFacts {
    return {
        id: s.id,
        shiftDate: s.shift_date,
        startTime: s.start_time,
        endTime: s.end_time,
        unpaidBreakMinutes: s.unpaid_break_minutes ?? 0,
        // Dropping this made dailySpreadRule measure a wider cl 39.2 spread than
        // the solver and the DB trigger, rejecting lawful split shifts.
        paidBreakMinutes: s.paid_break_minutes ?? 0,
        roleId: s.role_id ?? undefined,
        organizationId: s.organization_id ?? null,
        subDepartmentId: s.sub_department_id ?? null,
        userContractId: s.user_contract_id ?? null,
        isTraining: s.lifecycle_status === 'TRAINING', // If applicable
        // Explicit field mappers like this one are where per-shift rule inputs
        // go missing: V8_EMPLOYMENT_TARGET is guarded on the target being
        // present, so dropping it here reads as "rule passed" rather than as a
        // type error.
        targetEmploymentType: s.target_employment_type ?? null,
        targetRequiresFlexible: s.target_requires_flexible ?? false,
    };
}

function normaliseThresholds(cfg?: ComplianceConfigInput): ComplianceThresholds | undefined {
    if (!cfg) return undefined;
    const out: ComplianceThresholds = {};
    if (cfg.ordinaryDailyCapHours ?? cfg.max_daily_hours) {
        out.ordinaryDailyCapHours = cfg.ordinaryDailyCapHours ?? cfg.max_daily_hours;
    }
    if (cfg.securityOrdinaryCapHours ?? cfg.security_max_daily_hours) {
        out.securityOrdinaryCapHours = cfg.securityOrdinaryCapHours ?? cfg.security_max_daily_hours;
    }
    if (cfg.restGapHours ?? cfg.rest_gap_hours) {
        out.restGapHours = cfg.restGapHours ?? cfg.rest_gap_hours;
    }
    if (cfg.averagingCycleWeeks ?? cfg.averaging_cycle_weeks) {
        out.averagingCycleWeeks = cfg.averagingCycleWeeks ?? cfg.averaging_cycle_weeks;
    }
    if ((cfg.studentVisaEnforcement ?? cfg.student_visa_enforcement) != null) {
        out.studentVisaEnforcement = cfg.studentVisaEnforcement ?? cfg.student_visa_enforcement;
    }
    if (cfg.publicHolidayDates ?? cfg.public_holiday_dates) {
        out.publicHolidayDates = cfg.publicHolidayDates ?? cfg.public_holiday_dates;
    }
    if ((cfg.candidateIsTraining ?? cfg.candidate_is_training) != null) {
        out.candidateIsTraining = cfg.candidateIsTraining ?? cfg.candidate_is_training;
    }
    if ((cfg.enforceFtDaysOff ?? cfg.enforce_ft_days_off) != null) {
        out.enforceFtDaysOff = cfg.enforceFtDaysOff ?? cfg.enforce_ft_days_off;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

// =============================================================================
// EVALUATOR
// =============================================================================

class ComplianceEvaluator {
    /**
     * Evaluate scheduling constraints (rules 7–10) for a single candidate shift.
     *
     * Delegates synchronously to `checkCompliance.sync({ stage: 'autoschedule_commit' })`
     * with the SimulatedRoster as prefetched `existingShifts`, so each shift is
     * validated against the incremental state of all previously-proposed
     * assignments in this validation run.
     *
     * @returns Array of ShiftViolation objects from solver failures/warnings.
     */
    evaluate(
        candidate: CandidateShift,
        employee: EmployeeInfo,
        roster: SimulatedRoster,
        ruleSet: ComplianceRuleSet,
        solverConfig?: ComplianceConfigInput,
    ): ShiftViolation[] {
        // Combine existing + already-proposed assignments as the "current" schedule
        const currentShifts: ShiftFacts[] = [
            ...roster.existingShifts.map(candidateToShiftFacts),
            ...roster.proposedAssignments
                .filter(p => p.id !== candidate.id)
                .map(candidateToShiftFacts),
        ];

        const thresholds = normaliseThresholds(solverConfig);
        const verdict = checkCompliance.sync({
            stage: 'autoschedule_commit',
            ruleSet,
            ...(thresholds ? { thresholds } : {}),
            changes: [{
                employeeId: employee.id,
                employeeName: employee.name,
                gains: [candidateToShiftFacts(candidate)],
                loses: [],
                prefetched: {
                    existingShifts: currentShifts,
                    employeeProfile: {
                        contractType: employee.contract_type,
                        contractedWeeklyHours: employee.contracted_weekly_hours,
                        ordinaryHoursCycleWeeks: employee.ordinary_hours_cycle_weeks,
                        ordinaryHoursCycleAnchor: employee.ordinary_hours_cycle_anchor,
                        // audit F1 — approved-leave dates drive V8_LEAVE_CONFLICT.
                        leaveDays: employee.leave_days,
                        // Raw contract statuses drive V8_EMPLOYMENT_TARGET.
                        employmentStatuses: employee.employment_statuses,
                        // EBA Schedule 3 and Migration Act condition 8105.
                        isSecurityRole: employee.is_security_role,
                        isStudentVisa: employee.is_student_visa,
                        isSalaried: employee.is_salaried,
                        payBasis: employee.pay_basis,
                        contracts: employee.contracts,
                    },
                },
            }],
        });

        // VerdictHit[] → ShiftViolation[]. A rename, not a filter:
        // every hit V8 raises is reported, keyed by its own rule id.
        const violations: ShiftViolation[] = [];
        const seen = new Set<string>();

        const push = (hit: VerdictHit, blocking: boolean) => {
            if (seen.has(hit.ruleId)) return;
            seen.add(hit.ruleId);
            violations.push({
                violation_type: hit.ruleId,
                rule_name: hit.ruleName || hit.ruleId,
                description: hit.message,
                blocking,
            });
        };

        // Blocking first, so a rule appearing in both lists keeps its severity.
        for (const h of verdict.hits) {
            if (h.tier === 'BLOCKING') push(h, true);
        }
        for (const h of verdict.hits) {
            if (h.tier !== 'BLOCKING') push(h, false);
        }

        return violations;
    }
}

export const complianceEvaluator = new ComplianceEvaluator();
