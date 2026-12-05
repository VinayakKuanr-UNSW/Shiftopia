/**
 * V8_WEEKLY_REST and V8_CONTINUOUS_CONTRACT (Vietnam Labour Code 2019 Art 111;
 * Hong Kong Employment Ordinance s 17 and First Schedule para 2A).
 *
 * Weekly rest: each week (fixed weeks from `week_start_dow`, or with
 * `rolling_window` every 7-day period starting at a local midnight) that holds a
 * candidate's date must contain an unbroken stretch of at least
 * `min_rest_minutes` with no shift in it. Time before the first and after the
 * last rostered shift counts as rest. With `consent_waivable`, a
 * `work_on_rest_day` consent covering the candidate's date clears it; with
 * `continuous_contract_only`, the rule applies only while the employee holds
 * continuous-contract status (below).
 *
 * Continuous-contract status (the 468 rule): a week counts when the employee
 * worked `weekly_minutes` in it, or `four_week_minutes` across it and the three
 * weeks before. The employee holds the status for a week when that week and the
 * three before it all count (length of employment is not read: flagged). A
 * change warns when it makes any of the four weeks from the candidate's week
 * start or stop counting.
 *
 * Mirrored in SQL by internal.compliance_evaluate_extended.
 */
import type { V8Hit, V8RuleEvaluator, V8Shift } from '../types';
import type { RuleParamsMap } from '../../registry/param-schemas';
import {
    MINUTES_PER_DAY,
    addDays,
    candidateShifts,
    coveringConsent,
    dayStartMinute,
    minutesBetween,
    minutesByDate,
    scheduledShifts,
    shiftDateOf,
    shiftIdsOn,
    wallInterval,
    weekStart,
} from '../utils/calendar';

type StatusParams = RuleParamsMap['V8_CONTINUOUS_CONTRACT'];

/** Whether the week starting `ws` counts under the 468 rule. */
export function weekCounts(byDate: ReadonlyMap<string, number>, ws: string, p: StatusParams): boolean {
    return minutesBetween(byDate, ws, addDays(ws, 6)) >= p.weekly_minutes
        || minutesBetween(byDate, addDays(ws, -21), addDays(ws, 6)) >= p.four_week_minutes;
}

/** Continuous-contract status for the week holding `date`: it and the 3 before all count. */
export function holdsContinuousContract(byDate: ReadonlyMap<string, number>, date: string, p: StatusParams): boolean {
    const ws = weekStart(date, p.week_start_dow);
    return [0, 7, 14, 21].every(back => weekCounts(byDate, addDays(ws, -back), p));
}

/** The longest stretch in [from, to) with no shift in it, in minutes. */
export function longestRest(shifts: readonly V8Shift[], from: number, to: number): number {
    const spans = shifts
        .map(wallInterval)
        .filter(([a, b]) => b > from && a < to)
        .sort((x, y) => x[0] - y[0]);
    let cursor = from;
    let longest = 0;
    for (const [a, b] of spans) {
        longest = Math.max(longest, Math.max(a, from) - cursor);
        cursor = Math.max(cursor, Math.min(b, to));
    }
    return Math.max(longest, to - cursor);
}

export const weeklyRestRule: V8RuleEvaluator = (ctx) => {
    const p = ctx.config.extended?.V8_WEEKLY_REST;
    if (!p) return [];
    const shifts = scheduledShifts(ctx.shifts);
    const dates = [...new Set(candidateShifts(shifts).map(shiftDateOf))].sort();
    const status = ctx.config.extended?.V8_CONTINUOUS_CONTRACT ?? null;
    const byDate = minutesByDate(shifts);

    for (const date of dates) {
        // Without the status rule enabled, status cannot be known: the rule applies.
        if (p.continuous_contract_only && status && !holdsContinuousContract(byDate, date, status)) continue;
        if (p.consent_waivable && coveringConsent(ctx, 'work_on_rest_day', date, shiftIdsOn(shifts, date))) continue;

        const starts = p.rolling_window
            ? [6, 5, 4, 3, 2, 1, 0].map(back => addDays(date, -back))
            : [weekStart(date, p.week_start_dow)];
        for (const ws of starts) {
            const from = dayStartMinute(ws);
            const rest = longestRest(shifts, from, from + 7 * MINUTES_PER_DAY);
            if (rest >= p.min_rest_minutes) continue;
            const hit: V8Hit = {
                rule_id: 'V8_WEEKLY_REST',
                rule_name: 'Weekly Rest',
                status: 'BLOCKING',
                summary: 'No full weekly rest',
                details: `The 7 days from ${ws} have at most ${rest} minutes in a row without work; at least ${p.min_rest_minutes} are required.`,
                affected_shifts: shiftIdsOn(shifts, date),
                blocking: true,
                calculation: { window_start: ws, longest_rest_minutes: rest, required_minutes: p.min_rest_minutes },
            };
            return [hit];
        }
    }
    return [];
};

export const continuousContractRule: V8RuleEvaluator = (ctx) => {
    const p = ctx.config.extended?.V8_CONTINUOUS_CONTRACT;
    if (!p) return [];
    const shifts = scheduledShifts(ctx.shifts);
    const candidates = new Set(candidateShifts(shifts));
    const after = minutesByDate(shifts);
    const before = minutesByDate(shifts.filter(s => !candidates.has(s)));

    const weeks = new Set<string>();
    for (const s of candidates) {
        const ws = weekStart(shiftDateOf(s), p.week_start_dow);
        for (const ahead of [0, 7, 14, 21]) weeks.add(addDays(ws, ahead));
    }
    const flips = [...weeks].sort()
        .map(ws => ({ week: ws, was: weekCounts(before, ws, p), now: weekCounts(after, ws, p) }))
        .filter(f => f.was !== f.now);
    if (flips.length === 0) return [];

    const gained = flips.filter(f => f.now).map(f => f.week);
    const lost = flips.filter(f => !f.now).map(f => f.week);
    const hit: V8Hit = {
        rule_id: 'V8_CONTINUOUS_CONTRACT',
        rule_name: 'Continuous Contract Status',
        status: 'WARNING',
        summary: 'Changes which weeks count toward continuous-contract status',
        details: [
            gained.length > 0 ? `Weeks from ${gained.join(', ')} would start counting.` : '',
            lost.length > 0 ? `Weeks from ${lost.join(', ')} would stop counting.` : '',
        ].filter(Boolean).join(' '),
        affected_shifts: [...candidates].map(s => s.id),
        blocking: false,
        calculation: { gained, lost },
    };
    return [hit];
};
