import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
    computeComplianceHistoryRange,
    getRegisteredRules,
    type ComplianceRuleSet,
} from '@/modules/compliance';
import { CompliancePanel, classifyBuckets, type UseCompliancePanelReturn } from '@/modules/compliance/ui';
import { ICC_SEED } from '@/modules/compliance/registry/icc-seed';

function makeRuleSet(
    code: string,
    overrides: Record<string, { enabled: boolean; params?: Record<string, unknown> }>,
): ComplianceRuleSet {
    const rules: ComplianceRuleSet['rules'] = { ...ICC_SEED.rules };
    for (const [id, spec] of Object.entries(overrides)) {
        rules[id] = {
            enabled: spec.enabled,
            tier: 'BLOCKING',
            params: spec.params ?? {},
            citation: `${code} citation`,
        };
    }
    return {
        ...ICC_SEED,
        code,
        name: code,
        rules,
    };
}

const BCEC_V2 = makeRuleSet('bcec_uca_2009_v2', {
    V8_STREAK_LIMIT: { enabled: false },
    V8_WEEKEND_DAYS_CAP: { enabled: true },
    V8_ROSTER_CHANGE_NOTICE: { enabled: true },
    V8_CONSECUTIVE_DAYS: { enabled: true },
});

const VN_STATUTE = makeRuleSet('vn_labour_code_2019', {
    V8_OVERTIME_CAP: { enabled: true },
    V8_WEEKLY_REST: { enabled: true },
    V8_NIGHT_MEAL_BREAK: { enabled: true },
});

const HK_STATUTE = makeRuleSet('hk_employment_ordinance', {
    V8_WEEKLY_REST: { enabled: true },
    V8_CONTINUOUS_CONTRACT: { enabled: true },
});

describe('flag #57: computeComplianceHistoryRange', () => {
    it('keeps the fast ±35d window for ICC and when no rule set is provided', () => {
        expect(computeComplianceHistoryRange('2026-07-15', 35, null)).toEqual({
            startDate: '2026-06-10',
            endDate: '2026-08-19',
        });
        expect(computeComplianceHistoryRange('2026-07-15', 35, ICC_SEED)).toEqual({
            startDate: '2026-06-10',
            endDate: '2026-08-19',
        });
        expect(computeComplianceHistoryRange('2026-07-15', 30, ICC_SEED, 14)).toEqual({
            startDate: '2026-06-15',
            endDate: '2026-07-29',
        });
    });

    it('widens to the full calendar year when V8_OVERTIME_CAP is enabled (Vietnam)', () => {
        expect(computeComplianceHistoryRange('2026-07-15', 35, VN_STATUTE)).toEqual({
            startDate: '2026-01-01',
            endDate: '2026-12-31',
        });
    });

    it('widens to -400d / +366d when BCEC v2 enables V8_CONSECUTIVE_DAYS and V8_WEEKEND_DAYS_CAP', () => {
        expect(computeComplianceHistoryRange('2026-12-10', 35, BCEC_V2)).toEqual({
            startDate: '2025-11-05',
            endDate: '2027-12-11',
        });
    });

    it('accepts V8Config.extended directly (used inside checkCompliance)', () => {
        expect(computeComplianceHistoryRange('2026-06-01', 28, {
            V8_OVERTIME_CAP: {
                normal_daily_minutes: 480,
                normal_weekly_minutes: 2880,
                max_daily_total_minutes: 720,
                max_daily_overtime_minutes: 240,
                max_monthly_overtime_minutes: 2400,
                max_annual_overtime_minutes: 12000,
                week_start_dow: 1,
                requires_consent: true,
            },
        })).toEqual({
            startDate: '2026-01-01',
            endDate: '2026-12-31',
        });
    });
});

describe('flag #59: opt-in rules in getRegisteredRules, classifyBuckets, and CompliancePanel', () => {
    const makeIdleHook = (ruleSet?: ComplianceRuleSet | null): UseCompliancePanelReturn => ({
        status: 'idle',
        result: null,
        error: null,
        warningsAcknowledged: false,
        canProceed: false,
        ruleSet,
        run: vi.fn(),
        acknowledgeWarnings: vi.fn(),
        markStale: vi.fn(),
        reset: vi.fn(),
    });

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('keeps ICC rule lists identical to the non-opt-in baseline', () => {
        const defaultIds = getRegisteredRules().map(r => r.id);
        const iccIds = getRegisteredRules(ICC_SEED).map(r => r.id);
        expect(iccIds).toEqual(defaultIds);
        expect(iccIds).not.toContain('V8_OVERTIME_CAP');
        expect(iccIds).not.toContain('V8_WEEKEND_DAYS_CAP');
        expect(classifyBuckets([], ICC_SEED).C.map(r => r.rule_id)).toEqual(
            classifyBuckets([]).C.map(r => r.rule_id),
        );
    });

    it('includes enabled BCEC v2 opt-in rules and omits disabled V8_STREAK_LIMIT', () => {
        const ids = getRegisteredRules(BCEC_V2).map(r => r.id);
        expect(ids).toContain('V8_WEEKEND_DAYS_CAP');
        expect(ids).toContain('V8_ROSTER_CHANGE_NOTICE');
        expect(ids).toContain('V8_CONSECUTIVE_DAYS');
        expect(ids).not.toContain('V8_STREAK_LIMIT');
        expect(ids).not.toContain('V8_OVERTIME_CAP');

        const passedIds = classifyBuckets([], BCEC_V2).C.map(r => r.rule_id);
        expect(passedIds).toContain('V8_WEEKEND_DAYS_CAP');
        expect(passedIds).toContain('V8_ROSTER_CHANGE_NOTICE');
        expect(passedIds).toContain('V8_CONSECUTIVE_DAYS');
        expect(passedIds).not.toContain('V8_STREAK_LIMIT');
    });

    it('renders enabled VN and HK opt-in rules in CompliancePanel idle preview', () => {
        const { rerender } = render(<CompliancePanel hook={makeIdleHook(VN_STATUTE)} />);
        expect(screen.getByText('OT')).toBeTruthy();
        expect(screen.getByText('WR')).toBeTruthy();
        expect(screen.getByText('NM')).toBeTruthy();
        expect(screen.queryByText('CC')).toBeNull();

        rerender(<CompliancePanel hook={makeIdleHook(HK_STATUTE)} />);
        expect(screen.getByText('WR')).toBeTruthy();
        expect(screen.getByText('CC')).toBeTruthy();
        expect(screen.queryByText('OT')).toBeNull();

        rerender(<CompliancePanel hook={makeIdleHook(BCEC_V2)} />);
        expect(screen.getByText('WD')).toBeTruthy();
        expect(screen.getByText('RN')).toBeTruthy();
        expect(screen.getByText('CD')).toBeTruthy();
    });
});
