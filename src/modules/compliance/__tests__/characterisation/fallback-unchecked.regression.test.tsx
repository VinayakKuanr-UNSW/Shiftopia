/**
 * Regression test — Phase 1 Step 6: "never answered" is never a pass.
 *
 * When `eba_check_assignment` fails or is unreachable, `validateCompliance`
 * falls back to a minimal local check (past date / zero length only) with
 * `checksSkipped: ['remote_evaluate_compliance']`.
 *
 * This test verifies:
 *   1. `checkCompliance` returns `status: 'UNCHECKED'` (NEVER `'PASS'`) on every
 *      server stage when the RPC fails.
 *   2. Every UI caller (`ComplianceTabContent`, `useComplianceRunner`,
 *      `BidComplianceModal`, `OpenBidsView` / `useBidsCompliancePanel`,
 *      `EmployeeBids` / `BidOpportunityCard`, `UnifiedSwapModal`) surfaces a
 *      "not checked" notice rather than claiming the shift passed / is eligible.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { addDays, format } from 'date-fns';
import { IDS } from './_helpers';

const FUTURE_DATE = format(addDays(new Date(), 10), 'yyyy-MM-dd');

const h = vi.hoisted(() => ({
    rpcError: { message: 'RPC timeout — compliance engine unreachable' } as { message: string } | null,
    myShifts: [] as unknown[],
    swapData: null as Record<string, unknown> | null,
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        from: () => {
            const chain: Record<string, unknown> = {};
            for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'in', 'is', 'order']) {
                chain[m] = () => chain;
            }
            chain.single = () => Promise.resolve({ data: { id: IDS.EMP_A, employment_type: 'casual' }, error: null });
            chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
            chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res);
            return chain;
        },
        rpc: (fn: string) => {
            if (fn === 'eba_check_assignment') {
                return Promise.resolve({ data: null, error: h.rpcError });
            }
            return Promise.resolve({ data: [], error: null });
        },
    },
}));

vi.mock('@/platform/auth/useAuth', () => ({
    useAuth: () => ({ user: { id: IDS.EMP_A } }),
}));

vi.mock('@/modules/availability/api/availability.api', () => ({
    getAvailabilitySlots: async () => [{ slot_date: FUTURE_DATE, start_time: '06:00', end_time: '23:00' }],
}));

vi.mock('@/modules/planning/swapping/api/swaps.api', () => ({
    swapsApi: {
        getSwapById: async () => h.swapData,
        getSwapOffers: async () => [],
        getMyActiveOfferDetails: async () => [],
    },
}));

vi.mock('@/modules/rosters', () => ({
    shiftsApi: {
        getEmployeeShifts: async () => h.myShifts,
    },
}));

vi.mock('@/modules/shift-groups/state/shiftGroupStore', () => ({
    useShiftGroupIndex: () => new Map(),
    findShiftGroup: () => undefined,
    useShiftGroupOf: () => undefined,
}));

vi.mock('@/modules/core/hooks/use-mobile', () => ({
    useIsMobile: () => false,
}));

import { checkCompliance, clearEmployeeContextCache, type ComplianceCheckInput, type ComplianceResult } from '@/modules/compliance';
import { useComplianceRunner } from '@/modules/rosters/ui/dialogs/EnhancedAddShiftModal/hooks/useComplianceRunner';
import { ComplianceTabContent } from '@/modules/rosters/ui/components/ComplianceTabContent';
import { BidComplianceModal } from '@/modules/planning/bidding/ui/components/BidComplianceModal';
import { useBidsCompliancePanel } from '@/modules/planning/bidding/ui/views/OpenBidsView/index';
import { BidOpportunityCard } from '@/modules/planning/bidding/ui/components/BidOpportunityCard';
import { UnifiedSwapModal } from '@/modules/planning/swapping/ui/components/UnifiedSwapModal';

function wrapQuery(ui: React.ReactElement) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

describe('Step 6 regression: server-unreachable fallback is UNCHECKED, never PASS', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        h.rpcError = { message: 'RPC timeout — compliance engine unreachable' };
        h.myShifts = [
            {
                id: IDS.SHIFT_2,
                shift_date: FUTURE_DATE,
                start_time: '09:00:00',
                end_time: '13:00:00',
                unpaid_break_minutes: 0,
                target_employment_type: 'Casual',
                roles: { name: 'Event Attendant' },
                departments: { name: 'Ops' },
                sub_departments: { name: 'Floor' },
                organization_name: 'ICC Sydney',
            },
        ];
        h.swapData = {
            id: IDS.SWAP_1,
            requestorEmployee: { fullName: 'Bob Teammate' },
            originalShift: {
                id: IDS.SHIFT_1,
                shift_date: FUTURE_DATE,
                start_time: '14:00:00',
                end_time: '18:00:00',
                unpaid_break_minutes: 0,
                start_at: new Date(Date.now() + 86_400_000 * 10).toISOString(),
            },
        };
    });

    it('checkCompliance returns status UNCHECKED (never PASS) across server stages when RPC fails', async () => {
        const stages = [
            { stage: 'publish' as const },
            { stage: 'create_assigned' as const },
            { stage: 'bid_preview' as const, engineOverride: 'server' as const },
            { stage: 'trade_preview' as const, engineOverride: 'server' as const },
            { stage: 'assign_preview' as const, engineOverride: 'server' as const },
        ];

        for (const opts of stages) {
            const verdict = await checkCompliance({
                ...opts,
                changes: [{
                    employeeId: IDS.EMP_A,
                    gains: [{
                        id: IDS.SHIFT_1,
                        shiftDate: FUTURE_DATE,
                        startTime: '09:00:00',
                        endTime: '13:00:00',
                        netLengthMinutes: 240,
                        unpaidBreakMinutes: 0,
                    }],
                    loses: [],
                }],
            });

            expect(verdict.status, `stage=${opts.stage}`).toBe('UNCHECKED');
            expect(verdict.perEmployee[IDS.EMP_A], `stage=${opts.stage}`).toBe('UNCHECKED');
            expect(verdict.raw?.server?.engineReached, `stage=${opts.stage}`).toBe(false);
        }
    });

    it('useComplianceRunner marks server rules as "not checked" (not pass) when RPC fails', async () => {
        let captured: Record<string, ComplianceResult | null> = {};
        const buildInput = (): ComplianceCheckInput => ({
            employee_id: IDS.EMP_A,
            action_type: 'assign',
            candidate_shift: {
                shift_date: FUTURE_DATE,
                start_time: '09:00',
                end_time: '13:00',
                unpaid_break_minutes: 0,
            },
            existing_shifts: [],
        });

        const { result } = renderHook(() =>
            useComplianceRunner({
                buildComplianceInput: buildInput,
                setComplianceResults: (r) => { captured = r; },
                setHasRun: vi.fn(),
                shiftId: IDS.SHIFT_1,
            }),
        );

        await act(async () => {
            await result.current.runChecks();
        });

        expect(captured.ROLE_CONTRACT_MATCH?.status).toBe('warning');
        expect(captured.ROLE_CONTRACT_MATCH?.summary).toMatch(/not checked/i);
        expect(captured.QUALIFICATION_MATCH?.status).toBe('warning');
        expect(captured.QUALIFICATION_MATCH?.summary).toMatch(/not checked/i);
    });

    it('ComplianceTabContent renders "Not Checked" (not "Compliance Passed") when server RPC fails', async () => {
        const Harness = () => {
            const [results, setResults] = React.useState<Record<string, ComplianceResult | null>>({});
            return (
                <ComplianceTabContent
                    hardValidation={{ passed: true, errors: [] }}
                    ruleResults={results}
                    onRuleResult={(id, res) => setResults(prev => ({ ...prev, [id]: res }))}
                    buildComplianceInput={() => ({
                        employee_id: IDS.EMP_A,
                        action_type: 'assign',
                        candidate_shift: {
                            shift_date: FUTURE_DATE,
                            start_time: '09:00',
                            end_time: '13:00',
                            unpaid_break_minutes: 0,
                        },
                        existing_shifts: [],
                    })}
                    shiftId={IDS.SHIFT_1}
                />
            );
        };

        render(<Harness />);
        fireEvent.click(screen.getByRole('button', { name: /run checks/i }));

        await waitFor(() => {
            expect(document.body.textContent).toMatch(/not checked/i);
        });
        expect(document.body.textContent).not.toContain('Compliance Passed');
    });

    it('BidComplianceModal renders "not checked" (never "Rule passed successfully") when server RPC fails', async () => {
        render(
            wrapQuery(
                <BidComplianceModal
                    isOpen
                    onClose={() => {}}
                    onConfirmBid={() => {}}
                    shift={{
                        id: IDS.SHIFT_1,
                        role: 'Event Attendant',
                        organization: 'ICC Sydney',
                        department: 'Ops',
                        subGroup: 'Floor',
                        date: FUTURE_DATE,
                        weekday: 'Tue',
                        startTime: '09:00',
                        endTime: '13:00',
                        paidBreak: 0,
                        unpaidBreak: 0,
                        netLength: 240,
                        remunerationLevel: 'Level-3',
                        assignedTo: null,
                        isEligible: true,
                    }}
                />,
            ),
        );

        const runBtn = await waitFor(() => screen.getByRole('button', { name: /run checks/i }));
        fireEvent.click(runBtn);

        await waitFor(() => {
            expect(document.body.textContent).toMatch(/not checked/i);
        });
        expect(document.body.textContent).not.toContain('Rule passed successfully');
        expect(document.body.textContent).not.toContain('Validation confirmed by server');
    });

    it('OpenBidsView useBidsCompliancePanel emits a "not checked" warning when server RPC fails', async () => {
        const bid = { id: 'bid-1', employeeId: IDS.EMP_A } as unknown as Parameters<typeof useBidsCompliancePanel>[0];
        const shift = {
            id: IDS.SHIFT_1,
            date: FUTURE_DATE,
            startTime: '09:00',
            endTime: '13:00',
            unpaidBreak: 0,
            roleId: IDS.ROLE_GENERAL,
            organizationId: IDS.ORG,
            departmentId: IDS.DEPT,
            subDepartmentId: IDS.SUBDEPT,
            bidCount: 1,
        } as unknown as Parameters<typeof useBidsCompliancePanel>[1];

        const { result } = renderHook(() => useBidsCompliancePanel(bid, shift, vi.fn() as never));
        await act(async () => {
            await result.current.run();
        });

        expect(result.current.status).toBe('results');
        expect(result.current.result?.buckets.B.some(h => /not checked/i.test(h.summary))).toBe(true);
        expect(result.current.canProceed).toBe(false);
    });

    it('UnifiedSwapModal displays "not checked" instead of "Eligible — no conflicts detected" when RPC fails', async () => {
        render(
            wrapQuery(
                <UnifiedSwapModal
                    isOpen
                    onClose={() => {}}
                    onConfirmOffer={() => {}}
                    isSubmitting={false}
                    swapId={IDS.SWAP_1}
                />,
            ),
        );

        const radio = await waitFor(() => screen.getByRole('radio'));
        fireEvent.click(radio);

        await waitFor(() => {
            expect(document.body.textContent).toMatch(/not checked/i);
        });
        expect(document.body.textContent).not.toContain('Eligible — no conflicts detected');
    });

    it('BidOpportunityCard renders a "Not checked" indicator when eligibilityUnchecked is true', () => {
        render(
            <BidOpportunityCard
                opp={{
                    id: IDS.SHIFT_1,
                    role: 'Event Attendant',
                    organization: 'ICC Sydney',
                    department: 'Ops',
                    subDepartment: 'Floor',
                    group: 'Events',
                    subGroupName: 'General',
                    subGroup: 'General',
                    date: FUTURE_DATE,
                    weekday: 'Tue',
                    startTime: '09:00',
                    endTime: '13:00',
                    startAt: new Date(Date.now() + 86_400_000 * 10).toISOString(),
                    paidBreak: 0,
                    unpaidBreak: 0,
                    netLength: 240,
                    remunerationLevel: 'Level-3',
                    assignedTo: null,
                    isEligible: true,
                    eligibilityUnchecked: true,
                    participationStatus: 'not_participated',
                    currentBid: null,
                } as any}
                rawShift={{}}
                isSelected={false}
                onToggleSelect={() => {}}
                onQuickBid={() => {}}
                onWithdraw={() => {}}
                isPlacingBid={false}
                placingBidId={null}
                isWithdrawing={false}
            />,
        );

        expect(document.body.textContent).toMatch(/not checked/i);
    });
});
