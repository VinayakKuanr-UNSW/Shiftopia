/**
 * Characterisation suite — Bidding workflow.
 *
 * Pins today's verdicts across:
 *   - OpenBidsView `useBidsCompliancePanel` (V8 orchestrator + eba_check_assignment RPC + availability)
 *   - BidComplianceModal evaluation path (`assignmentEvaluator` action_type='bid' + `validateCompliance`)
 *   - Public holiday bid, salaried employee bid, and server-reported qualification failures.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { engineRowsFor } from '@/test/ebaEngineRows';
import { findParityScenario, IDS } from './_helpers';

const h = vi.hoisted(() => ({
    existingShifts: [] as unknown[],
    profileRow: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', employment_type: 'casual' } as Record<string, unknown>,
    contractRows: [] as unknown[],
    skillRows: [] as unknown[],
    licenseRows: [] as unknown[],
    leaveRows: [] as unknown[],
    roleRows: [] as unknown[],
    ebaRpcResponse: { data: null, error: null } as { data: unknown; error: unknown },
    availSlots: [{ slot_date: '2026-11-03', start_time: '06:00', end_time: '23:00' }] as Array<{
        slot_date: string;
        start_time: string;
        end_time: string;
    }>,
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        from: (table: string) => ({
            select: () => {
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.gte = () => chain;
                chain.lte = () => chain;
                chain.in = () => {
                    if (table === 'roles') return Promise.resolve({ data: h.roleRows, error: null });
                    return chain;
                };
                chain.single = () => {
                    if (table === 'profiles') return Promise.resolve({ data: h.profileRow, error: null });
                    return Promise.resolve({ data: null, error: null });
                };
                chain.then = (res: (v: unknown) => unknown) => {
                    if (table === 'shifts') return Promise.resolve({ data: h.existingShifts, error: null }).then(res);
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
            if (fn === 'eba_check_assignment') {
                return Promise.resolve(h.ebaRpcResponse);
            }
            return Promise.resolve({ data: [], error: null });
        },
    },
}));

vi.mock('@/modules/availability/api/availability.api', () => ({
    getAvailabilitySlots: async () => h.availSlots,
}));

import { useBidsCompliancePanel } from '@/modules/planning/bidding/ui/views/OpenBidsView/index';
import { clearEmployeeContextCache } from '@/modules/compliance';
import { assignmentEvaluator } from '../../v8';
import { ICC_V8_CONFIG, seedIccRuleSet } from '@/modules/compliance/testing';
import { validateCompliance } from '../../engines/server';

function makeBidShift(over: Record<string, unknown> = {}) {
    return {
        id: IDS.SHIFT_1,
        date: '2026-11-03',
        startTime: '09:00',
        endTime: '13:00',
        unpaidBreak: 0,
        roleId: IDS.ROLE_GENERAL,
        organizationId: IDS.ORG,
        departmentId: IDS.DEPT,
        subDepartmentId: IDS.SUBDEPT,
        bidCount: 1,
        ...over,
    } as unknown as Parameters<typeof useBidsCompliancePanel>[1];
}

function makeBid(employeeId: string) {
    return { id: `bid-${employeeId}`, employeeId } as unknown as Parameters<typeof useBidsCompliancePanel>[0];
}

describe('characterisation: bidding compliance (OpenBidsView + BidComplianceModal)', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        h.existingShifts = [];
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
        h.roleRows = [{ name: 'Event Attendant' }];
        h.ebaRpcResponse = engineRowsFor({ data: { status: 'passed' }, error: null });
        h.availSlots = [{ slot_date: '2026-11-03', start_time: '06:00', end_time: '23:00' }];
    });

    it('passes a clean bid preview with availability covered', async () => {
        const { result } = renderHook(() =>
            useBidsCompliancePanel(makeBid(IDS.EMP_A), makeBidShift(), vi.fn() as never),
        );
        await act(async () => { await result.current.run(); });

        expect(result.current.status).toBe('results');
        expect(result.current.canProceed).toBe(true);
        expect(result.current.result?.buckets.A.map(x => x.rule_id)).toEqual([]);
        expect(result.current.result?.buckets.B.map(x => x.rule_id)).toEqual([]);
        expect(result.current.result?.buckets.D.map(x => x.rule_id)).toEqual([]);
    });

    it('blocks a bid with <10h cross-day rest gap from parity scenarios', async () => {
        const sc = findParityScenario('rest gap: 9h between days blocks');
        const history = sc.shifts.filter(s => !s.candidate);
        const cand = sc.shifts.find(s => s.candidate)!;

        h.existingShifts = history.map((s, idx) => ({
            id: `hist-${idx}`,
            shift_date: s.date,
            start_time: s.start,
            end_time: s.end,
            unpaid_break_minutes: s.unpaid ?? 0,
        }));
        h.availSlots = [{ slot_date: cand.date, start_time: '06:00', end_time: '23:00' }];

        const { result } = renderHook(() =>
            useBidsCompliancePanel(
                makeBid(IDS.EMP_A),
                makeBidShift({ date: cand.date, startTime: cand.start, endTime: cand.end, unpaidBreak: cand.unpaid ?? 0 }),
                vi.fn() as never,
            ),
        );
        await act(async () => { await result.current.run(); });

        expect(result.current.canProceed).toBe(false);
        expect(result.current.result?.buckets.A.map(x => x.rule_id)).toContain('V8_MIN_REST_GAP');
    });

    it('evaluates a bid on a public holiday (Christmas Day) without false blockers when compliant', async () => {
        h.availSlots = [{ slot_date: '2026-12-25', start_time: '06:00', end_time: '23:00' }];
        const { result } = renderHook(() =>
            useBidsCompliancePanel(
                makeBid(IDS.EMP_A),
                makeBidShift({ date: '2026-12-25', startTime: '09:00', endTime: '13:00' }),
                vi.fn() as never,
            ),
        );
        await act(async () => { await result.current.run(); });

        expect(result.current.status).toBe('results');
        expect(result.current.canProceed).toBe(true);
        expect(result.current.result?.buckets.A).toEqual([]);
    });

    it('surfaces server-reported qualification violation into Bucket D', async () => {
        h.ebaRpcResponse = {
            data: [
                {
                    is_compliant: false,
                    rule_id: 'V8_QUALIFICATIONS',
                    rule_name: 'Qualifications',
                    tier: 'BLOCKING',
                    summary: 'Missing RSA',
                    details: 'Missing RSA',
                    payload: { skill_id: IDS.SKILL_RSA, skill_name: 'RSA' },
                },
            ],
            error: null,
        };

        const { result } = renderHook(() =>
            useBidsCompliancePanel(makeBid(IDS.EMP_A), makeBidShift(), vi.fn() as never),
        );
        await act(async () => { await result.current.run(); });

        expect(result.current.canProceed).toBe(false);
        expect(result.current.result?.buckets.D.map(x => x.rule_id)).toContain('V8_QUALIFICATIONS');
    });

    it('emits WARNING V8_AVAILABILITY_CONFLICT when bid falls outside declared availability', async () => {
        h.availSlots = [];
        const { result } = renderHook(() =>
            useBidsCompliancePanel(makeBid(IDS.EMP_A), makeBidShift(), vi.fn() as never),
        );
        await act(async () => { await result.current.run(); });

        expect(result.current.result?.buckets.B.map(x => x.rule_id)).toContain('V8_AVAILABILITY_CONFLICT');
        expect(result.current.canProceed).toBe(false); // requires warning acknowledgement
    });

    it('BidComplianceModal path (assignmentEvaluator action_type=bid + validateCompliance RPC)', async () => {
        const solver = assignmentEvaluator.evaluate({
            employee_id: IDS.EMP_A,
            name: 'Bidder',
            current_shifts: [
                { id: IDS.SHIFT_2, date: '2026-11-02', shift_date: '2026-11-02', start_time: '14:00', end_time: '23:00', unpaid_break_minutes: 30 },
            ],
            candidate_shift: {
                id: IDS.SHIFT_1,
                date: '2026-11-03',
                shift_date: '2026-11-03',
                start_time: '08:00',
                end_time: '12:00',
                unpaid_break_minutes: 0,
            },
            action_type: 'bid',
            config: { v8Config: ICC_V8_CONFIG },
        });
        expect(solver.feasible).toBe(false);
        expect(solver.violations.map(v => v.constraint_id)).toContain('V8_MIN_REST_GAP');

        h.ebaRpcResponse = engineRowsFor({
            data: { status: 'violated', violations: ['Missing RSA'], warnings: [] },
            error: null,
        });
        const rpcRes = await validateCompliance({
            employeeId: IDS.EMP_A,
            shiftDate: '2026-11-03',
            startTime: '08:00:00',
            endTime: '12:00:00',
            netLengthMinutes: 240,
            shiftId: IDS.SHIFT_1,
        });
        expect(rpcRes.status).toBe('violated');
    });
});
