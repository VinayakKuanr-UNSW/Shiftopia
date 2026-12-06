/**
 * Parameter liveness (compliance-module-phase-2-plan.md, Done-when 1, TS half).
 *
 * For every parameter in the rule set, a scenario judged under a synthetic set
 * that changes only that parameter gets a different verdict than under ICC's.
 * A threshold still hardcoded in an engine passes every ICC parity check
 * silently; this is the test that catches it.
 *
 * The path under test is the production one: rule set → config builder →
 * engine. The completeness guard fails when a parameter is added to the seed
 * without a case here.
 */
import { describe, it, expect } from 'vitest';
import { ICC_SEED, makeSyntheticRuleSet } from '../icc-seed';
import { shapeConfigFromRuleSet, v8ConfigFromRuleSet } from '../config-builders';
import type { ComplianceRuleSet } from '../param-schemas';
import { evaluateShiftShape } from '../../shape';
import type { ShapeInput } from '../../shape/types';
import type { V8Employee, V8RuleEvaluator, V8Shift } from '../../v8/types';
import { minRestGapRule } from '../../v8/rules/rest-requirements';
import { maxDailyHoursRule } from '../../v8/rules/daily-limits';
import { dailySpreadRule } from '../../v8/rules/daily-spread';
import { maxDailyEngagementsRule } from '../../v8/rules/max-daily-engagements';
import { splitShiftRule } from '../../v8/rules/split-shift';
import { dailyMealBreakRule } from '../../v8/rules/daily-meal-break';
import { maxWorkdayLimitsRule } from '../../v8/rules/consecutive-days';
import { studentVisaRule } from '../../v8/rules/student-visa';
import { ordinaryHoursAvgRule } from '../../v8/rules/ordinary-hours-avg';
import { ftDaysOffRule } from '../../v8/rules/ft-days-off';
import { ftOneShiftPerDayRule } from '../../v8/rules/ft-one-shift-per-day';
import { runHardValidation } from '../../prevalidation';
import { checkCompliance } from '../../api/checkCompliance';
import { runV8Compliance } from '../../v8/adapters/v1-to-v8';

type Overrides = Parameters<typeof makeSyntheticRuleSet>[0];

interface LivenessCase {
    /** `RULE_ID.param` as it appears in the seed. */
    param: string;
    /** The synthetic set's change. */
    change: Overrides;
    /** Set the baseline differs from ICC in, when ICC switches the rule's behaviour off. */
    baseline?: Overrides;
    /** The rule id whose hit appears under exactly one of the two sets. */
    ruleId: string;
    /** Run the engine under a rule set; return its hits. */
    run: (ruleSet: ComplianceRuleSet) => ReadonlyArray<{ rule_id: string; status: string }>;
}

// ── Shape scenarios ──────────────────────────────────────────────────────────

const WEDNESDAY = '2026-11-04';
const SUNDAY = '2026-11-08';
const CHRISTMAS = '2026-12-25';

/** ICC-lawful casual 8h: 09:00–17:30, 30m meal at 13:00, 30m paid rest pauses. */
const LAWFUL_8H: ShapeInput = {
    shift_date: WEDNESDAY,
    start_time: '09:00',
    end_time: '17:30',
    unpaid_break_minutes: 30,
    paid_break_minutes: 30,
    break_start: '13:00',
    break_end: '13:30',
    target_employment_type: 'Casual',
    jurisdiction: 'AU-NSW',
};

const NO_BREAK: Partial<ShapeInput> = { unpaid_break_minutes: 0, break_start: null, break_end: null };

const shape = (input: Partial<ShapeInput>) => (ruleSet: ComplianceRuleSet) =>
    evaluateShiftShape({ ...LAWFUL_8H, ...input }, shapeConfigFromRuleSet(ruleSet)).hits;

// ── V8 scenarios ─────────────────────────────────────────────────────────────

function employee(over: Partial<V8Employee> = {}): V8Employee {
    return {
        id: 'emp-1',
        name: 'Liveness',
        contract_type: 'CASUAL',
        contracted_weekly_hours: 0,
        skill_ids: [],
        license_ids: [],
        ...over,
    };
}

let seq = 0;
function shift(date: string, start: string, end: string, over: Partial<V8Shift> = {}): V8Shift {
    return {
        id: `s-${++seq}`,
        date,
        start_time: start,
        end_time: end,
        unpaid_break_minutes: 0,
        is_training: false,
        is_sunday: false,
        is_public_holiday: false,
        ...over,
    };
}

/** One `start`–`end` shift a day for `count` days from `first`, skipping the day offsets in `skip`. */
function days(first: string, count: number, start: string, end: string, skip: number[] = []): V8Shift[] {
    const out: V8Shift[] = [];
    const base = new Date(`${first}T00:00:00Z`);
    for (let i = 0; i < count; i++) {
        if (skip.includes(i)) continue;
        const d = new Date(base);
        d.setUTCDate(d.getUTCDate() + i);
        out.push(shift(d.toISOString().slice(0, 10), start, end));
    }
    return out;
}

const v8 = (rule: V8RuleEvaluator, emp: Partial<V8Employee>, shifts: V8Shift[]) =>
    (ruleSet: ComplianceRuleSet) =>
        rule({
            employee: employee(emp),
            shifts,
            config: v8ConfigFromRuleSet(ruleSet),
            reference_date: shifts[0].date ?? MON,
        });

const MON = '2026-06-01';
const TUE = '2026-06-02';
const ANCHORED = { ordinary_hours_cycle_anchor: MON };
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

// ── The cases ────────────────────────────────────────────────────────────────

const CASES: LivenessCase[] = [
    // Shape
    { param: 'SHAPE_MAX_DURATION.max_minutes', ruleId: 'SHAPE_MAX_DURATION',
        change: { SHAPE_MAX_DURATION: { params: { max_minutes: 450 } } }, run: shape({}) },
    { param: 'SHAPE_MAX_DURATION.security_max_minutes', ruleId: 'SHAPE_MAX_DURATION',
        change: { SHAPE_MAX_DURATION: { params: { security_max_minutes: 400 } } },
        run: shape({ is_security: true, unpaid_break_minutes: 0, paid_break_minutes: 60, end_time: '17:00' }) },
    { param: 'SHAPE_SPREAD_GUARDRAIL.max_spread_minutes', ruleId: 'SHAPE_SPREAD_GUARDRAIL',
        change: { SHAPE_SPREAD_GUARDRAIL: { params: { max_spread_minutes: 500 } } }, run: shape({}) },
    { param: 'SHAPE_FT_MIN_DAY.min_minutes', ruleId: 'SHAPE_FT_MIN_DAY',
        change: { SHAPE_FT_MIN_DAY: { params: { min_minutes: 500 } } },
        run: shape({ target_employment_type: 'FT' }) },
    { param: 'SHAPE_MIN_ENGAGEMENT.standard_minutes', ruleId: 'SHAPE_MIN_ENGAGEMENT',
        change: { SHAPE_MIN_ENGAGEMENT: { params: { standard_minutes: 240 } } },
        run: shape({ ...NO_BREAK, end_time: '12:00', paid_break_minutes: 0 }) },
    { param: 'SHAPE_MIN_ENGAGEMENT.sunday_minutes', ruleId: 'SHAPE_MIN_ENGAGEMENT',
        change: { SHAPE_MIN_ENGAGEMENT: { params: { sunday_minutes: 300 } } },
        run: shape({ ...NO_BREAK, shift_date: SUNDAY, is_sunday: true, end_time: '13:00', paid_break_minutes: 15 }) },
    { param: 'SHAPE_MIN_ENGAGEMENT.training_minutes', ruleId: 'SHAPE_MIN_ENGAGEMENT',
        change: { SHAPE_MIN_ENGAGEMENT: { params: { training_minutes: 150 } } },
        run: shape({ ...NO_BREAK, is_training: true, end_time: '11:00', paid_break_minutes: 0 }) },
    { param: 'SHAPE_MIN_ENGAGEMENT.public_holiday_minutes', ruleId: 'SHAPE_MIN_ENGAGEMENT',
        change: { SHAPE_MIN_ENGAGEMENT: { params: { public_holiday_minutes: 300 } } },
        run: shape({ ...NO_BREAK, shift_date: CHRISTMAS, is_public_holiday: true, end_time: '13:00', paid_break_minutes: 15 }) },
    { param: 'SHAPE_BREAK_WINDOW.increment_minutes', ruleId: 'SHAPE_BREAK_WINDOW',
        change: { SHAPE_BREAK_WINDOW: { params: { increment_minutes: 20 } } }, run: shape({}) },
    { param: 'SHAPE_MEAL_BREAK.threshold_minutes', ruleId: 'SHAPE_MEAL_BREAK',
        change: { SHAPE_MEAL_BREAK: { params: { threshold_minutes: 240 } } },
        run: shape({ ...NO_BREAK, end_time: '13:30', paid_break_minutes: 15 }) },
    { param: 'SHAPE_MEAL_BREAK.min_minutes', ruleId: 'SHAPE_MEAL_BREAK',
        change: { SHAPE_MEAL_BREAK: { params: { min_minutes: 45 } } }, run: shape({}) },
    { param: 'SHAPE_MEAL_BREAK_CEILING.max_minutes', ruleId: 'SHAPE_MEAL_BREAK_CEILING',
        change: { SHAPE_MEAL_BREAK_CEILING: { params: { max_minutes: 45 } } },
        run: shape({ end_time: '18:00', unpaid_break_minutes: 60, break_end: '14:00' }) },
    { param: 'SHAPE_MEAL_BREAK_CEILING.ft_security_max_minutes', ruleId: 'SHAPE_MEAL_BREAK_CEILING',
        change: { SHAPE_MEAL_BREAK_CEILING: { params: { ft_security_max_minutes: 15 } } },
        run: shape({ target_employment_type: 'FT', is_security: true, end_time: '17:00', unpaid_break_minutes: 0, paid_break_minutes: 60 }) },
    { param: 'SHAPE_MEAL_BREAK_TIMING.latest_minutes', ruleId: 'SHAPE_MEAL_BREAK_TIMING',
        change: { SHAPE_MEAL_BREAK_TIMING: { params: { latest_minutes: 200 } } }, run: shape({}) },
    { param: 'SHAPE_REST_PAUSES.increment_minutes', ruleId: 'SHAPE_REST_PAUSES',
        change: { SHAPE_REST_PAUSES: { params: { increment_minutes: 20 } } }, run: shape({}) },
    { param: 'SHAPE_REST_PAUSES.tier1_threshold_minutes', ruleId: 'SHAPE_REST_PAUSES',
        change: { SHAPE_REST_PAUSES: { params: { tier1_threshold_minutes: 180 } } },
        run: shape({ ...NO_BREAK, end_time: '12:30', paid_break_minutes: 0 }) },
    { param: 'SHAPE_REST_PAUSES.tier1_duration_minutes', ruleId: 'SHAPE_REST_PAUSES',
        change: { SHAPE_REST_PAUSES: { params: { tier1_duration_minutes: 30 } } },
        run: shape({ ...NO_BREAK, end_time: '13:00', paid_break_minutes: 15 }) },
    { param: 'SHAPE_REST_PAUSES.tier2_threshold_minutes', ruleId: 'SHAPE_REST_PAUSES',
        change: { SHAPE_REST_PAUSES: { params: { tier2_threshold_minutes: 420 } } },
        run: shape({ end_time: '17:00', paid_break_minutes: 15 }) },
    { param: 'SHAPE_REST_PAUSES.tier2_total_minutes', ruleId: 'SHAPE_REST_PAUSES',
        change: { SHAPE_REST_PAUSES: { params: { tier2_total_minutes: 45 } } }, run: shape({}) },

    // V8
    { param: 'V8_MIN_REST_GAP.min_minutes', ruleId: 'V8_MIN_REST_GAP',
        change: { V8_MIN_REST_GAP: { params: { min_minutes: 720 } } },
        run: v8(minRestGapRule, {}, [shift(MON, '09:00', '17:00'), shift(TUE, '04:00', '08:00')]) },
    { param: 'V8_MIN_REST_GAP.multi_hire_min_minutes', ruleId: 'V8_MIN_REST_GAP',
        change: { V8_MIN_REST_GAP: { params: { multi_hire_min_minutes: 570 } } },
        run: v8(minRestGapRule, {}, [shift(MON, '09:00', '17:00'), shift(TUE, '02:00', '08:00', { shift_type: 'MULTI_HIRE' })]) },
    { param: 'V8_MAX_DAILY_HOURS.max_minutes', ruleId: 'V8_MAX_DAILY_HOURS',
        change: { V8_MAX_DAILY_HOURS: { params: { max_minutes: 600 } } },
        run: v8(maxDailyHoursRule, {}, [shift(MON, '08:00', '19:00')]) },
    { param: 'V8_MAX_DAILY_HOURS.security_max_minutes', ruleId: 'V8_MAX_DAILY_HOURS',
        change: { V8_MAX_DAILY_HOURS: { params: { security_max_minutes: 600 } } },
        run: v8(maxDailyHoursRule, { is_security_role: true }, [shift(MON, '08:00', '19:00')]) },
    { param: 'V8_SPLIT_SHIFT_SPREAD.max_spread_minutes', ruleId: 'V8_SPLIT_SHIFT_SPREAD',
        change: { V8_SPLIT_SHIFT_SPREAD: { params: { max_spread_minutes: 420 } } },
        run: v8(dailySpreadRule, { contract_type: 'PART_TIME' }, [shift(MON, '08:00', '12:00'), shift(MON, '14:00', '18:00')]) },
    { param: 'V8_CASUAL_SECURITY_SPREAD.max_spread_minutes', ruleId: 'V8_CASUAL_SECURITY_SPREAD',
        change: { V8_CASUAL_SECURITY_SPREAD: { params: { max_spread_minutes: 540 } } },
        run: v8(dailySpreadRule, { is_security_role: true }, [shift(MON, '08:00', '12:00'), shift(MON, '14:00', '18:00')]) },
    { param: 'V8_CASUAL_SECURITY_ENGAGEMENT.min_minutes', ruleId: 'V8_CASUAL_SECURITY_ENGAGEMENT',
        change: { V8_CASUAL_SECURITY_ENGAGEMENT: { params: { min_minutes: 300 } } },
        run: v8(dailySpreadRule, { is_security_role: true }, [shift(MON, '08:00', '12:00'), shift(MON, '14:00', '18:00')]) },
    { param: 'V8_MAX_DAILY_ENGAGEMENTS.max_engagements', ruleId: 'V8_MAX_DAILY_ENGAGEMENTS',
        change: { V8_MAX_DAILY_ENGAGEMENTS: { params: { max_engagements: 1 } } },
        run: v8(maxDailyEngagementsRule, {}, [shift(MON, '08:00', '12:00'), shift(MON, '14:00', '18:00')]) },
    { param: 'V8_SPLIT_SHIFT.max_gap_minutes', ruleId: 'V8_SPLIT_SHIFT',
        change: { V8_SPLIT_SHIFT: { params: { max_gap_minutes: 60 } } },
        run: v8(splitShiftRule, { contract_type: 'PART_TIME' }, [shift(MON, '08:00', '12:00'), shift(MON, '14:00', '18:00')]) },
    { param: 'V8_DAILY_MEAL_BREAK.threshold_minutes', ruleId: 'V8_DAILY_MEAL_BREAK',
        change: { V8_DAILY_MEAL_BREAK: { params: { threshold_minutes: 240 } } },
        run: v8(dailyMealBreakRule, {}, [shift(MON, '08:00', '10:00'), shift(MON, '10:15', '12:45')]) },
    { param: 'V8_DAILY_MEAL_BREAK.min_minutes', ruleId: 'V8_DAILY_MEAL_BREAK',
        change: { V8_DAILY_MEAL_BREAK: { params: { min_minutes: 45 } } },
        run: v8(dailyMealBreakRule, {}, [shift(MON, '08:00', '11:00'), shift(MON, '11:30', '14:30')]) },
    { param: 'V8_20_IN_28.max_workdays', ruleId: 'V8_20_IN_28',
        change: { V8_20_IN_28: { params: { max_workdays: 14 } } },
        run: v8(maxWorkdayLimitsRule, {}, days(MON, 15, '09:00', '13:00')) },
    { param: 'V8_20_IN_28.window_days', ruleId: 'V8_20_IN_28',
        change: { V8_20_IN_28: { params: { window_days: 36 } } },
        // 21 workdays over 36 days (days 0–9 and 21–35): no 28-day window holds more than 20.
        run: v8(maxWorkdayLimitsRule, {}, days(MON, 36, '09:00', '13:00', range(11).map(i => i + 10))) },
    { param: 'V8_STREAK_LIMIT.max_consecutive_days', ruleId: 'V8_STREAK_LIMIT',
        change: { V8_STREAK_LIMIT: { params: { max_consecutive_days: 7 } } },
        run: v8(maxWorkdayLimitsRule, { contract_type: 'FLEXI_PART_TIME' }, days(MON, 8, '09:00', '13:00')) },
    { param: 'V8_STUDENT_VISA_LIMIT.max_hours', ruleId: 'V8_STUDENT_VISA_LIMIT',
        change: { V8_STUDENT_VISA_LIMIT: { params: { max_hours: 36 } } },
        run: v8(studentVisaRule, { is_student_visa: true }, days(MON, 5, '09:00', '17:00')) },
    { param: 'V8_STUDENT_VISA_LIMIT.window_days', ruleId: 'V8_STUDENT_VISA_LIMIT',
        change: { V8_STUDENT_VISA_LIMIT: { params: { window_days: 21 } } },
        // 8h every third day: no 14-day window passes 40h; a 21-day window holds 56h.
        run: v8(studentVisaRule, { is_student_visa: true }, days(MON, 19, '09:00', '17:00', range(19).filter(i => i % 3 !== 0))) },
    { param: 'V8_ORD_HOURS_AVG.cycle_weeks', ruleId: 'V8_ORD_HOURS_AVG',
        change: { V8_ORD_HOURS_AVG: { params: { cycle_weeks: 1 } } },
        run: v8(ordinaryHoursAvgRule, ANCHORED, days(MON, 7, '09:00', '16:00')) },
    { param: 'V8_ORD_HOURS_AVG.weekly_limit_hours', ruleId: 'V8_ORD_HOURS_AVG',
        change: { V8_ORD_HOURS_AVG: { params: { weekly_limit_hours: 10 } } },
        run: v8(ordinaryHoursAvgRule, ANCHORED, days(MON, 7, '09:00', '16:00')) },
    { param: 'V8_ORD_HOURS_AVG.security_cycle_weeks', ruleId: 'V8_ORD_HOURS_AVG',
        change: { V8_ORD_HOURS_AVG: { params: { security_cycle_weeks: 1 } } },
        run: v8(ordinaryHoursAvgRule, { ...ANCHORED, contract_type: 'FULL_TIME', is_security_role: true }, days(MON, 7, '08:00', '19:00')) },
    { param: 'V8_ORD_HOURS_AVG.security_weekly_limit_hours', ruleId: 'V8_ORD_HOURS_AVG',
        change: { V8_ORD_HOURS_AVG: { params: { security_weekly_limit_hours: 9 } } },
        run: v8(ordinaryHoursAvgRule, { ...ANCHORED, contract_type: 'FULL_TIME', is_security_role: true }, days(MON, 7, '08:00', '19:00')) },
    { param: 'V8_ORD_HOURS_CONTRACTED.window_days', ruleId: 'V8_ORD_HOURS_CONTRACTED',
        change: { V8_ORD_HOURS_CONTRACTED: { params: { window_days: 28 } } },
        run: v8(ordinaryHoursAvgRule, { ...ANCHORED, contract_type: 'PART_TIME', contracted_weekly_hours: 20 }, days(MON, 3, '09:00', '17:00')) },
    { param: 'V8_ORD_HOURS_PEAK.peak_window_days', ruleId: 'V8_ORD_HOURS_PEAK',
        change: { V8_ORD_HOURS_PEAK: { params: { peak_window_days: [28] } } },
        run: v8(ordinaryHoursAvgRule, ANCHORED, days(MON, 5, '09:00', '17:00')) },
    { param: 'V8_FT_DAYS_OFF.enforce', ruleId: 'V8_FT_DAYS_OFF',
        change: { V8_FT_DAYS_OFF: { params: { enforce: true } } },
        run: v8(ftDaysOffRule, { contract_type: 'FULL_TIME' }, days(MON, 14, '09:00', '17:00')) },
    { param: 'V8_FT_DAYS_OFF.pair_length_days', ruleId: 'V8_FT_DAYS_OFF',
        baseline: { V8_FT_DAYS_OFF: { params: { enforce: true } } },
        change: { V8_FT_DAYS_OFF: { params: { enforce: true, pair_length_days: 3 } } },
        // Mon–Fri on, two weekends off, back on the third Monday.
        run: v8(ftDaysOffRule, { contract_type: 'FULL_TIME' }, days(MON, 15, '09:00', '17:00', [5, 6, 12, 13])) },
    { param: 'V8_FT_DAYS_OFF.min_observable_window_days', ruleId: 'V8_FT_DAYS_OFF',
        baseline: { V8_FT_DAYS_OFF: { params: { enforce: true } } },
        change: { V8_FT_DAYS_OFF: { params: { enforce: true, min_observable_window_days: 7 } } },
        run: v8(ftDaysOffRule, { contract_type: 'FULL_TIME' }, days(MON, 10, '09:00', '17:00')) },
    { param: 'FT_ONE_SHIFT_PER_DAY.max_shifts', ruleId: 'FT_ONE_SHIFT_PER_DAY',
        change: { FT_ONE_SHIFT_PER_DAY: { params: { max_shifts: 2 } } },
        run: v8(ftOneShiftPerDayRule, { contract_type: 'FULL_TIME' }, [
            shift(MON, '07:00', '11:00', { target_employment_type: 'FT', is_candidate: false }),
            shift(MON, '13:00', '17:00', { target_employment_type: 'FT', is_candidate: true }),
        ]) },
];

/** Parameters no TS engine reads, and why. */
const NOT_IN_TS: Record<string, string> = {};

/** Parameters applied by a caller rather than a rule; each has its own test below. */
const OWN_TEST = ['V8_MIN_REST_GAP.agreement_min_minutes'];

const verdict = (hits: ReadonlyArray<{ rule_id: string; status: string }>) =>
    [...new Set(hits.map(h => `${h.rule_id}:${h.status}`))].sort();

describe('every rule-set parameter is live in the TS engines', () => {
    it('has a case for every seeded parameter', () => {
        const seeded = Object.entries(ICC_SEED.rules).flatMap(([id, entry]) =>
            Object.keys(entry.params).map(p => `${id}.${p}`));
        const covered = new Set([...CASES.map(c => c.param), ...Object.keys(NOT_IN_TS), ...OWN_TEST]);
        expect(seeded.filter(p => !covered.has(p))).toEqual([]);
        expect([...covered].filter(p => !seeded.includes(p))).toEqual([]);
    });

    it.each(CASES.map(c => [c.param, c] as const))('%s changes the verdict', (_param, c) => {
        const base = c.baseline ? makeSyntheticRuleSet(c.baseline) : ICC_SEED;
        const changed = makeSyntheticRuleSet({ ...c.baseline, ...c.change });

        const before = verdict(c.run(base));
        const after = verdict(c.run(changed));

        expect(after).not.toEqual(before);
        const onlyOne = [...before, ...after].filter(v => before.includes(v) !== after.includes(v));
        expect(onlyOne.some(v => v.startsWith(`${c.ruleId}:`))).toBe(true);
    });
});

describe('V8_MIN_REST_GAP.agreement_min_minutes', () => {
    // 9h between days: under ICC's 10h standard, within its 8h agreed break.
    const restGap = (ruleSet: ComplianceRuleSet, agreement: boolean) => runV8Compliance(
        {
            employee_id: 'emp-1',
            action_type: 'assign',
            existing_shifts: [{ shift_date: MON, start_time: '09:00', end_time: '17:00' }],
            candidate_shift: { shift_date: TUE, start_time: '02:00', end_time: '08:00' },
            rest_gap_agreement: agreement,
        },
        v8ConfigFromRuleSet(ruleSet),
        employee(),
    ).then(r => r.results.some(h => h.rule_id === 'V8_MIN_REST_GAP'));

    it('a written agreement applies the set\'s reduced break, and changing it changes the verdict', async () => {
        const longerAgreed = makeSyntheticRuleSet({ V8_MIN_REST_GAP: { params: { agreement_min_minutes: 570 } } });

        expect(await restGap(ICC_SEED, false)).toBe(true);
        expect(await restGap(ICC_SEED, true)).toBe(false);
        expect(await restGap(longerAgreed, true)).toBe(true);
    });
});

describe('the front door judges by the request rule set', () => {
    const facts = {
        shiftDate: WEDNESDAY,
        startTime: '09:00',
        endTime: '12:00',
        targetEmploymentType: 'Casual' as const,
    };
    const create = (ruleSet: ComplianceRuleSet) => checkCompliance.sync({
        ruleSet, stage: 'create', changes: [{ employeeId: '', gains: [facts], loses: [] }],
    });

    it('a longer minimum engagement blocks a 3h shift that ICC passes', () => {
        const stricter = makeSyntheticRuleSet({ SHAPE_MIN_ENGAGEMENT: { params: { standard_minutes: 240 } } });

        expect(create(ICC_SEED).hits.some(h => h.ruleId === 'SHAPE_MIN_ENGAGEMENT')).toBe(false);
        expect(create(stricter).hits.some(h => h.ruleId === 'SHAPE_MIN_ENGAGEMENT')).toBe(true);
    });

    it('a hit carries the citation of the set that produced it', () => {
        const cited = makeSyntheticRuleSet({
            SHAPE_MIN_ENGAGEMENT: { params: { standard_minutes: 240 }, citation: 'Synthetic Code s 4.2' },
        });
        const result = create(cited);

        expect(result.hits.find(h => h.ruleId === 'SHAPE_MIN_ENGAGEMENT')?.citation).toBe('Synthetic Code s 4.2');
        expect(result.ruleSetCode).toBe(cited.code);
    });
});

describe('Add Shift pre-check (runHardValidation) reads FT_ONE_SHIFT_PER_DAY from the rule set', () => {
    const baseInput = {
        shift_date: '2027-06-01',
        start_time: '14:00',
        end_time: '18:00',
        employee_id: 'emp-ft-1',
        target_employment_type: 'FT',
        current_time: new Date('2027-05-01T09:00:00'),
        existing_shifts: [
            { shift_date: '2027-06-01', start_time: '07:00', end_time: '11:00' },
        ],
    };

    it('blocks a second same-day shift under max_shifts = 1 and allows it under max_shifts = 2 or disabled', () => {
        const iccRes = runHardValidation({ ...baseInput, rule_set: ICC_SEED });
        expect(iccRes.passed).toBe(false);
        expect(iccRes.errors.some(e => e.rule === 'FT_ONE_SHIFT_PER_DAY')).toBe(true);

        const twoAllowed = makeSyntheticRuleSet({ FT_ONE_SHIFT_PER_DAY: { params: { max_shifts: 2 } } });
        const twoRes = runHardValidation({ ...baseInput, rule_set: twoAllowed });
        expect(twoRes.passed).toBe(true);

        const disabled = makeSyntheticRuleSet({ FT_ONE_SHIFT_PER_DAY: { enabled: false } });
        const disabledRes = runHardValidation({ ...baseInput, rule_set: disabled });
        expect(disabledRes.passed).toBe(true);

        const cited = makeSyntheticRuleSet({ FT_ONE_SHIFT_PER_DAY: { citation: 'Synthetic FT cl 9.9' } });
        const citedRes = runHardValidation({ ...baseInput, rule_set: cited });
        expect(citedRes.errors.find(e => e.rule === 'FT_ONE_SHIFT_PER_DAY')?.message).toContain('Synthetic FT cl 9.9');
    });
});
