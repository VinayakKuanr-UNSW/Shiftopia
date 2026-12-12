/**
 * DOM dumps: the roster planner's tile (PlannerShiftTile: the shared ShiftTile
 * plus the planner's extras) over every case. The drill-down's timecard, which
 * used to be this component's `comfortable` variant, is dumped with its panel
 * (rosters-detail.dom.test.tsx). See harness.tsx.
 */
import { describe, it } from 'vitest';
import { render } from '@testing-library/react';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { PlannerShiftTile } from '@/modules/rosters/ui/components/PlannerShiftTile';
import { CASES } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

setupDumpEnv();

describe('PlannerShiftTile', () => {
    it.each(CASES.map((c) => [c.key, c] as const))('%s', async (_key, c) => {
        const { unmount } = render(
            <TooltipProvider>
                <PlannerShiftTile shift={c.shift} groupColor={c.shift.group_id ?? undefined} isPast={c.shift.shift_date < '2026-10-01'} />
            </TooltipProvider>,
        );
        await expectDumps('planner-shift-tile', c.key);
        unmount();
    });
});
