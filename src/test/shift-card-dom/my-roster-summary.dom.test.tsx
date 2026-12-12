/**
 * DOM dumps: My Roster's summary cards (ShiftSummary, via MyRosterShiftSummary) through every surface
 * that renders one: the mobile agenda, the mobile month day drawer, the drop
 * drawer and the swap-request modal. See harness.tsx.
 */
import { describe, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { format } from 'date-fns';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { ShiftWithDetails } from '@/modules/rosters/domain/shift.entity';
import MobileRosterAgendaView from '@/modules/rosters/ui/my-roster/MobileRosterAgendaView';
import MonthView from '@/modules/rosters/ui/my-roster/MonthView';
import { DropShiftDrawer } from '@/modules/rosters/ui/my-roster/DropShiftDrawer';
import { CreateSwapRequestModal } from '@/modules/rosters/ui/my-roster/CreateSwapRequestModal';
import { CASES, GROUPS, type ShiftCase } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub);
vi.mock('@/modules/core/hooks/use-mobile', () => ({ useIsMobile: () => true }));
vi.mock('@/platform/auth/useAuth', () => ({
    useAuth: () => ({ user: { id: 'viewer-1', fullName: 'Viewer Person', name: 'Viewer Person', employmentType: 'Casual' }, hasPermission: () => true }),
}));
vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/modules/insights/hooks/useCancellationReasons', () => ({
    useCancellationReasons: () => ({ data: [{ code: 'sick', label: 'Sick' }], isLoading: false }),
}));
vi.mock('@/modules/planning', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    useSwaps: () => ({ createSwap: { mutateAsync: async () => undefined, isPending: false } }),
}));
// The shift dialog these open on tap is dumped on its own; stubbed here so a
// change to it does not show up as a change to these surfaces.
vi.mock('@/modules/rosters/ui/my-roster/ShiftDetailsDialog', async () => ({
    default: (await import('./harness')).propsStub('ShiftDetailsDialog'),
}));

setupDumpEnv();

/** As useMyRoster builds it (hooks/useMyRoster.ts). */
const withDetails = (c: ShiftCase): ShiftWithDetails => {
    const group = GROUPS.find((g) => g.id === c.shift.group_id);
    return {
        shift: c.shift,
        groupName: group?.name ?? c.shift.group_name ?? 'General',
        groupColor: group?.color ?? c.shift.group_color ?? 'default',
        subGroupName: c.shift.sub_group_name ?? '',
    };
};

/** Local-midnight Date for a YYYY-MM-DD (the process runs in UTC). */
const dayOf = (ymd: string): Date => new Date(`${ymd}T00:00:00`);
const keyOf = (d: Date): string => format(d, 'yyyy-MM-dd');
const shiftsOn = (cases: readonly ShiftCase[]) => (d: Date) =>
    cases.filter((c) => c.shift.shift_date === keyOf(d)).map(withDetails);

const wrap = (ui: React.ReactElement) => render(<MemoryRouter><TooltipProvider>{ui}</TooltipProvider></MemoryRouter>);
const each = CASES.map((c) => [c.key, c] as const);

describe('MobileRosterAgendaView', () => {
    it.each(each)('%s', async (_key, c) => {
        const { unmount } = wrap(<MobileRosterAgendaView days={[dayOf(c.shift.shift_date)]} getShiftsForDate={shiftsOn([c])} />);
        await expectDumps('agenda', c.key);
        unmount();
    });
});

/**
 * A tap on a day with ONE shift opens the shift dialog directly; the drawer of
 * summary cards appears only for a day with several, so dump those days.
 */
const MULTI_SHIFT_DAYS = [...new Set(CASES.map((c) => c.shift.shift_date))]
    .filter((d) => CASES.filter((c) => c.shift.shift_date === d).length > 1)
    .sort();

describe('MonthView (mobile day drawer)', () => {
    it.each(MULTI_SHIFT_DAYS)('%s', async (ymd) => {
        const day = dayOf(ymd);
        const { unmount } = wrap(
            <MonthView date={day} getShiftsForDate={shiftsOn(CASES)} pendingOfferCount={0} offerDates={new Set()} />,
        );
        fireEvent.click(screen.getByLabelText(new RegExp(`^${format(day, 'EEEE d MMMM yyyy')}`)));
        await expectDumps('month-mobile-drawer', `day-${ymd}`);
        unmount();
    });
});

describe('DropShiftDrawer', () => {
    it.each(each)('%s', async (_key, c) => {
        const d = withDetails(c);
        const { unmount } = wrap(
            <DropShiftDrawer isOpen onClose={() => {}} shift={c.shift} shiftDate={dayOf(c.shift.shift_date)} groupName={d.groupName}
                subGroupName={d.subGroupName} groupColor={d.groupColor} onConfirmDrop={() => {}} isDropping={false} />,
        );
        await expectDumps('drop-drawer', c.key);
        unmount();
    });
});

describe('CreateSwapRequestModal', () => {
    it.each(each)('%s', async (_key, c) => {
        const d = withDetails(c);
        const { unmount } = wrap(
            <CreateSwapRequestModal isOpen onClose={() => {}} shift={c.shift} shiftDate={dayOf(c.shift.shift_date)} groupName={d.groupName}
                subGroupName={d.subGroupName} groupColor={d.groupColor} />,
        );
        await expectDumps('swap-request-modal', c.key);
        unmount();
    });
});
