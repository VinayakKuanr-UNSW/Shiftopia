/**
 * Characterisation suite — AutoScheduler commit compliance evaluator & scenario loader.
 *
 * Pins today's verdicts (blocking + warning rule ids) across:
 *   - scheduling/validation/engine/compliance-evaluator.ts (V8SwapEngine / assignmentEvaluator)
 *   - v8ConfigFromLoadings (rate-card thresholds)
 *   - scheduling/validation/engine/scenario-loader.ts (context hydration)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { findParityScenario, IDS, type ParityScenario } from './_helpers';

const h = vi.hoisted(() => ({
    candidateRows: [] as unknown[],
    windowRows: [] as unknown[],
    leaveRows: [] as unknown[],
    profileRow: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', full_name: 'Alice', employment_type: 'casual', termination_date: null } as Record<string, unknown>,
    contractRows: [] as unknown[],
    skillRows: [] as unknown[],
    licenseRows: [] as unknown[],
    roleRows: [] as unknown[],
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        from: (table: string) => ({
            select: () => {
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.in = () => {
                    if (table === 'shifts') return Promise.resolve({ data: h.candidateRows, error: null });
                    if (table === 'roles') return Promise.resolve({ data: h.roleRows, error: null });
                    return chain;
                };
                chain.lte = () => chain;
                chain.gte = () => Promise.resolve({ data: h.leaveRows, error: null });
                chain.single = () => Promise.resolve({ data: h.profileRow, error: null });
                chain.then = (res: (v: unknown) => unknown) => {
                    if (table === 'user_contracts') return Promise.resolve({ data: h.contractRows, error: null }).then(res);
                    if (table === 'employee_skills') return Promise.resolve({ data: h.skillRows, error: null }).then(res);
                    if (table === 'employee_licenses') return Promise.resolve({ data: h.licenseRows, error: null }).then(res);
                    if (table === 'leave_requests') return Promise.resolve({ data: h.leaveRows, error: null }).then(res);
                    return Promise.resolve({ data: [], error: null }).then(res);
                };
                return chain;
            },
        }),
        rpc: (fn: string) => {
            if (fn === 'get_employee_shift_window') {
                return Promise.resolve({ data: h.windowRows, error: null });
            }
            return Promise.resolve({ data: null, error: null });
        },
    },
}));

import { complianceEvaluator as iccEvaluator } from '@/modules/scheduling/validation/engine/compliance-evaluator';
import { scenarioLoader } from '@/modules/scheduling/validation/engine/scenario-loader';
import { v8ConfigFromLoadings } from '@/modules/compliance/v8/swap-engine/constraint-engine';
import { clearEmployeeContextCache } from '@/modules/compliance';
import { ICC_SYDNEY_EA_LOADINGS } from '@/modules/rosters/domain/projections/utils/cost/loadings';
import type { CandidateShift, EmployeeInfo, SimulatedRoster } from '@/modules/scheduling/validation/types';
import { ICC_SEED } from '@/modules/compliance/testing';

// The evaluator takes the organization's rule set; these scenarios are ICC's.
const complianceEvaluator = {
    evaluate: (...[candidate, employee, roster, solverConfig]: [
        Parameters<typeof iccEvaluator.evaluate>[0],
        Parameters<typeof iccEvaluator.evaluate>[1],
        Parameters<typeof iccEvaluator.evaluate>[2],
        Parameters<typeof iccEvaluator.evaluate>[4]?,
    ]) => iccEvaluator.evaluate(candidate, employee, roster, ICC_SEED, solverConfig),
};


function toAutoContractType(t: ParityScenario['employee']['contract_type']): EmployeeInfo['contract_type'] {
    if (t === 'FULL_TIME') return 'FT';
    if (t === 'PART_TIME') return 'PT';
    if (t === 'FLEXI_PART_TIME') return 'FLEXI_PART_TIME';
    return 'CASUAL';
}

function runParityThroughAutoScheduler(sc: ParityScenario) {
    const candidateIdx = sc.shifts.findIndex(s => s.candidate);
    const toShift = (s: ParityScenario['shifts'][number], idx: number): CandidateShift => ({
        id: `s-${idx}`,
        shift_date: s.date,
        start_time: s.start,
        end_time: s.end,
        assigned_employee_id: idx === candidateIdx ? null : IDS.EMP_A,
        unpaid_break_minutes: s.unpaid ?? 0,
        paid_break_minutes: s.paid ?? 0,
        user_contract_id: (s.salaried ?? sc.employee.salaried) ? IDS.CONTRACT_SAL : IDS.CONTRACT_EBA,
    });
    const candidate = toShift(sc.shifts[candidateIdx], candidateIdx);
    const existing = sc.shifts
        .map((s, idx) => ({ s, idx }))
        .filter(({ idx }) => idx !== candidateIdx)
        .map(({ s, idx }) => toShift(s, idx));

    const employee: EmployeeInfo = {
        id: IDS.EMP_A,
        name: sc.name,
        contract_type: toAutoContractType(sc.employee.contract_type),
        contracted_weekly_hours: 38,
        is_security_role: sc.employee.security ?? false,
        is_student_visa: sc.employee.student_visa ?? false,
        is_salaried: sc.employee.salaried ?? false,
        contracts: [
            {
                id: IDS.CONTRACT_EBA,
                organization_id: IDS.ORG,
                department_id: IDS.DEPT,
                sub_department_id: null,
                role_id: IDS.ROLE_GENERAL,
                employment_status: sc.employee.contract_type,
                pay_basis: 'eba_level',
                engagement_kind: 'primary',
            },
            {
                id: IDS.CONTRACT_SAL,
                organization_id: IDS.ORG,
                department_id: IDS.DEPT,
                sub_department_id: null,
                role_id: IDS.ROLE_GENERAL,
                employment_status: sc.employee.contract_type,
                pay_basis: 'salary',
                engagement_kind: 'primary',
            },
        ],
    };

    const roster: SimulatedRoster = { existingShifts: existing, proposedAssignments: [] };
    const cfg = sc.employee.rest_gap_8h ? { rest_gap_hours: 8 } : undefined;
    const hits = complianceEvaluator.evaluate(candidate, employee, roster, cfg);
    return {
        blocking: [...new Set(hits.filter(v => v.blocking).map(v => v.violation_type))].sort(),
        warning: [...new Set(hits.filter(v => !v.blocking).map(v => v.violation_type))].sort(),
    };
}

describe('characterisation: AutoScheduler commit compliance evaluator', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
    });

    it.each([
        'rest gap: 9h between days blocks',
        'rest gap: exactly 10h passes',
        'rest gap: 8h by written agreement passes',
        'overlap: same day blocks (and leaves no meal break)',
        'daily hours: 12.5h net blocks',
        'engagements: a third casual shift blocks',
        'visa: 49h in a fortnight blocks',
        'ordinary hours: FT security run 336h over 8 weeks',
    ])('matches parity scenario "%s"', (needle) => {
        const sc = findParityScenario(needle);
        const res = runParityThroughAutoScheduler(sc);
        expect(res.blocking).toEqual(sc.blocking);
    });

    it('enforces custom rate-card daily caps via v8ConfigFromLoadings', () => {
        const customCfg = v8ConfigFromLoadings({
            ...ICC_SYDNEY_EA_LOADINGS,
            ordinaryDailyCapHours: 10,
            securityOrdinaryCapHours: 8,
        });

        const shift11h: CandidateShift = {
            id: IDS.SHIFT_1,
            shift_date: '2026-11-04',
            start_time: '07:00',
            end_time: '18:30',
            assigned_employee_id: null,
            unpaid_break_minutes: 30,
        };
        const genEmp: EmployeeInfo = {
            id: IDS.EMP_A,
            name: 'General FT',
            contract_type: 'FT',
            is_security_role: false,
        };
        const defaultHits = complianceEvaluator.evaluate(
            shift11h,
            genEmp,
            { existingShifts: [], proposedAssignments: [] },
        );
        expect(defaultHits.filter(v => v.blocking).map(v => v.violation_type)).toEqual([]);

        const customHits = complianceEvaluator.evaluate(
            shift11h,
            genEmp,
            { existingShifts: [], proposedAssignments: [] },
            customCfg,
        );
        expect(customHits.filter(v => v.blocking).map(v => v.violation_type)).toContain('V8_MAX_DAILY_HOURS');
    });

    it('treats a salaried shift as exempt from EBA daily/rest blocking caps', () => {
        const candidate: CandidateShift = {
            id: IDS.SHIFT_2,
            shift_date: '2026-11-03',
            start_time: '08:00',
            end_time: '16:30',
            assigned_employee_id: null,
            unpaid_break_minutes: 30,
            user_contract_id: IDS.CONTRACT_SAL,
        };
        const existing: CandidateShift[] = [
            {
                id: IDS.SHIFT_1,
                shift_date: '2026-11-02',
                start_time: '14:00',
                end_time: '23:00',
                assigned_employee_id: IDS.EMP_SAL,
                unpaid_break_minutes: 30,
                user_contract_id: IDS.CONTRACT_SAL,
            },
        ];
        const salariedEmp: EmployeeInfo = {
            id: IDS.EMP_SAL,
            name: 'Salaried Manager',
            contract_type: 'FT',
            is_salaried: true,
            pay_basis: 'salary',
            contracts: [
                {
                    id: IDS.CONTRACT_SAL,
                    organization_id: IDS.ORG,
                    department_id: IDS.DEPT,
                    sub_department_id: null,
                    role_id: IDS.ROLE_GENERAL,
                    employment_status: 'Full-Time',
                    pay_basis: 'salary',
                    engagement_kind: 'primary',
                },
            ],
        };
        const hits = complianceEvaluator.evaluate(candidate, salariedEmp, {
            existingShifts: existing,
            proposedAssignments: [],
        });
        expect(hits.filter(v => v.blocking).map(v => v.violation_type)).toEqual([]);
        expect(hits.filter(v => !v.blocking).map(v => v.violation_type)).toContain('V8_MIN_REST_GAP');
    });

    it('detects incremental overlap against proposedAssignments in SimulatedRoster', () => {
        const existing: CandidateShift[] = [];
        const proposed: CandidateShift[] = [
            {
                id: IDS.SHIFT_1,
                shift_date: '2026-11-04',
                start_time: '09:00',
                end_time: '15:00',
                assigned_employee_id: IDS.EMP_A,
                unpaid_break_minutes: 30,
            },
        ];
        const candidate: CandidateShift = {
            id: IDS.SHIFT_2,
            shift_date: '2026-11-04',
            start_time: '13:00',
            end_time: '18:00',
            assigned_employee_id: null,
            unpaid_break_minutes: 0,
        };
        const hits = complianceEvaluator.evaluate(
            candidate,
            { id: IDS.EMP_A, name: 'Casual A', contract_type: 'CASUAL' },
            { existingShifts: existing, proposedAssignments: proposed },
        );
        expect(hits.filter(v => v.blocking).map(v => v.violation_type)).toContain('V8_NO_OVERLAP');
    });

    it('scenarioLoader hydrates security, visa, leave, and employment_statuses from Supabase', async () => {
        h.candidateRows = [
            {
                id: IDS.SHIFT_1,
                shift_date: '2026-11-04',
                start_time: '09:00',
                end_time: '17:00',
                assigned_employee_id: null,
                lifecycle_status: 'Draft',
                role_id: IDS.ROLE_SECURITY,
                organization_id: IDS.ORG,
                department_id: IDS.DEPT,
                sub_department_id: IDS.SUBDEPT,
                unpaid_break_minutes: 0,
                paid_break_minutes: 30,
                required_skills: [],
                required_licenses: [],
                target_employment_type: 'FT',
                target_requires_flexible: false,
            },
        ];
        h.windowRows = [];
        h.leaveRows = [{ start_date: '2026-11-04', end_date: '2026-11-04', status: 'approved' }];
        h.profileRow = { id: IDS.EMP_SEC, full_name: 'Sec Officer', employment_type: 'full_time', termination_date: null };
        h.contractRows = [
            {
                id: IDS.CONTRACT_SEC,
                organization_id: IDS.ORG,
                department_id: IDS.DEPT,
                sub_department_id: IDS.SUBDEPT,
                role_id: IDS.ROLE_SECURITY,
                contracted_weekly_hours: 38,
                employment_status: 'Full-Time',
                pay_basis: 'eba_level',
                engagement_kind: 'primary',
            },
        ];
        h.roleRows = [{ name: 'Security Officer' }];
        h.licenseRows = [{ license_id: IDS.LICENSE_SEC, expiration_date: null, issue_date: '2025-01-01', has_restricted_work_limit: true, license_type: 'WorkRights' }];

        const loaded = await scenarioLoader.load([IDS.SHIFT_1], IDS.EMP_SEC);
        expect(loaded.employee.is_security_role).toBe(true);
        expect(loaded.employee.is_student_visa).toBe(true);
        expect(loaded.employee.leave_days).toEqual(['2026-11-04']);
        expect(loaded.employee.contract_type).toBe('FT');

        const hits = complianceEvaluator.evaluate(loaded.candidateShifts[0], loaded.employee, {
            existingShifts: loaded.existingShifts,
            proposedAssignments: [],
        });
        expect(hits.filter(v => v.blocking).map(v => v.violation_type)).toContain('V8_LEAVE_CONFLICT');
    });
});
