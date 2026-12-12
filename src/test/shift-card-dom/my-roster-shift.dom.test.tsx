/**
 * DOM dumps: My Roster's shift (MyRosterShift) in its two layouts:
 *  - grid:           a time-grid pill (Day / 3-Day / Week), height set;
 *  - month-desktop:  the desktop month pill.
 * The mobile month shows dots and a drawer of summary cards (ShiftSummary) instead
 * (my-roster-summary.dom.test.tsx).
 * See harness.tsx.
 */
import { describe, it } from 'vitest';
import { render } from '@testing-library/react';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { ShiftWithDetails } from '@/modules/rosters/domain/shift.entity';
import MyRosterShift from '@/modules/rosters/ui/my-roster/MyRosterShift';
import { CASES, GROUPS, type ShiftCase } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';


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

const LAYOUTS = [
    { name: 'grid', height: 120 },
    { name: 'month-desktop', height: undefined },
] as const;

describe.each(LAYOUTS)('MyRosterShift $name', (layout) => {
    it.each(CASES.map((c) => [c.key, c] as const))('%s', async (_key, c) => {
        const { unmount } = render(
            <TooltipProvider>
                <MyRosterShift data={withDetails(c)} dateKey={c.shift.shift_date} height={layout.height} />
            </TooltipProvider>,
        );
        await expectDumps(`my-roster-shift-${layout.name}`, c.key);
        unmount();
    });
});
