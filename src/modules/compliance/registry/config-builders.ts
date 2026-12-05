/**
 * Rule set → engine config.
 *
 * Every app engine takes its numbers, enabled flags, tiers, and citations from
 * a config built here, and every config is built from a validated
 * `ComplianceRuleSet`. There is no default config: a missing set, rule or
 * parameter (on an enabled rule) throws `RuleSetError`, which the front door
 * turns into an UNCHECKED verdict.
 *
 * Phase 3: disabled rules (`enabled: false`) and retiered rules are honoured
 * across every engine (shape, V8, SQL, solver). Disabled rules carry zeroed
 * neutral placeholders in numeric config fields and are skipped by evaluators.
 */

import type { ShapeConfig } from '../shape/types';
import type { V8Config, V8ExtendedParams, V8ExtendedRuleId } from '../v8/types';
import type { RuleTier } from './types';
import {
    type ComplianceDecisionLayer,
    type ComplianceRuleSet,
    type RegisteredRuleId,
    type RuleParamsMap,
    RuleSetError,
    requireRuleEntry,
    validateRuleSetRules,
} from './param-schemas';

function checkedRuleSet(ruleSet: ComplianceRuleSet | null | undefined, engine: string): ComplianceRuleSet {
    if (!ruleSet || !ruleSet.rules) {
        throw new RuleSetError(`Cannot build ${engine} config: compliance rule set is missing`);
    }
    validateRuleSetRules(ruleSet.rules);
    return ruleSet;
}

/**
 * Resolve the effective citation for a rule, preferring a branch-specific
 * variant (`citationVariants[ruleId][variant]`) when present and falling back
 * to the rule's base `citations[ruleId]`.
 */
export function resolveRuleCitation(
    config: {
        citations?: Readonly<Record<string, string>>;
        citationVariants?: Readonly<Partial<Record<string, Readonly<Record<string, string>>>>>;
    },
    ruleId: string,
    variant?: string | null,
): string {
    if (variant) {
        const branch = config.citationVariants?.[ruleId]?.[variant];
        if (branch) return branch;
    }
    return config.citations?.[ruleId] ?? '';
}

function citationsOf(ruleSet: ComplianceRuleSet): Readonly<Record<string, string>> {
    const citations: Record<string, string> = {};
    for (const [id, entry] of Object.entries(ruleSet.rules)) {
        if (entry.citation) citations[id] = entry.citation;
    }
    return citations;
}

function citationVariantsOf(
    ruleSet: ComplianceRuleSet,
): Readonly<Record<string, Readonly<Record<string, string>>>> {
    const out: Record<string, Readonly<Record<string, string>>> = {};
    for (const [id, entry] of Object.entries(ruleSet.rules)) {
        if (entry.citation_variants && Object.keys(entry.citation_variants).length > 0) {
            out[id] = entry.citation_variants;
        }
    }
    return out;
}

function enabledRulesOf(ruleSet: ComplianceRuleSet): Readonly<Record<string, boolean>> {
    const out: Record<string, boolean> = {};
    for (const [id, entry] of Object.entries(ruleSet.rules)) {
        out[id] = entry.enabled;
    }
    return out;
}

function ruleTiersOf(ruleSet: ComplianceRuleSet): Readonly<Record<string, RuleTier>> {
    const out: Record<string, RuleTier> = {};
    for (const [id, entry] of Object.entries(ruleSet.rules)) {
        out[id] = entry.tier;
    }
    return out;
}

function ruleMetaOf(
    ruleSet: ComplianceRuleSet,
): Readonly<Record<string, { layer?: ComplianceDecisionLayer | null; decided_by?: string | null }>> {
    const out: Record<string, { layer?: ComplianceDecisionLayer | null; decided_by?: string | null }> = {};
    for (const [id, entry] of Object.entries(ruleSet.rules)) {
        if (entry.layer || entry.decided_by) {
            out[id] = { layer: entry.layer, decided_by: entry.decided_by };
        }
    }
    return out;
}

/**
 * Return validated params when a rule is enabled; when disabled, return the
 * caller's neutral zeroed placeholder (never an ICC default) because disabled
 * rules are skipped before their numeric slots are ever consulted.
 */
function paramsOrDisabled<K extends RegisteredRuleId>(
    ruleSet: ComplianceRuleSet,
    id: K,
    neutral: RuleParamsMap[K],
): RuleParamsMap[K] {
    const entry = requireRuleEntry(ruleSet, id);
    if (!entry.enabled) {
        return neutral;
    }
    return entry.params;
}

export function shapeConfigFromRuleSet(input: ComplianceRuleSet | null | undefined): ShapeConfig {
    const ruleSet = checkedRuleSet(input, 'shape');
    const maxDur = paramsOrDisabled(ruleSet, 'SHAPE_MAX_DURATION', { max_minutes: 0, security_max_minutes: 0 });
    const spread = paramsOrDisabled(ruleSet, 'SHAPE_SPREAD_GUARDRAIL', { max_spread_minutes: 0 });
    const ftMin = paramsOrDisabled(ruleSet, 'SHAPE_FT_MIN_DAY', { min_minutes: 0 });
    const breakWin = paramsOrDisabled(ruleSet, 'SHAPE_BREAK_WINDOW', { increment_minutes: 0 });
    const meal = paramsOrDisabled(ruleSet, 'SHAPE_MEAL_BREAK', { threshold_minutes: 0, min_minutes: 0 });
    const mealCeil = paramsOrDisabled(ruleSet, 'SHAPE_MEAL_BREAK_CEILING', { max_minutes: 0, ft_security_max_minutes: 0 });
    const mealTiming = paramsOrDisabled(ruleSet, 'SHAPE_MEAL_BREAK_TIMING', { latest_minutes: 0 });
    const minEng = paramsOrDisabled(ruleSet, 'SHAPE_MIN_ENGAGEMENT', { standard_minutes: 0, sunday_minutes: 0, training_minutes: 0 });
    const minEngPh = paramsOrDisabled(ruleSet, 'SHAPE_MIN_ENGAGEMENT_PH', { min_minutes: 0 });
    const rpInc = paramsOrDisabled(ruleSet, 'SHAPE_REST_PAUSE_INCREMENT', { increment_minutes: 0 });
    const rp1 = paramsOrDisabled(ruleSet, 'SHAPE_REST_PAUSE_1', { threshold_minutes: 0, duration_minutes: 0 });
    const rp2 = paramsOrDisabled(ruleSet, 'SHAPE_REST_PAUSE_2', { threshold_minutes: 0, total_duration_minutes: 0 });

    return {
        ft_min_ordinary_day_minutes: ftMin.min_minutes,
        max_shift_minutes: maxDur.max_minutes,
        security_max_shift_minutes: maxDur.security_max_minutes,
        max_spread_minutes: spread.max_spread_minutes,
        public_holiday_min_engagement_minutes: minEngPh.min_minutes,
        min_engagement_minutes: minEng.standard_minutes,
        min_engagement_sunday_minutes: minEng.sunday_minutes,
        min_engagement_training_minutes: minEng.training_minutes,
        break_window_increment_minutes: breakWin.increment_minutes,
        meal_break_threshold_minutes: meal.threshold_minutes,
        meal_break_min_minutes: meal.min_minutes,
        meal_break_max_minutes: mealCeil.max_minutes,
        ft_security_meal_break_max_minutes: mealCeil.ft_security_max_minutes,
        meal_break_latest_minutes: mealTiming.latest_minutes,
        rest_pause_increment_minutes: rpInc.increment_minutes,
        rest_pause_1_threshold_minutes: rp1.threshold_minutes,
        rest_pause_minutes: rp1.duration_minutes,
        rest_pause_2_threshold_minutes: rp2.threshold_minutes,
        rest_pause_2_total_minutes: rp2.total_duration_minutes,
        citations: citationsOf(ruleSet),
        citationVariants: citationVariantsOf(ruleSet),
        enabledRules: enabledRulesOf(ruleSet),
        ruleTiers: ruleTiersOf(ruleSet),
        ruleMeta: ruleMetaOf(ruleSet),
    };
}

const EXTENDED_RULE_IDS: readonly V8ExtendedRuleId[] = [
    'V8_OVERTIME_CAP',
    'V8_WEEKLY_REST',
    'V8_CONTINUOUS_CONTRACT',
    'V8_NIGHT_MEAL_BREAK',
    'V8_WEEKEND_DAYS_CAP',
    'V8_ROSTER_CHANGE_NOTICE',
    'V8_CONSECUTIVE_DAYS',
];

/** Each Phase 4 kind's params when the set enables it; null when it does not. */
function extendedParamsOf(ruleSet: ComplianceRuleSet): V8ExtendedParams {
    const out: Record<string, unknown> = {};
    for (const id of EXTENDED_RULE_IDS) {
        const entry = requireRuleEntry(ruleSet, id);
        out[id] = entry.enabled ? { ...entry.params } : null;
    }
    return out as V8ExtendedParams;
}

export function v8ConfigFromRuleSet(input: ComplianceRuleSet | null | undefined): V8Config {
    const ruleSet = checkedRuleSet(input, 'V8');
    const restGap = paramsOrDisabled(ruleSet, 'V8_MIN_REST_GAP', { min_minutes: 0, agreement_min_minutes: 0, multi_hire_min_minutes: 0 });
    const maxDaily = paramsOrDisabled(ruleSet, 'V8_MAX_DAILY_HOURS', { max_minutes: 0, security_max_minutes: 0 });
    const dailyMeal = paramsOrDisabled(ruleSet, 'V8_DAILY_MEAL_BREAK', { threshold_minutes: 0, min_minutes: 0 });
    const workdays = paramsOrDisabled(ruleSet, 'V8_20_IN_28', { max_workdays: 0, window_days: 0 });
    const streak = paramsOrDisabled(ruleSet, 'V8_STREAK_LIMIT', { max_consecutive_days: 0 });
    const visa = paramsOrDisabled(ruleSet, 'V8_STUDENT_VISA_LIMIT', { max_hours: 0, window_days: 0 });
    const ordAvg = paramsOrDisabled(ruleSet, 'V8_ORD_HOURS_AVG', {
        cycle_weeks: 0,
        weekly_limit_hours: 0,
        security_cycle_weeks: 0,
        security_weekly_limit_hours: 0,
    });
    const ordContracted = paramsOrDisabled(ruleSet, 'V8_ORD_HOURS_CONTRACTED', { window_days: 0 });
    const ordPeak = paramsOrDisabled(ruleSet, 'V8_ORD_HOURS_PEAK', { peak_window_days: [] });
    const ftDaysOff = paramsOrDisabled(ruleSet, 'V8_FT_DAYS_OFF', {
        enforce: false,
        pair_length_days: 0,
        min_observable_window_days: 0,
    });
    const splitSpread = paramsOrDisabled(ruleSet, 'V8_SPLIT_SHIFT_SPREAD', { max_spread_minutes: 0 });
    const casSecSpread = paramsOrDisabled(ruleSet, 'V8_CASUAL_SECURITY_SPREAD', { max_spread_minutes: 0 });
    const casSecEng = paramsOrDisabled(ruleSet, 'V8_CASUAL_SECURITY_ENGAGEMENT', { min_minutes: 0 });
    const maxEng = paramsOrDisabled(ruleSet, 'V8_MAX_DAILY_ENGAGEMENTS', { max_engagements: 0 });
    const splitGap = paramsOrDisabled(ruleSet, 'V8_SPLIT_SHIFT', { max_gap_minutes: 0 });
    const ftOnePerDay = paramsOrDisabled(ruleSet, 'FT_ONE_SHIFT_PER_DAY', { max_shifts: 0 });

    return {
        ord_avg_cycle_weeks: ordAvg.cycle_weeks,
        ord_avg_weekly_limit: ordAvg.weekly_limit_hours,
        security_ord_avg_cycle_weeks: ordAvg.security_cycle_weeks,
        security_ord_avg_weekly_limit: ordAvg.security_weekly_limit_hours,
        ord_contracted_window_days: ordContracted.window_days,
        ord_peak_window_days: [...ordPeak.peak_window_days],
        max_daily_hours: maxDaily.max_minutes / 60,
        security_max_daily_hours: maxDaily.security_max_minutes / 60,
        // The set's gap is the standard one. A caller that relaxes it (the
        // AutoScheduler's thresholds) lowers min_rest_gap_minutes only, and the
        // rest rule reads the difference as "relaxed".
        min_rest_gap_minutes: restGap.min_minutes,
        standard_rest_gap_minutes: restGap.min_minutes,
        agreement_rest_gap_minutes: restGap.agreement_min_minutes,
        multi_hire_min_rest_minutes: restGap.multi_hire_min_minutes,
        max_workdays_in_window: workdays.max_workdays,
        workdays_window_days: workdays.window_days,
        max_consecutive_days_flexi_pt: streak.max_consecutive_days,
        daily_meal_break_threshold_minutes: dailyMeal.threshold_minutes,
        daily_meal_break_min_minutes: dailyMeal.min_minutes,
        split_shift_spread_limit_minutes: splitSpread.max_spread_minutes,
        casual_security_spread_limit_minutes: casSecSpread.max_spread_minutes,
        casual_security_min_engagement_minutes: casSecEng.min_minutes,
        casual_max_daily_engagements: maxEng.max_engagements,
        split_shift_max_gap_minutes: splitGap.max_gap_minutes,
        student_visa_fortnightly_limit: visa.max_hours,
        student_visa_window_days: visa.window_days,
        enforce_ft_days_off: ftDaysOff.enforce,
        ft_days_off_pair_length_days: ftDaysOff.pair_length_days,
        ft_days_off_min_window_days: ftDaysOff.min_observable_window_days,
        ft_max_shifts_per_day: ftOnePerDay.max_shifts,
        extended: extendedParamsOf(ruleSet),
        citations: citationsOf(ruleSet),
        citationVariants: citationVariantsOf(ruleSet),
        enabledRules: enabledRulesOf(ruleSet),
        ruleTiers: ruleTiersOf(ruleSet),
        ruleMeta: ruleMetaOf(ruleSet),
    };
}
