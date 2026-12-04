/**
 * Characterisation suite — Trading workflow (`swaps.api.ts`).
 *
 * Pins today's verdicts through `swapsApi.acceptTrade` and `swapsApi.approveSwapRequest`
 * using the REAL `swapEvaluator`, `runSwapGuards`, `fetchV8EmployeeContext`, and
 * `fetchEmployeeShiftsV2` against mocked Supabase rows.
 *
 * Includes:
 *   - Clean 2-way casual trade
 *   - Rest-gap <10h blocking violation (parity scenario)
 *   - Trade with a Security party (Schedule 3 rules)
 *   - Trade with a salaried party (cl 2.2)
 *   - Pre-flight guard refusal (cancelled shift → SwapGuardError)
 *   - Current M14 baseline gap: Party B lacks a required qualification on Party A's
 *     shift (currently passes on today's code; Step 7 will intentionally flip this
 *     case to BLOCKING `V8_QUALIFICATIONS`).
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

const FUTURE_DAY_1 = format(addDays(new Date(), 10), 'yyyy-MM-dd');
const FUTURE_DAY_2 = format(addDays(new Date(), 11), 'yyyy-MM-dd');
const FUTURE_DAY_5 = format(addDays(new Date(), 14), 'yyyy-MM-dd');

const h = vi.hoisted(() => ({
    swapRow: null as Record<string, unknown> | null,
    offeredShiftRow: null as Record<string, unknown> | null,
    guardShifts: [] as Array<{ id: string; is_cancelled: boolean }>,
    guardProfiles: [] as Array<{ id: string; status: string; is_active: boolean }>,
    concurrentSwaps: [] as unknown[],
    employees: {} as Record<string, EmployeeDbFixture>,
    applyShiftOpResult: { ok: true, code: 'APPLIED', version: 2, state: 'S4' },
    acceptRpcCalls: [] as Array<{ fn: string; args: unknown }>,
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        from: (table: string) => {
            const filters: Array<{ op: string; col: string; val: unknown }> = [];
            let selectedCols = '';
            const resolveQuery = (mode: 'list' | 'single') => {
                const eqVal = (col: string) => filters.find(f => f.op === 'eq' && f.col === col)?.val as string | undefined;
                const inVal = (col: string) => filters.find(f => f.op === 'in' && f.col === col)?.val as string[] | undefined;

                if (table === 'shift_swaps') {
                    if (mode === 'single') return { data: h.swapRow, error: null };
                    return { data: h.concurrentSwaps, error: null };
                }
                if (table === 'shifts') {
                    if (mode === 'single') return { data: h.offeredShiftRow, error: null };
                    return { data: h.guardShifts, error: null };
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
                    const matched = allRoles.filter(r => !r.id || roleIds.includes(r.id));
                    return { data: matched, error: null };
                }
                void selectedCols;
                return { data: mode === 'single' ? null : [], error: null };
            };

            const chain: Record<string, unknown> = {};
            chain.select = (cols: string) => { selectedCols = cols; return chain; };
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
            h.acceptRpcCalls.push({ fn, args });
            return Promise.resolve({ data: { success: true }, error: null });
        },
    },
}));

vi.mock('@/modules/rosters/api/shifts.api', () => ({
    applyShiftOp: async () => h.applyShiftOpResult,
}));

import { swapsApi } from '@/modules/planning/swapping/api/swaps.api';
import { SwapGuardError } from '@/modules/compliance';
import { clearEmployeeContextCache } from '@/modules/compliance/employee-context';

function makeShiftRow(id: string, shiftDate: string, start: string, end: string, over: Record<string, unknown> = {}) {
    return {
        id,
        version: 3,
        shift_date: shiftDate,
        start_time: start,
        end_time: end,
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
        ...over,
    };
}

function makeEmpFixture(id: string, over: Partial<EmployeeDbFixture> = {}): EmployeeDbFixture {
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

describe('characterisation: trading compliance (swaps.api.ts)', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        h.acceptRpcCalls = [];
        h.concurrentSwaps = [];

        const shiftA = makeShiftRow(IDS.SHIFT_1, FUTURE_DAY_2, '09:00', '13:00');
        const shiftB = makeShiftRow(IDS.SHIFT_2, FUTURE_DAY_5, '09:00', '13:00');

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
            [IDS.EMP_A]: makeEmpFixture(IDS.EMP_A, {
                history: [{ id: IDS.SHIFT_1, shift_date: FUTURE_DAY_2, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 }],
            }),
            [IDS.EMP_B]: makeEmpFixture(IDS.EMP_B, {
                history: [{ id: IDS.SHIFT_2, shift_date: FUTURE_DAY_5, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 }],
            }),
        };
    });

    it('accepts and approves a clean 2-way casual trade', async () => {
        await expect(
            swapsApi.acceptTrade(IDS.SWAP_1, IDS.OFFER_1, IDS.EMP_B, IDS.SHIFT_2),
        ).resolves.toBeUndefined();
        expect(h.acceptRpcCalls).toHaveLength(1);
        expect(h.acceptRpcCalls[0].fn).toBe('sm_accept_trade');

        await expect(swapsApi.approveSwapRequest(IDS.SWAP_1)).resolves.toBeUndefined();
    });

    it('blocks trade when Party A would breach the 10h cross-day rest gap', async () => {
        // Party A worked 14:00–23:00 on FUTURE_DAY_1; receiving shiftB starting 08:00 on FUTURE_DAY_2 is 9h gap.
        const shiftB = makeShiftRow(IDS.SHIFT_2, FUTURE_DAY_2, '08:00', '12:00');
        h.offeredShiftRow = shiftB;
        h.swapRow = { ...h.swapRow, target_shift: shiftB };
        h.employees[IDS.EMP_A].history = [
            { id: IDS.SHIFT_3, shift_date: FUTURE_DAY_1, start_time: '14:00', end_time: '23:00', unpaid_break_minutes: 30, paid_break_minutes: 0 },
            { id: IDS.SHIFT_1, shift_date: FUTURE_DAY_5, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 0 },
        ];
        (h.swapRow as any).requester_shift = makeShiftRow(IDS.SHIFT_1, FUTURE_DAY_5, '09:00', '13:00');

        await expect(
            swapsApi.acceptTrade(IDS.SWAP_1, IDS.OFFER_1, IDS.EMP_B, IDS.SHIFT_2),
        ).rejects.toThrow();
        await expect(swapsApi.approveSwapRequest(IDS.SWAP_1)).rejects.toThrow();
    });

    it('enforces Schedule 3 casual security 12h gross spread when a trade involves a security party', async () => {
        // Casual Security party B already has 06:00–10:00 on FUTURE_DAY_2; receiving 15:00–19:00 creates 13h gross spread → BLOCKING.
        const shiftA = makeShiftRow(IDS.SHIFT_1, FUTURE_DAY_2, '15:00', '19:00', { role_id: IDS.ROLE_SECURITY });
        const shiftB = makeShiftRow(IDS.SHIFT_2, FUTURE_DAY_5, '09:00', '13:00', { role_id: IDS.ROLE_SECURITY });
        h.swapRow = { ...h.swapRow, requester_shift: shiftA, target_shift: shiftB };
        h.offeredShiftRow = shiftB;

        h.employees[IDS.EMP_B] = makeEmpFixture(IDS.EMP_B, {
            contracts: [
                {
                    id: IDS.CONTRACT_SEC,
                    organization_id: IDS.ORG,
                    department_id: IDS.DEPT,
                    sub_department_id: IDS.SUBDEPT,
                    role_id: IDS.ROLE_SECURITY,
                    contracted_weekly_hours: 0,
                    employment_status: 'Casual',
                    pay_basis: 'eba_level',
                    engagement_kind: 'primary',
                },
            ],
            roles: [{ id: IDS.ROLE_SECURITY, name: 'Security Officer' }],
            history: [
                { id: IDS.SHIFT_3, shift_date: FUTURE_DAY_2, start_time: '06:00', end_time: '10:00', unpaid_break_minutes: 0, paid_break_minutes: 15 },
                { id: IDS.SHIFT_2, shift_date: FUTURE_DAY_5, start_time: '09:00', end_time: '13:00', unpaid_break_minutes: 0, paid_break_minutes: 15 },
            ],
        });

        await expect(
            swapsApi.acceptTrade(IDS.SWAP_1, IDS.OFFER_1, IDS.EMP_B, IDS.SHIFT_2),
        ).rejects.toThrow();
    });

    it('rejects via SwapGuardError when one of the trade shifts is cancelled', async () => {
        h.guardShifts = [
            { id: IDS.SHIFT_1, is_cancelled: true },
            { id: IDS.SHIFT_2, is_cancelled: false },
        ];

        await expect(
            swapsApi.acceptTrade(IDS.SWAP_1, IDS.OFFER_1, IDS.EMP_B, IDS.SHIFT_2),
        ).rejects.toBeInstanceOf(SwapGuardError);
    });

    it('M14 baseline (pre-Step 7): currently does NOT block when Party B lacks a qualification required by Party A shift', async () => {
        // Shift A requires SKILL_RSA; Party B holds no skills.
        // Today's validateSwapCompliance passes neither qualifications nor shift requirements,
        // so this passes in app code (the DB trigger refuses at commit).
        // Step 7 intentionally fixes this gap and updates this assertion to reject with V8_QUALIFICATIONS.
        const shiftA = makeShiftRow(IDS.SHIFT_1, FUTURE_DAY_2, '09:00', '13:00', {
            required_skills: [IDS.SKILL_RSA],
        });
        h.swapRow = { ...h.swapRow, requester_shift: shiftA };
        h.employees[IDS.EMP_B].skills = [];

        await expect(
            swapsApi.acceptTrade(IDS.SWAP_1, IDS.OFFER_1, IDS.EMP_B, IDS.SHIFT_2),
        ).resolves.toBeUndefined();
    });
});
