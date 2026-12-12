/**
 * DOM dumps: the roster planner's modes, each over the whole fixture week.
 *
 * Group, Roles and Events take `shifts` directly; with no `projection` each
 * builds its layout from them (the page passes the worker's projection when it
 * has one). Card CONTENT comes from the raw shift through PlannerShiftTile, which
 * smart-shift-card.dom.test.tsx dumps per case; these dumps pin what each mode
 * adds around it (group colour, lock / past flags, the assignee name, which cell
 * a shift lands in). See harness.tsx.
 */
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { useRosterStore } from '@/modules/rosters/state/useRosterStore';
import { GroupModeView } from '@/modules/rosters/ui/modes/GroupModeView';
import { RolesModeView } from '@/modules/rosters/ui/modes/RolesModeView';
import { EventsModeView } from '@/modules/rosters/ui/modes/EventsModeView';
import PeopleModeGrid from '@/modules/rosters/ui/modes/PeopleModeGrid';
import { CASES, ORG_ID, WEEK_DATES } from './fixtures';
import { toPeopleEmployees } from './people-fixture';
import { expectDumps, setupDumpEnv } from './harness';

const { mutation } = vi.hoisted(() => ({
    mutation: () => ({ mutate: () => {}, mutateAsync: async () => undefined, isPending: false }),
}));

// jsdom measures every element as 0px and the stubbed ResizeObserver never
// fires, so a virtualised list shows no rows. Hand back every row instead.
vi.mock('@tanstack/react-virtual', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    useVirtualizer: (opts: { count: number; estimateSize: (i: number) => number }) => {
        const items = Array.from({ length: opts.count }, (_, index) => {
            const size = opts.estimateSize(index);
            return { index, key: index, start: index * size, size, end: (index + 1) * size, lane: 0 };
        });
        return {
            getVirtualItems: () => items,
            getTotalSize: () => items.reduce((sum, i) => sum + i.size, 0),
            measureElement: () => {},
            scrollToIndex: () => {},
        };
    },
}));
vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub);
vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/modules/core/contexts/ThemeContext', () => ({ useTheme: () => ({ isDark: false, theme: 'light' }) }));
vi.mock('@/modules/rosters/hooks/useShiftFormNav', () => ({ useShiftFormNav: () => () => {} }));
vi.mock('@/modules/rosters/state/useRosterShifts', async (orig) => {
    const real = await orig<Record<string, unknown>>();
    const stubbed = Object.fromEntries(Object.keys(real).filter((k) => /^use[A-Z]/.test(k)).map((k) => [k, mutation]));
    return {
        ...real,
        ...stubbed,
        // Roles mode lays its rows out from the configured roles and levels.
        useRoles: () => ({ data: [{ id: 'role-1', name: 'Bartender', remuneration_level: 2 }], isLoading: false }),
        useRemunerationLevels: () => ({ data: [{ id: 'lvl-2', level_number: 2, level_name: 'Level 2' }], isLoading: false }),
    };
});
// Dialogs a mode mounts closed; dumped on their own elsewhere.
vi.mock('@/modules/rosters/ui/dialogs/ShiftExpandDialog', async () => ({
    ShiftExpandDialog: (await import('./harness')).propsStub('ShiftExpandDialog'),
}));
vi.mock('@/modules/rosters/ui/components/DrillDownPanel', async () => ({
    DrillDownPanel: (await import('./harness')).propsStub('DrillDownPanel'),
}));

setupDumpEnv();

const SHIFTS = CASES.map((c) => c.shift);
/**
 * Mid-week, midday, explicit UTC: built at module load, before setupDumpEnv pins
 * TZ=UTC, so a local-time string would be read in the machine's zone.
 */
const WEEK = new Date('2026-09-30T12:00:00Z');
// GroupModeView only reads the client (undo invalidation); nothing here fetches.
const wrap = (ui: React.ReactElement) => render(
    <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><DndProvider backend={HTML5Backend}><TooltipProvider>{ui}</TooltipProvider></DndProvider></MemoryRouter>
    </QueryClientProvider>,
);

let previous: ReturnType<typeof useRosterStore.getState>;
beforeAll(() => { previous = useRosterStore.getState(); });
afterAll(() => useRosterStore.setState(previous, true));

const PEOPLE = [
    { id: 'emp-1', firstName: 'Alex', lastName: 'Nguyen', contractedHours: 38, contractType: 'CASUAL' as const },
    { id: 'emp-2', firstName: 'Sam', lastName: 'Lee', contractedHours: 38, contractType: 'FT' as const },
];

describe('planner modes, fixture week', () => {
    it('People mode', async () => {
        useRosterStore.setState({ activeMode: 'people' });
        const dates = WEEK_DATES.map((d) => new Date(`${d}T00:00:00`));
        const { unmount } = wrap(
            <PeopleModeGrid employees={toPeopleEmployees(SHIFTS, PEOPLE)} dates={dates} canEdit onAddShift={() => {}} organizationId={ORG_ID} />,
        );
        await expectDumps('planner-people-mode', 'week');
        unmount();
    });

    it('Group mode', async () => {
        useRosterStore.setState({ activeMode: 'group' });
        const { unmount } = wrap(
            <GroupModeView selectedDate={WEEK} viewType="week" canEdit organizationId={ORG_ID} isBulkMode={false} shifts={SHIFTS} />,
        );
        await expectDumps('planner-group-mode', 'week');
        unmount();
    });

    it('Roles mode', async () => {
        useRosterStore.setState({ activeMode: 'roles' });
        const { unmount } = wrap(
            <RolesModeView selectedDate={WEEK} viewType="week" canEdit organizationId={ORG_ID} shifts={SHIFTS} />,
        );
        await expectDumps('planner-roles-mode', 'week');
        unmount();
    });

    it('Events mode', async () => {
        useRosterStore.setState({ activeMode: 'events' });
        const { unmount } = wrap(<EventsModeView shifts={SHIFTS} organizationId={ORG_ID} canEdit />);
        await expectDumps('planner-events-mode', 'week');
        unmount();
    });
});
