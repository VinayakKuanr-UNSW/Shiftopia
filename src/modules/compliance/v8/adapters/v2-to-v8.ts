import { V8Employee, V8Shift, V8Hit } from '../types';
import { V8OrchestratorInput, V8OrchestratorShift } from '../orchestrator/types';
import { V8Engine } from '../engine';
import { isPublicHoliday } from '@/modules/core/lib/holidays';
import { resolveJurisdiction } from '@/modules/core/lib/jurisdiction-registry';

const parseLocalDateStr = (dateStr: string) => {
    if (!dateStr) return new Date();
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(year, month - 1, day);
};

const isSunday = (dateStr: string) => {
    if (!dateStr) return false;
    const localDate = parseLocalDateStr(dateStr);
    return localDate.getDay() === 0;
};

/**
 * Adapter: Orchestrator Input -> V8 Core Engine
 */
export function runV8ComplexBridge(
    input: V8OrchestratorInput, 
    simulatedShifts: V8OrchestratorShift[]
): V8Hit[] {
    const employee: V8Employee = {
        id: input.employee_id,
        name: 'Employee',
        contract_type: input.employee_context.contract_type,
        contracted_weekly_hours: input.employee_context.contracted_weekly_hours,
        skill_ids: input.employee_context.skill_ids,
        license_ids: input.employee_context.license_ids,
        // Preserve the richer qualifications array (with expiry dates) so the
        // qualification rule can reject expired credentials per-shift.
        qualifications: input.employee_context.qualifications,
        // audit F1 — approved-leave dates for V8_LEAVE_CONFLICT (optional).
        leave_days: input.employee_context.leave_days,
        // audit H-5 — Schedule 3 §3 Full-Time Security hours structure.
        is_security_role: input.employee_context.is_security_role,
        // V8_EMPLOYMENT_TARGET — raw per-contract statuses. Cannot be derived
        // from contract_type, which comes from the global profile and collapses
        // 'Flexible Part-Time' onto a single part-time member.
        employment_statuses: input.employee_context.employment_statuses,
        // ...and the contracts those statuses came from. Without this the rule
        // sees `undefined`, silently falls back to person-wide matching, and
        // the scoping added alongside it never runs at all.
        contracts: input.employee_context.contracts,
        // V8_STUDENT_VISA_LIMIT — its own axis, never read off contract_type.
        is_student_visa: input.employee_context.is_student_visa ?? false,
        is_salaried: input.employee_context.is_salaried,
        pay_basis: input.employee_context.pay_basis,
    };

    // Shifts being added/changed by this operation — the only ones that pure
    // per-shift structural rules (min-engagement, meal-break) should validate.
    // Existing shifts are pulled in solely for cumulative/pairwise context.
    const candidateIds = new Set((input.candidate_changes?.add_shifts ?? []).map(s => s.id));

    const v8Shifts: V8Shift[] = simulatedShifts.map(s => {
        const dateStr = s.date || s.shift_date || '';
        const jurisdiction = resolveJurisdiction({
            jurisdiction: s.jurisdiction,
            organizationId: s.organization_id,
        });
        return {
            id: s.id,
            date: dateStr,
            start_time: s.start_time,
            end_time: s.end_time,
            unpaid_break_minutes: s.unpaid_break_minutes || 0,
            paid_break_minutes: (s as any).paid_break_minutes || 0,
            break_start: s.break_start ?? null,
            break_end: s.break_end ?? null,
            unpaid_breaks: s.unpaid_breaks ?? null,
            is_training: s.is_training ?? false,
            is_sunday: s.is_sunday ?? isSunday(dateStr),
            is_public_holiday: s.is_public_holiday ?? isPublicHoliday(parseLocalDateStr(dateStr), jurisdiction),
            jurisdiction,
            is_candidate: candidateIds.has(s.id),
            // WHICH JOB this shift is for. Both were dropped here, and both are
            // read downstream:
            //   - V8_EMPLOYMENT_TARGET narrows to the contract governing this
            //     role in this sub-department; without them it silently falls
            //     back to matching ANY contract the person holds.
            //   - V8_MULTI_HIRE_ELIGIBILITY compares `a.role_id !== b.role_id`
            //     and bails when either is missing, so it could never fire.
            // Neither failure raises anything — the rules just quietly stop
            // asking the narrower question.
            role_id: s.role_id ?? undefined,
            sub_department_id: (s as any).sub_department_id ?? null,
            // The contract a committed shift was worked under — places it for
            // the per-shift salaried rules (governing-contract.ts).
            user_contract_id: s.user_contract_id ?? null,
            // V8_EMPLOYMENT_TARGET. Absent on callers that don't carry it, in
            // which case the rule stays silent and the DB trigger guards it.
            target_employment_type: (s as any).target_employment_type ?? null,
            target_requires_flexible: (s as any).target_requires_flexible ?? false,
        };
    });


    const v8Result = new V8Engine(input.config).evaluate(employee, v8Shifts, input.evaluation_reference_date);
    return v8Result.hits;
}
