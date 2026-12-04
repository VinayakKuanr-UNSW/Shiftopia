/**
 * Characterisation suite — UI compliance panel DOM dumps.
 *
 * Captures deterministic DOM dumps of the rendered compliance panel for fixed
 * fixtures across the four UI callers named in the Phase 1 plan:
 *   1. DndAssignModal (assign preview — PASS & BLOCKING)
 *   2. OpenBidsView (`useBidsCompliancePanel` + `CompliancePanel` — PASS, WARNING, BLOCKING)
 *   3. ManagerComplianceApprovalModal (trade preview — PASS & BLOCKING)
 *   4. ComplianceTabContent (shift/bid tab — PASS & BLOCKING)
 *
 * Every later refactor commit in Phase 1 (except the explicit Step 6 UNCHECKED
 * UI fix) must keep these snapshots identical.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { engineRowsFor } from '@/test/ebaEngineRows';
import { dumpComplianceDom, IDS } from './_helpers';

interface EmpData {
    profile: Record<string, unknown>;
    contracts: unknown[];
    skills: unknown[];
    licenses: unknown[];
    leave: unknown[];
    roles: unknown[];
    history: unknown[];
}

const h = vi.hoisted(() => ({
    shiftById: {} as Record<string, Record<string, unknown>>,
    employees: {} as Record<string, EmpData>,
    ebaRpcResponse: { data: null, error: null } as { data: unknown; error: unknown },
    availSlots: [] as Array<{ slot_date: string; start_time: string; end_time: string }>,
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

                if (table === 'shifts') {
                    if (mode === 'single') {
                        const id = eqVal('id') ?? '';
                        return { data: h.shiftById[id] ?? null, error: null };
                    }
                    const ids = inVal('id');
                    if (ids) {
                        return {
                            data: ids.map(id => h.shiftById[id]).filter(Boolean),
                            error: null,
                        };
                    }
                    const empId = eqVal('assigned_employee_id');
                    if (empId) {
                        return { data: h.employees[empId]?.history ?? [], error: null };
                    }
                    return { data: [], error: null };
                }
                if (table === 'profiles') {
                    const id = eqVal('id') ?? '';
                    return { data: h.employees[id]?.profile ?? { id, employment_type: 'casual' }, error: null };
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
                    const allRoles = Object.values(h.employees).flatMap(e => e.roles);
                    return { data: allRoles, error: null };
                }
                return { data: mode === 'single' ? null : [], error: null };
            };
            const chain: Record<string, unknown> = {};
            chain.select = () => chain;
            chain.insert = () => Promise.resolve({ data: null, error: null });
            for (const op of ['eq', 'neq', 'in', 'gte', 'lte', 'is', 'order']) {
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
    getAvailabilitySlots: async () => h.availSlots,
}));

vi.mock('@/modules/availability/api/availability-view.api', () => ({
    getAssignedShiftsForAvailability: async () => [],
}));

vi.mock('@/modules/availability/api/contract-basis.api', () => ({
    fetchScopedContractBasis: async () => ({ availabilityMode: 'OPT_OUT' }),
}));

vi.mock('@/modules/availability/state/useAvailabilityMode', () => ({
    useAvailabilityMode: () => ({ mode: 'OPT_OUT', isLoading: false }),
}));

vi.mock('@/modules/core/hooks/use-mobile', () => ({
    useIsMobile: () => false,
}));

import { DndAssignModal } from '@/modules/rosters/ui/dialogs/DndAssignModal';
import { useBidsCompliancePanel } from '@/modules/planning/bidding/ui/views/OpenBidsView/index';
import { ManagerComplianceApprovalModal } from '@/modules/planning/swapping/ui/components/ManagerComplianceApprovalModal';
import { ComplianceTabContent } from '@/modules/rosters/ui/components/ComplianceTabContent';
import { CompliancePanel } from '@/modules/compliance/ui/CompliancePanel';
import { clearEmployeeContextCache } from '@/modules/compliance';
import { seedIccRuleSet } from '@/modules/compliance/testing';
import type { ComplianceCheckInput, ComplianceResult } from '@/modules/compliance';

function wrapQuery(node: React.ReactNode) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    return <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
}

function makeEmp(id: string, over: Partial<EmpData> = {}): EmpData {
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

function BidsPanelHarness({
    bid,
    shift,
}: {
    bid: Parameters<typeof useBidsCompliancePanel>[0];
    shift: Parameters<typeof useBidsCompliancePanel>[1];
}) {
    const hook = useBidsCompliancePanel(bid, shift, vi.fn() as never);
    return (
        <div data-testid="bids-panel-root">
            <CompliancePanel hook={hook} />
        </div>
    );
}

describe('characterisation: UI compliance panel DOM dumps', () => {
    beforeEach(() => {
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        h.availSlots = [{ slot_date: '2026-11-03', start_time: '06:00', end_time: '23:00' }];
        h.ebaRpcResponse = engineRowsFor({ data: { status: 'passed' }, error: null });
        h.shiftById = {
            [IDS.SHIFT_1]: {
                id: IDS.SHIFT_1,
                shift_date: '2026-11-03',
                start_time: '09:00:00',
                end_time: '13:00:00',
                organization_id: IDS.ORG,
                organizations: { jurisdiction: 'AU-NSW' },
                department_id: IDS.DEPT,
                sub_department_id: IDS.SUBDEPT,
                role_id: IDS.ROLE_GENERAL,
                unpaid_break_minutes: 0,
                required_skills: [],
                required_licenses: [],
            },
            [IDS.SHIFT_2]: {
                id: IDS.SHIFT_2,
                shift_date: '2026-11-05',
                start_time: '09:00:00',
                end_time: '13:00:00',
                organization_id: IDS.ORG,
                organizations: { jurisdiction: 'AU-NSW' },
                department_id: IDS.DEPT,
                sub_department_id: IDS.SUBDEPT,
                role_id: IDS.ROLE_GENERAL,
                unpaid_break_minutes: 0,
                required_skills: [],
                required_licenses: [],
            },
        };
        h.employees = {
            [IDS.EMP_A]: makeEmp(IDS.EMP_A),
            [IDS.EMP_B]: makeEmp(IDS.EMP_B),
        };
    });

    it('DndAssignModal: renders identical compliance panel DOM for PASS and BLOCKING fixtures', async () => {
        // 1. PASS
        const passView = render(
            wrapQuery(
                <DndAssignModal
                    open
                    onClose={() => {}}
                    onConfirm={() => {}}
                    shiftId={IDS.SHIFT_1}
                    employeeId={IDS.EMP_A}
                    employeeName="Alice Casual"
                    shiftRole="Event Attendant"
                    shiftDate="2026-11-03"
                    shiftStartTime="09:00"
                    shiftEndTime="13:00"
                    subDepartmentId={IDS.SUBDEPT}
                />,
            ),
        );

        await waitFor(() => {
            expect(document.body.textContent).toContain('Compliance Passed');
        });
        const passDialog = document.querySelector('[role="dialog"]') as HTMLElement;
        expect(dumpComplianceDom(passDialog)).toMatchSnapshot('DndAssignModal-PASS');
        passView.unmount();

        // 2. BLOCKING (9h cross-day rest gap)
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        h.employees[IDS.EMP_A] = makeEmp(IDS.EMP_A, {
            history: [
                {
                    id: IDS.SHIFT_3,
                    shift_date: '2026-11-02',
                    start_time: '14:00',
                    end_time: '23:00',
                    unpaid_break_minutes: 30,
                    paid_break_minutes: 0,
                },
            ],
        });
        h.shiftById[IDS.SHIFT_1] = {
            ...h.shiftById[IDS.SHIFT_1],
            start_time: '08:00',
            end_time: '12:00',
        };

        const blockView = render(
            wrapQuery(
                <DndAssignModal
                    open
                    onClose={() => {}}
                    onConfirm={() => {}}
                    shiftId={IDS.SHIFT_1}
                    employeeId={IDS.EMP_A}
                    employeeName="Alice Casual"
                    shiftRole="Event Attendant"
                    shiftDate="2026-11-03"
                    shiftStartTime="08:00"
                    shiftEndTime="12:00"
                    subDepartmentId={IDS.SUBDEPT}
                />,
            ),
        );

        await waitFor(() => {
            expect(document.body.textContent).toContain('Compliance Failed');
        });
        const blockDialog = document.querySelector('[role="dialog"]') as HTMLElement;
        expect(dumpComplianceDom(blockDialog)).toMatchSnapshot('DndAssignModal-BLOCKING');
        blockView.unmount();
    });

    it('OpenBidsView: renders identical compliance panel DOM for PASS, WARNING, and BLOCKING fixtures', async () => {
        const bid = { id: 'bid-1', employeeId: IDS.EMP_A } as unknown as Parameters<typeof useBidsCompliancePanel>[0];
        const baseShift = {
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
        } as unknown as Parameters<typeof useBidsCompliancePanel>[1];

        // 1. PASS
        const passView = render(<BidsPanelHarness bid={bid} shift={baseShift} />);
        fireEvent.click(passView.getByRole('button', { name: /run compliance/i }));
        await waitFor(() => {
            expect(passView.getByTestId('bids-panel-root').textContent).toContain('Compliance Passed');
        });
        expect(dumpComplianceDom(passView.getByTestId('bids-panel-root'))).toMatchSnapshot('OpenBidsView-PASS');
        passView.unmount();

        // 2. WARNING (availability conflict)
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        h.availSlots = [];
        const warnView = render(<BidsPanelHarness bid={bid} shift={baseShift} />);
        fireEvent.click(warnView.getByRole('button', { name: /run compliance/i }));
        await waitFor(() => {
            expect(warnView.getByTestId('bids-panel-root').textContent).toContain('Warnings Detected');
        });
        expect(dumpComplianceDom(warnView.getByTestId('bids-panel-root'))).toMatchSnapshot('OpenBidsView-WARNING');
        warnView.unmount();

        // 3. BLOCKING (server qualification violation)
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        h.availSlots = [{ slot_date: '2026-11-03', start_time: '06:00', end_time: '23:00' }];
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
        const blockView = render(<BidsPanelHarness bid={bid} shift={baseShift} />);
        fireEvent.click(blockView.getByRole('button', { name: /run compliance/i }));
        await waitFor(() => {
            expect(blockView.getByTestId('bids-panel-root').textContent).toContain('Compliance Failed');
        });
        expect(dumpComplianceDom(blockView.getByTestId('bids-panel-root'))).toMatchSnapshot('OpenBidsView-BLOCKING');
        blockView.unmount();
    });

    it('ManagerComplianceApprovalModal: renders identical compliance panel DOM for PASS and BLOCKING swap fixtures', async () => {
        // 1. PASS
        const passView = render(
            <ManagerComplianceApprovalModal
                isOpen
                onClose={() => {}}
                onApprove={async () => {}}
                onReject={() => {}}
                swapId={IDS.SWAP_1}
                requesterEmployeeId={IDS.EMP_A}
                requesterName="Alice"
                requesterV8ShiftId={IDS.SHIFT_1}
                offererEmployeeId={IDS.EMP_B}
                offererName="Bob"
                offererV8ShiftId={IDS.SHIFT_2}
            />,
        );
        const runBtn1 = await waitFor(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(b => /run compliance/i.test(b.textContent ?? ''));
            expect(btn).toBeTruthy();
            return btn!;
        });
        fireEvent.click(runBtn1);
        await waitFor(() => {
            expect(document.body.textContent).toContain('Compliance Passed');
        });
        const passDialog = document.querySelector('[role="dialog"]') as HTMLElement;
        expect(dumpComplianceDom(passDialog)).toMatchSnapshot('ManagerComplianceApprovalModal-PASS');
        passView.unmount();

        // 2. BLOCKING (Party A gets a 9h rest gap after receiving shift 2 on 2026-11-03 08:00)
        clearEmployeeContextCache();
        seedIccRuleSet([IDS.ORG]);
        h.shiftById[IDS.SHIFT_2] = {
            ...h.shiftById[IDS.SHIFT_2],
            shift_date: '2026-11-03',
            start_time: '08:00:00',
            end_time: '12:00:00',
        };
        h.employees[IDS.EMP_A] = makeEmp(IDS.EMP_A, {
            history: [
                {
                    id: IDS.SHIFT_3,
                    shift_date: '2026-11-02',
                    start_time: '14:00:00',
                    end_time: '23:00:00',
                    unpaid_break_minutes: 30,
                },
            ],
        });

        const blockView = render(
            <ManagerComplianceApprovalModal
                isOpen
                onClose={() => {}}
                onApprove={async () => {}}
                onReject={() => {}}
                swapId={IDS.SWAP_1}
                requesterEmployeeId={IDS.EMP_A}
                requesterName="Alice"
                requesterV8ShiftId={IDS.SHIFT_1}
                offererEmployeeId={IDS.EMP_B}
                offererName="Bob"
                offererV8ShiftId={IDS.SHIFT_2}
            />,
        );
        const runBtn2 = await waitFor(() => {
            const btn = Array.from(document.querySelectorAll('button')).find(b => /run compliance/i.test(b.textContent ?? ''));
            expect(btn).toBeTruthy();
            return btn!;
        });
        fireEvent.click(runBtn2);
        await waitFor(() => {
            expect(document.body.textContent).toContain('Compliance Failed');
        });
        const blockDialog = document.querySelector('[role="dialog"]') as HTMLElement;
        expect(dumpComplianceDom(blockDialog)).toMatchSnapshot('ManagerComplianceApprovalModal-BLOCKING');
        blockView.unmount();
    });

    it('ComplianceTabContent: renders identical DOM for fixed PASS and BLOCKING rule results', async () => {
        const buildInput = (): ComplianceCheckInput => ({
            employee_id: IDS.EMP_A,
            action_type: 'assign',
            candidate_shift: {
                shift_date: '2026-11-03',
                start_time: '09:00',
                end_time: '13:00',
                unpaid_break_minutes: 0,
            },
            existing_shifts: [],
        });

        const passResults: Record<string, ComplianceResult | null> = {
            ROLE_CONTRACT_MATCH: {
                rule_id: 'ROLE_CONTRACT_MATCH',
                rule_name: 'Position Contract Match',
                status: 'pass',
                summary: 'Employee has a matching role contract',
                details: 'Role verified.',
                blocking: true,
                calculation: { existing_hours: 0, candidate_hours: 4, total_hours: 4, limit: 0 },
            },
            NO_OVERLAP: {
                rule_id: 'NO_OVERLAP',
                rule_name: 'No Overlapping Shifts',
                status: 'pass',
                summary: 'No overlapping shifts found',
                details: 'No overlapping shifts found.',
                blocking: true,
                calculation: { existing_hours: 0, candidate_hours: 4, total_hours: 4, limit: 0 },
            },
        };

        const passView = render(
            <div data-testid="tab-root">
                <ComplianceTabContent
                    hardValidation={{ passed: true, errors: [] }}
                    buildComplianceInput={buildInput}
                    ruleResults={passResults}
                    onRuleResult={() => {}}
                    shiftId={IDS.SHIFT_1}
                />
            </div>,
        );
        expect(dumpComplianceDom(passView.getByTestId('tab-root'))).toMatchSnapshot('ComplianceTabContent-PASS');
        passView.unmount();

        const blockResults: Record<string, ComplianceResult | null> = {
            ...passResults,
            NO_OVERLAP: {
                rule_id: 'NO_OVERLAP',
                rule_name: 'No Overlapping Shifts',
                status: 'fail',
                summary: 'Employee already has a shift at this time',
                details: 'Overlap with 08:00-11:00',
                blocking: true,
                calculation: {
                    existing_hours: 3,
                    candidate_hours: 4,
                    total_hours: 7,
                    limit: 0,
                    existing_start_time: '08:00',
                    existing_end_time: '11:00',
                    candidate_start_time: '09:00',
                    candidate_end_time: '13:00',
                },
            },
        };

        const blockView = render(
            <div data-testid="tab-root">
                <ComplianceTabContent
                    hardValidation={{ passed: true, errors: [] }}
                    buildComplianceInput={buildInput}
                    ruleResults={blockResults}
                    onRuleResult={() => {}}
                    shiftId={IDS.SHIFT_1}
                />
            </div>,
        );
        expect(dumpComplianceDom(blockView.getByTestId('tab-root'))).toMatchSnapshot('ComplianceTabContent-BLOCKING');
        await act(async () => {});
        blockView.unmount();
    });
});
