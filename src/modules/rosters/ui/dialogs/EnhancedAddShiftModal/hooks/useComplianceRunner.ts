import { useCallback, useRef } from 'react';
import {
    checkCompliance,
    assignmentResultToComplianceResults,
    type ComplianceResult,
    type ComplianceCheckInput,
} from '@/modules/compliance';

interface UseComplianceRunnerProps {
    buildComplianceInput: () => ComplianceCheckInput;
    setComplianceResults: (results: Record<string, ComplianceResult | null>) => void;
    setHasRun: (hasRun: boolean) => void;
    /** The shift ID (UUID) — required for qualification compliance check */
    shiftId?: string;
}

/** Net minutes between two HH:MM times (handles overnight). */
function calcNetMinutes(s: { start_time: string; end_time: string; unpaid_break_minutes?: number }): number {
    const parse = (t: string) => { const [h, m] = (t || '00:00').split(':').map(Number); return h * 60 + (m || 0); };
    let gross = parse(s.end_time) - parse(s.start_time);
    if (gross < 0) gross += 24 * 60;
    return Math.max(0, gross - (s.unpaid_break_minutes ?? 0));
}


export function useComplianceRunner({
    buildComplianceInput,
    setComplianceResults,
    setHasRun,
    shiftId
}: UseComplianceRunnerProps) {
    // Monotonically-increasing counter. Each call to runChecks captures its
    // own runId. After any async work, we check whether this is still the
    // most-recent invocation before committing state — cancelling stale runs.
    const runIdRef = useRef(0);

    const runChecks = useCallback(async (overrideEmployeeId?: string) => {
        const runId = ++runIdRef.current;
        await new Promise(resolve => setTimeout(resolve, 10));

        try {
            const input = buildComplianceInput();
            if (overrideEmployeeId) {
                input.employee_id = overrideEmployeeId;
            }

            // ── 1. Constraint Solver via checkCompliance front door ──────────
            const localVerdict = await checkCompliance({
                stage: 'assign_preview',
                organizationId: input.organization_id,
                engineOverride: 'swap-engine',
                actionTypeOverride: (input.action_type as 'add' | 'assign' | 'bid') ?? 'assign',
                thresholds: {
                    restGapAgreement: input.rest_gap_agreement,
                    averagingCycleWeeks: input.averaging_cycle_weeks,
                    studentVisaEnforcement: input.student_visa_enforcement,
                    publicHolidayDates: input.public_holiday_dates,
                    candidateIsTraining: input.candidate_is_training,
                },
                changes: [
                    {
                        employeeId: input.employee_id,
                        employeeName: input.employee_id,
                        gains: [
                            {
                                id: shiftId ?? 'candidate',
                                shiftDate: input.candidate_shift.shift_date,
                                startTime: input.candidate_shift.start_time,
                                endTime: input.candidate_shift.end_time,
                                unpaidBreakMinutes: input.candidate_shift.unpaid_break_minutes ?? 0,
                                paidBreakMinutes: input.candidate_shift.paid_break_minutes ?? 0,
                                userContractId: input.candidate_shift.user_contract_id ?? null,
                            },
                        ],
                        loses: [],
                        prefetched: {
                            existingShifts: input.existing_shifts.map((s, idx) => ({
                                id: s.shift_id ?? `existing-${idx}`,
                                shiftDate: s.shift_date,
                                startTime: s.start_time,
                                endTime: s.end_time,
                                unpaidBreakMinutes: s.unpaid_break_minutes ?? 0,
                                paidBreakMinutes: s.paid_break_minutes ?? 0,
                                userContractId: s.user_contract_id ?? null,
                            })),
                            employeeProfile: input.employee_context
                                ? {
                                    contractType: input.employee_context.contract_type,
                                    contractedWeeklyHours: input.employee_context.contracted_weekly_hours,
                                }
                                : undefined,
                        },
                    },
                ],
            });

            const newResults: Record<string, ComplianceResult | null> = localVerdict.raw?.swap
                ? { ...assignmentResultToComplianceResults(localVerdict.raw.swap, input.employee_id) }
                : {};

            // ── 2. Server-side authoritative checks (when employee assigned) ──
            if (input.employee_id && input.employee_id !== 'preview') {
                try {
                    const serverVerdict = await checkCompliance({
                        stage: 'assign_preview',
                        engineOverride: 'server',
                        excludeShiftId: input.exclude_shift_id,
                        serverOverrides: {
                            roleId: input.overrideV8RoleId,
                            skillIds: input.overrideSkillIds,
                            licenseIds: input.overrideLicenseIds,
                        },
                        changes: [
                            {
                                employeeId: input.employee_id,
                                gains: [
                                    {
                                        id: shiftId,
                                        shiftDate: input.candidate_shift.shift_date,
                                        startTime: input.candidate_shift.start_time,
                                        endTime: input.candidate_shift.end_time,
                                        netLengthMinutes: calcNetMinutes(input.candidate_shift),
                                    },
                                ],
                                loses: input.exclude_shift_id ? [input.exclude_shift_id] : [],
                            },
                        ],
                    });
                    const serverResult = serverVerdict.raw?.server;

                    const markServerRulesUnchecked = () => {
                        const uncheckedRule = (ruleId: string, name: string): ComplianceResult => ({
                            rule_id: ruleId,
                            rule_name: name,
                            status: 'warning',
                            summary: 'Not checked — compliance engine unreachable',
                            details: 'Server compliance engine could not be reached. Eligibility was not checked.',
                            calculation: { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0 },
                            blocking: false,
                        });
                        newResults['ROLE_CONTRACT_MATCH'] = uncheckedRule('ROLE_CONTRACT_MATCH', 'Role Contract Match');
                        newResults['QUALIFICATION_MATCH'] = uncheckedRule('QUALIFICATION_MATCH', 'Qualification & Certification');
                        newResults['QUALIFICATION_EXPIRY'] = uncheckedRule('QUALIFICATION_EXPIRY', 'Qualification Expiry');
                    };

                    if (serverVerdict.status === 'UNCHECKED' || !serverResult) {
                        markServerRulesUnchecked();
                    } else {
                    if (serverResult.checksPerformed.includes('overlap')) {
                        const hasOverlap = serverResult.violations.some(v =>
                            v.toLowerCase().includes('overlap')
                        );
                        // Preserve client-side calculation (which has existing/candidate time fields
                        // for visualization). Server is authoritative for pass/fail only.
                        const clientCalc = newResults['NO_OVERLAP']?.calculation;
                        newResults['NO_OVERLAP'] = {
                            rule_id: 'NO_OVERLAP',
                            rule_name: 'No Overlapping Shifts',
                            status: hasOverlap ? 'fail' : 'pass',
                            summary: hasOverlap
                                ? 'Employee already has a shift at this time'
                                : 'No overlapping shifts found',
                            details: hasOverlap
                                ? (serverResult.violations.find(v => v.toLowerCase().includes('overlap'))
                                    ?? 'Shift overlap detected in database')
                                : 'No overlapping shifts found.',
                            calculation: hasOverlap
                                ? (clientCalc ?? {
                                    existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0,
                                    existing_start_time: '',
                                    existing_end_time: '',
                                    candidate_start_time: input.candidate_shift.start_time,
                                    candidate_end_time: input.candidate_shift.end_time,
                                })
                                : { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0 },
                            blocking: true,
                        };
                    }

                    // ── 3. Qualification compliance (role/license/skill) ──────────
                    if (serverResult.checksPerformed.includes('qualification')) {
                        const qualViolations = serverResult.qualificationViolations || [];
                        
                        // Rule 1: Role Contract Match
                        const roleViolations = qualViolations.filter(v => v.type === 'ROLE_MISMATCH');
                        newResults['ROLE_CONTRACT_MATCH'] = {
                            rule_id: 'ROLE_CONTRACT_MATCH',
                            rule_name: 'Role Contract Match',
                            status: roleViolations.length > 0 ? 'fail' : 'pass',
                            summary: roleViolations.length > 0 ? 'Contract mismatch detected' : 'Active contract found',
                            details: roleViolations.length > 0 ? roleViolations.map(v => v.message).join('\n') : 'Employee holds an active contract for this role.',
                            calculation: { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0, violations: roleViolations },
                            blocking: true,
                        };

                        // Rule 2: Qualification Match (Missing skills/licenses)
                        const missingViolations = qualViolations.filter(v => v.type === 'SKILL_MISSING' || v.type === 'LICENSE_MISSING');
                        newResults['QUALIFICATION_MATCH'] = {
                            rule_id: 'QUALIFICATION_MATCH',
                            rule_name: 'Qualification & Certification',
                            status: missingViolations.length > 0 ? 'fail' : 'pass',
                            summary: missingViolations.length > 0 ? 'Missing requirements' : 'All qualifications held',
                            details: missingViolations.length > 0 ? missingViolations.map(v => v.message).join('\n') : 'Employee holds all required skills and licenses.',
                            calculation: { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0, violations: missingViolations },
                            blocking: true,
                        };

                        // Rule 3: Qualification Expiry (Expired skills/licenses)
                        const expiryViolations = qualViolations.filter(v => v.type === 'SKILL_EXPIRED' || v.type === 'LICENSE_EXPIRED');
                        newResults['QUALIFICATION_EXPIRY'] = {
                            rule_id: 'QUALIFICATION_EXPIRY',
                            rule_name: 'Qualification Expiry',
                            status: expiryViolations.length > 0 ? 'fail' : 'pass',
                            summary: expiryViolations.length > 0 ? 'Expired requirements' : 'All qualifications valid',
                            details: expiryViolations.length > 0 ? expiryViolations.map(v => v.message).join('\n') : 'All required qualifications are valid and not expired.',
                            calculation: { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0, violations: expiryViolations },
                            blocking: true,
                        };
                    }
                    }
                } catch {
                    const uncheckedRule = (ruleId: string, name: string): ComplianceResult => ({
                        rule_id: ruleId,
                        rule_name: name,
                        status: 'warning',
                        summary: 'Not checked — compliance engine unreachable',
                        details: 'Server compliance engine could not be reached. Eligibility was not checked.',
                        calculation: { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0 },
                        blocking: false,
                    });
                    newResults['ROLE_CONTRACT_MATCH'] = uncheckedRule('ROLE_CONTRACT_MATCH', 'Role Contract Match');
                    newResults['QUALIFICATION_MATCH'] = uncheckedRule('QUALIFICATION_MATCH', 'Qualification & Certification');
                    newResults['QUALIFICATION_EXPIRY'] = uncheckedRule('QUALIFICATION_EXPIRY', 'Qualification Expiry');
                }
            }

            // Discard results if a newer runChecks call has already fired
            if (runId !== runIdRef.current) return;

            setComplianceResults(newResults);
            setHasRun(true);
        } catch (error) {
            console.error('[useComplianceRunner] Error running checks:', error);
        }
    }, [buildComplianceInput, setComplianceResults, setHasRun, shiftId]);

    const clearResults = useCallback(() => {
        setComplianceResults({});
        setHasRun(false);
    }, [setComplianceResults, setHasRun]);

    return {
        runChecks,
        clearResults
    };
}
