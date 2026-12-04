/**
 * Step 2 verification — `checkCompliance` front-door parity with every workflow.
 *
 * Runs every stage in `STAGE_POLICY` through `checkCompliance` / `checkCompliance.sync`
 * and asserts the outcome (status, blocking rule ids, warning rule ids, engine)
 * matches today's direct engine calls verbatim.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { addDays, format } from 'date-fns';
import { engineRowsFor } from '@/test/ebaEngineRows';
import { findParityScenario, IDS } from './_helpers';

const FUTURE_DAY_1 = format(addDays(new Date(), 10), 'yyyy-MM-dd');
const FUTURE_DAY_2 = format(addDays(new Date(), 11), 'yyyy-MM-dd');
const FUTURE_DAY_5 = format(addDays(new Date(), 14), 'yyyy-MM-dd');

interface EmpDb {
    profile: Record<string, unknown>;
    contracts: unknown[];
    skills: unknown[];
    licenses: unknown[];
    leave: unknown[];
    roles: unknown[];
    history: unknown[];
}

const h = vi.hoisted(() => ({
    employees: {} as Record<string, EmpDb>,
    roles: [
        { id: '44444444-4444-4444-8444-444444444444', name: 'Event Attendant' },
        { id: '44444444-4444-4444-8444-444444444445', name: 'Security Officer' },
    ],
    guardShifts: [
        { id: '55555555-5555-4555-8555-555555555551', is_cancelled: false },
        { id: '55555555-5555-4555-8555-555555555552', is_cancelled: false },
    ],
    guardProfiles: [
        { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'Active', is_active: true },
        { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'Active', is_active: true },
    ],
    ebaRpcResponse: { data: null, error: null } as { data: unknown; error: unknown },
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        auth: {
            getUser: async () => ({ data: { user: null }, error: null }),
        },
        from: (table: string) => {
            const filters: Array<{ op: string; col: string; val: unknown }> = [];
            const resolve = (mode: 'list' | 'single') => {
                const eqVal = (col: string) => filters.find(f => f.op === 'eq' && f.col === col)?.val as string | undefined;
                const inVal = (col: string) => filters.find(f => f.op === 'in' && f.col === col)?.val as string[] | undefined;

                if (table === 'roles') {
                    const roleIds = inVal('id');
                    return {
                        data: roleIds ? h.roles.filter(r => roleIds.includes(r.id)) : h.roles,
                        error: null,
                    };
                }
                if (table === 'shifts') return { data: h.guardShifts, error: null };
                if (table === 'shift_swaps') return { data: [], error: null };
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
                if (table === 'organizations') {
                    return { data: { jurisdiction: 'AU-NSW' }, error: null };
                }
                return { data: mode === 'single' ? null : [], error: null };
            };
            const chain: Record<string, unknown> = {};
            chain.select = () => chain;
            chain.insert = () => Promise.resolve({ data: null, error: null });
            for (const op of ['eq', 'neq', 'in', 'or', 'gte', 'lte', 'is', 'order']) {
                chain[op] = (col: string, val?: unknown) => {
                    filters.push({ op, col, val });
                    return chain;
                };
            }
            chain.single = () => Promise.resolve(resolve('single'));
            chain.maybeSingle = () => Promise.resolve(resolve('single'));
            chain.then = (res: (v: unknown) => unknown) => Promise.resolve(resolve('list')).then(res);
            return chain;
        },
        rpc: (fn: string, args: Record<string, unknown>) => {
            if (fn === 'get_employee_shift_window') {
                const empId = String(args.p_employee_id ?? '');
                return Promise.resolve({ data: h.employees[empId]?.history ?? [], error: null });
            }
            if (fn === 'eba_check_assignment') {
                return Promise.resolve(h.ebaRpcResponse);
            }
            return Promise.resolve({ data: [], error: null });
        },
    },
}));

vi.mock('@/modules/availability/api/availability.api', () => ({
    getAvailabilitySlots: async () => [],
}));

vi.mock('@/modules/availability/api/availability-view.api', () => ({
    getAssignedShiftsForAvailability: async () => [],
}));

import {
    checkCompliance,
    clearEmployeeContextCache,
    resetComplianceSecurityRoleCache,
    STAGE_POLICY,
    SwapGuardError,
} from '@/modules/compliance';
import { evaluateShapeForRow as evaluateShapeForRowOf, resetSecurityRoleCache } from '@/modules/rosters/api/shift-shape-gate';
import { evaluateTemplateShiftShape as evaluateTemplateShiftShapeWith } from '@/modules/templates/model/templateShape';
import { complianceEvaluator as iccEvaluator } from '@/modules/scheduling/validation/engine/compliance-evaluator';
import { v8ConfigFromLoadings } from '@/modules/compliance/v8/swap-engine/constraint-engine';
import { ICC_SYDNEY_EA_LOADINGS } from '@/modules/rosters/domain/projections/utils/cost/loadings';
import { validateCompliance } from '../../engines/server';
import { ICC_SEED, seedIccRuleSet } from '@/modules/compliance/testing';

// The evaluator takes the organization's rule set; these scenarios are ICC's.
// Shift rows belong to an organization; the gate judges them by its rule set.
const evaluateShapeForRow = (row: Parameters<typeof evaluateShapeForRowOf>[0]) =>
    evaluateShapeForRowOf({ organization_id: IDS.ORG, ...row });
const evaluateTemplateShiftShape = (s: Parameters<typeof evaluateTemplateShiftShapeWith>[0]) =>
    evaluateTemplateShiftShapeWith(s, ICC_SEED);
const complianceEvaluator = {
    evaluate: (...[candidate, employee, roster, solverConfig]: [
        Parameters<typeof iccEvaluator.evaluate>[0],
        Parameters<typeof iccEvaluator.evaluate>[1],
        Parameters<typeof iccEvaluator.evaluate>[2],
        Parameters<typeof iccEvaluator.evaluate>[4]?,
    ]) => iccEvaluator.evaluate(candidate, employee, roster, ICC_SEED, solverConfig),
};


function makeEmp(id: string, over: Partial<EmpDb> = {}): EmpDb {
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

function blockingIds(hits: Array<{ ruleId: string; tier: string }>) {
    return [...new Set(hits.filter(x => x.tier === 'BLOCKING').map(x => x.ruleId))].sort();
}

describe('front-door parity: checkCompliance matches every existing workflow', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        resetSecurityRoleCache();
        resetComplianceSecurityRoleCache();
        h.ebaRpcResponse = engineRowsFor({ data: { status: 'passed' }, error: null });
        h.guardShifts = [
            { id: IDS.SHIFT_1, is_cancelled: false },
            { id: IDS.SHIFT_2, is_cancelled: false },
        ];
        h.employees = {
            [IDS.EMP_A]: makeEmp(IDS.EMP_A),
            [IDS.EMP_B]: makeEmp(IDS.EMP_B),
        };
    });

    it('declares routing for all 14 stages', () => {
        expect(Object.keys(STAGE_POLICY).sort()).toEqual([
            'assign',
            'assign_preview',
            'autoschedule_commit',
            'bid_award',
            'bid_preview',
            'create',
            'create_assigned',
            'edit',
            'publish',
            'synthesise',
            'template_save',
            'trade_accept',
            'trade_approve',
            'trade_preview',
        ]);
    });

    it('create / edit (shape) matches evaluateShapeForRow verbatim', async () => {
        const direct = await evaluateShapeForRow({
            shift_date: '2026-12-25',
            start_time: '09:00',
            end_time: '12:00',
            target_employment_type: 'Casual',
            role_id: IDS.ROLE_GENERAL,
            jurisdiction: 'AU-NSW',
        });
        const frontDoor = await checkCompliance({ ruleSet: ICC_SEED,
            stage: 'create',
            changes: [
                {
                    employeeId: '',
                    gains: [
                        {
                            shiftDate: '2026-12-25',
                            startTime: '09:00',
                            endTime: '12:00',
                            targetEmploymentType: 'Casual',
                            roleId: IDS.ROLE_GENERAL,
                            jurisdiction: 'AU-NSW',
                        },
                    ],
                    loses: [],
                },
            ],
        });

        expect(frontDoor.engine).toBe('shape');
        expect(frontDoor.status).toBe(direct.status);
        expect(blockingIds(frontDoor.hits)).toEqual(
            [...new Set(direct.hits.filter(x => x.blocking).map(x => x.rule_id))].sort(),
        );
    });

    it('template_save (sync) matches evaluateTemplateShiftShape verbatim', () => {
        const direct = evaluateTemplateShiftShape({
            id: 't1',
            roleName: 'Security Officer',
            startTime: '09:00',
            endTime: '17:00',
            unpaidBreakDuration: 0,
            paidBreakDuration: 30,
            breakStart: '13:00',
            breakEnd: '13:30',
            dayOfWeek: null,
            targetEmploymentType: 'Casual',
            targetRequiresFlexible: false,
            skills: [],
            licenses: [],
            siteTags: [],
            eventTags: [],
            sortOrder: 0,
        });
        const frontDoor = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'template_save',
            changes: [
                {
                    employeeId: '',
                    gains: [
                        {
                            shiftDate: '1970-01-01',
                            startTime: '09:00',
                            endTime: '17:00',
                            unpaidBreakMinutes: 0,
                            paidBreakMinutes: 30,
                            breakStart: '13:00',
                            breakEnd: '13:30',
                            roleName: 'Security Officer',
                            targetEmploymentType: 'Casual',
                            isSunday: false,
                            isPublicHoliday: false,
                        },
                    ],
                    loses: [],
                },
            ],
        });

        expect(frontDoor.engine).toBe('shape');
        expect(frontDoor.status).toBe(direct.status);
        expect(blockingIds(frontDoor.hits)).toEqual(
            [...new Set(direct.hits.filter(x => x.blocking).map(x => x.rule_id))].sort(),
        );
    });

    it('create_assigned / publish (server) matches validateCompliance verbatim', async () => {
        h.ebaRpcResponse = engineRowsFor({
            data: { status: 'violated', violations: ['Rest gap under 10h'], warnings: [] },
            error: null,
        });
        const direct = await validateCompliance({
            employeeId: IDS.EMP_A,
            shiftDate: FUTURE_DAY_2,
            startTime: '08:00:00',
            endTime: '12:00:00',
            netLengthMinutes: 240,
            shiftId: IDS.SHIFT_1,
        });
        const frontDoor = await checkCompliance({ ruleSet: ICC_SEED,
            stage: 'publish',
            changes: [
                {
                    employeeId: IDS.EMP_A,
                    gains: [
                        {
                            id: IDS.SHIFT_1,
                            shiftDate: FUTURE_DAY_2,
                            startTime: '08:00:00',
                            endTime: '12:00:00',
                            netLengthMinutes: 240,
                        },
                    ],
                    loses: [IDS.SHIFT_1],
                },
            ],
        });

        expect(frontDoor.engine).toBe('server');
        expect(direct.status).toBe('violated');
        expect(frontDoor.status).toBe('BLOCKING');
        expect(frontDoor.raw?.server?.engineReached).toBe(true);
    });

    it('assign / bid_award / bid_preview (v8) matches parity scenarios verbatim', async () => {
        const sc = findParityScenario('rest gap: 9h between days blocks');
        const history = sc.shifts.filter(s => !s.candidate);
        const cand = sc.shifts.find(s => s.candidate)!;

        h.employees[IDS.EMP_A].history = history.map((s, i) => ({
            id: `hist-${i}`,
            shift_date: s.date,
            start_time: s.start,
            end_time: s.end,
            unpaid_break_minutes: s.unpaid ?? 0,
            paid_break_minutes: s.paid ?? 0,
        }));

        for (const stage of ['assign', 'bid_award', 'bid_preview'] as const) {
            const verdict = await checkCompliance({ ruleSet: ICC_SEED,
                stage,
                changes: [
                    {
                        employeeId: IDS.EMP_A,
                        gains: [
                            {
                                id: IDS.SHIFT_1,
                                shiftDate: cand.date,
                                startTime: cand.start,
                                endTime: cand.end,
                                unpaidBreakMinutes: cand.unpaid ?? 0,
                            },
                        ],
                        loses: [],
                    },
                ],
            });
            expect(verdict.engine).toBe('v8');
            expect(verdict.status).toBe('BLOCKING');
            expect(blockingIds(verdict.hits)).toEqual(sc.blocking);
        }
    });

    it('trade_accept / trade_approve (swap-engine) runs guards and evaluates both parties', async () => {
        h.employees[IDS.EMP_A].history = [
            { id: IDS.SHIFT_3, shift_date: FUTURE_DAY_1, start_time: '14:00', end_time: '23:00', unpaid_break_minutes: 30, paid_break_minutes: 0 },
            { id: IDS.SHIFT_1, shift_date: FUTURE_DAY_5, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 },
        ];
        h.employees[IDS.EMP_B].history = [
            { id: IDS.SHIFT_2, shift_date: FUTURE_DAY_2, start_time: '08:00', end_time: '12:00', unpaid_break_minutes: 0, paid_break_minutes: 0 },
        ];

        const shiftA = { id: IDS.SHIFT_1, shiftDate: FUTURE_DAY_5, startTime: '09:00', endTime: '13:00' };
        const shiftB = { id: IDS.SHIFT_2, shiftDate: FUTURE_DAY_2, startTime: '08:00', endTime: '12:00' };

        const verdict = await checkCompliance({ ruleSet: ICC_SEED,
            stage: 'trade_accept',
            swapId: IDS.SWAP_1,
            changes: [
                { employeeId: IDS.EMP_A, employeeName: 'Requester', gains: [shiftB], loses: [IDS.SHIFT_1], givenShift: shiftA },
                { employeeId: IDS.EMP_B, employeeName: 'Offerer', gains: [shiftA], loses: [IDS.SHIFT_2], givenShift: shiftB },
            ],
        });

        expect(verdict.engine).toBe('swap-engine');
        expect(verdict.status).toBe('BLOCKING');
        expect(verdict.perEmployee[IDS.EMP_A]).toBe('BLOCKING');
        expect(verdict.perEmployee[IDS.EMP_B]).toBe('PASS');
        expect(blockingIds(verdict.hits)).toEqual(['V8_MIN_REST_GAP']);

        // Guard failure throws SwapGuardError
        h.guardShifts = [{ id: IDS.SHIFT_1, is_cancelled: true }, { id: IDS.SHIFT_2, is_cancelled: false }];
        await expect(
            checkCompliance({ ruleSet: ICC_SEED,
                stage: 'trade_approve',
                swapId: IDS.SWAP_1,
                changes: [
                    { employeeId: IDS.EMP_A, gains: [shiftB], loses: [IDS.SHIFT_1], givenShift: shiftA },
                    { employeeId: IDS.EMP_B, gains: [shiftA], loses: [IDS.SHIFT_2], givenShift: shiftB },
                ],
            }),
        ).rejects.toBeInstanceOf(SwapGuardError);
    });

    it('autoschedule_commit (sync) matches complianceEvaluator with custom thresholds', () => {
        const customLoadings = {
            ...ICC_SYDNEY_EA_LOADINGS,
            ordinaryDailyCapHours: 10,
            securityOrdinaryCapHours: 8,
        };
        const direct = complianceEvaluator.evaluate(
            {
                id: IDS.SHIFT_1,
                shift_date: '2026-11-04',
                start_time: '07:00',
                end_time: '18:30',
                assigned_employee_id: null,
                unpaid_break_minutes: 30,
            },
            { id: IDS.EMP_A, name: 'General FT', contract_type: 'FT', is_security_role: false },
            { existingShifts: [], proposedAssignments: [] },
            v8ConfigFromLoadings(customLoadings),
        );

        const frontDoor = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'autoschedule_commit',
            thresholds: {
                ordinaryDailyCapHours: 10,
                securityOrdinaryCapHours: 8,
            },
            changes: [
                {
                    employeeId: IDS.EMP_A,
                    employeeName: 'General FT',
                    gains: [
                        {
                            id: IDS.SHIFT_1,
                            shiftDate: '2026-11-04',
                            startTime: '07:00',
                            endTime: '18:30',
                            unpaidBreakMinutes: 30,
                        },
                    ],
                    loses: [],
                    prefetched: {
                        employeeProfile: { contractType: 'FT', isSecurityRole: false },
                        existingShifts: [],
                    },
                },
            ],
        });

        expect(frontDoor.engine).toBe('swap-engine');
        expect(blockingIds(frontDoor.hits)).toEqual(
            [...new Set(direct.filter(v => v.blocking).map(v => v.violation_type))].sort(),
        );
    });

    it('synthesise (sync) combines shape + V8 skeleton checks', () => {
        const verdict = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'synthesise',
            changes: [
                {
                    employeeId: 'skeleton',
                    gains: [
                        {
                            id: 'synth-2',
                            shiftDate: '2026-11-04',
                            startTime: '06:00',
                            endTime: '20:30',
                            unpaidBreakMinutes: 30,
                            paidBreakMinutes: 30,
                            breakStart: '13:00',
                            breakEnd: '13:30',
                            targetEmploymentType: 'Casual',
                            jurisdiction: 'AU-NSW',
                        },
                    ],
                    loses: [],
                },
            ],
        });
        expect(verdict.engine).toBe('shape');
        expect(verdict.status).toBe('BLOCKING');
        expect(blockingIds(verdict.hits)).toContain('SHAPE_MAX_DURATION');
        expect(blockingIds(verdict.hits)).toContain('V8_MAX_DAILY_HOURS');
    });
});
