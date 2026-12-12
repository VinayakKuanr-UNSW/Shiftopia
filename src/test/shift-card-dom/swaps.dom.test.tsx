/**
 * DOM dumps: the swap cards.
 *  - /my-swaps: EmployeeSwapCards (MySwapCard, MyOfferCard, AvailableSwapCard,
 *    SwapListItem) and SwapDetailDrawer;
 *  - /management/swaps: SwapComparison's ShiftPane, via the REAL `mapToUIModel`.
 *
 * Rows go through the frozen swaps.api.ts mapper copies in swap-fixtures.ts.
 * See harness.tsx.
 */
import { describe, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import { groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { findShiftGroup, useShiftGroupStore } from '@/modules/shift-groups/state/shiftGroupStore';
import type { ShiftSwap } from '@/modules/planning/swapping/api/swaps.api';
import { mapToUIModel } from '@/modules/planning/swapping/model/manager-swap-view';
import { AvailableSwapCard, MyOfferCard, MySwapCard, SwapListItem } from '@/modules/planning/swapping/ui/components/employee-swaps/EmployeeSwapCards';
import { SwapDetailDrawer } from '@/modules/planning/swapping/ui/components/employee-swaps/SwapDetailDrawer';
import type { SwapItemContext, TabType } from '@/modules/planning/swapping/ui/components/employee-swaps/employee-swaps.shared';
import { ShiftPane } from '@/modules/planning/swapping/ui/components/manager-swaps/SwapComparison';
import { CASES, NOW } from './fixtures';
import { VIEWER, mapDbToSwapRequest, swapRow } from './swap-fixtures';
import { expectDumps, setupDumpEnv } from './harness';

vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub);
vi.mock('@/modules/core/contexts/ThemeContext', () => ({ useTheme: () => ({ isDark: false, theme: 'light' }) }));
// Action buttons that fetch their own offer counts; not card content.
vi.mock('@/modules/planning/swapping/ui/components/employee-swaps/SwapOfferButtons', async () => {
    const { propsStub } = await import('./harness');
    return { SwapCardOfferButton: propsStub('SwapCardOfferButton'), SwapTableOfferButton: propsStub('SwapTableOfferButton') };
});

setupDumpEnv();


const noop = () => {};
const ctx: SwapItemContext = {
    now: NOW,
    userId: VIEWER,
    isBulkModeActive: false,
    selectedSwapIds: [],
    myActiveOfferSwapIds: new Set(),
    handleSelectSwap: noop,
    handleSelectAll: noop,
    handleDeselectAll: noop,
    toneOf: (ref: unknown) => groupToneStyle(findShiftGroup(ref, useShiftGroupStore.getState().index)?.color),
    onOffer: noop, onViewOffers: noop, onCancel: noop, onWithdraw: noop, onOpenDetail: noop,
    isMakingOffer: false, isCancelling: false, isWithdrawing: false,
};

const each = CASES.map((c) => [c.key, c] as const);
const swapOf = (s: Shift) => mapDbToSwapRequest(swapRow(s)) as ShiftSwap;
const wrap = (ui: React.ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);

const CARDS = [
    { name: 'my-swap-card', Card: MySwapCard },
    { name: 'my-offer-card', Card: MyOfferCard },
    { name: 'available-swap-card', Card: AvailableSwapCard },
] as const;

describe.each(CARDS)('$name (/my-swaps)', ({ name, Card }) => {
    it.each(each)('%s', async (_key, c) => {
        const { unmount } = wrap(<Card swap={swapOf(c.shift)} ctx={ctx} />);
        await expectDumps(name, c.key);
        unmount();
    });
});

const TABS: TabType[] = ['available-swaps', 'my-offers', 'my-swaps'];

describe.each(TABS)('SwapListItem %s (/my-swaps)', (tab) => {
    it.each(each)('%s', async (_key, c) => {
        const { unmount } = wrap(<SwapListItem swap={swapOf(c.shift)} tab={tab} ctx={ctx} />);
        await expectDumps(`swap-list-item-${tab}`, c.key);
        unmount();
    });
});

describe.each(TABS)('SwapDetailDrawer %s (/my-swaps)', (tab) => {
    it.each(each)('%s', async (_key, c) => {
        const { unmount } = wrap(<SwapDetailDrawer drawerSwap={{ swap: swapOf(c.shift), tab }} onClose={noop} ctx={ctx} />);
        await expectDumps(`swap-detail-drawer-${tab}`, c.key);
        unmount();
    });
});

describe('SwapComparison ShiftPane (/management/swaps)', () => {
    it.each(each)('%s', async (_key, c) => {
        const ui = mapToUIModel(mapDbToSwapRequest(swapRow(c.shift)));
        const { unmount } = wrap(<ShiftPane label="Requester" data={ui.requestor} isRequester />);
        await expectDumps('manager-swap-pane', c.key);
        unmount();
    });
});
