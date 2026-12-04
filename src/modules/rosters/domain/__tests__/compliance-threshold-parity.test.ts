/**
 * Rosters ↔ Compliance threshold parity.
 *
 * Lives in `rosters/` (which may depend on `@/modules/compliance`) rather than
 * inside `compliance/` so the dependency stays strictly one-way (Phase 1 Step 3).
 */
import { describe, it, expect } from 'vitest';
import { ICC_DEFAULT_THRESHOLDS } from '@/modules/compliance';
import { ICC_V8_CONFIG } from '@/modules/compliance/testing';
import { ICC_SYDNEY_EA_LOADINGS } from '../projections/utils/cost/loadings';
import { MAX_SPLIT_SHIFT_GAP_MINUTES } from '../projections/utils/cost/split-shift-eligibility';
import { resolveRateSet } from '../projections/utils/cost/rate-schedule';

describe('rosters pricing ↔ compliance threshold parity', () => {
    it('ICC_SYDNEY_EA_LOADINGS matches ICC_DEFAULT_THRESHOLDS on all six shared thresholds', () => {
        expect({
            ordinaryDailyCapHours: ICC_SYDNEY_EA_LOADINGS.ordinaryDailyCapHours,
            securityOrdinaryCapHours: ICC_SYDNEY_EA_LOADINGS.securityOrdinaryCapHours,
            minEngagementMinutes: ICC_SYDNEY_EA_LOADINGS.minEngagementMinutes,
            minEngagementSundayMinutes: ICC_SYDNEY_EA_LOADINGS.minEngagementSundayMinutes,
            minEngagementPublicHolidayMinutes: ICC_SYDNEY_EA_LOADINGS.minEngagementPublicHolidayMinutes,
            minEngagementTrainingMinutes: ICC_SYDNEY_EA_LOADINGS.minEngagementTrainingMinutes,
        }).toEqual(ICC_DEFAULT_THRESHOLDS);
    });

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
