/**
 * Employee Context Loader
 *
 * Builds V8EmployeeContext and fetches a full shift history for any employee,
 * using a SECURITY DEFINER RPC so cross-department shifts are always visible
 * regardless of the calling manager's RLS scope.
 *
 * Used by all assignment entry points that need to run V2 compliance checks.
 */

import { supabase } from '@/platform/supabase/client';
import { format, addDays, subDays, parseISO } from 'date-fns';
import type { ContractRecordV2, QualificationV2, ContractType, V8Config } from '../v8/types';
import type { V8EmployeeContext, V8OrchestratorShift } from '../v8/orchestrator/types';
import type { ComplianceRuleSet } from '../registry';
import { isSecurityRole } from '../security-role';
import {
    normaliseCycleAnchor,
    resolveGoverningCycleWeeks,
} from '../ordinary-hours-cycle';
import { clearComplianceRuleSetCache } from './rule-set';

// =============================================================================
// SESSION-SCOPED CACHE  (TTL: 5 minutes per entry)
// Avoids N+1 fetches when checking compliance for multiple bids in one session.
// =============================================================================

interface CacheEntry {
    ctx:       V8EmployeeContext;
    expiresAt: number;   // Date.now() ms
}

const CACHE_TTL_MS = 5 * 60 * 1000;   // 5 minutes
const _contextCache = new Map<string, CacheEntry>();

/**
 * Contract columns for the V8 context.
 *
 * Split so the work-cycle columns (migration 20260826090000) can be retried
 * away in a database that has not taken that migration — see the retry below.
 */
const CONTRACT_COLUMNS_BASE =
    'id, organization_id, department_id, sub_department_id, role_id, contracted_weekly_hours, employment_status, pay_basis, engagement_kind';
const CONTRACT_COLUMNS_WITH_CYCLE =
    `${CONTRACT_COLUMNS_BASE}, ordinary_hours_cycle_weeks, ordinary_hours_cycle_anchor`;

/** Wipe the entire cache. Test seam: entries expire on their own after CACHE_TTL_MS. */
export function clearEmployeeContextCache(): void {
    _contextCache.clear();
    clearComplianceRuleSetCache();
}

// =============================================================================
// EMPLOYEE CONTEXT
// =============================================================================

/**
 * Fetch the V8EmployeeContext needed by the V2 compliance engine.
 *
 * Data sources (all parallel):
 *   - profiles           → contract_type, contracted_weekly_hours
 *   - user_contracts     → full contract records (org + dept + sub_dept + role)
 *                          — primary source for R10 hierarchy matching
 *   - employee_skills    → skill qualifications + expiry
 *   - employee_licenses  → license qualifications + expiry + student-visa flag
 *
 * R10 contract matching strategy:
 *   user_contracts rows are loaded as ContractRecordV2[].
 *   R10 checks (org_id ∩ dept_id ∩ sub_dept_id ∩ role_id) against the
 *   candidate shift — only matching on dimensions the shift provides.
 *
 * Results are cached for 5 minutes per employee to prevent N+1 queries
 * when compliance is run across many bids in the same session.
 */
export async function fetchV8EmployeeContext(
    employeeId: string,
): Promise<V8EmployeeContext> {
    // --- Cache check ---
    const cached = _contextCache.get(employeeId);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.ctx;
    }

    // Leave lookahead window (audit F1): V8_LEAVE_CONFLICT needs the
    // employee's approved-leave dates around any shift being evaluated. The
    // context loader has no shift window, so it fetches a generous fixed
    // horizon (past 7 days for late edits, next 120 days for future rosters).
    const today = new Date();
    const leaveFrom = format(subDays(today, 7), 'yyyy-MM-dd');
    const leaveTo = format(addDays(today, 120), 'yyyy-MM-dd');

    const [profileRes, contractsRes, skillsRes, licensesRes, leaveRes] = await Promise.all([
        supabase
            .from('profiles')
            .select('id, employment_type')
            .eq('id', employeeId)
            .single(),
        supabase
            .from('user_contracts')
            .select(CONTRACT_COLUMNS_WITH_CYCLE)
            .eq('user_id', employeeId)
            .eq('status', 'Active'),
        supabase
            .from('employee_skills')
            .select('skill_id, expiration_date')
            .eq('employee_id', employeeId),
        supabase
            .from('employee_licenses')
            .select('license_id, expiration_date, issue_date, has_restricted_work_limit, license_type')
            .eq('employee_id', employeeId),
        (supabase as any)
            .from('leave_requests')
            .select('start_date, end_date, status')
            .eq('employee_id', employeeId)
            .eq('status', 'approved')
            .lte('start_date', `${leaveTo}T23:59:59`)
            .gte('end_date', leaveFrom),
    ]);

    const profile  = profileRes.data;

    // The cycle columns arrived in migration 20260826090000. PostgREST rejects
    // the ENTIRE select when one name is unknown, and the `?? []` below turns
    // that 400 into "this person has no contracts" — which reads as a casual on
    // zero contracted hours. So an un-migrated database gets one retry on the
    // base columns rather than a silently contractless employee.
    let contractRows = contractsRes.data;
    if (contractsRes.error) {
        const retry = await supabase
            .from('user_contracts')
            .select(CONTRACT_COLUMNS_BASE)
            .eq('user_id', employeeId)
            .eq('status', 'Active');
        if (!retry.error) {
            contractRows = retry.data as typeof contractRows;
            console.info(
                '[EmployeeContext] work-cycle columns unavailable — defaulting to the '
                + 'four-week cycle (migration 20260826090000 not applied here)',
            );
        } else {
            console.warn('[EmployeeContext] contract fetch failed', retry.error);
        }
    }
    const rawContracts = contractRows ?? [];
    const skills   = skillsRes.data ?? [];
    const licenses = licensesRes.data ?? [];

    // Determine contract type — the active contracts' employment_status takes
    // precedence over profiles.employment_type (the two disagree for 17 of 122 staff),
    // defaulting to CASUAL. The student-visa flag is derived separately below;
    // it is not a contract type and must not overwrite one.
    //
    // For someone holding several contracts this is the HEADLINE engagement:
    // a cl 13 multi-hire contract is a second, casual engagement and never the
    // headline, and among primary contracts the most permanent wins (FT > PT >
    // Casual) — what profiles.employment_type has always carried. Row order is
    // not meaningful, so "the first contract" was arbitrary. Rules that must
    // know the engagement a SHIFT is worked under use governing-contract.ts.
    const permanence = (s: string): number =>
        /full/i.test(s) ? 3 : /part/i.test(s) ? 2 : /casual/i.test(s) ? 1 : 0;
    const withStatus = rawContracts.filter((c: any) => !!c.employment_status);
    const primary = withStatus.filter((c: any) => c.engagement_kind !== 'multi_hire');
    const headline = (primary.length > 0 ? primary : withStatus).reduce(
        (best: any, c: any) =>
            !best || permanence(c.employment_status) > permanence(best.employment_status) ? c : best,
        null,
    );
    const activeContractStatus: string | undefined = headline?.employment_status;
    const rawStatus = activeContractStatus || profile?.employment_type || '';
    const rawType = rawStatus.toLowerCase().replace(/[-_]/g, ' ');
    // 'Flexible Part-Time' must be mapped before the /part/ fallback below,
    // which would read it as plain part-time and silently drop the cl 35.3(g)
    // ten-day streak cap V8_STREAK_LIMIT applies only to flexi.
    const employmentTypeMap: Record<string, ContractType> = {
        'full time':   'FULL_TIME',
        'full_time':   'FULL_TIME', // fallback
        'flexible part time': 'FLEXI_PART_TIME',
        'part time':   'PART_TIME',
        'part_time':   'PART_TIME', // fallback
        'casual':      'CASUAL',
        'contractual': 'CASUAL',
    };
    let contract_type: ContractType =
        (employmentTypeMap[rawType] || (profile?.employment_type as any)) ?? 'CASUAL';
    
    // Explicit safety for Title-Case variants that might bypass normalization
    if (!employmentTypeMap[rawType]) {
        if (/full/i.test(rawType)) contract_type = 'FULL_TIME';
        else if (/part/i.test(rawType)) contract_type = 'PART_TIME';
    }

    // The visa condition is its OWN axis — it does not replace the employment
    // type. Overwriting `contract_type` with 'STUDENT_VISA' (as this did) made
    // the two facts mutually exclusive: it erased FT/PT/Casual, silently
    // exempting the holder from every rule scoped to those, and the two
    // converters downstream that mapped the value back to 'CASUAL' to recover
    // an employment type then erased the visa fact in turn — which is why
    // V8_STUDENT_VISA_LIMIT could never fire from the AutoScheduler or a swap.
    const is_student_visa = licenses.some(
        l => l.license_type === 'WorkRights' && l.has_restricted_work_limit === true,
    );

    // Build qualifications array — skills and licenses share the same shape.
    const FALLBACK_ISSUED = '2000-01-01';
    const qualifications: QualificationV2[] = [
        ...skills.map(s => ({
            qualification_id: s.skill_id as string,
            issued_at:        FALLBACK_ISSUED,
            expires_at:       (s.expiration_date as string | null) ?? null,
        })),
        ...licenses.map(l => ({
            qualification_id: l.license_id as string,
            issued_at:        (l.issue_date as string | null) ?? FALLBACK_ISSUED,
            expires_at:       (l.expiration_date as string | null) ?? null,
        })),
    ];

    // Map user_contracts rows to ContractRecordV2 — source of truth for R10.
    const contracts: ContractRecordV2[] = rawContracts
        .filter((c: any) => c.organization_id && c.department_id && c.role_id)
        .map((c: any) => ({
            id:                (c.id as string | undefined) ?? undefined,
            organization_id:   c.organization_id as string,
            department_id:     c.department_id as string,
            sub_department_id: (c.sub_department_id as string | null) ?? null,
            role_id:           c.role_id as string,
            // Kept WITH its scope, not just in the flat list below. The two were
            // built from the same rows and split apart — `contracts` held the
            // scope without the status, `employment_statuses` the status without
            // the scope — so V8_EMPLOYMENT_TARGET could not tell which contract
            // a status belonged to. That is the whole reason it had to match
            // person-wide.
            employment_status: (c.employment_status as string | null) ?? null,
            pay_basis:         (c.pay_basis as string | null) ?? null,
            engagement_kind:   (c.engagement_kind as string | null) ?? null,
        }));

    // Derive assigned_role_ids from contracts for backward compat.
    const assigned_role_ids = [...new Set(contracts.map(c => c.role_id))];

    // Raw per-contract employment statuses, for V8_EMPLOYMENT_TARGET.
    //
    // These are kept SEPARATE from `contract_type` below, which is unusable for
    // target matching: it comes from the global `profiles.employment_type`
    // rather than the per-sub-department contract, and the student-visa branch
    // overwrites it with 'STUDENT_VISA', erasing FT/PT/Casual. Reading the
    // contract rows directly keeps this layer agreeing with the assignment pool
    // and with trg_shift_employment_target_2_enforce, which both read
    // user_contracts.employment_status.
    const employment_statuses = [...new Set(
        rawContracts
            .map((c: any) => c.employment_status as string | null)
            .filter((s): s is string => !!s),
    )];

    // audit H-5 — Schedule 3 §3: does this employee hold a Security role on
    // any of their Active contracts? (The FULL_TIME gate that actually
    // switches the hours structure lives in the V8 rule itself, not here —
    // this is a pure role-based fact.) Fail-open to false on error so a
    // lookup hiccup can only ever make the general (more common) hours
    // structure apply, never accidentally exempt someone from it.
    let is_security_role = false;
    if (assigned_role_ids.length > 0) {
        const { data: roleRows, error: roleErr } = await supabase
            .from('roles')
            .select('name, compliance_overlays')
            .in('id', assigned_role_ids);
        if (!roleErr) {
            is_security_role = (roleRows ?? []).some((r: any) => isSecurityRole(r));
        }
    }

    const contracted_weekly_hours = rawContracts.length > 0
        ? Math.max(...rawContracts.map((c: any) => Number(c.contracted_weekly_hours) || 0))
        : 0;

    // MAX for hours, MIN for the cycle — deliberately opposite directions. The
    // highest contracted hours is the most generous basis the person actually
    // holds, while the shortest cycle is the least smoothing any of their
    // engagements permits. Both pick the reading that cannot under-enforce.
    const ordinary_hours_cycle_weeks = resolveGoverningCycleWeeks(
        rawContracts.map((c: any) => c?.ordinary_hours_cycle_weeks),
    );
    const ordinary_hours_cycle_anchor = normaliseCycleAnchor(
        rawContracts.find((c: any) => c?.ordinary_hours_cycle_anchor)?.ordinary_hours_cycle_anchor,
    );

    // Expand approved-leave ranges to per-day YYYY-MM-DD dates (clamped to the
    // lookahead window). Fail-open: a query error just leaves leave_days
    // undefined and V8_LEAVE_CONFLICT stays silent.
    let leave_days: string[] | undefined;
    if (leaveRes && !(leaveRes as any).error) {
        const toYmd = (v: unknown): string => {
            const str = String(v ?? '');
            return str.includes('T') ? str.split('T')[0] : str.slice(0, 10);
        };
        const daySet = new Set<string>();
        for (const row of ((leaveRes as any).data ?? []) as Array<{ start_date: string; end_date: string }>) {
            const from0 = toYmd(row.start_date);
            const to0 = toYmd(row.end_date);
            if (!from0 || !to0) continue;
            const from = from0 > leaveFrom ? from0 : leaveFrom;
            const to = to0 < leaveTo ? to0 : leaveTo;
            if (from > to) continue;
            let cursor = parseISO(from);
            const end = parseISO(to);
            while (cursor <= end) {
                daySet.add(format(cursor, 'yyyy-MM-dd'));
                cursor = addDays(cursor, 1);
            }
        }
        if (daySet.size > 0) leave_days = Array.from(daySet).sort();
    } else if ((leaveRes as any)?.error) {
        console.warn('[EmployeeContext] Approved-leave fetch failed — V8_LEAVE_CONFLICT silent', (leaveRes as any).error);
    }

    // Person-wide pay facts are only the FALLBACK for a shift that cannot be
    // placed on one contract (governing-contract.ts). Salaried only when EVERY
    // active contract is — a salaried manager who also holds a casual
    // engagement keeps the EBA protections; the basis only when they all agree.
    const payBases = new Set(rawContracts.map((c: any) => (c.pay_basis as string | null) ?? 'eba_level'));
    const is_salaried = rawContracts.length > 0
        && rawContracts.every((c: any) => c.pay_basis === 'salary');
    const pay_basis = payBases.size === 1 ? [...payBases][0] : null;

    const ctx: V8EmployeeContext = {
        employee_id:             employeeId,
        contract_type,
        contracted_weekly_hours,
        ordinary_hours_cycle_weeks,
        ordinary_hours_cycle_anchor,
        assigned_role_ids,
        contracts,
        qualifications,
        leave_days,
        is_security_role,
        employment_statuses,
        is_student_visa,
        is_salaried,
        pay_basis,
    };

    // Cache the result
    _contextCache.set(employeeId, { ctx, expiresAt: Date.now() + CACHE_TTL_MS });

    return ctx;
}

// =============================================================================
// SHIFT HISTORY  (via SECURITY DEFINER RPC — cross-department safe)
// =============================================================================

/**
 * Compute the `[startDate, endDate]` shift-history window required for
 * compliance evaluation, mirroring SQL `internal.eba_check_assignment`
 * (`20261205160100_compliance_phase4_kinds.sql` lines 834–846).
 *
 * Keeps the fast `±baseWindowDays` window when no year-long rule is enabled
 * (e.g. ICC Sydney), and widens automatically when `V8_OVERTIME_CAP`,
 * `V8_WEEKEND_DAYS_CAP`, or `V8_CONSECUTIVE_DAYS` is active in the governing
 * rule set so client pre-checks see the same history as the database (flag #57).
 */
export function computeComplianceHistoryRange(
    centerDate: string,
    baseWindowDays = 35,
    ruleSetOrExtended?: ComplianceRuleSet | Partial<NonNullable<V8Config['extended']>> | null,
    lookaheadDays: number = baseWindowDays,
): { startDate: string; endDate: string } {
    const center = centerDate ? parseISO(centerDate) : new Date();
    let startDate = format(subDays(center, baseWindowDays), 'yyyy-MM-dd');
    let endDate = format(addDays(center, lookaheadDays), 'yyyy-MM-dd');

    if (!ruleSetOrExtended) return { startDate, endDate };

    const isRuleOn = (id: 'V8_OVERTIME_CAP' | 'V8_WEEKEND_DAYS_CAP' | 'V8_CONSECUTIVE_DAYS'): boolean => {
        if ('rules' in ruleSetOrExtended && ruleSetOrExtended.rules && typeof ruleSetOrExtended.rules === 'object') {
            return (ruleSetOrExtended as ComplianceRuleSet).rules[id]?.enabled === true;
        }
        return Boolean((ruleSetOrExtended as NonNullable<V8Config['extended']>)[id]);
    };

    if (isRuleOn('V8_OVERTIME_CAP')) {
        const year = format(center, 'yyyy');
        const jan1 = `${year}-01-01`;
        const dec31 = `${year}-12-31`;
        if (jan1 < startDate) startDate = jan1;
        if (dec31 > endDate) endDate = dec31;
    }
    if (isRuleOn('V8_WEEKEND_DAYS_CAP')) {
        const back366 = format(subDays(center, 366), 'yyyy-MM-dd');
        const fwd366 = format(addDays(center, 366), 'yyyy-MM-dd');
        if (back366 < startDate) startDate = back366;
        if (fwd366 > endDate) endDate = fwd366;
    }
    if (isRuleOn('V8_CONSECUTIVE_DAYS')) {
        const back400 = format(subDays(center, 400), 'yyyy-MM-dd');
        if (back400 < startDate) startDate = back400;
    }

    return { startDate, endDate };
}

/**
 * Fetch the employee's assigned shift history via the SECURITY DEFINER RPC.
 *
 * Uses `get_employee_shift_window` (same RPC as useHardValidation) so that
 * shifts assigned across ALL departments are visible regardless of the
 * caller's RLS scope.
 *
 * @param employeeId   Target employee
 * @param centerDate   YYYY-MM-DD date to centre the window on
 * @param windowDays   Days either side of centerDate (default 35)
 * @param excludeV8ShiftId  Optional: shift ID to exclude (for edit scenarios)
 * @param explicitRange Optional widened `[startDate, endDate]` (e.g. from `computeComplianceHistoryRange`)
 */
export async function fetchEmployeeShiftsV2(
    employeeId: string,
    centerDate: string,
    windowDays = 35,
    excludeV8ShiftId: string | null = null,
    explicitRange?: { startDate: string; endDate: string },
): Promise<V8OrchestratorShift[]> {
    const center    = centerDate ? parseISO(centerDate) : new Date();
    const startDate = explicitRange?.startDate ?? format(subDays(center, windowDays), 'yyyy-MM-dd');
    const endDate   = explicitRange?.endDate ?? format(addDays(center, windowDays), 'yyyy-MM-dd');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase.rpc as any)('get_employee_shift_window', {
        p_employee_id: employeeId,
        p_start_date:  startDate,
        p_end_date:    endDate,
        p_exclude_id:  excludeV8ShiftId,
    });

    if (error) {
        // An empty history makes every cumulative rule pass, so a refusal
        // (42501: not this employee's roster) or a failure must not read as
        // "no shifts". Callers (useCompliancePanel, the assign command, swap
        // approval) already treat a throw as "cannot proceed".
        throw Object.assign(
            new Error(`Could not load the shift history for ${employeeId}: ${error.message}`),
            { cause: error },
        );
    }
    if (!data) return [];

    return (data as Array<{
        id:                   string;
        shift_date:           string;
        start_time:           string;
        end_time:             string;
        unpaid_break_minutes: number | null;
        paid_break_minutes:   number | null;
        user_contract_id?:    string | null;
    }>).map(s => ({
        id:                      s.id,
        date:                    s.shift_date,
        start_time:              s.start_time,
        end_time:                s.end_time,
        // The contract it was worked under — places it for per-shift rules.
        user_contract_id:        s.user_contract_id ?? null,
        // Existing shifts don't need role/quals — time-based rules only.
        // R10/R11/R12 apply only to candidate (incoming) shifts.
        role_id:                 '',
        required_qualifications: [],
        break_minutes:           s.unpaid_break_minutes ?? 0,
        unpaid_break_minutes:    s.unpaid_break_minutes ?? 0,
        // cl 39.2 nets rest pauses out of the split-shift spread.
        paid_break_minutes:      s.paid_break_minutes ?? 0,
    }));
}
