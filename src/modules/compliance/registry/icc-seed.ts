/**
 * ICC Sydney Enterprise Agreement 2025 — Seed Definition (`ICC_SEED`)
 *
 * The one place ICC's numbers live in the app. They were moved here from the
 * Phase 1 runtime defaults and rule-file constants, which no longer exist.
 * Consumed by:
 *   - `scripts/gen-compliance-seed.mjs` (emits SQL seed statements)
 *   - unit / parity / characterisation tests
 *
 * NOT a runtime fallback: production engines MUST resolve a rule set from
 * the database and fail loudly (UNCHECKED) when one is absent.
 */

import { RULE_REGISTRY } from './rules';
import type { ComplianceRuleLayerInput } from './merge-layers';
import {
    type ComplianceRuleSet,
    type ComplianceRuleSetRules,
    type RegisteredRuleId,
    validateRuleSetRules,
} from './param-schemas';

export const ICC_RULE_SET_META = Object.freeze({
    id: '10000000-0000-4000-8000-000000000001',
    code: 'icc_sydney_ea_2025',
    name: 'ICC Sydney Enterprise Agreement 2025',
    instrument: 'ICC Sydney Enterprise Agreement 2025',
    jurisdiction: 'AU-NSW',
});

export interface OrgRuleSetMapping {
    id: string;
    organization_id: string;
    organization_code: string;
    rule_set_id: string;
    valid_from: string;
    valid_to: string | null;
}

/**
 * Organization → rule-set mappings seeded in Phase 2 (decisions A2, A3, H8).
 * Valid from 2024-01-01 (matches the public_holidays calendar & ordinary-hours
 * cycle anchor, covering ICC's earliest rate card 2025-01-01 and earliest
 * shift 2026-11-02), open-ended.
 */
export const ICC_ORG_MAPPINGS: readonly OrgRuleSetMapping[] = Object.freeze([
    {
        id: '10000000-0000-4000-8000-000000000101',
        organization_id: '00000000-0000-0000-0000-000000000001',
        organization_code: 'ICCSYD',
        rule_set_id: ICC_RULE_SET_META.id,
        valid_from: '2024-01-01',
        valid_to: null,
    },
    {
        id: '10000000-0000-4000-8000-000000000102',
        organization_id: 'd33e4259-1410-41cc-ab81-ab4f81c77318',
        organization_code: 'BCEC',
        rule_set_id: ICC_RULE_SET_META.id,
        valid_from: '2024-01-01',
        valid_to: null,
    },
]);

function ruleTier(id: RegisteredRuleId) {
    return RULE_REGISTRY[id].tier;
}

/**
 * The 38 ICC Sydney EA 2025 rules, constructed from the Phase 1 constants.
 * Validated immediately at module load against `RULE_PARAM_SCHEMAS`.
 */
const ICC_V1_ROWS = {
    // ── Layer 1: SHAPE (15 rules) ───────────────────────────────────────────
    SHAPE_VALID_RANGE: {
        enabled: true,
        tier: ruleTier('SHAPE_VALID_RANGE'),
        params: {},
        citation: '',
    },
    SHAPE_BREAK_EXCEEDS_SHIFT: {
        enabled: true,
        tier: ruleTier('SHAPE_BREAK_EXCEEDS_SHIFT'),
        params: {},
        citation: '',
    },
    SHAPE_MAX_DURATION: {
        enabled: true,
        tier: ruleTier('SHAPE_MAX_DURATION'),
        params: {
            max_minutes: 720,
            security_max_minutes: 720,
        },
        citation: 'ICC EBA cl 35.1(d)',
    },
    SHAPE_SPREAD_GUARDRAIL: {
        enabled: true,
        tier: ruleTier('SHAPE_SPREAD_GUARDRAIL'),
        params: {
            max_spread_minutes: 720, // house guideline, not cl 39.2
        },
        citation: 'ICC Sydney scheduling guideline',
    },
    SHAPE_FT_MIN_DAY: {
        enabled: true,
        tier: ruleTier('SHAPE_FT_MIN_DAY'),
        params: {
            min_minutes: 456, // 7.6h = 38h / 5
        },
        citation: 'ICC EBA cl 35.1(c)',
    },
    SHAPE_MIN_ENGAGEMENT: {
        enabled: true,
        tier: ruleTier('SHAPE_MIN_ENGAGEMENT'),
        params: {
            standard_minutes: 180,
            sunday_minutes: 240,
            training_minutes: 120,
        },
        citation: 'ICC EBA cl 12.4(c)/12.5(c)',
    },
    SHAPE_MIN_ENGAGEMENT_PH: {
        enabled: true,
        tier: ruleTier('SHAPE_MIN_ENGAGEMENT_PH'),
        params: {
            min_minutes: 240,
        },
        citation: 'ICC EBA cl 56.2',
    },
    SHAPE_BREAK_WINDOW: {
        enabled: true,
        tier: ruleTier('SHAPE_BREAK_WINDOW'),
        params: {
            increment_minutes: 15,
        },
        citation: 'ICC EBA cl 36.1',
    },
    SHAPE_MEAL_BREAK: {
        enabled: true,
        tier: ruleTier('SHAPE_MEAL_BREAK'),
        params: {
            threshold_minutes: 300,
            min_minutes: 30,
        },
        citation: 'ICC EBA cl 36.1',
    },
    SHAPE_MEAL_BREAK_CEILING: {
        enabled: true,
        tier: ruleTier('SHAPE_MEAL_BREAK_CEILING'),
        params: {
            max_minutes: 60,
            ft_security_max_minutes: 30,
        },
        citation: 'ICC EBA cl 36.1',
    },
    SHAPE_MEAL_BREAK_TIMING: {
        enabled: true,
        tier: ruleTier('SHAPE_MEAL_BREAK_TIMING'),
        params: {
            latest_minutes: 300,
        },
        citation: 'ICC EBA cl 36.2',
    },
    SHAPE_SECURITY_PAID_BREAK: {
        enabled: true,
        tier: ruleTier('SHAPE_SECURITY_PAID_BREAK'),
        params: {},
        citation: 'ICC EBA Sch 3 §3.2(a) / §5.3(a)',
    },
    SHAPE_REST_PAUSE_INCREMENT: {
        enabled: true,
        tier: ruleTier('SHAPE_REST_PAUSE_INCREMENT'),
        params: {
            increment_minutes: 15,
        },
        citation: 'ICC EBA cl 37.1 / cl 37.2',
    },
    SHAPE_REST_PAUSE_1: {
        enabled: true,
        tier: ruleTier('SHAPE_REST_PAUSE_1'),
        params: {
            threshold_minutes: 240,
            duration_minutes: 15,
        },
        citation: 'ICC EBA cl 37.1',
    },
    SHAPE_REST_PAUSE_2: {
        enabled: true,
        tier: ruleTier('SHAPE_REST_PAUSE_2'),
        params: {
            threshold_minutes: 480,
            total_duration_minutes: 30,
        },
        citation: 'ICC EBA cl 37.2',
    },

    // ── Layer 2: LABOUR (23 rules) ──────────────────────────────────────────
    V8_NO_OVERLAP: {
        enabled: true,
        tier: ruleTier('V8_NO_OVERLAP'),
        params: {},
        citation: '',
    },
    V8_LEAVE_CONFLICT: {
        enabled: true,
        tier: ruleTier('V8_LEAVE_CONFLICT'),
        params: {},
        citation: 'ICC EBA Part E',
    },
    V8_QUALIFICATIONS: {
        enabled: true,
        tier: ruleTier('V8_QUALIFICATIONS'),
        params: {},
        citation: 'ICC EBA cl 66 / cl 67',
    },
    V8_QUALIFICATION_EXPIRED: {
        enabled: true,
        tier: ruleTier('V8_QUALIFICATION_EXPIRED'),
        params: {},
        citation: 'ICC EBA cl 66 / cl 67',
    },
    V8_EMPLOYMENT_TARGET: {
        enabled: true,
        tier: ruleTier('V8_EMPLOYMENT_TARGET'),
        params: {},
        citation: '',
    },
    V8_MIN_REST_GAP: {
        enabled: true,
        tier: ruleTier('V8_MIN_REST_GAP'),
        params: {
            min_minutes: 600,
            agreement_min_minutes: 480, // cl 40.2, by written agreement
            multi_hire_min_minutes: 480, // cl 40.3
        },
        citation: 'ICC EBA cl 40.1',
    },
    V8_MAX_DAILY_HOURS: {
        enabled: true,
        tier: ruleTier('V8_MAX_DAILY_HOURS'),
        params: {
            max_minutes: 720,
            security_max_minutes: 720,
        },
        citation: 'ICC EBA cl 35.1(d)',
    },
    V8_SPLIT_SHIFT_SPREAD: {
        enabled: true,
        tier: ruleTier('V8_SPLIT_SHIFT_SPREAD'),
        params: {
            max_spread_minutes: 720,
        },
        citation: 'ICC EBA cl 39.2',
    },
    V8_CASUAL_SECURITY_SPREAD: {
        enabled: true,
        tier: ruleTier('V8_CASUAL_SECURITY_SPREAD'),
        params: {
            max_spread_minutes: 720,
        },
        citation: 'ICC EBA Sch 3 §5.3(g)',
    },
    V8_CASUAL_SECURITY_ENGAGEMENT: {
        enabled: true,
        tier: ruleTier('V8_CASUAL_SECURITY_ENGAGEMENT'),
        params: {
            min_minutes: 180,
        },
        citation: 'ICC EBA Sch 3 §5.3(g)',
    },
    V8_SPLIT_SHIFT: {
        enabled: true,
        tier: ruleTier('V8_SPLIT_SHIFT'),
        params: {
            max_gap_minutes: 180,
        },
        citation: 'ICC EBA cl 39.4',
    },
    V8_MULTI_HIRE_ELIGIBILITY: {
        enabled: true,
        tier: ruleTier('V8_MULTI_HIRE_ELIGIBILITY'),
        params: {},
        citation: 'ICC EBA cl 13.1(f)',
    },
    V8_MAX_DAILY_ENGAGEMENTS: {
        enabled: true,
        tier: ruleTier('V8_MAX_DAILY_ENGAGEMENTS'),
        params: {
            max_engagements: 2,
        },
        citation: 'ICC EBA cl 35.4(f)',
    },
    V8_DAILY_MEAL_BREAK: {
        enabled: true,
        tier: ruleTier('V8_DAILY_MEAL_BREAK'),
        params: {
            threshold_minutes: 300,
            min_minutes: 30,
        },
        citation: 'ICC EBA cl 36.1',
    },
    V8_20_IN_28: {
        enabled: true,
        tier: ruleTier('V8_20_IN_28'),
        params: {
            max_workdays: 20,
            window_days: 28,
        },
        citation: 'ICC EBA cl 35.1(e)',
    },
    V8_STREAK_LIMIT: {
        enabled: true,
        tier: ruleTier('V8_STREAK_LIMIT'),
        params: {
            max_consecutive_days: 10,
        },
        citation: 'ICC EBA cl 35.3(g)',
    },
    V8_STUDENT_VISA_LIMIT: {
        enabled: true,
        tier: ruleTier('V8_STUDENT_VISA_LIMIT'),
        params: {
            max_hours: 48,
            window_days: 14,
        },
        citation: 'Migration Act 1958 (Cth), visa condition 8105',
    },
    V8_ORD_HOURS_AVG: {
        enabled: true,
        tier: ruleTier('V8_ORD_HOURS_AVG'),
        params: {
            cycle_weeks: 4,
            weekly_limit_hours: 38,
            security_cycle_weeks: 8,
            security_weekly_limit_hours: 42, // 38 ordinary + 4 reasonable additional
        },
        citation: 'ICC EBA cl 35',
    },
    V8_ORD_HOURS_CONTRACTED: {
        enabled: true,
        tier: ruleTier('V8_ORD_HOURS_CONTRACTED'),
        params: {
            window_days: 7,
        },
        citation: 'ICC EBA cl 12.3(d)',
    },
    V8_ORD_HOURS_PEAK: {
        enabled: true,
        tier: ruleTier('V8_ORD_HOURS_PEAK'),
        params: {
            peak_window_days: [7, 14, 21],
        },
        citation: 'ICC EBA cl 35.1(a)',
    },
    V8_FT_DAYS_OFF: {
        enabled: true,
        tier: ruleTier('V8_FT_DAYS_OFF'),
        params: {
            enforce: false,
            pair_length_days: 2,
            min_observable_window_days: 14,
        },
        citation: 'ICC EBA cl 35.1(e)',
    },
    V8_AVAILABILITY_CONFLICT: {
        enabled: true,
        tier: ruleTier('V8_AVAILABILITY_CONFLICT'),
        params: {},
        citation: 'Roster preferences',
    },
    FT_ONE_SHIFT_PER_DAY: {
        enabled: true,
        tier: ruleTier('FT_ONE_SHIFT_PER_DAY'),
        params: {
            max_shifts: 1,
        },
        citation: 'ICC EBA cl 39.1',
    },
};

/**
 * The rule ids ICC's published v1 set holds rows for. The set is immutable, so a
 * rule registered later (Phase 4's kinds) has no row in it: the layer merge
 * fills it as disabled, exactly as `mergeRuleLayers` and SQL
 * `compliance_merge_rule_layers` do. The seed generator emits these rows only.
 */
export const ICC_V1_RULE_IDS: readonly RegisteredRuleId[] = Object.freeze(
    Object.keys(ICC_V1_ROWS) as RegisteredRuleId[],
);

const iccRules: ComplianceRuleSetRules = validateRuleSetRules({
    ...Object.fromEntries(
        (Object.keys(RULE_REGISTRY) as RegisteredRuleId[])
            .filter(id => !(id in ICC_V1_ROWS))
            .map(id => [id, { enabled: false, tier: ruleTier(id), params: {}, citation: '' }]),
    ),
    ...ICC_V1_ROWS,
});

const ICC_CITATION_VARIANTS: Partial<Record<RegisteredRuleId, Readonly<Record<string, string>>>> = {
    V8_ORD_HOURS_AVG: { security: 'ICC EBA Sch 3 §3.1(d)' },
    SHAPE_MEAL_BREAK: { ft_security: 'ICC EBA Sch 3 §3.2(a)', security: 'ICC EBA Sch 3 §5.3(a)' },
    SHAPE_MEAL_BREAK_CEILING: { ft_security: 'ICC EBA Sch 3 §3.2(a)', security: 'ICC EBA Sch 3 §5.3(a)' },
    SHAPE_MEAL_BREAK_TIMING: { ft_security: 'ICC EBA Sch 3 §3.2(b)', security: 'ICC EBA Sch 3 §5.3(b)' },
    V8_DAILY_MEAL_BREAK: { ft_security: 'ICC EBA Sch 3 §3.2(a)', security: 'ICC EBA Sch 3 §5.3(a)' },
    V8_MIN_REST_GAP: { agreement: 'ICC EBA cl 40.2', multi_hire: 'ICC EBA cl 40.3 / cl 13.1(f)' },
    V8_SPLIT_SHIFT_SPREAD: { salaried: 'EBA cl 39' },
    SHAPE_MAX_DURATION: { security: 'ICC EBA Sch 3 §3.1 / §5.3' },
    V8_MAX_DAILY_HOURS: { security: 'ICC EBA Sch 3 §3.1 / §5.3' },
};

const iccRulesWithVariants: ComplianceRuleSetRules = Object.freeze(
    Object.fromEntries(
        (Object.keys(iccRules) as RegisteredRuleId[]).map(id => [
            id,
            ICC_CITATION_VARIANTS[id]
                ? { ...iccRules[id], citation_variants: ICC_CITATION_VARIANTS[id] }
                : iccRules[id],
        ]),
    ) as unknown as ComplianceRuleSetRules,
);

export const ICC_SEED: ComplianceRuleSet = Object.freeze({
    ...ICC_RULE_SET_META,
    validFrom: '2024-01-01',
    validTo: null,
    rules: iccRulesWithVariants,
});

const ICC_STATUTE_OR_POLICY_IDS = new Set<string>([
    'V8_STUDENT_VISA_LIMIT',
    'SHAPE_SPREAD_GUARDRAIL',
    'V8_AVAILABILITY_CONFLICT',
]);

export const ICC_AGREEMENT_LAYER: ComplianceRuleLayerInput = Object.freeze({
    layer: 'agreement',
    code: 'icc_sydney_ea_2025',
    version: 1,
    rules: Object.fromEntries(
        ICC_V1_RULE_IDS
            .filter(id => !ICC_STATUTE_OR_POLICY_IDS.has(id))
            .map(id => [
                id,
                {
                    enabled: iccRules[id].enabled,
                    tier: iccRules[id].tier,
                    params: { ...iccRules[id].params },
                    citation: iccRules[id].citation,
                    citation_variants: ICC_CITATION_VARIANTS[id] ?? null,
                },
            ]),
    ),
});

export const ICC_POLICY_LAYER: ComplianceRuleLayerInput = Object.freeze<ComplianceRuleLayerInput>({
    layer: 'policy',
    code: 'icc_sydney_policy',
    version: 1,
    rules: {
        SHAPE_SPREAD_GUARDRAIL: {
            enabled: true,
            tier: 'WARNING',
            params: { max_spread_minutes: 720 },
            citation: 'ICC Sydney scheduling guideline',
            citation_variants: null,
        },
        V8_AVAILABILITY_CONFLICT: {
            enabled: true,
            tier: 'WARNING',
            params: {},
            citation: 'Roster preferences',
            citation_variants: null,
        },
    },
});

/**
 * Test helper: clone `ICC_SEED` with targeted rule/parameter overrides and
 * re-validate against `RULE_PARAM_SCHEMAS`.
 */
export function makeSyntheticRuleSet(
    ruleOverrides: Partial<{
        [K in RegisteredRuleId]: {
            enabled?: boolean;
            tier?: 'BLOCKING' | 'WARNING';
            params?: Partial<ComplianceRuleSetRules[K]['params']>;
            citation?: string;
        };
    }>,
    meta?: Partial<Pick<ComplianceRuleSet, 'id' | 'code' | 'name' | 'instrument' | 'jurisdiction'>>,
): ComplianceRuleSet {
    const merged: Record<string, unknown> = {};
    for (const id of Object.keys(ICC_SEED.rules) as RegisteredRuleId[]) {
        const base = ICC_SEED.rules[id];
        const ov = ruleOverrides[id];
        merged[id] = ov
            ? {
                enabled: ov.enabled ?? base.enabled,
                tier: ov.tier ?? base.tier,
                params: { ...base.params, ...(ov.params ?? {}) },
                citation: ov.citation ?? base.citation,
            }
            : { ...base, params: { ...base.params } };
    }
    return {
        id: meta?.id ?? '20000000-0000-4000-8000-000000000001',
        code: meta?.code ?? 'synthetic_test_set',
        name: meta?.name ?? 'Synthetic Test Rule Set',
        instrument: meta?.instrument ?? 'Synthetic Labour Code 2026',
        jurisdiction: meta?.jurisdiction ?? 'XX',
        validFrom: '2024-01-01',
        validTo: null,
        rules: validateRuleSetRules(merged),
    };
}
