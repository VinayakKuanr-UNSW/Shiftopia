/**
 * Characterisation suite — Assignment workflow (`executeAssignShift`).
 *
 * Pins today's verdicts through the real `executeAssignShift` → V8 orchestrator +
 * `fetchV8EmployeeContext` + `fetchEmployeeShiftsV2` + `evaluateShapeForRow`,
 * covering MANUAL, BID, and TRADE contexts, parity scenarios, qualifications,
 * salaried shifts, unassigned date moves, and fail-closed RPC errors.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { addDays, format } from 'date-fns';
import { findParityScenario, IDS } from './_helpers';

const h = vi.hoisted(() => ({
    shiftRow: null as Record<string, unknown> | null,
    profileRow: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', employment_type: 'casual' } as Record<string, unknown>,
    contractRows: [] as unknown[],
    skillRows: [] as unknown[],
    licenseRows: [] as unknown[],
    leaveRows: [] as unknown[],
    roleRows: [] as unknown[],
    windowRows: [] as unknown[],
    windowError: null as { message: string } | null,
    rpcCalls: [] as Array<{ fn: string; args: unknown }>,
    updateCount: 1,
    availSlots: [] as Array<{ slot_date: string; start_time: string; end_time: string }>,
    assignedForAvail: [] as Array<{ id: string; shift_date: string; start_time: string; end_time: string }>,
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        auth: {
            getUser: async () => ({ data: { user: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' } }, error: null }),
        },
        from: (table: string) => ({
            select: () => {
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.in = () => {
                    if (table === 'roles') return Promise.resolve({ data: h.roleRows, error: null });
                    return chain;
                };
                chain.lte = () => chain;
                chain.gte = () => Promise.resolve({ data: h.leaveRows, error: null });
                chain.single = () => {
                    if (table === 'shifts') return Promise.resolve({ data: h.shiftRow, error: null });
                    if (table === 'profiles') return Promise.resolve({ data: h.profileRow, error: null });
                    return Promise.resolve({ data: null, error: null });
                };
                chain.maybeSingle = () => {
                    if (table === 'shifts') return Promise.resolve({ data: h.shiftRow, error: null });
                    return Promise.resolve({ data: null, error: null });
                };
                chain.then = (res: (v: unknown) => unknown) => {
                    if (table === 'user_contracts') return Promise.resolve({ data: h.contractRows, error: null }).then(res);
                    if (table === 'employee_skills') return Promise.resolve({ data: h.skillRows, error: null }).then(res);
                    if (table === 'employee_licenses') return Promise.resolve({ data: h.licenseRows, error: null }).then(res);
                    if (table === 'leave_requests') return Promise.resolve({ data: h.leaveRows, error: null }).then(res);
                    if (table === 'roles') return Promise.resolve({ data: h.roleRows, error: null }).then(res);
                    return Promise.resolve({ data: [], error: null }).then(res);
                };
                return chain;
            },
            update: () => ({
                eq: () => Promise.resolve({ data: null, error: null, count: h.updateCount }),
            }),
            insert: () => Promise.resolve({ data: null, error: null }),
        }),
        rpc: (fn: string, args: unknown) => {
            h.rpcCalls.push({ fn, args });
            if (fn === 'get_employee_shift_window') {
                if (h.windowError) return Promise.resolve({ data: null, error: h.windowError });
                return Promise.resolve({ data: h.windowRows, error: null });
            }
            return Promise.resolve({ data: { success: true }, error: null });
        },
    },
}));

vi.mock('@/modules/availability/api/availability.api', () => ({
    getAvailabilitySlots: async () => h.availSlots,
}));

vi.mock('@/modules/availability/api/availability-view.api', () => ({
    getAssignedShiftsForAvailability: async () => h.assignedForAvail,
}));

import { executeAssignShift } from '@/modules/rosters/domain/commands/assignShift.command';
import { clearEmployeeContextCache } from '@/modules/compliance';
import { seedIccRuleSet } from '@/modules/compliance/testing';
import { resetSecurityRoleCache } from '@/modules/rosters/api/shift-shape-gate';

function defaultShift(over: Record<string, unknown> = {}) {
    return {
        id: IDS.SHIFT_1,
        organization_id: IDS.ORG,
        lifecycle_status: 'Draft',
        is_cancelled: false,
        assignment_status: 'unassigned',
        bidding_status: 'not_on_bidding',
        shift_date: '2026-11-03',
        start_time: '09:00',
        end_time: '13:00',
        role_id: IDS.ROLE_GENERAL,
        unpaid_break_minutes: 0,
        paid_break_minutes: 15,
        target_employment_type: 'Casual',
        target_requires_flexible: false,
        required_skills: [],
        required_licenses: [],
        assigned_employee_id: null,
        is_training: false,
        ...over,
    };
}

describe('characterisation: assignShift command (V8 orchestrator, stage PUBLISH)', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        resetSecurityRoleCache();
        h.shiftRow = defaultShift();
        h.profileRow = { id: IDS.EMP_A, employment_type: 'casual' };
        h.contractRows = [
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
        ];
        h.skillRows = [];
        h.licenseRows = [];
        h.leaveRows = [];
        h.roleRows = [{ id: IDS.ROLE_GENERAL, name: 'Event Attendant' }];
        h.windowRows = [];
        h.windowError = null;
        h.rpcCalls = [];
        h.updateCount = 1;
        h.availSlots = [];
        h.assignedForAvail = [];
    });

    it('succeeds for a clean casual assignment (MANUAL, BID, TRADE contexts)', async () => {
        for (const context of ['MANUAL', 'BID', 'TRADE'] as const) {
            clearEmployeeContextCache();
            seedIccRuleSet([IDS.ORG]);
            const res = await executeAssignShift({
                shiftId: IDS.SHIFT_1,
                employeeId: IDS.EMP_A,
                context,
            });
            expect(res.success).toBe(true);
            expect(res.error).toBeUndefined();
        }
    });

    it('blocks when cross-day rest gap is 9h (parity scenario)', async () => {
        const sc = findParityScenario('rest gap: 9h between days blocks');
        const history = sc.shifts.filter(s => !s.candidate);
        const cand = sc.shifts.find(s => s.candidate)!;

        h.shiftRow = defaultShift({
            shift_date: cand.date,
            start_time: cand.start,
            end_time: cand.end,
            unpaid_break_minutes: cand.unpaid ?? 0,
        });
        h.windowRows = history.map((s, i) => ({
            id: `hist-${i}`,
            shift_date: s.date,
            start_time: s.start,
            end_time: s.end,
            unpaid_break_minutes: s.unpaid ?? 0,
            paid_break_minutes: s.paid ?? 0,
            user_contract_id: IDS.CONTRACT_EBA,
        }));

        const res = await executeAssignShift({ shiftId: IDS.SHIFT_1, employeeId: IDS.EMP_A });
        expect(res.success).toBe(false);
        expect(res.error).toBeTruthy();
    });

    it('passes when cross-day rest gap is exactly 10h (parity scenario)', async () => {
        const sc = findParityScenario('rest gap: exactly 10h passes');
        const history = sc.shifts.filter(s => !s.candidate);
        const cand = sc.shifts.find(s => s.candidate)!;

        h.shiftRow = defaultShift({
            shift_date: cand.date,
            start_time: cand.start,
            end_time: cand.end,
            unpaid_break_minutes: cand.unpaid ?? 0,
        });
        h.windowRows = history.map((s, i) => ({
            id: `hist-${i}`,
            shift_date: s.date,
            start_time: s.start,
            end_time: s.end,
            unpaid_break_minutes: s.unpaid ?? 0,
            paid_break_minutes: s.paid ?? 0,
            user_contract_id: IDS.CONTRACT_EBA,
        }));

        const res = await executeAssignShift({ shiftId: IDS.SHIFT_1, employeeId: IDS.EMP_A });
        expect(res.success).toBe(true);
    });

    it('blocks when candidate shift overlaps an existing shift (V8_NO_OVERLAP)', async () => {
        h.shiftRow = defaultShift({
            shift_date: '2026-11-03',
            start_time: '10:00',
            end_time: '14:00',
        });
        h.windowRows = [
            {
                id: IDS.SHIFT_2,
                shift_date: '2026-11-03',
                start_time: '09:00',
                end_time: '12:00',
                unpaid_break_minutes: 0,
                paid_break_minutes: 0,
                user_contract_id: IDS.CONTRACT_EBA,
            },
        ];

        const blocked = await executeAssignShift({ shiftId: IDS.SHIFT_1, employeeId: IDS.EMP_A });
        expect(blocked.success).toBe(false);
    });

    it('blocks when candidate shift falls on an approved leave day (V8_LEAVE_CONFLICT)', async () => {
        const leaveDay = format(addDays(new Date(), 5), 'yyyy-MM-dd');
        h.shiftRow = defaultShift({ shift_date: leaveDay });
        h.leaveRows = [{ start_date: leaveDay, end_date: leaveDay, status: 'approved' }];

        const blocked = await executeAssignShift({ shiftId: IDS.SHIFT_1, employeeId: IDS.EMP_A });
        expect(blocked.success).toBe(false);
    });

    it('allows a 9h rest gap as an advisory (not blocking) for a salaried employee', async () => {
        h.profileRow = { id: IDS.EMP_SAL, employment_type: 'full_time' };
        h.contractRows = [
            {
                id: IDS.CONTRACT_SAL,
                organization_id: IDS.ORG,
                department_id: IDS.DEPT,
                sub_department_id: IDS.SUBDEPT,
                role_id: IDS.ROLE_GENERAL,
                contracted_weekly_hours: 38,
                employment_status: 'Full-Time',
                pay_basis: 'salary',
                engagement_kind: 'primary',
            },
        ];
        h.shiftRow = defaultShift({
            shift_date: '2026-11-03',
            start_time: '08:00',
            end_time: '16:30',
            unpaid_break_minutes: 30,
            paid_break_minutes: 30,
            target_employment_type: 'FT',
        });
        h.windowRows = [
            {
                id: IDS.SHIFT_2,
                shift_date: '2026-11-02',
                start_time: '14:00',
                end_time: '23:00',
                unpaid_break_minutes: 30,
                paid_break_minutes: 30,
                user_contract_id: IDS.CONTRACT_SAL,
            },
        ];

        const res = await executeAssignShift({ shiftId: IDS.SHIFT_1, employeeId: IDS.EMP_SAL });
        expect(res.success).toBe(true);
        expect((res.advisories ?? []).length).toBeGreaterThan(0);
    });

    it('blocks re-dating an unassigned 3h shift onto a public holiday via shape gate', async () => {
        h.shiftRow = defaultShift({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '12:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 0,
            assigned_employee_id: null,
        });

        const res = await executeAssignShift({
            shiftId: IDS.SHIFT_1,
            employeeId: null,
            targetDate: '2026-12-25',
        });
        expect(res.success).toBe(false);
    });

    it('fails closed when shift-history RPC errors', async () => {
        h.windowError = { message: '42501 permission denied' };
        const res = await executeAssignShift({ shiftId: IDS.SHIFT_1, employeeId: IDS.EMP_A });
        expect(res.success).toBe(false);
    });
});
