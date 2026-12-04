/**
 * Rule set → engine config.
 *
 * Every app engine takes its numbers from a config built here, and every
 * config is built from a validated `ComplianceRuleSet`. There is no default
 * config: a missing set, rule or parameter throws `RuleSetError`, which the
 * front door turns into an UNCHECKED verdict.
 *
 * Phase 2 reads parameters and citations only. A set that switches a rule off
 * or changes its tier is refused here, because no engine honours either yet
 * (Phase 3); silently ignoring the change would report a rule the set says
 * does not apply.
 */

import type { ShapeConfig } from '../shape/types';
import type { V8Config } from '../v8/types';
import { RULE_REGISTRY } from './rules';
import {
    type ComplianceRuleSet,
    type RegisteredRuleId,
    RuleSetError,
    requireRuleEntry,
    validateRuleSetRules,
} from './param-schemas';

function checkedRuleSet(ruleSet: ComplianceRuleSet | null | undefined, engine: string): ComplianceRuleSet {
    if (!ruleSet || !ruleSet.rules) {
        throw new RuleSetError(`Cannot build ${engine} config: compliance rule set is missing`);
    }
    validateRuleSetRules(ruleSet.rules);
    for (const id of Object.keys(RULE_REGISTRY) as RegisteredRuleId[]) {
        const entry = ruleSet.rules[id];
        if (!entry.enabled) {
            throw new RuleSetError(`Rule set "${ruleSet.code}" disables ${id}; disabling rules is not supported yet`);
        }
        if (entry.tier !== RULE_REGISTRY[id].tier) {
            throw new RuleSetError(
                `Rule set "${ruleSet.code}" sets ${id} to ${entry.tier}; changing a rule's tier is not supported yet`,
            );
        }
    }
    return ruleSet;
}

function citationsOf(ruleSet: ComplianceRuleSet): Readonly<Record<string, string>> {
    const citations: Record<string, string> = {};
    for (const [id, entry] of Object.entries(ruleSet.rules)) {
        if (entry.citation) citations[id] = entry.citation;
    }
    return citations;
}

export function shapeConfigFromRuleSet(input: ComplianceRuleSet | null | undefined): ShapeConfig {
    const ruleSet = checkedRuleSet(input, 'shape');
    const maxDur = requireRuleEntry(ruleSet, 'SHAPE_MAX_DURATION').params;
    const breakWin = requireRuleEntry(ruleSet, 'SHAPE_BREAK_WINDOW').params;
    const meal = requireRuleEntry(ruleSet, 'SHAPE_MEAL_BREAK').params;
    const mealCeil = requireRuleEntry(ruleSet, 'SHAPE_MEAL_BREAK_CEILING').params;
    const minEng = requireRuleEntry(ruleSet, 'SHAPE_MIN_ENGAGEMENT').params;
    const rp1 = requireRuleEntry(ruleSet, 'SHAPE_REST_PAUSE_1').params;
    const rp2 = requireRuleEntry(ruleSet, 'SHAPE_REST_PAUSE_2').params;

    return {
        ft_min_ordinary_day_minutes: requireRuleEntry(ruleSet, 'SHAPE_FT_MIN_DAY').params.min_minutes,
        max_shift_minutes: maxDur.max_minutes,
        security_max_shift_minutes: maxDur.security_max_minutes,
        max_spread_minutes: requireRuleEntry(ruleSet, 'SHAPE_SPREAD_GUARDRAIL').params.max_spread_minutes,
        public_holiday_min_engagement_minutes: requireRuleEntry(ruleSet, 'SHAPE_MIN_ENGAGEMENT_PH').params.min_minutes,
        min_engagement_minutes: minEng.standard_minutes,
        min_engagement_sunday_minutes: minEng.sunday_minutes,
        min_engagement_training_minutes: minEng.training_minutes,
        break_window_increment_minutes: breakWin.increment_minutes,
        meal_break_threshold_minutes: meal.threshold_minutes,
        meal_break_min_minutes: meal.min_minutes,
        meal_break_max_minutes: mealCeil.max_minutes,
        ft_security_meal_break_max_minutes: mealCeil.ft_security_max_minutes,
        meal_break_latest_minutes: requireRuleEntry(ruleSet, 'SHAPE_MEAL_BREAK_TIMING').params.latest_minutes,
        rest_pause_increment_minutes: requireRuleEntry(ruleSet, 'SHAPE_REST_PAUSE_INCREMENT').params.increment_minutes,
        rest_pause_1_threshold_minutes: rp1.threshold_minutes,
        rest_pause_minutes: rp1.duration_minutes,
        rest_pause_2_threshold_minutes: rp2.threshold_minutes,
        rest_pause_2_total_minutes: rp2.total_duration_minutes,
        citations: citationsOf(ruleSet),
    };
}

export function v8ConfigFromRuleSet(input: ComplianceRuleSet | null | undefined): V8Config {
    const ruleSet = checkedRuleSet(input, 'V8');
    const restGap = requireRuleEntry(ruleSet, 'V8_MIN_REST_GAP').params;
    const maxDaily = requireRuleEntry(ruleSet, 'V8_MAX_DAILY_HOURS').params;
    const dailyMeal = requireRuleEntry(ruleSet, 'V8_DAILY_MEAL_BREAK').params;
    const workdays = requireRuleEntry(ruleSet, 'V8_20_IN_28').params;
    const visa = requireRuleEntry(ruleSet, 'V8_STUDENT_VISA_LIMIT').params;
    const ordAvg = requireRuleEntry(ruleSet, 'V8_ORD_HOURS_AVG').params;
    const ftDaysOff = requireRuleEntry(ruleSet, 'V8_FT_DAYS_OFF').params;

    return {
        ord_avg_cycle_weeks: ordAvg.cycle_weeks,
        ord_avg_weekly_limit: ordAvg.weekly_limit_hours,
        security_ord_avg_cycle_weeks: ordAvg.security_cycle_weeks,
        security_ord_avg_weekly_limit: ordAvg.security_weekly_limit_hours,
        ord_contracted_window_days: requireRuleEntry(ruleSet, 'V8_ORD_HOURS_CONTRACTED').params.window_days,
        ord_peak_window_days: [...requireRuleEntry(ruleSet, 'V8_ORD_HOURS_PEAK').params.peak_window_days],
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
        max_consecutive_days_flexi_pt: requireRuleEntry(ruleSet, 'V8_STREAK_LIMIT').params.max_consecutive_days,
        daily_meal_break_threshold_minutes: dailyMeal.threshold_minutes,
        daily_meal_break_min_minutes: dailyMeal.min_minutes,
        split_shift_spread_limit_minutes: requireRuleEntry(ruleSet, 'V8_SPLIT_SHIFT_SPREAD').params.max_spread_minutes,
        casual_security_spread_limit_minutes: requireRuleEntry(ruleSet, 'V8_CASUAL_SECURITY_SPREAD').params.max_spread_minutes,
        casual_security_min_engagement_minutes: requireRuleEntry(ruleSet, 'V8_CASUAL_SECURITY_ENGAGEMENT').params.min_minutes,
        casual_max_daily_engagements: requireRuleEntry(ruleSet, 'V8_MAX_DAILY_ENGAGEMENTS').params.max_engagements,
        split_shift_max_gap_minutes: requireRuleEntry(ruleSet, 'V8_SPLIT_SHIFT').params.max_gap_minutes,
        student_visa_fortnightly_limit: visa.max_hours,
        student_visa_window_days: visa.window_days,
        enforce_ft_days_off: ftDaysOff.enforce,
        ft_days_off_pair_length_days: ftDaysOff.pair_length_days,
        ft_days_off_min_window_days: ftDaysOff.min_observable_window_days,
        citations: citationsOf(ruleSet),
    };
}
