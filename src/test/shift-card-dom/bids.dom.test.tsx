/**
 * DOM dumps: the bidding cards.
 *  - /management/bids: OpenBidsView's ManagerBidShiftDetail, fed by the REAL
 *    `useManagerBidShifts` mapper (only the fetch is mocked);
 *  - /my-bids: BidOpportunityCard and BidOpportunityDrawer, fed by a COPY of
 *    EmployeeBids.page.tsx's `availableShifts` memo (the page cannot be rendered
 *    on its own). The card itself reads the raw row through the shared
 *    `fromShift`; the memo only supplies the group and sub-group.
 * See harness.tsx.
 */
import { describe, expect, it, vi } from 'vitest';
import { render, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { parseZonedDateTime, formatShiftTime, formatShiftDate, getShiftDateKey } from '@/modules/core/lib/date.utils';
import { shiftZone } from '@/modules/core/lib/venue';
import { determineShiftState } from '@/modules/rosters/domain/shift-state.utils';
import { useShiftGroupStore } from '@/modules/shift-groups/state/shiftGroupStore';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import { resolveBidShiftGroup } from '@/modules/planning/bidding/ui/utils/bid-dept-styles';
import type { ShiftData, ShiftOpportunity } from '@/modules/planning/bidding/ui/types';
import { BidOpportunityCard } from '@/modules/planning/bidding/ui/components/BidOpportunityCard';
import { BidOpportunityDrawer } from '@/modules/planning/bidding/ui/components/BidOpportunityDrawer';
import { ManagerBidShiftDetail as ManagerBidCard } from '@/modules/planning/bidding/ui/views/OpenBidsView/ManagerBidShiftDetail';
import { useManagerBidShifts } from '@/modules/planning/bidding/ui/views/OpenBidsView/useOpenShifts';
import { calculateTimeRemaining } from '@/modules/planning/bidding/ui/views/OpenBidsView/utils';
import { CASES, ORG_ID } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

const rows = vi.hoisted(() => ({ value: [] as unknown[] }));

vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub);
vi.mock('@/platform/auth/useAuth', () => ({
    useAuth: () => ({ user: { id: 'viewer-1' }, activeContract: { organizationId: 'org-1' }, hasPermission: () => true }),
}));
vi.mock('@/modules/rosters/api/shifts.queries', async (orig) => {
    const real = await orig<typeof import('@/modules/rosters/api/shifts.queries')>();
    return { ...real, shiftsQueries: { ...real.shiftsQueries, getManagerBidShifts: async () => rows.value } };
});

setupDumpEnv();

/** Rows as the bids queries return them: the shift plus its bids. */
const asBidRow = (s: Shift) => ({ ...s, shift_bids: [], bidding_status: 'on_bidding' });

/** COPY of EmployeeBids.page.tsx `availableShifts` (eligibility: unchecked → eligible). */
function toShiftData(s: any): ShiftData {
    const shiftGroupIndex = useShiftGroupStore.getState().index;
    const shiftStartAt = s.start_at ? new Date(s.start_at) : parseZonedDateTime(s.shift_date, s.start_time, s.tz_identifier || shiftZone(s));
    const shiftEndAt = s.end_at ? new Date(s.end_at) : parseZonedDateTime(s.shift_date, s.end_time, s.tz_identifier || shiftZone(s));
    if (!s.end_at && shiftEndAt < shiftStartAt) shiftEndAt.setDate(shiftEndAt.getDate() + 1);
    const durationMin = (shiftEndAt.getTime() - shiftStartAt.getTime()) / (1000 * 60);
    const paidBreak = s.paid_break_minutes || 0;
    const unpaidBreak = s.unpaid_break_minutes || 0;
    const { groupId, groupName: group, subGroupName, badgeClass: subGroupColor } = resolveBidShiftGroup(s, shiftGroupIndex);
    return {
        id: s.id,
        role: s.roles?.name || 'Unknown',
        organization: s.organizations?.name || '',
        organizationId: s.organization_id ?? null,
        department: s.departments?.name || 'Unknown',
        subDepartment: s.sub_departments?.name || 'General',
        subDepartmentId: s.sub_department_id ?? null,
        groupId, group, subGroupName, subGroup: subGroupName,
        date: getShiftDateKey(s) ?? s.shift_date,
        weekday: formatShiftDate(s, 'EEE', format(parseISO(s.shift_date), 'EEE')),
        startTime: formatShiftTime(s, 'start', 'HH:mm', s.start_time?.slice(0, 5)),
        endTime: formatShiftTime(s, 'end', 'HH:mm', s.end_time?.slice(0, 5)),
        startAt: shiftStartAt.toISOString(),
        endAt: s.end_at,
        tzIdentifier: s.tz_identifier,
        paidBreak, unpaidBreak,
        netLength: durationMin - unpaidBreak,
        remunerationLevel: s.roles?.remuneration_level ? `Level-${s.roles.remuneration_level}` : s.remuneration_levels?.level_name || 'Level-4',
        assignedTo: s.assigned_employee_id,
        isEligible: true,
        eligibilityUnchecked: true,
        ineligibilityReason: undefined,
        groupType: groupId ?? group,
        biddingWindowOpens: s.bidding_open_at || null,
        biddingWindowCloses: s.bidding_close_at || null,
        stateId: determineShiftState(s),
        lifecycleStatus: s.lifecycle_status,
        subGroupColor,
        last_dropped_by: s.last_dropped_by,
        last_rejected_by: s.last_rejected_by ?? null,
    } as ShiftData;
}

const each = CASES.map((c) => [c.key, c] as const);
const noop = () => {};

describe('BidOpportunityCard (/my-bids)', () => {
    it.each(each)('%s', async (_key, c) => {
        const raw = asBidRow(c.shift);
        const opp: ShiftOpportunity = { ...toShiftData(raw), participationStatus: 'not_participated', currentBid: null };
        const { unmount } = render(
            <TooltipProvider>
                <BidOpportunityCard opp={opp} rawShift={raw} isSelected={false} onToggleSelect={noop} onQuickBid={noop}
                    onWithdraw={noop} isPlacingBid={false} placingBidId={null} isWithdrawing={false} />
            </TooltipProvider>,
        );
        await expectDumps('bid-opportunity-card', c.key);
        unmount();
    });
});

describe('BidOpportunityDrawer (/my-bids)', () => {
    it.each(each)('%s', async (_key, c) => {
        const raw = asBidRow(c.shift);
        const opp: ShiftOpportunity = { ...toShiftData(raw), participationStatus: 'not_participated', currentBid: null };
        const { unmount } = render(
            <TooltipProvider>
                <BidOpportunityDrawer opp={opp} rawShift={raw} onClose={noop} onQuickBid={noop} onWithdraw={noop}
                    isPlacingBid={false} placingBidId={null} isWithdrawing={false} />
            </TooltipProvider>,
        );
        await expectDumps('bid-opportunity-drawer', c.key);
        unmount();
    });
});

describe('OpenBidsView ManagerBidShiftDetail (/management/bids)', () => {
    it.each(each)('%s', async (_key, c) => {
        rows.value = [asBidRow(c.shift)];
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
        const { result, unmount: unmountHook } = renderHook(() => useManagerBidShifts({ organizationId: ORG_ID } as never), { wrapper });
        await waitFor(() => expect(result.current.shifts).toHaveLength(1));
        const shift = result.current.shifts[0];
        unmountHook();

        const { unmount } = render(
            <TooltipProvider>
                <ManagerBidCard shift={shift} isSelected={false} onClick={noop} timeRemaining={calculateTimeRemaining(shift.biddingDeadline)} />
            </TooltipProvider>,
        );
        await expectDumps('manager-bid-card', c.key);
        unmount();
        client.clear();
    });
});
