/**
 * Shift-card DOM-dump harness (shift-card consolidation plan, Phase 0).
 *
 * Each `*.dom.test.tsx` here renders one surface over the cases in
 * `fixtures.ts` and compares `document.body.innerHTML` with a committed file in
 * `__dumps__/<surface>/<case>.html`. Phases 0–2 of the plan must leave every
 * dump byte-identical; a diff is either a listed, signed-off bug fix or a
 * mistake. Refresh deliberately with `npx vitest run src/test/shift-card-dom -u`
 * and review the diff.
 *
 * Determinism (the method that proved the 2026-12-04 swap-page split):
 *  - only `Date` is faked (faking timers too hangs React Query and act);
 *  - React/Radix ids are renumbered in order of appearance;
 *  - the process runs in UTC, NOT the venue zone, so a card that formats in
 *    the viewer's zone instead of the venue's shows the wrong time here.
 */
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { act, cleanup, fireEvent } from '@testing-library/react';
import * as React from 'react';
import { useShiftGroupStore } from '@/modules/shift-groups/state/shiftGroupStore';
import { __resetClockForTests } from '@/modules/core/hooks/useClock';
import { GROUPS, NOW } from './fixtures';

const DUMP_TZ = 'UTC';

/** Freeze the clock and the zone and seed the group catalogue for one test file. */
export function setupDumpEnv(): void {
    let previousTz: string | undefined;
    beforeAll(() => {
        previousTz = process.env.TZ;
        process.env.TZ = DUMP_TZ;
        // Node applies a runtime TZ change; if it ever stops, every dump would
        // silently depend on the machine's zone.
        if (new Date(NOW).getTimezoneOffset() !== 0) throw new Error('shift-card dumps: TZ=UTC did not take effect');
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOW);
        // The shared clock snapshots "now" at module load, before Date is faked.
        __resetClockForTests();
        useShiftGroupStore.getState().setGroups(GROUPS);
    });
    afterAll(() => {
        cleanup();
        __resetClockForTests();
        useShiftGroupStore.getState().setGroups([]);
        vi.useRealTimers();
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
    });
}

/** React 18 `:r1:`, React 19 `«r1»`, and anything Radix prefixes to them. */
const REACT_ID = /:r[0-9a-z]+:|«r[0-9a-z]+»/g;

/** Renumber generated ids in order of first appearance, then one tag per line. */
export function normaliseHtml(html: string): string {
    const seen = new Map<string, string>();
    const renumbered = html.replace(REACT_ID, (id) => {
        if (!seen.has(id)) seen.set(id, `:id${seen.size}:`);
        return seen.get(id) as string;
    });
    return `${renumbered.replace(/></g, '>\n<')}\n`;
}

/** The whole body (portalled dialogs and drawers included), normalised. */
export const bodyHtml = (): string => normaliseHtml(document.body.innerHTML);

/** Compare one state with its committed dump. */
export async function expectDump(surface: string, caseKey: string, html: string = bodyHtml()): Promise<void> {
    await expect(html).toMatchFileSnapshot(`./__dumps__/${surface}/${caseKey}.html`);
}

/**
 * Open every collapsed disclosure (the timecard's Scheduled / Actual / Payroll /
 * Variance rows) so times, net hours and floor badges reach the DOM. Menu
 * triggers also carry aria-expanded but declare aria-haspopup; they stay shut.
 * Returns how many were opened, so a surface with none skips the extra dump.
 */
export function expandSections(root: ParentNode = document.body): number {
    const closed = Array.from(root.querySelectorAll<HTMLElement>('button[aria-expanded="false"]:not([aria-haspopup])'));
    act(() => closed.forEach((b) => fireEvent.click(b)));
    return closed.length;
}

/** Dump the state as rendered, then (if it has any) the all-expanded state. */
export async function expectDumps(surface: string, caseKey: string): Promise<void> {
    await expectDump(surface, caseKey);
    if (expandSections() > 0) await expectDump(surface, `${caseKey}.expanded`);
}

/**
 * framer-motion, flattened to plain elements: motion props are serialised to
 * `data-motion` so a change in animation config still shows in the dump.
 * Use with `vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub)`.
 */
const MOTION_PROPS = ['initial', 'animate', 'exit', 'transition', 'variants', 'layout', 'layoutId', 'whileHover', 'whileTap', 'drag'] as const;

function motionElement(tag: string) {
    return React.forwardRef<HTMLElement, Record<string, unknown>>(function Motion(props, ref) {
        const motion: Record<string, unknown> = {};
        const rest: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(props)) {
            if ((MOTION_PROPS as readonly string[]).includes(k)) motion[k] = v;
            else rest[k] = v;
        }
        const data = Object.keys(motion).length ? { 'data-motion': JSON.stringify(motion) } : {};
        return React.createElement(tag, { ...rest, ...data, ref });
    });
}

export const framerMotionStub = {
    motion: new Proxy({}, { get: (_t, tag: string) => motionElement(tag) }),
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    LayoutGroup: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    useReducedMotion: () => true,
    useAnimation: () => ({ start: () => Promise.resolve(), stop: () => {}, set: () => {} }),
};

/**
 * A stand-in for a heavy child that is not a shift card: renders its name and
 * its (serialisable) props so a change in what the surface passes still shows.
 */
export function propsStub(name: string) {
    return function Stub(props: Record<string, unknown>) {
        const shown: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(props)) {
            if (k === 'children' || typeof v === 'function' || React.isValidElement(v)) continue;
            shown[k] = v;
        }
        return React.createElement('div', { 'data-stub': name, 'data-props': JSON.stringify(shown) }, props.children as React.ReactNode);
    };
}
