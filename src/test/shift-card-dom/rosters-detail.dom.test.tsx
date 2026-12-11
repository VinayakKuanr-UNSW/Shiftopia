/**
 * DOM dumps: the rosters surfaces that show one shift in detail or list open
 * ones: My Roster's ShiftDetailsDialog, the planner's ShiftExpandDialog and
 * DrillDownPanel, and the UnfilledShiftsPanel. See harness.tsx.
 */
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { useRosterStore } from '@/modules/rosters/state/useRosterStore';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { Shift, ShiftWithDetails } from '@/modules/rosters/domain/shift.entity';
import ShiftDetailsDialog from '@/modules/rosters/ui/my-roster/ShiftDetailsDialog';
import { ShiftExpandDialog } from '@/modules/rosters/ui/dialogs/ShiftExpandDialog';
import { DrillDownPanel } from '@/modules/rosters/ui/components/DrillDownPanel';
import UnfilledShiftsPanel, { type UnfilledShift } from '@/modules/rosters/ui/modes/UnfilledShiftsPanel';
import { CASES, GROUPS, ORG_ID, type ShiftCase } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

const { data, mutation } = vi.hoisted(() => ({
    data: { shifts: [] as unknown[] },
    mutation: () => ({ mutate: () => {}, mutateAsync: async () => undefined, isPending: false }),
}));

vi.mock('@/modules/rosters/state/useRosterShifts', () => ({
    useShiftsByDateRange: () => ({ data: data.shifts, isLoading: false, isError: false, error: null, refetch: () => {} }),
    useContractedStaff: () => ({ data: [], isLoading: false }),
    useDropShift: mutation,
    useDeleteShift: mutation,
    usePublishShift: mutation,
    useUnpublishShift: mutation,
    useBulkPublishShifts: mutation,
    useBulkUnpublishShifts: mutation,
    useBulkDeleteShifts: mutation,
    useCancelShift: mutation,
}));
vi.mock('@/modules/planning', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    useSwaps: () => ({ mySwapRequests: [], myActiveOfferDetails: [], isLoadingOfferDetails: false, createSwap: mutation() }),
}));
vi.mock('@/modules/insights/hooks/useCancellationReasons', () => ({
    useCancellationReasons: () => ({ data: [{ code: 'sick', label: 'Sick' }], isLoading: false }),
}));
vi.mock('@/modules/rosters/hooks/useShiftFormNav',() => ({ useShiftFormNav: () => () => {} }));
vi.mock('@/modules/core/hooks/useOnlineStatus', () => ({ useOnlineStatus: () => true }));
vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/modules/core/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/platform/auth/useAuth', () => ({
    useAuth: () => ({ user: { id: 'emp-1', fullName: 'Alex Nguyen', name: 'Alex Nguyen', employmentType: 'Casual' }, hasPermission: () => true }),
}));

setupDumpEnv();

const withDetails = (c: ShiftCase): ShiftWithDetails => {
    const group = GROUPS.find((g) => g.id === c.shift.group_id);
    return {
        shift: c.shift,
        groupName: group?.name ?? c.shift.group_name ?? 'General',
        groupColor: group?.color ?? c.shift.group_color ?? 'default',
        subGroupName: c.shift.sub_group_name ?? '',
    };
};

/**
 * A COPY of RostersPlannerPage.tsx's `unfilledShifts` memo (the page cannot be
 * rendered on its own). Phase 1 replaces both with `fromUnfilledShift`; this
 * dump then shows any difference between the two.
 */
const toUnfilled = (s: Shift): UnfilledShift => ({
    id: s.id,
    title: s.sub_group_name || 'Shift',
    role: (s as any).roles?.name || 'Unknown Role',
    department: (s as any).departments?.name || 'Unknown Dept',
    date: s.shift_date,
    start: s.start_time,
    end: s.end_time,
    isDraft: s.lifecycle_status === 'Draft',
    isPublished: s.lifecycle_status === 'Published',
});

const wrap = (ui: React.ReactElement) => render(
    <MemoryRouter><DndProvider backend={HTML5Backend}><TooltipProvider>{ui}</TooltipProvider></DndProvider></MemoryRouter>,
);
const each = CASES.map((c) => [c.key, c] as const);
const dayOf = (c: ShiftCase): Date => new Date(`${c.shift.shift_date}T00:00:00`);

describe('ShiftDetailsDialog (My Roster)', () => {
    it.each(each)('%s', async (_key, c) => {
        const { unmount } = wrap(<ShiftDetailsDialog isOpen onClose={() => {}} shiftData={withDetails(c)} shiftDate={dayOf(c)} />);
        await expectDumps('shift-details-dialog', c.key);
        unmount();
    });
});

describe('ShiftExpandDialog (planner)', () => {
    it.each(each)('%s', async (_key, c) => {
        const { unmount } = wrap(<ShiftExpandDialog shift={c.shift} onOpenChange={() => {}} />);
        await expectDumps('shift-expand-dialog', c.key);
        unmount();
    });
});

describe('DrillDownPanel (planner)', () => {
    it.each(each)('%s', async (_key, c) => {
        data.shifts = [c.shift];
        const group = GROUPS.find((g) => g.id === c.shift.group_id);
        const { unmount } = wrap(
            <DrillDownPanel isOpen onClose={() => {}} date={c.shift.shift_date} groupId={c.shift.group_id ?? ''}
                subGroupName={c.shift.sub_group_name ?? undefined} organizationId={ORG_ID}
                groupName={group?.name ?? ''} groupColor={group?.color} />,
        );
        await expectDumps('drill-down-panel', c.key);
        unmount();
    });
});

describe('UnfilledShiftsPanel (planner)', () => {
    // The shift list shows in People mode; Group/Roles modes show contracted staff.
    let previousMode: ReturnType<typeof useRosterStore.getState>['activeMode'];
    beforeAll(() => {
        previousMode = useRosterStore.getState().activeMode;
        useRosterStore.setState({ activeMode: 'people' });
    });
    afterAll(() => useRosterStore.setState({ activeMode: previousMode }));

    it('every open draft', async () => {
        const unfilled = CASES.map((c) => c.shift)
            .filter((s) => !s.assigned_employee_id && !s.is_cancelled && s.lifecycle_status === 'Draft')
            .map(toUnfilled);
        const { unmount } = wrap(<UnfilledShiftsPanel unfilledShifts={unfilled} />);
        await expectDumps('unfilled-panel', 'open-drafts');
        unmount();
    });

    it('every case, unfiltered (the panel as a list of rows)', async () => {
        const { unmount } = wrap(<UnfilledShiftsPanel unfilledShifts={CASES.map((c) => toUnfilled(c.shift))} />);
        await expectDumps('unfilled-panel', 'all-cases');
        unmount();
    });
});
