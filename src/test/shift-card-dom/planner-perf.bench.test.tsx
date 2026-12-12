/**
 * Shift-card consolidation, Phase 0 step 2: the planner performance baseline.
 * The Phase 5 perf gate re-runs it. Opt-in, because it mounts thousands of cards:
 *
 *   SHIFT_CARD_PERF=1 npx vitest run src/test/shift-card-dom/planner-perf.bench.test.tsx
 *
 * For each planner mode over one week at INTERACTIVE_ROW_CAP shifts, and for My
 * Roster's week view, it records:
 *  - mountMs / mountCommits: wall time of the first render, React commits in it;
 *  - mountCards: card renders at mount;
 *  - sameProps: card renders when the parent re-renders with the same shift
 *    objects (what a structurally-shared refetch does);
 *  - oneChanged: card renders when exactly one shift changes.
 * Card renders are counted INSIDE the card's React.memo (perf-counter.ts), so a
 * memo bail-out is not counted.
 *
 * jsdom timings are a proxy, comparable only run-to-run on one machine; the
 * render COUNTS are exact. People mode is virtualised and jsdom has no layout,
 * so the virtualiser is stubbed to a fixed window of VISIBLE_ROWS rows.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import React, { Profiler } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { INTERACTIVE_ROW_CAP } from '@/modules/rosters/api/shifts.queries';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import type { ShiftWithDetails } from '@/modules/rosters';
import { useRosterStore } from '@/modules/rosters/state/useRosterStore';
import { GroupModeView } from '@/modules/rosters/ui/modes/GroupModeView';
import { RolesModeView } from '@/modules/rosters/ui/modes/RolesModeView';
import { EventsModeView } from '@/modules/rosters/ui/modes/EventsModeView';
import PeopleModeGrid from '@/modules/rosters/ui/modes/PeopleModeGrid';
import WeekView from '@/modules/rosters/ui/my-roster/WeekView';
import { GROUPS, ORG_ID, WEEK_DATES, baseShift } from './fixtures';
import { toPeopleEmployees } from './people-fixture';
import { setupDumpEnv } from './harness';

const { counter, VISIBLE_ROWS, mutation } = vi.hoisted(() => ({
    counter: { cards: 0 },
    VISIBLE_ROWS: 10, // ~900px of 220px rows, plus PeopleModeGrid's overscan of 5
    mutation: () => ({ mutate: () => {}, mutateAsync: async () => undefined, isPending: false }),
}));
const ROLES = 10;
const EMPLOYEES = 800; // 10 shifts each at the cap
const EVENTS = 40;

vi.mock('@/modules/rosters/ui/components/PlannerShiftTile', async (orig) => {
    const real = await orig<typeof import('@/modules/rosters/ui/components/PlannerShiftTile')>();
    const { countedMemo } = await import('./perf-counter');
    return { ...real, PlannerShiftTile: countedMemo(real.PlannerShiftTile, () => { counter.cards++; }) };
});
vi.mock('@/modules/rosters/ui/my-roster/MyRosterShift', async (orig) => {
    const real = await orig<typeof import('@/modules/rosters/ui/my-roster/MyRosterShift')>();
    const { countedMemo } = await import('./perf-counter');
    return { ...real, default: countedMemo(real.default, () => { counter.cards++; }) };
});
vi.mock('@tanstack/react-virtual', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    useVirtualizer: (opts: { count: number; estimateSize: (i: number) => number }) => {
        const items = Array.from({ length: Math.min(opts.count, VISIBLE_ROWS) }, (_, index) => {
            const size = opts.estimateSize(index);
            return { index, key: index, start: index * size, size, end: (index + 1) * size, lane: 0 };
        });
        return {
            getVirtualItems: () => items,
            getTotalSize: () => opts.count * opts.estimateSize(0),
            measureElement: () => {},
            scrollToIndex: () => {},
        };
    },
}));
vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub);
vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/modules/core/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/platform/auth/useAuth', () => ({ useAuth: () => ({ user: { id: 'emp-0', fullName: 'Employee 0' } }) }));
vi.mock('@/modules/core/contexts/ThemeContext', () => ({ useTheme: () => ({ isDark: false, theme: 'light' }) }));
vi.mock('@/modules/rosters/hooks/useShiftFormNav', () => ({ useShiftFormNav: () => () => {} }));
vi.mock('@/modules/rosters/state/useRosterShifts', async (orig) => {
    const real = await orig<Record<string, unknown>>();
    const stubbed = Object.fromEntries(Object.keys(real).filter((k) => /^use[A-Z]/.test(k)).map((k) => [k, mutation]));
    return {
        ...real,
        ...stubbed,
        useRoles: () => ({
            data: Array.from({ length: 10 }, (_, i) => ({ id: `role-${i}`, name: `Role ${i}`, remuneration_level: (i % 5) + 1 })),
            isLoading: false,
        }),
        useRemunerationLevels: () => ({
            data: Array.from({ length: 5 }, (_, i) => ({ id: `lvl-${i + 1}`, level_number: i + 1, level_name: `Level ${i + 1}` })),
            isLoading: false,
        }),
    };
});
vi.mock('@/modules/rosters/ui/dialogs/ShiftExpandDialog', async () => ({
    ShiftExpandDialog: (await import('./harness')).propsStub('ShiftExpandDialog'),
}));
vi.mock('@/modules/rosters/ui/components/DrillDownPanel', async () => ({
    DrillDownPanel: (await import('./harness')).propsStub('DrillDownPanel'),
}));
vi.mock('@/modules/rosters/ui/my-roster/ShiftDetailsDialog', async () => ({
    default: (await import('./harness')).propsStub('ShiftDetailsDialog'),
}));

const STARTS = ['06:00:00', '09:00:00', '12:00:00', '15:00:00', '18:00:00'];

/** `count` shifts over the fixture week, spread across groups, sub-groups, roles, events and people. */
function weekOfShifts(count: number): Shift[] {
    return Array.from({ length: count }, (_, i) => {
        const group = GROUPS[i % GROUPS.length];
        const emp = i % EMPLOYEES;
        const start = STARTS[Math.floor(i / EMPLOYEES) % STARTS.length];
        const end = `${String(Number(start.slice(0, 2)) + 5).padStart(2, '0')}:00:00`;
        return baseShift(`perf-${i}`, {
            shift_date: WEEK_DATES[Math.floor(i / EMPLOYEES) % WEEK_DATES.length],
            start_time: start,
            end_time: end,
            group_id: group.id,
            group_name: group.name,
            group_color: group.color,
            subgroup_id: `sg-${i % 20}`,
            sub_group_name: `Sub-group ${i % 20}`,
            role_id: `role-${i % ROLES}`,
            roles: { id: `role-${i % ROLES}`, name: `Role ${i % ROLES}` },
            event_ids: [`evt-${i % EVENTS}`],
            assigned_employee_id: `emp-${emp}`,
            assigned_profiles: { id: `emp-${emp}`, first_name: 'Employee', last_name: String(emp), employment_type: 'Casual' },
        } as Partial<Shift>);
    });
}

const client = new QueryClient();
const providers = (ui: React.ReactElement, onCommit: () => void) => (
    <Profiler id="bench" onRender={onCommit}>
        <QueryClientProvider client={client}>
            <MemoryRouter><DndProvider backend={HTML5Backend}><TooltipProvider>{ui}</TooltipProvider></DndProvider></MemoryRouter>
        </QueryClientProvider>
    </Profiler>
);

interface Result {
    surface: string; shifts: number; mountMs: number; mountCommits: number;
    mountCards: number; sameProps: number | string; oneChanged: number | string;
}
const results: Result[] = [];

/**
 * Mount `view(shifts)` under providers that stay put, then swap in
 * `view(shifts)` again (same shift objects) and `view(changed)` (one shift
 * replaced). Only the view re-renders, as on a planner refetch.
 */
function measure(surface: string, shifts: Shift[], view: (s: Shift[]) => React.ReactElement) {
    let commits = 0;
    let show: (el: React.ReactElement) => void = () => {};
    function Host({ initial }: { initial: React.ReactElement }) {
        const [el, setEl] = React.useState(initial);
        show = setEl;
        return el;
    }
    counter.cards = 0;
    const t0 = performance.now();
    const handle = render(providers(<Host initial={view(shifts)} />, () => { commits++; }));
    const mountMs = performance.now() - t0;
    const mountCommits = commits;
    const mountCards = counter.cards;

    counter.cards = 0;
    act(() => show(view(shifts)));
    const sameProps = counter.cards;

    const changed = shifts.slice();
    changed[0] = { ...changed[0], start_time: '07:00:00' } as Shift;
    counter.cards = 0;
    act(() => show(view(changed)));
    const oneChanged = counter.cards;

    expect(mountCards).toBeGreaterThan(0);
    results.push({ surface, shifts: shifts.length, mountMs: Math.round(mountMs), mountCommits, mountCards, sameProps, oneChanged });
    return handle;
}

// Explicit UTC: these are built at module load, BEFORE setupDumpEnv pins TZ=UTC,
// so a local-time string would be read in the machine's zone and slip a day.
const WEEK = new Date('2026-09-30T12:00:00Z');
const DATES = WEEK_DATES.map((d) => new Date(`${d}T00:00:00Z`));

// A Group-mode mount alone takes ~7s at the cap.
describe.runIf(process.env.SHIFT_CARD_PERF)('shift-card perf baseline', { timeout: 120_000 }, () => {
    setupDumpEnv();
    let previous: ReturnType<typeof useRosterStore.getState>;
    beforeAll(() => { previous = useRosterStore.getState(); });
    afterAll(() => {
        useRosterStore.setState(previous, true);
        console.table(results);
    });

    const rows = Number(process.env.SHIFT_CARD_PERF_ROWS) || INTERACTIVE_ROW_CAP;
    const shifts = weekOfShifts(rows);

    it('Group mode', () => {
        useRosterStore.setState({ activeMode: 'group' });
        measure('planner group', shifts, (s) => (
            <GroupModeView selectedDate={WEEK} viewType="week" canEdit organizationId={ORG_ID} isBulkMode={false} shifts={s} />
        )).unmount();
    });

    it('Roles mode', () => {
        useRosterStore.setState({ activeMode: 'roles' });
        measure('planner roles', shifts, (s) => (
            <RolesModeView selectedDate={WEEK} viewType="week" canEdit organizationId={ORG_ID} shifts={s} />
        )).unmount();
    });

    it('Events mode', () => {
        useRosterStore.setState({ activeMode: 'events' });
        measure('planner events', shifts, (s) => <EventsModeView shifts={s} organizationId={ORG_ID} canEdit />).unmount();
    });

    it('People mode', () => {
        useRosterStore.setState({ activeMode: 'people' });
        const employees = Array.from({ length: EMPLOYEES }, (_, i) => ({
            id: `emp-${i}`, firstName: 'Employee', lastName: String(i), contractedHours: 38, contractType: 'CASUAL' as const,
        }));
        const onAddShift = () => {};
        measure(`planner people (${VISIBLE_ROWS} rows)`, shifts, (s) => (
            <PeopleModeGrid employees={toPeopleEmployees(s, employees)} dates={DATES} canEdit onAddShift={onAddShift} organizationId={ORG_ID} />
        )).unmount();
    });

    it('My Roster week', () => {
        // One person's week, two shifts a day: emp-0's and emp-1's rows, all given to emp-0.
        const mine = weekOfShifts(EMPLOYEES * 14)
            .filter((s) => s.assigned_employee_id === 'emp-0' || s.assigned_employee_id === 'emp-1')
            .map((s) => ({ ...s, assigned_employee_id: 'emp-0' }) as Shift);
        // useMyRoster memoises its details, so an unchanged shift keeps its object.
        const cache = new WeakMap<Shift, ShiftWithDetails>();
        const details = (shift: Shift): ShiftWithDetails => {
            const hit = cache.get(shift);
            if (hit) return hit;
            const group = GROUPS.find((g) => g.id === shift.group_id);
            const made = { shift, groupName: group?.name ?? 'General', groupColor: group?.color ?? 'default', subGroupName: shift.sub_group_name ?? '' };
            cache.set(shift, made);
            return made;
        };
        const view = (list: Shift[]) => {
            const all = list.map(details);
            const forDate = (d: Date) => {
                const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                return all.filter((x) => x.shift.shift_date === key);
            };
            return <WeekView date={DATES[0]} getShiftsForDate={forDate} />;
        };
        const handle = measure('my roster week', mine, view);

        // Opening a shift re-renders the week; memo should keep every card still.
        counter.cards = 0;
        act(() => fireEvent.click(screen.getAllByText('Role 0')[0]));
        const dialog = document.body.querySelector('[data-stub="ShiftDetailsDialog"]')?.getAttribute('data-props') ?? '';
        expect(dialog).toContain('"isOpen":true');
        results.push({
            surface: 'my roster week: open a shift', shifts: mine.length, mountMs: 0, mountCommits: 0, mountCards: 0,
            sameProps: counter.cards, oneChanged: '-',
        });
        handle.unmount();
    });
});
