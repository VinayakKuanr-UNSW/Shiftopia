/**
 * ScenarioLoader — Fetches the employee's ±28-day roster from Supabase.
 *
 * Returns:
 *   - candidateShifts:  The specific shifts being validated (from shiftIds)
 *   - existingShifts:   All shifts assigned to the employee in the scenario window
 *   - employee:         Profile including role and qualifications
 *
 * IMPORTANT: existingShifts are fetched via the SECURITY DEFINER RPC
 * `get_employee_shift_window`, NOT a direct table query.  This ensures that
 * cross-department shifts are always visible regardless of the calling
 * manager's RLS scope, preventing false-pass compliance results.
 */

import { supabase } from '@/platform/supabase/client';
import { getScenarioWindow, loadEmployeeComplianceProfile } from '@/modules/compliance';
import type { CandidateShift, EmployeeInfo, InjectedSimulationData } from '../types';

interface LoadedScenario {
    candidateShifts: CandidateShift[];
    existingShifts: CandidateShift[];
    employee: EmployeeInfo;
}

class ScenarioLoader {
    /**
     * Load all data needed to validate proposed assignments for a single employee.
     *
     * @param shiftIds     - The candidate shift IDs selected in the planner
     * @param employeeId   - The target employee
     * @param injectedData - (Optional) Pre-fetched data to skip network calls
     */
    async load(
        shiftIds: string[], 
        employeeId: string, 
        injectedData?: InjectedSimulationData
    ): Promise<LoadedScenario> {
        // If data is injected (e.g. by AutoScheduler), use it directly
        // to avoid thousands of redundant network calls and Navigator Locks.
        if (injectedData) {
            return injectedData;
        }

        const [candidateShifts, employee] = await Promise.all([
            this._fetchCandidateShifts(shiftIds),
            this._fetchEmployee(employeeId),
        ]);

        // Build date window from the candidate shifts (±28 days around extremes)
        const [existingShifts, leaveDays] = await Promise.all([
            this._fetchExistingShifts(employeeId, candidateShifts),
            this._fetchLeaveDays(employeeId, candidateShifts),
        ]);

        return {
            candidateShifts,
            existingShifts,
            employee: { ...employee, leave_days: leaveDays },
        };
    }

    // ---------------------------------------------------------------------------

    private async _fetchCandidateShifts(shiftIds: string[]): Promise<CandidateShift[]> {
        if (shiftIds.length === 0) return [];

        const { data, error } = await (supabase as any)
            .from('shifts')
            // target_employment_type / target_requires_flexible feed
            // V8_EMPLOYMENT_TARGET; without them the rule cannot fire and this
            // path validates assignments the DB trigger will reject.
            .select('id, shift_date, start_time, end_time, assigned_employee_id, lifecycle_status, role_id, organization_id, department_id, sub_department_id, unpaid_break_minutes, paid_break_minutes, required_skills, required_licenses, start_at, end_at, target_employment_type, target_requires_flexible')
            .in('id', shiftIds);

        if (error) {
            console.error('[ScenarioLoader] Error fetching candidate shifts:', error);
            return [];
        }
        return (data ?? []) as CandidateShift[];
    }

    private async _fetchExistingShifts(
        employeeId: string,
        candidateShifts: CandidateShift[],
    ): Promise<CandidateShift[]> {
        if (candidateShifts.length === 0) return [];

        // Compute the widest window covering all candidate shift dates
        const dates = candidateShifts.map(s => s.shift_date).sort();
        const earliestWindow = getScenarioWindow(dates[0]);
        const latestWindow   = getScenarioWindow(dates[dates.length - 1]);

        // Union of both windows → start of earliest, end of latest
        const windowStart = earliestWindow.start < latestWindow.start
            ? earliestWindow.start
            : latestWindow.start;
        const windowEnd = earliestWindow.end > latestWindow.end
            ? earliestWindow.end
            : latestWindow.end;

        // Use SECURITY DEFINER RPC so cross-department shifts are visible
        // regardless of the calling manager's RLS scope.  A direct table query
        // (.from('shifts').eq('assigned_employee_id', ...)) is RLS-scoped and
        // silently omits shifts from other departments, producing false-pass
        // compliance results (e.g. rest-gap violations not detected).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data, error } = await (supabase.rpc as any)('get_employee_shift_window', {
            p_employee_id: employeeId,
            p_start_date:  windowStart,
            p_end_date:    windowEnd,
            p_exclude_id:  null,
        });

        if (error) {
            console.error('[ScenarioLoader] Error fetching existing shifts via RPC:', error);
            return [];
        }

        // Map RPC result to CandidateShift shape
        return ((data ?? []) as Array<{
            id:                   string;
            shift_date:           string;
            start_time:           string;
            end_time:             string;
            unpaid_break_minutes: number | null;
            paid_break_minutes:   number | null;
            user_contract_id?:    string | null;
        }>).map(s => ({
            id:                   s.id,
            shift_date:           s.shift_date,
            start_time:           s.start_time,
            end_time:             s.end_time,
            assigned_employee_id: employeeId,
            lifecycle_status:     null,
            role_id:              null,
            user_contract_id:     s.user_contract_id ?? null,
            unpaid_break_minutes: s.unpaid_break_minutes ?? 0,
            paid_break_minutes:   s.paid_break_minutes ?? 0,
        }));
    }

    /**
     * Approved-leave dates covering the candidate shift dates (audit F1).
     * Feeds V8_LEAVE_CONFLICT. Fail-open: on error returns undefined so the
     * rule stays silent rather than failing the whole load.
     */
    private async _fetchLeaveDays(
        employeeId: string,
        candidateShifts: CandidateShift[],
    ): Promise<string[] | undefined> {
        if (candidateShifts.length === 0) return undefined;
        const dates = candidateShifts.map(s => s.shift_date).sort();
        const windowStart = dates[0];
        const windowEnd = dates[dates.length - 1];

        const { data, error } = await (supabase as any)
            .from('leave_requests')
            .select('start_date, end_date, status')
            .eq('employee_id', employeeId)
            .eq('status', 'approved')
            .lte('start_date', `${windowEnd}T23:59:59`)
            .gte('end_date', windowStart);
        if (error) {
            console.warn('[ScenarioLoader] Approved-leave fetch failed — V8_LEAVE_CONFLICT silent this run', error);
            return undefined;
        }

        const toYmd = (v: unknown): string => {
            const str = String(v ?? '');
            return str.includes('T') ? str.split('T')[0] : str.slice(0, 10);
        };
        const addDays = (ymd: string, n: number): string => {
            const [y, m, d] = ymd.split('-').map(Number);
            const dt = new Date(Date.UTC(y, m - 1, d + n));
            return dt.toISOString().slice(0, 10);
        };

        const out = new Set<string>();
        for (const row of (data ?? []) as Array<{ start_date: string; end_date: string }>) {
            const from0 = toYmd(row.start_date);
            const to0 = toYmd(row.end_date);
            if (!from0 || !to0) continue;
            const from = from0 > windowStart ? from0 : windowStart;
            const to = to0 < windowEnd ? to0 : windowEnd;
            for (let d = from; d <= to; d = addDays(d, 1)) out.add(d);
        }
        return out.size > 0 ? Array.from(out).sort() : undefined;
    }

    private async _fetchEmployee(employeeId: string): Promise<EmployeeInfo> {
        // Fetch profile (name + employment end date) in parallel with compliance profile
        // (contracts, qualifications, cycle, security/visa/salaried flags).
        const [profileRes, complianceProfile] = await Promise.all([
            (supabase as any)
                .from('profiles')
                .select('id, full_name, termination_date')
                .eq('id', employeeId)
                .single(),
            loadEmployeeComplianceProfile(employeeId),
        ]);

        if (profileRes.error) {
            console.error('[ScenarioLoader] Error fetching employee profile:', profileRes.error);
        }

        const profile = profileRes.data;

        return {
            id:                          employeeId,
            name:                        profile?.full_name ?? employeeId,
            employment_end_date:         profile?.termination_date ?? null,
            contract_type:               (complianceProfile.contractType as EmployeeInfo['contract_type']) ?? 'CASUAL',
            contracted_weekly_hours:     complianceProfile.contractedWeeklyHours,
            ordinary_hours_cycle_weeks:  complianceProfile.ordinaryHoursCycleWeeks,
            ordinary_hours_cycle_anchor: complianceProfile.ordinaryHoursCycleAnchor,
            contracts:                   complianceProfile.contracts,
            employment_statuses:         complianceProfile.employmentStatuses,
            is_security_role:            complianceProfile.isSecurityRole,
            is_student_visa:             complianceProfile.isStudentVisa,
            is_salaried:                 complianceProfile.isSalaried,
            pay_basis:                   complianceProfile.payBasis,
            qualifications:              (complianceProfile.qualifications ?? []).map(q => ({
                qualification_id: q.qualification_id,
                expires_at:       q.expires_at,
            })),
        };
    }
}

export const scenarioLoader = new ScenarioLoader();
