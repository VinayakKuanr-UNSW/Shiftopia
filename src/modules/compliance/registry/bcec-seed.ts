/**
 * Layered Seeds — AU Statute, ICC Agreement/Policy, BCEC 2009 Agreement/Policy
 *
 * Test and parity definitions mirroring the rows seeded in
 * `supabase/migrations/20261205100000_compliance_layers_lifecycle_merge.sql`.
 *
 * NOT a runtime fallback: production engines resolve from the database via
 * `fetchComplianceRuleSet` and fail loudly when absent.
 */

import type { ComplianceRuleSet } from './param-schemas';
import { type ComplianceRuleLayerInput, mergeRuleLayers } from './merge-layers';

export const AU_STATUTE_LAYER: ComplianceRuleLayerInput = Object.freeze<ComplianceRuleLayerInput>({
    layer: 'statute',
    code: 'au_statute_2025',
    version: 1,
    rules: {
        V8_STUDENT_VISA_LIMIT: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_hours: 48, window_days: 14 },
            citation: 'Migration Act 1958 (Cth), visa condition 8105',
            citation_variants: null,
        },
    },
});

export const BCEC_RULE_SET_META = Object.freeze({
    id: '10000000-0000-4000-8000-000000000002',
    code: 'bcec_uca_2009',
    name: 'BCEC Union Collective Agreement 2009',
    instrument: 'Brisbane Convention & Exhibition Centre Union Collective Agreement 2009',
    jurisdiction: 'AU-QLD-BNE',
});

export const BCEC_AGREEMENT_LAYER: ComplianceRuleLayerInput = Object.freeze<ComplianceRuleLayerInput>({
    layer: 'agreement',
    code: BCEC_RULE_SET_META.code,
    version: 1,
    rules: {
        SHAPE_MAX_DURATION: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_minutes: 720, security_max_minutes: 720 },
            citation: 'BCEC UCA 2009 cl 4.3(4) / cl 4.4(1)',
            citation_variants: { security: 'BCEC UCA 2009 Security MOA (b)' },
        },
        SHAPE_FT_MIN_DAY: {
            enabled: true,
            tier: 'BLOCKING',
            params: { min_minutes: 456 },
            citation: 'BCEC UCA 2009 cl 4.1(1)',
            citation_variants: null,
        },
        SHAPE_MIN_ENGAGEMENT: {
            enabled: true,
            tier: 'BLOCKING',
            params: { standard_minutes: 180, sunday_minutes: 180, training_minutes: 180 },
            citation: 'BCEC UCA 2009 cl 4.2(4) / cl 4.3(4) / cl 4.4(4)',
            citation_variants: null,
        },
        SHAPE_MIN_ENGAGEMENT_PH: {
            enabled: true,
            tier: 'BLOCKING',
            params: { min_minutes: 240 },
            citation: 'BCEC UCA 2009 cl 5.10(1)',
            citation_variants: null,
        },
        SHAPE_BREAK_WINDOW: {
            enabled: true,
            tier: 'BLOCKING',
            params: { increment_minutes: 1 },
            citation: 'BCEC UCA 2009 cl 4.6',
            citation_variants: null,
        },
        SHAPE_MEAL_BREAK: {
            enabled: true,
            tier: 'WARNING',
            params: { threshold_minutes: 360, min_minutes: 30 },
            citation: 'BCEC UCA 2009 cl 4.6(1)-(3)',
            citation_variants: { security: 'BCEC UCA 2009 Security MOA (d)' },
        },
        SHAPE_MEAL_BREAK_CEILING: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_minutes: 60, ft_security_max_minutes: 30 },
            citation: 'BCEC UCA 2009 cl 4.6(1)',
            citation_variants: { ft_security: 'BCEC UCA 2009 Security MOA (d)' },
        },
        SHAPE_MEAL_BREAK_TIMING: {
            enabled: true,
            tier: 'WARNING',
            params: { latest_minutes: 360 },
            citation: 'BCEC UCA 2009 cl 4.6(3)',
            citation_variants: null,
        },
        SHAPE_SECURITY_PAID_BREAK: {
            enabled: false,
            tier: 'BLOCKING',
            params: {},
            citation: 'Not in BCEC UCA 2009 (Security MOA (d) provides an unpaid 30-minute meal break)',
            citation_variants: null,
        },
        SHAPE_REST_PAUSE_INCREMENT: {
            enabled: true,
            tier: 'BLOCKING',
            params: { increment_minutes: 10 },
            citation: 'BCEC UCA 2009 cl 4.7(1)',
            citation_variants: null,
        },
        SHAPE_REST_PAUSE_1: {
            enabled: true,
            tier: 'BLOCKING',
            params: { threshold_minutes: 240, duration_minutes: 10 },
            citation: 'BCEC UCA 2009 cl 4.7(1)',
            citation_variants: null,
        },
        SHAPE_REST_PAUSE_2: {
            enabled: true,
            tier: 'BLOCKING',
            params: { threshold_minutes: 456, total_duration_minutes: 20 },
            citation: 'BCEC UCA 2009 cl 4.7(1)',
            citation_variants: null,
        },
        V8_LEAVE_CONFLICT: {
            enabled: true,
            tier: 'BLOCKING',
            params: {},
            citation: 'BCEC UCA 2009 Part 5',
            citation_variants: null,
        },
        V8_QUALIFICATIONS: {
            enabled: true,
            tier: 'BLOCKING',
            params: {},
            citation: 'BCEC UCA 2009 cl 2.9 / cl 2.10',
            citation_variants: null,
        },
        V8_QUALIFICATION_EXPIRED: {
            enabled: true,
            tier: 'BLOCKING',
            params: {},
            citation: 'BCEC UCA 2009 cl 2.9 / cl 2.10',
            citation_variants: null,
        },
        V8_MIN_REST_GAP: {
            enabled: true,
            tier: 'BLOCKING',
            params: { min_minutes: 600, agreement_min_minutes: 480, multi_hire_min_minutes: 480 },
            citation: 'BCEC UCA 2009 cl 4.10(1)',
            citation_variants: { multi_hire: 'BCEC UCA 2009 cl 2.4(e)' },
        },
        V8_MAX_DAILY_HOURS: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_minutes: 720, security_max_minutes: 720 },
            citation: 'BCEC UCA 2009 cl 4.3(4) / cl 4.4(1)',
            citation_variants: { security: 'BCEC UCA 2009 Security MOA (b)' },
        },
        V8_SPLIT_SHIFT_SPREAD: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_spread_minutes: 720 },
            citation: 'BCEC UCA 2009 cl 4.11',
            citation_variants: null,
        },
        V8_CASUAL_SECURITY_SPREAD: {
            enabled: false,
            tier: 'BLOCKING',
            params: {},
            citation: 'Not in BCEC UCA 2009',
            citation_variants: null,
        },
        V8_CASUAL_SECURITY_ENGAGEMENT: {
            enabled: false,
            tier: 'BLOCKING',
            params: {},
            citation: 'Not in BCEC UCA 2009',
            citation_variants: null,
        },
        V8_SPLIT_SHIFT: {
            enabled: false,
            tier: 'WARNING',
            params: {},
            citation: 'Not in BCEC UCA 2009 (cl 4.11 sets no maximum gap)',
            citation_variants: null,
        },
        V8_MULTI_HIRE_ELIGIBILITY: {
            enabled: true,
            tier: 'WARNING',
            params: {},
            citation: 'BCEC UCA 2009 cl 2.4',
            citation_variants: null,
        },
        V8_MAX_DAILY_ENGAGEMENTS: {
            enabled: false,
            tier: 'BLOCKING',
            params: {},
            citation: 'Not in BCEC UCA 2009 (cl 4.4(5) permits any number of casual shifts per day)',
            citation_variants: null,
        },
        V8_DAILY_MEAL_BREAK: {
            enabled: true,
            tier: 'WARNING',
            params: { threshold_minutes: 360, min_minutes: 30 },
            citation: 'BCEC UCA 2009 cl 4.6(2)-(3)',
            citation_variants: { security: 'BCEC UCA 2009 Security MOA (d)' },
        },
        V8_20_IN_28: {
            enabled: false,
            tier: 'BLOCKING',
            params: {},
            citation: 'Not in BCEC UCA 2009',
            citation_variants: null,
        },
        V8_STREAK_LIMIT: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_consecutive_days: 10 },
            citation: 'BCEC UCA 2009 cl 4.3(6)',
            citation_variants: null,
        },
        V8_ORD_HOURS_AVG: {
            enabled: true,
            tier: 'BLOCKING',
            params: {
                cycle_weeks: 4,
                weekly_limit_hours: 38,
                security_cycle_weeks: 4,
                security_weekly_limit_hours: 40.25,
            },
            citation: 'BCEC UCA 2009 cl 4.1(1)',
            citation_variants: { security: 'BCEC UCA 2009 Security MOA (c)' },
        },
        V8_ORD_HOURS_CONTRACTED: {
            enabled: true,
            tier: 'WARNING',
            params: { window_days: 7 },
            citation: 'BCEC UCA 2009 cl 4.2(2)',
            citation_variants: null,
        },
        V8_ORD_HOURS_PEAK: {
            enabled: true,
            tier: 'WARNING',
            params: { peak_window_days: [7, 14, 21] },
            citation: 'BCEC UCA 2009 cl 4.1(1)',
            citation_variants: null,
        },
        V8_FT_DAYS_OFF: {
            enabled: true,
            tier: 'WARNING',
            params: { enforce: false, pair_length_days: 2, min_observable_window_days: 14 },
            citation: 'BCEC UCA 2009 cl 4.1(2)',
            citation_variants: null,
        },
        FT_ONE_SHIFT_PER_DAY: {
            enabled: true,
            tier: 'BLOCKING',
            params: { max_shifts: 1 },
            citation: 'BCEC UCA 2009 cl 4.1(2)',
            citation_variants: null,
        },
    },
});

export const BCEC_POLICY_LAYER: ComplianceRuleLayerInput = Object.freeze<ComplianceRuleLayerInput>({
    layer: 'policy',
    code: 'bcec_policy',
    version: 1,
    rules: {
        SHAPE_SPREAD_GUARDRAIL: {
            enabled: true,
            tier: 'WARNING',
            params: { max_spread_minutes: 720 },
            citation: 'Venue scheduling guideline',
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

/** Merged BCEC effective rule set: AU Statute ∘ BCEC UCA 2009 ∘ BCEC Policy. */
export const BCEC_SEED: ComplianceRuleSet = Object.freeze({
    ...BCEC_RULE_SET_META,
    layer: 'agreement',
    status: 'published',
    version: 1,
    validFrom: '2024-01-01',
    validTo: null,
    rules: mergeRuleLayers([AU_STATUTE_LAYER, BCEC_AGREEMENT_LAYER, BCEC_POLICY_LAYER]),
});
