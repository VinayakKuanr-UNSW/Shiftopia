/**
 * DOM dumps: My Roster's shift (MyRosterShift) in its three layouts:
 *  - grid:           a time-grid pill (Day / 3-Day / Week), height set;
 *  - month-desktop:  the desktop month pill;
 *  - month-mobile:   the mobile month card (SharedShiftCard `nested`).
 * See harness.tsx.
 */
import { describe, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { ShiftWithDetails } from '@/modules/rosters/domain/shift.entity';
import MyRosterShift from '@/modules/rosters/ui/my-roster/MyRosterShift';
import { CASES, GROUPS, type ShiftCase } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/modules/core/hooks/use-mobile', () => ({ useIsMobile: () => viewport.isMobile }));
vi.mock('@/platform/auth/useAuth', () => ({
    useAuth: () => ({ user: { id: 'viewer-1', fullName: 'Viewer Person', name: 'Viewer Person' } }),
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

const LAYOUTS = [
    { name: 'grid', isMobile: false, compact: false, height: 120 },
    { name: 'month-desktop', isMobile: false, compact: true, height: undefined },
    { name: 'month-mobile', isMobile: true, compact: true, height: undefined },
] as const;

describe.each(LAYOUTS)('MyRosterShift $name', (layout) => {
    it.each(CASES.map((c) => [c.key, c] as const))('%s', async (_key, c) => {
        viewport.isMobile = layout.isMobile;
        const { unmount } = render(
            <TooltipProvider>
                <MyRosterShift data={withDetails(c)} dateKey={c.shift.shift_date} compact={layout.compact} height={layout.height} />
            </TooltipProvider>,
        );
        await expectDumps(`my-roster-shift-${layout.name}`, c.key);
        unmount();
    });
});
