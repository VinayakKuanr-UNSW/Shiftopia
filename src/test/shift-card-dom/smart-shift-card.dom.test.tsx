/**
 * DOM dumps: the roster planner's tile (SmartShiftCard), in the two variants
 * live callers use: `compact` (the four planner modes) and `comfortable` (the
 * drill-down panel). See harness.tsx.
 */
import { describe, it } from 'vitest';
import { render } from '@testing-library/react';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { SmartShiftCard } from '@/modules/rosters/ui/components/SmartShiftCard';
import { CASES } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

setupDumpEnv();

describe.each(['compact', 'comfortable'] as const)('SmartShiftCard %s', (variant) => {
    it.each(CASES.map((c) => [c.key, c] as const))('%s', async (_key, c) => {
        const { unmount } = render(
            <TooltipProvider>
                <SmartShiftCard shift={c.shift} variant={variant} groupColor={c.shift.group_id ?? undefined} isPast={c.shift.shift_date < '2026-10-01'} />
            </TooltipProvider>,
        );
        await expectDumps(`smart-shift-card-${variant}`, c.key);
        unmount();
    });
});
