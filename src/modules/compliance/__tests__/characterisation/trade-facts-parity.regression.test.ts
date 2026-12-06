/**
 * Regression test — Phase 1 Step 7 (M14): trading checks the same facts as assignment.
 *
 * Before Step 7, `validateSwapCompliance` and the swap engine dropped
 * qualifications, employment_statuses, ordinary_hours_cycle_*, contracts,
 * salaried flags, and shift requirements (required_skills, required_licenses,
 * target_employment_type, target_requires_flexible), so V8_QUALIFICATIONS
 * (both missing and expired), V8_EMPLOYMENT_TARGET, and per-contract rules never
 * fired in app code for a trade.
 *
 * Verifies:
 *   1. Missing required skill on Party A's shift blocks Party B with V8_QUALIFICATIONS
 *      (both via `checkCompliance({ organizationId: IDS.ORG, stage: 'trade_accept' })` and `swapsApi.acceptTrade`).
 *   2. Expired qualification on Party B blocks with V8_QUALIFICATIONS (expired details).
 *   3. Employment target mismatch blocks with V8_EMPLOYMENT_TARGET.
 *   4. Per-contract salaried status propagates through swap compliance (cl 2.2).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { addDays, format } from 'date-fns';
import { IDS } from './_helpers';

interface EmployeeDbFixture {
    profile: Record<string, unknown>;
    contracts: unknown[];
    skills: unknown[];
    licenses: unknown[];
    leave: unknown[];
    roles: unknown[];
    history: unknown[];
}

const FUTURE_DAY_2 = format(addDays(new Date(), 11), 'yyyy-MM-dd');
const FUTURE_DAY_5 = format(addDays(new Date(), 14), 'yyyy-MM-dd');

const h = vi.hoisted(() => ({
    swapRow: null as Record<string, unknown> | null,
    offeredShiftRow: null as Record<string, unknown> | null,
    guardShifts: [] as Array<{ id: string; is_cancelled: boolean }>,
    guardProfiles: [] as Array<{ id: string; status: string; is_active: boolean }>,
    employees: {} as Record<string, EmployeeDbFixture>,
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        from: (table: string) => {
            const filters: Array<{ op: string; col: string; val: unknown }> = [];
            const resolveQuery = (mode: 'list' | 'single') => {
                const eqVal = (col: string) => filters.find(f => f.op === 'eq' && f.col === col)?.val as string | undefined;
                const inVal = (col: string) => filters.find(f => f.op === 'in' && f.col === col)?.val as string[] | undefined;

                if (table === 'shift_swaps') {
                    return { data: mode === 'single' ? h.swapRow : [], error: null };
                }
                if (table === 'shifts') {
                    return { data: mode === 'single' ? h.offeredShiftRow : h.guardShifts, error: null };
                }
                if (table === 'profiles') {
                    if (mode === 'single') {
                        const id = eqVal('id') ?? '';
                        return { data: h.employees[id]?.profile ?? { id, employment_type: 'casual' }, error: null };
                    }
                    return { data: h.guardProfiles, error: null };
                }
                if (table === 'user_contracts') {
                    const id = eqVal('user_id') ?? '';
                    return { data: h.employees[id]?.contracts ?? [], error: null };
                }
                if (table === 'employee_skills') {
                    const id = eqVal('employee_id') ?? '';
                    return { data: h.employees[id]?.skills ?? [], error: null };
                }
                if (table === 'employee_licenses') {
                    const id = eqVal('employee_id') ?? '';
                    return { data: h.employees[id]?.licenses ?? [], error: null };
                }
                if (table === 'leave_requests') {
                    const id = eqVal('employee_id') ?? '';
                    return { data: h.employees[id]?.leave ?? [], error: null };
                }
                if (table === 'roles') {
                    const roleIds = inVal('id') ?? [];
                    const allRoles = Object.values(h.employees).flatMap(e => e.roles as Array<{ id?: string; name: string }>);
                    return { data: allRoles.filter(r => !r.id || roleIds.includes(r.id)), error: null };
                }
                return { data: mode === 'single' ? null : [], error: null };
            };

            const chain: Record<string, unknown> = {};
            chain.select = () => chain;
            for (const op of ['eq', 'neq', 'in', 'or', 'gte', 'lte', 'is', 'order']) {
                chain[op] = (col: string, val?: unknown) => {
                    filters.push({ op, col, val });
                    return chain;
                };
            }
            chain.single = () => Promise.resolve(resolveQuery('single'));
            chain.maybeSingle = () => Promise.resolve(resolveQuery('single'));
            chain.then = (res: (v: unknown) => unknown) => Promise.resolve(resolveQuery('list')).then(res);
            return chain;
        },
        rpc: (fn: string, args: Record<string, unknown>) => {
            if (fn === 'get_employee_shift_window') {
                const empId = String(args.p_employee_id ?? '');
                return Promise.resolve({ data: h.employees[empId]?.history ?? [], error: null });
            }
            return Promise.resolve({ data: { success: true }, error: null });
        },
    },
}));

vi.mock('@/modules/rosters/api/shifts.api', () => ({
    applyShiftOp: async () => ({ ok: true, code: 'APPLIED', version: 2, state: 'S4' }),
}));

import { checkCompliance, clearEmployeeContextCache } from '@/modules/compliance';
import { seedIccRuleSet } from '@/modules/compliance/testing';
import { swapsApi } from '@/modules/planning/swapping/api/swaps.api';

function makeEmp(id: string, over: Partial<EmployeeDbFixture> = {}): EmployeeDbFixture {
    return {
        profile: { id, employment_type: 'casual' },
        contracts: [
            {
                id: IDS.CONTRACT_EBA,
                organization_id: IDS.ORG,
                department_id: IDS.DEPT,
                sub_department_id: IDS.SUBDEPT,
                role_id: IDS.ROLE_GENERAL,
                contracted_weekly_hours: 0,
                employment_status: 'Casual',
                pay_basis: 'eba_level',
                engagement_kind: 'primary',
            },
        ],
        skills: [],
        licenses: [],
        leave: [],
        roles: [{ id: IDS.ROLE_GENERAL, name: 'Event Attendant' }],
        history: [],
        ...over,
    };
}

describe('Step 7 regression (M14): trading checks the same facts as assignment', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);

        const shiftA = {
            id: IDS.SHIFT_1,
            version: 3,
            shift_date: FUTURE_DAY_2,
            start_time: '09:00',
            end_time: '13:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 0,
            role_id: IDS.ROLE_GENERAL,
            organization_id: IDS.ORG,
            department_id: IDS.DEPT,
            sub_department_id: IDS.SUBDEPT,
            target_employment_type: 'Casual',
            target_requires_flexible: false,
            required_skills: [IDS.SKILL_RSA],
            required_licenses: [],
        };
        const shiftB = {
            id: IDS.SHIFT_2,
            version: 3,
            shift_date: FUTURE_DAY_5,
            start_time: '09:00',
            end_time: '13:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 0,
            role_id: IDS.ROLE_GENERAL,
            organization_id: IDS.ORG,
            department_id: IDS.DEPT,
            sub_department_id: IDS.SUBDEPT,
            target_employment_type: 'Casual',
            target_requires_flexible: false,
            required_skills: [],
            required_licenses: [],
        };

        h.swapRow = {
            id: IDS.SWAP_1,
            status: 'OPEN',
            requester_id: IDS.EMP_A,
            target_id: IDS.EMP_B,
            requester_shift_id: IDS.SHIFT_1,
            target_shift_id: IDS.SHIFT_2,
            requester_shift: shiftA,
            target_shift: shiftB,
        };
        h.offeredShiftRow = shiftB;
        h.guardShifts = [
            { id: IDS.SHIFT_1, is_cancelled: false },
            { id: IDS.SHIFT_2, is_cancelled: false },
        ];
        h.guardProfiles = [
            { id: IDS.EMP_A, status: 'Active', is_active: true },
            { id: IDS.EMP_B, status: 'Active', is_active: true },
        ];
        h.employees = {
            [IDS.EMP_A]: makeEmp(IDS.EMP_A, {
                skills: [{ skill_id: IDS.SKILL_RSA, expiration_date: null }],
                history: [{ id: IDS.SHIFT_1, shift_date: FUTURE_DAY_2, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 }],
            }),
            [IDS.EMP_B]: makeEmp(IDS.EMP_B, {
                skills: [],
                history: [{ id: IDS.SHIFT_2, shift_date: FUTURE_DAY_5, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 }],
            }),
        };
    });

    it('blocks trade_accept with V8_QUALIFICATIONS when Party B lacks a skill required by Party A shift', async () => {
        const verdict = await checkCompliance({ organizationId: IDS.ORG,
            stage: 'trade_accept',
            swapId: IDS.SWAP_1,
            changes: [
                {
                    employeeId: IDS.EMP_A,
                    employeeName: 'Requester',
                    gains: [{ id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00', requiredSkills: [], requiredLicenses: [] }],
                    loses: [IDS.SHIFT_1],
                    givenShift: { id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '09:00', endTime: '13:00', requiredSkills: [IDS.SKILL_RSA], requiredLicenses: [] },
                },
                {
                    employeeId: IDS.EMP_B,
                    employeeName: 'Offerer',
                    gains: [{ id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '09:00', endTime: '13:00', requiredSkills: [IDS.SKILL_RSA], requiredLicenses: [] }],
                    loses: [IDS.SHIFT_2],
                    givenShift: { id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00', requiredSkills: [], requiredLicenses: [] },
                },
            ],
        });

        expect(verdict.status).toBe('BLOCKING');
        expect(verdict.perEmployee[IDS.EMP_B]).toBe('BLOCKING');
        expect(verdict.hits.some(hit => hit.ruleId === 'V8_QUALIFICATIONS' && hit.employeeId === IDS.EMP_B)).toBe(true);

        // And end-to-end through swapsApi.acceptTrade:
        await expect(
            swapsApi.acceptTrade(IDS.SWAP_1, IDS.OFFER_1, IDS.EMP_B, IDS.SHIFT_2),
        ).rejects.toThrow(/Missing required qualifications/i);
    });

    it('blocks trade_accept with V8_QUALIFICATIONS when Party B holds an expired credential', async () => {
        h.employees[IDS.EMP_B].skills = [{ skill_id: IDS.SKILL_RSA, expiration_date: '2025-01-01' }];

        const verdict = await checkCompliance({ organizationId: IDS.ORG,
            stage: 'trade_accept',
            swapId: IDS.SWAP_1,
            changes: [
                {
                    employeeId: IDS.EMP_A,
                    employeeName: 'Requester',
                    gains: [{ id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00' }],
                    loses: [IDS.SHIFT_1],
                    givenShift: { id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '09:00', endTime: '13:00', requiredSkills: [IDS.SKILL_RSA] },
                },
                {
                    employeeId: IDS.EMP_B,
                    employeeName: 'Offerer',
                    gains: [{ id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '09:00', endTime: '13:00', requiredSkills: [IDS.SKILL_RSA] }],
                    loses: [IDS.SHIFT_2],
                    givenShift: { id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00' },
                },
            ],
        });

        expect(verdict.status).toBe('BLOCKING');
        expect(verdict.hits.some(hit => hit.ruleId === 'V8_QUALIFICATIONS' && hit.employeeId === IDS.EMP_B && /expired/i.test(hit.message))).toBe(true);
    });

    it('blocks trade_accept with V8_EMPLOYMENT_TARGET when Party B lacks a matching contract employment status', async () => {
        // Shift A targets Full-Time; Party B holds only a Casual contract.
        h.employees[IDS.EMP_B].skills = [{ skill_id: IDS.SKILL_RSA, expiration_date: null }];

        const verdict = await checkCompliance({ organizationId: IDS.ORG,
            stage: 'trade_accept',
            swapId: IDS.SWAP_1,
            changes: [
                {
                    employeeId: IDS.EMP_A,
                    employeeName: 'Requester',
                    gains: [{ id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00', targetEmploymentType: 'Casual', subDepartmentId: IDS.SUBDEPT, roleId: IDS.ROLE_GENERAL }],
                    loses: [IDS.SHIFT_1],
                    givenShift: { id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '09:00', endTime: '13:00', targetEmploymentType: 'FT', subDepartmentId: IDS.SUBDEPT, roleId: IDS.ROLE_GENERAL },
                },
                {
                    employeeId: IDS.EMP_B,
                    employeeName: 'Offerer',
                    gains: [{ id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '09:00', endTime: '13:00', targetEmploymentType: 'FT', subDepartmentId: IDS.SUBDEPT, roleId: IDS.ROLE_GENERAL }],
                    loses: [IDS.SHIFT_2],
                    givenShift: { id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00', targetEmploymentType: 'Casual', subDepartmentId: IDS.SUBDEPT, roleId: IDS.ROLE_GENERAL },
                },
            ],
        });

        expect(verdict.status).toBe('BLOCKING');
        expect(verdict.hits.some(hit => hit.ruleId === 'V8_EMPLOYMENT_TARGET' && hit.employeeId === IDS.EMP_B)).toBe(true);
    });

    it('forwards salaried / per-contract facts so salaried PT party is exempt from EBA cl 39.2 split-shift spread (cl 2.2) in a trade', async () => {
        h.employees[IDS.EMP_B] = makeEmp(IDS.EMP_B, {
            profile: { id: IDS.EMP_B, employment_type: 'part_time' },
            contracts: [
                {
                    id: IDS.CONTRACT_SAL,
                    organization_id: IDS.ORG,
                    department_id: IDS.DEPT,
                    sub_department_id: IDS.SUBDEPT,
                    role_id: IDS.ROLE_GENERAL,
                    contracted_weekly_hours: 30,
                    employment_status: 'Part-Time',
                    pay_basis: 'salary',
                    engagement_kind: 'primary',
                },
            ],
            skills: [{ skill_id: IDS.SKILL_RSA, expiration_date: null }],
            history: [
                { id: IDS.SHIFT_3, shift_date: FUTURE_DAY_2, start_time: '06:00', end_time: '10:00', unpaid_break_minutes: 0, paid_break_minutes: 0 },
                { id: IDS.SHIFT_2, shift_date: FUTURE_DAY_5, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 },
            ],
        });

        // Party B already works 06:00–10:00 on FUTURE_DAY_2; receiving 16:00–20:00 creates a 14h spread (> 12h).
        // Under EBA cl 39.2 this blocks PT hourly staff with V8_SPLIT_SHIFT_SPREAD,
        // but salaried staff are exempt (cl 2.2) when is_salaried / contracts reach the swap engine.
        const verdict = await checkCompliance({ organizationId: IDS.ORG,
            stage: 'trade_accept',
            swapId: IDS.SWAP_1,
            changes: [
                {
                    employeeId: IDS.EMP_A,
                    employeeName: 'Requester',
                    gains: [{ id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00' }],
                    loses: [IDS.SHIFT_1],
                    givenShift: { id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '16:00', endTime: '20:00', unpaidBreakMinutes: 0, roleId: IDS.ROLE_GENERAL, subDepartmentId: IDS.SUBDEPT },
                },
                {
                    employeeId: IDS.EMP_B,
                    employeeName: 'Offerer',
                    gains: [{ id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_2, startTime: '16:00', endTime: '20:00', unpaidBreakMinutes: 0, roleId: IDS.ROLE_GENERAL, subDepartmentId: IDS.SUBDEPT }],
                    loses: [IDS.SHIFT_2],
                    givenShift: { id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00' },
                },
            ],
        });

        const spreadHit = verdict.hits.find(hit => hit.ruleId === 'V8_SPLIT_SHIFT_SPREAD' && hit.employeeId === IDS.EMP_B);
        expect(verdict.status).toBe('WARNING');
        expect(spreadHit?.tier).toBe('WARNING');
        expect(spreadHit?.details).toMatch(/Salaried staff are outside EBA cl 39/i);
    });
});
