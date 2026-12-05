/**
 * The kinds BCEC's 2009 agreement needs (BCEC v2): weekend days in the year,
 * notice of roster changes, and consecutive days by employment basis. The
 * numbers come from the rule set; compliance-phase-4-law-sources.md lists the
 * clause behind each. Mirrored in SQL by internal.compliance_evaluate_extended.
 */
import type { V8Hit, V8RuleContext, V8RuleEvaluator, V8Shift } from '../types';
import type { RuleParamsMap } from '../../registry/param-schemas';
import {
    addDays,
    candidateShifts,
    coveringConsent,
    dayOfWeek,
    daysBetween,
    minutesBetween,
    minutesByDate,
    scheduledShifts,
    shiftDateOf,
    shiftIdsOn,
    weekStart,
    zonedWallTimeToEpochMs,
} from '../utils/calendar';

const candidateDates = (shifts: readonly V8Shift[]) => [...new Set(candidateShifts(shifts).map(shiftDateOf))].sort();

// ── V8_WEEKEND_DAYS_CAP (BCEC cl 4.13) ──────────────────────────────────────

type WeekendParams = RuleParamsMap['V8_WEEKEND_DAYS_CAP'];

/** The first day of the twelve-month period holding `date`. */
export function periodStart(date: string, p: WeekendParams): string {
    const mmdd = `${String(p.period_start_month).padStart(2, '0')}-${String(p.period_start_day).padStart(2, '0')}`;
    const year = Number(date.slice(0, 4));
    const thisYear = `${year}-${mmdd}`;
    return thisYear <= date ? thisYear : `${year - 1}-${mmdd}`;
}

const isWeekend = (date: string) => dayOfWeek(date) === 0 || dayOfWeek(date) === 6;

export const weekendDaysCapRule: V8RuleEvaluator = (ctx) => {
    const p = ctx.config.extended?.V8_WEEKEND_DAYS_CAP;
    if (!p) return [];
    const shifts = scheduledShifts(ctx.shifts);
    const worked = [...new Set(shifts.map(shiftDateOf))];
    for (const date of candidateDates(shifts).filter(isWeekend)) {
        const from = periodStart(date, p);
        const to = addDays(`${Number(from.slice(0, 4)) + 1}${from.slice(4)}`, -1);
        const count = worked.filter(d => d >= from && d <= to && isWeekend(d)).length;
        if (count <= p.max_days) continue;
        if (p.consent_waivable && coveringConsent(ctx, 'weekend_over_cap', date, shiftIdsOn(shifts, date))) continue;
        const hit: V8Hit = {
            rule_id: 'V8_WEEKEND_DAYS_CAP',
            rule_name: 'Weekend Days Cap',
            status: 'BLOCKING',
            summary: `Over ${p.max_days} weekend days in the year (${count})`,
            details: `${count} weekend days are rostered between ${from} and ${to}; past ${p.max_days}, working a weekend day is the employee's choice.`,
            affected_shifts: shiftIdsOn(shifts, date),
            blocking: true,
            calculation: { period_start: from, period_end: to, weekend_days: count, limit: p.max_days },
        };
        return [hit];
    }
    return [];
};

// ── V8_ROSTER_CHANGE_NOTICE (BCEC cl 4.8) ───────────────────────────────────

type NoticeParams = RuleParamsMap['V8_ROSTER_CHANGE_NOTICE'];

/** The notice the employee's basis requires, in minutes. Casual staff have no emergency variant. */
export function requiredNoticeMinutes(ctx: V8RuleContext, p: NoticeParams): number {
    const emergency = ctx.config.context?.emergency === true;
    switch (ctx.employee.contract_type) {
        case 'CASUAL':
            return p.casual_minutes;
        case 'FLEXI_PART_TIME':
            return emergency ? Math.min(p.flexible_minutes, p.emergency_minutes) : p.flexible_minutes;
        default:
            return emergency ? Math.min(p.permanent_minutes, p.emergency_minutes) : p.permanent_minutes;
    }
}

/**
 * Runs only when the caller says when the change is made (`proposedAt`) and
 * where (`timezone`): a manager's change. An employee's own bid or trade is
 * their agreement to the shorter period, so those paths do not pass it.
 */
export const rosterChangeNoticeRule: V8RuleEvaluator = (ctx) => {
    const p = ctx.config.extended?.V8_ROSTER_CHANGE_NOTICE;
    const proposedAt = ctx.config.context?.proposedAt;
    const timeZone = ctx.config.context?.timezone;
    if (!p || !proposedAt || !timeZone) return [];
    const required = requiredNoticeMinutes(ctx, p);
    const proposedMs = Date.parse(proposedAt);
    for (const s of candidateShifts(scheduledShifts(ctx.shifts))) {
        const date = shiftDateOf(s);
        const lead = Math.floor((zonedWallTimeToEpochMs(date, s.start_time, timeZone) - proposedMs) / 60_000);
        if (lead >= required) continue;
        if (coveringConsent(ctx, 'short_notice_change', date, [s.id])) continue;
        const hit: V8Hit = {
            rule_id: 'V8_ROSTER_CHANGE_NOTICE',
            rule_name: 'Roster Change Notice',
            status: 'BLOCKING',
            summary: `Needs ${required} minutes' notice (${Math.max(0, lead)} given)`,
            details: `The shift on ${date} starts ${Math.max(0, lead)} minutes after this change; this employee's roster can change on ${required} minutes' notice unless they agree to less.`,
            affected_shifts: [s.id],
            blocking: true,
            calculation: { lead_minutes: lead, required_minutes: required },
        };
        return [hit];
    }
    return [];
};

// ── V8_CONSECUTIVE_DAYS (BCEC cl 4.1(2), 4.3(6), 4A(2)) ─────────────────────

type StreakParams = RuleParamsMap['V8_CONSECUTIVE_DAYS'];

/** Every run of consecutive worked dates, as [first, last]. */
export function streaks(dates: readonly string[]): Array<[string, string]> {
    const sorted = [...new Set(dates)].sort();
    const out: Array<[string, string]> = [];
    for (const d of sorted) {
        const last = out.at(-1);
        if (last && daysBetween(last[1], d) === 1) last[1] = d;
        else out.push([d, d]);
    }
    return out;
}

function hitOf(summary: string, details: string, shifts: readonly V8Shift[], date: string, calculation: Record<string, unknown>): V8Hit[] {
    return [{
        rule_id: 'V8_CONSECUTIVE_DAYS',
        rule_name: 'Consecutive Days by Basis',
        status: 'BLOCKING',
        summary,
        details,
        affected_shifts: shiftIdsOn(shifts, date),
        blocking: true,
        calculation,
    }];
}

export const consecutiveDaysByBasisRule: V8RuleEvaluator = (ctx) => {
    const p: StreakParams | null | undefined = ctx.config.extended?.V8_CONSECUTIVE_DAYS;
    if (!p) return [];
    const type = ctx.employee.contract_type;
    if (type === 'PART_TIME') return [];
    const shifts = scheduledShifts(ctx.shifts);
    const runs = streaks(shifts.map(shiftDateOf));
    const byDate = minutesByDate(shifts);
    const consented = (d: string) => coveringConsent(ctx, 'extra_consecutive_day', d, shiftIdsOn(shifts, d)) !== undefined;

    for (const date of candidateDates(shifts)) {
        const [first, last] = runs.find(([a, b]) => a <= date && date <= b)!;
        const length = daysBetween(first, last) + 1;

        if (type === 'FULL_TIME') {
            const ws = weekStart(date, p.week_start_dow);
            const inWeek = runs.flatMap(([a, b]) => Array.from({ length: daysBetween(a, b) + 1 }, (_, i) => addDays(a, i)))
                .filter(d => d >= ws && d <= addDays(ws, 6)).length;
            if (inWeek > p.ft_week_max_days && !consented(date)) {
                return hitOf(`Over ${p.ft_week_max_days} days in the week`, `The week from ${ws} has ${inWeek} worked days; more than ${p.ft_week_max_days} needs the employee's agreement.`, shifts, date, { reason: 'week', week_start: ws, days: inWeek });
            }
            if (length > p.ft_agreed_max_days) {
                return hitOf(`Over ${p.ft_agreed_max_days} consecutive days`, `${length} consecutive days from ${first} to ${last}; at most ${p.ft_agreed_max_days} even by agreement.`, shifts, date, { reason: 'streak', first, last, days: length });
            }
            continue;
        }

        const max = type === 'FLEXI_PART_TIME' ? p.flexible_max_days : p.casual_max_days;
        if (length <= max) continue;
        if (length > p.extension_absolute_max_days) {
            return hitOf(`Over ${p.extension_absolute_max_days} consecutive days`, `${length} consecutive days from ${first} to ${last}; never more than ${p.extension_absolute_max_days}.`, shifts, date, { reason: 'absolute', first, last, days: length });
        }
        for (let i = max; i < length; i++) {
            const extra = addDays(first, i);
            if (!consented(extra)) {
                return hitOf(`Over ${max} consecutive days without agreement`, `${extra} is day ${i + 1} in a row; days past ${max} need the employee's agreement.`, shifts, date, { reason: 'consent', date: extra });
            }
            const prior = minutesBetween(byDate, addDays(extra, -10), addDays(extra, -1));
            if (prior >= p.extension_max_prior_minutes) {
                return hitOf('Too many hours before an extra day', `The 10 days before ${extra} hold ${prior} minutes; an extra day needs fewer than ${p.extension_max_prior_minutes}.`, shifts, date, { reason: 'prior_minutes', date: extra, prior_minutes: prior });
            }
        }
        const occasions = runs.filter(([a, b]) => daysBetween(a, b) + 1 > max && b <= last && daysBetween(b, last) < 365).length;
        if (occasions > p.extension_max_per_year) {
            return hitOf(`Over ${p.extension_max_per_year} extended runs in a year`, `${occasions} runs past ${max} days end in the 365 days to ${last}; at most ${p.extension_max_per_year}.`, shifts, date, { reason: 'occasions', occasions });
        }
    }
    return [];
};
