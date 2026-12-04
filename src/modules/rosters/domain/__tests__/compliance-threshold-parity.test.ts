/**
 * Rosters ↔ Compliance threshold parity.
 *
 * Lives in `rosters/` (which may depend on `@/modules/compliance`) rather than
 * inside `compliance/` so the dependency stays strictly one-way (Phase 1 Step 3).
 */
import { describe, it, expect } from 'vitest';
import { ICC_V8_CONFIG } from '@/modules/compliance/testing';
import { MAX_SPLIT_SHIFT_GAP_MINUTES } from '../projections/utils/cost/split-shift-eligibility';
import { resolveRateSet } from '../projections/utils/cost/rate-schedule';

describe('rosters pricing ↔ compliance threshold parity', () => {
    // The card's caps and floors are pay terms (overtime, the paid minimum);
    // compliance reads its own from the rule set, so the two are no longer
    // compared. The split-shift gap is the one number pay still keeps a copy
    // of: it decides when the cl 28.4 allowance attaches (things-we-flag).
    it('split-shift allowance gap agrees with compliance cl 39.4 gap', () => {
        expect(MAX_SPLIT_SHIFT_GAP_MINUTES).toBe(ICC_V8_CONFIG.split_shift_max_gap_minutes);
    });

    it('resolves a payable, effective-dated split-shift allowance for the solver wire', () => {
        const cents2026 = Math.round(resolveRateSet('2026-01-01').allowances.splitShift * 100);
        expect(cents2026).toBeGreaterThan(0);
        expect(Number.isInteger(cents2026)).toBe(true);
        expect(Math.round(resolveRateSet('2027-01-01').allowances.splitShift * 100)).toBeGreaterThan(cents2026);
    });
});
