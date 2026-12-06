/**
 * V8_OVERTIME_CAP — overtime needs consent and stays within caps (Vietnam Labour
 * Code 2019 Art 105, 107; the numbers come from the rule set).
 *
 * What counts as overtime, for compliance (not pay's overtime threshold):
 *   - on each date, the minutes past `normal_daily_minutes`;
 *   - in each week, the normal minutes (each day's, up to the normal day) past
 *     `normal_weekly_minutes`, counted on the week's last worked date.
 * Months and years are calendar ones, by the shift's local date.
 *
 * One hit at most, for the first candidate date that fails, checking in order:
 * consent, the daily caps, the month, the year. Mirrored in SQL by
 * internal.compliance_evaluate_extended.
 */
import type { V8Hit, V8RuleEvaluator, V8Shift } from '../types';
import type { RuleParamsMap } from '../../registry/param-schemas';
import {
    addDays,
    candidateShifts,
    coveringConsent,
    minutesByDate,
    scheduledShifts,
    shiftDateOf,
    shiftIdsOn,
    weekStart,
} from '../utils/calendar';

type OvertimeParams = RuleParamsMap['V8_OVERTIME_CAP'];

/** Overtime minutes attributed to each date. */
export function overtimeByDate(byDate: ReadonlyMap<string, number>, p: OvertimeParams): Map<string, number> {
    const out = new Map<string, number>();
    const weeks = new Map<string, string[]>();
    for (const [d, mins] of byDate) {
        out.set(d, Math.max(0, mins - p.normal_daily_minutes));
        const ws = weekStart(d, p.week_start_dow);
        weeks.set(ws, [...(weeks.get(ws) ?? []), d]);
    }
    for (const dates of weeks.values()) {
        const normal = dates.reduce((sum, d) => sum + Math.min(byDate.get(d) ?? 0, p.normal_daily_minutes), 0);
        const excess = Math.max(0, normal - p.normal_weekly_minutes);
        if (excess > 0) {
            const last = [...dates].sort().at(-1)!;
            out.set(last, (out.get(last) ?? 0) + excess);
        }
    }
    return out;
}

const sumWhere = (m: ReadonlyMap<string, number>, keep: (d: string) => boolean) =>
    [...m].reduce((sum, [d, v]) => (keep(d) ? sum + v : sum), 0);

interface Failure { summary: string; details: string; calculation: Record<string, unknown> }

function firstFailure(
    date: string,
    byDate: ReadonlyMap<string, number>,
    ot: ReadonlyMap<string, number>,
    p: OvertimeParams,
    hasConsent: (d: string) => boolean,
): Failure | null {
    const ws = weekStart(date, p.week_start_dow);
    const weekDates = [...byDate.keys()].filter(d => d >= ws && d <= addDays(ws, 6)).sort();

    if (p.requires_consent) {
        const unconsented = weekDates.find(d => (ot.get(d) ?? 0) > 0 && !hasConsent(d));
        if (unconsented) {
            return {
                summary: 'Overtime without the employee\'s consent',
                details: `${unconsented} includes ${ot.get(unconsented)} minutes of overtime, and the employee has not consented to overtime on that date.`,
                calculation: { reason: 'consent', date: unconsented, overtime_minutes: ot.get(unconsented) },
            };
        }
    }
    for (const d of weekDates) {
        const worked = byDate.get(d) ?? 0;
        if (worked - p.normal_daily_minutes > p.max_daily_overtime_minutes || worked > p.max_daily_total_minutes) {
            return {
                summary: 'Exceeds the daily overtime cap',
                details: `${d} has ${worked} minutes worked: at most ${p.max_daily_overtime_minutes} minutes of overtime past a ${p.normal_daily_minutes}-minute day, and ${p.max_daily_total_minutes} minutes in all.`,
                calculation: { reason: 'daily', date: d, worked_minutes: worked },
            };
        }
    }
    const month = date.slice(0, 7);
    const monthly = sumWhere(ot, d => d.startsWith(month));
    if (monthly > p.max_monthly_overtime_minutes) {
        return {
            summary: `Exceeds the monthly overtime cap (${monthly} of ${p.max_monthly_overtime_minutes} minutes)`,
            details: `Overtime in ${month} would total ${monthly} minutes, over the ${p.max_monthly_overtime_minutes}-minute monthly cap.`,
            calculation: { reason: 'month', period: month, overtime_minutes: monthly, limit: p.max_monthly_overtime_minutes },
        };
    }
    const year = date.slice(0, 4);
    const annual = sumWhere(ot, d => d.startsWith(year));
    if (annual > p.max_annual_overtime_minutes) {
        return {
            summary: `Exceeds the annual overtime cap (${annual} of ${p.max_annual_overtime_minutes} minutes)`,
            details: `Overtime in ${year} would total ${annual} minutes, over the ${p.max_annual_overtime_minutes}-minute annual cap.`,
            calculation: { reason: 'year', period: year, overtime_minutes: annual, limit: p.max_annual_overtime_minutes },
        };
    }
    return null;
}

export const overtimeCapRule: V8RuleEvaluator = (ctx) => {
    const p = ctx.config.extended?.V8_OVERTIME_CAP;
    if (!p) return [];
    const shifts: V8Shift[] = scheduledShifts(ctx.shifts);
    const dates = [...new Set(candidateShifts(shifts).map(shiftDateOf))].sort();
    if (dates.length === 0) return [];

    const byDate = minutesByDate(shifts);
    const ot = overtimeByDate(byDate, p);
    const hasConsent = (d: string) => coveringConsent(ctx, 'overtime', d, shiftIdsOn(shifts, d)) !== undefined;

    for (const date of dates) {
        const failure = firstFailure(date, byDate, ot, p, hasConsent);
        if (!failure) continue;
        const hit: V8Hit = {
            rule_id: 'V8_OVERTIME_CAP',
            rule_name: 'Overtime Cap',
            status: 'BLOCKING',
            summary: failure.summary,
            details: failure.details,
            affected_shifts: shiftIdsOn(shifts, String(failure.calculation.date ?? date)),
            blocking: true,
            calculation: failure.calculation,
        };
        return [hit];
    }
    return [];
};
