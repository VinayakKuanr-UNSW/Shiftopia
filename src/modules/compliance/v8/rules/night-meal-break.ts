/**
 * V8_NIGHT_MEAL_BREAK — the longer break for night work (Vietnam Labour Code
 * 2019 Art 106, 109(1)).
 *
 * A candidate shift of at least `threshold_minutes` counts as night work when at
 * least `night_share_percent` of its minutes fall between `night_start_minute`
 * and `night_end_minute` (the window may cross midnight). The law does not say
 * when a mixed shift is night work; the share is that reading, flagged. A night
 * shift's scheduled breaks must total at least `min_minutes`. Vietnam's break
 * counts as working time, so the threshold is on the shift's full length.
 *
 * Mirrored in SQL by internal.compliance_evaluate_extended.
 */
import type { V8Hit, V8RuleEvaluator, V8Shift } from '../types';
import type { RuleParamsMap } from '../../registry/param-schemas';
import { MINUTES_PER_DAY, candidateShifts, scheduledShifts, shiftDateOf } from '../utils/calendar';
import { parseTimeToMinutes, shiftDurationMinutes } from '../utils/time';
import { mealBreakMinutes } from '../utils/meal-break';

type NightParams = RuleParamsMap['V8_NIGHT_MEAL_BREAK'];

/** Minutes of [start, start + length) inside the nightly window, on any of the days it touches. */
export function nightMinutes(startMinute: number, length: number, p: NightParams): number {
    const windowLength = (p.night_end_minute - p.night_start_minute + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    let total = 0;
    for (const day of [-1, 0, 1]) {
        const from = day * MINUTES_PER_DAY + p.night_start_minute;
        const to = from + windowLength;
        total += Math.max(0, Math.min(startMinute + length, to) - Math.max(startMinute, from));
    }
    return total;
}

export const nightMealBreakRule: V8RuleEvaluator = (ctx) => {
    const p = ctx.config.extended?.V8_NIGHT_MEAL_BREAK;
    if (!p) return [];
    for (const s of candidateShifts(scheduledShifts(ctx.shifts)) as V8Shift[]) {
        const length = shiftDurationMinutes(s.start_time, s.end_time);
        if (length < p.threshold_minutes) continue;
        const night = nightMinutes(parseTimeToMinutes(s.start_time), length, p);
        if (night * 100 < p.night_share_percent * length) continue;
        const breakMinutes = mealBreakMinutes(s, false, ctx.config);
        if (breakMinutes >= p.min_minutes) continue;
        const hit: V8Hit = {
            rule_id: 'V8_NIGHT_MEAL_BREAK',
            rule_name: 'Night Meal Break',
            status: 'BLOCKING',
            summary: `Night shift needs a ${p.min_minutes}-minute break`,
            details: `The ${length}-minute shift on ${shiftDateOf(s)} is night work (${night} minutes at night) and has ${breakMinutes} minutes of break; at least ${p.min_minutes} are required.`,
            affected_shifts: [s.id],
            blocking: true,
            calculation: { length_minutes: length, night_minutes: night, break_minutes: breakMinutes },
        };
        return [hit];
    }
    return [];
};
