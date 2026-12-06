/**
 * useHardValidation — Fetches the employee's existing shifts via React Query
 * and runs synchronous hard-validation checks whenever the form changes.
 *
 * Previously used raw supabase calls inside useEffect, which bypassed the
 * React Query cache entirely. Now uses useQuery so results are shared,
 * deduplicated, and respect optimistic updates written during the same session.
 */

import { useState, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/platform/supabase/client';
import { checkCompliance, computeComplianceHistoryRange, consentCovers, listConsents, type ComplianceRuleSet, type HardValidationResult, type ShiftTimeRange } from '@/modules/compliance';
import { format } from 'date-fns';
import { getNowInTimezone, todayISO } from '@/modules/core/lib/date.utils';
import { venueZone } from '@/modules/core/lib/venue';
import { shiftKeys } from '@/modules/rosters/api/queryKeys';
// Deep import: `from 'lodash'` pulls the whole CJS bundle, which Rollup cannot
// tree-shake and then hoists into the EAGER entry chunk (72 KB) because
// recharts also depends on it. This module path is ~5 KB and stays in this
// lazy modal's own chunk.
import isEqual from 'lodash/isEqual';

const EMPTY_ARRAY: any[] = [];

/**
 * Map the DB `employment_type` enum to the compliance contract type used by the
 * assignment evaluator. `contractual` and unknown values map to null (treated
 * as CASUAL downstream) so we never over-apply contract-scoped rules.
 */
function mapEmploymentTypeToContract(t?: string | null): 'FT' | 'PT' | 'CASUAL' | null {
    switch ((t ?? '').toLowerCase()) {
        case 'full_time':
        case 'full-time':
            return 'FT';
        case 'part_time':
        case 'part-time':
            return 'PT';
        case 'casual':
            return 'CASUAL';
        default:
            return null;
    }
}

interface UseHardValidationProps {
    /** The venue's compliance rule set; hard validation waits for it, like the rest of the form. */
    ruleSet: ComplianceRuleSet | undefined;
    watchStart: string;
    watchEnd: string;
    watchShiftDate: Date | undefined;
    watchEmployeeId: string | null | undefined;
    isTemplateMode: boolean;
    existingV8ShiftId?: string;
    timezone?: string;
    /** 'FT' adds the one-shift-per-day rule (cl 39.1). */
    targetEmploymentType?: string | null;
}

interface UseHardValidationReturn {
    hardValidation: HardValidationResult;
    employeeExistingShifts: ShiftTimeRange[];
    studentVisaEnforcement: boolean;
    /** ICC EBA cl. 40.2 — written agreement to an 8h (vs 10h) cross-day break. */
    restGapAgreement8h: boolean;
    /** Contract type for contract-scoped rules (split-shift, ord-hours). */
    contractType: 'FT' | 'PT' | 'CASUAL' | null;
    isLoadingShifts: boolean;
}

export function useHardValidation({
    ruleSet,
    watchStart,
    watchEnd,
    watchShiftDate,
    watchEmployeeId,
    isTemplateMode,
    existingV8ShiftId,
    timezone = venueZone(),
    targetEmploymentType,
}: UseHardValidationProps): UseHardValidationReturn {
    const [hardValidation, setHardValidation] = useState<HardValidationResult>({ passed: true, errors: [] });

    // Stable date range strings (memoised so React Query key stays stable).
    // Widens automatically beyond ±35d when the governing rule set enables a
    // year-long Phase 4 rule (overtime cap, 52 weekend days, consecutive days).
    const { startDate, endDate } = useMemo(() => {
        if (!watchShiftDate) return { startDate: '', endDate: '' };
        return computeComplianceHistoryRange(format(watchShiftDate, 'yyyy-MM-dd'), 35, ruleSet);
    }, [watchShiftDate, ruleSet]);

    const queryEnabled = !!watchEmployeeId && !!watchShiftDate && !isTemplateMode;

    // ── Existing shifts ───────────────────────────────────────────────────────
    // Uses get_employee_shift_window (SECURITY DEFINER) so all shifts for the
    // employee are visible regardless of the calling manager's RLS scope.
    // This prevents false-pass on rest-gap / avg-4-week checks when the
    // employee works across multiple departments.
    // p_exclude_id filters out the shift being edited server-side.
    const { data: rawShifts = EMPTY_ARRAY, isLoading: isLoadingShifts } = useQuery({
        queryKey: shiftKeys.byEmployee(watchEmployeeId ?? '', startDate, endDate),
        queryFn: async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const { data, error } = await (supabase.rpc as any)('get_employee_shift_window', {
                p_employee_id: watchEmployeeId!,
                p_start_date: startDate,
                p_end_date: endDate,
                p_exclude_id: existingV8ShiftId ?? null,
            });
            if (error) throw error;
            return (data ?? []) as Array<{
                id: string;
                shift_date: string;
                start_time: string;
                end_time: string;
                unpaid_break_minutes: number;
                paid_break_minutes: number | null;
                user_contract_id?: string | null;
            }>;
        },
        enabled: queryEnabled,
        staleTime: 30_000,
    });

    // ── Student visa flag ─────────────────────────────────────────────────────
    const { data: visaData } = useQuery({
        queryKey: ['employee_licenses', watchEmployeeId, 'work_rights'],
        queryFn: async () => {
            const { data } = await supabase
                .from('employee_licenses')
                .select('has_restricted_work_limit')
                .eq('employee_id', watchEmployeeId!)
                .eq('license_type', 'WorkRights')
                .maybeSingle();
            return data;
        },
        enabled: queryEnabled,
        staleTime: 5 * 60 * 1000,
    });

    const studentVisaEnforcement = visaData?.has_restricted_work_limit ?? false;

    // ── Contract type from the profile ────────────────────────────────────────
    // employment_type hydrates contract-scoped rules (split-shift needs PT/flexi;
    // ord-hours averaging is exempt for casual). Defensive: on error, fall back
    // to contract=null→casual.
    const { data: profileData } = useQuery({
        queryKey: ['profiles', watchEmployeeId, 'compliance_flags'],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('profiles')
                .select('employment_type')
                .eq('id', watchEmployeeId!)
                .maybeSingle();
            if (error) return null;
            return data as { employment_type?: string | null } | null;
        },
        enabled: queryEnabled,
        staleTime: 5 * 60 * 1000,
    });

    // ── Rest-gap agreement (ICC EBA cl. 40.2: 8h vs 10h cross-day break) ──────
    // The employee's shorter_rest_gap consents, as the database reads them.
    const { data: consentsByEmployee } = useQuery({
        queryKey: ['compliance_consents', watchEmployeeId],
        queryFn: () => listConsents([watchEmployeeId!]),
        enabled: queryEnabled,
        staleTime: 5 * 60 * 1000,
    });

    const consentDate = isTemplateMode ? todayISO() : (watchShiftDate ? format(watchShiftDate, 'yyyy-MM-dd') : '');
    const restGapAgreement8h = !!watchEmployeeId && !!consentDate
        && (consentsByEmployee?.[watchEmployeeId] ?? []).some(c =>
            consentCovers(c, 'shorter_rest_gap', consentDate, existingV8ShiftId ? [existingV8ShiftId] : []));
    const contractType = mapEmploymentTypeToContract(profileData?.employment_type);

    // Shape RPC results into ShiftTimeRange[] — exclusion already handled server-side
    const employeeExistingShifts = useMemo<ShiftTimeRange[]>(() => {
        return rawShifts.map(s => ({
            shift_id: s.id,
            start_time: s.start_time,
            end_time: s.end_time,
            shift_date: s.shift_date,
            unpaid_break_minutes: s.unpaid_break_minutes || 0,
            // cl 39.2 nets rest pauses out of the split-shift spread.
            paid_break_minutes: s.paid_break_minutes ?? 0,
            user_contract_id: s.user_contract_id ?? null,
        }));
    }, [rawShifts, watchEmployeeId]);

    // Run synchronous hard-validation whenever any input changes
    useEffect(() => {
        if (!watchStart || !watchEnd) {
            setHardValidation({ passed: true, errors: [] });
            return;
        }

        const shiftDateStr = isTemplateMode
            ? todayISO()
            : watchShiftDate ? format(watchShiftDate, 'yyyy-MM-dd') : '';

        if (!shiftDateStr && !isTemplateMode) {
            setHardValidation({ passed: true, errors: [] });
            return;
        }

        // Save stays shut until the rule set loads (canSave), so there is
        // nothing to report before then.
        if (!ruleSet) return;

        const verdict = checkCompliance.sync({
            ruleSet,
            stage: existingV8ShiftId ? 'edit' : (isTemplateMode ? 'template_save' : 'create'),
            changes: [
                {
                    employeeId: watchEmployeeId ?? '',
                    gains: [
                        {
                            id: existingV8ShiftId,
                            shiftDate: shiftDateStr,
                            startTime: watchStart,
                            endTime: watchEnd,
                            targetEmploymentType: targetEmploymentType ?? null,
                        },
                    ],
                    loses: existingV8ShiftId ? [existingV8ShiftId] : [],
                    prefetched: {
                        existingShifts: employeeExistingShifts.map(s => ({
                            id: s.shift_id,
                            shiftDate: s.shift_date,
                            startTime: s.start_time,
                            endTime: s.end_time,
                            unpaidBreakMinutes: s.unpaid_break_minutes ?? 0,
                            paidBreakMinutes: s.paid_break_minutes ?? 0,
                            userContractId: s.user_contract_id ?? null,
                        })),
                    },
                },
            ],
            hardValidation: {
                currentTime: getNowInTimezone(timezone),
                isTemplate: isTemplateMode,
                shiftId: existingV8ShiftId,
            },
        });
        const result = verdict.raw?.hardValidation;
        if (!result) return;

        // Only update if result actually changed to prevent render loops
        setHardValidation(prev => {
            if (isEqual(prev, result)) return prev;
            return result;
        });
    }, [ruleSet, watchStart, watchEnd, watchShiftDate, watchEmployeeId, employeeExistingShifts, isTemplateMode, timezone, targetEmploymentType, existingV8ShiftId]);

    return { hardValidation, employeeExistingShifts, studentVisaEnforcement, restGapAgreement8h, contractType, isLoadingShifts };
}
