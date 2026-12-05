/**
 * Calendar arithmetic and consent lookup for the Phase 4 rule kinds.
 *
 * Dates are the shift's own local `YYYY-MM-DD`, handled as naive calendar days
 * (UTC arithmetic on a date with no zone). Every shift in a window belongs to
 * one venue, so its local dates are comparable without a timezone. Only a rule
 * that compares a shift with "now" (notice) needs the venue's zone, and it is
 * given one explicitly: there is no default.
 *
 * Mirrored in SQL by internal.compliance_evaluate_extended.
 */
import type { ConsentKind, V8Consent, V8RuleContext, V8Shift } from '../types';
import { parseTimeToMinutes, shiftDurationMinutes } from './time';

const DAY_MS = 86_400_000;
export const MINUTES_PER_DAY = 1440;

const epochDay = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

export const shiftDateOf = (s: V8Shift): string => s.date || s.shift_date || '';

export function addDays(date: string, days: number): string {
    return new Date((epochDay(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
    return Math.round(epochDay(to) - epochDay(from));
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(date: string): number {
    return new Date(epochDay(date) * DAY_MS).getUTCDay();
}

/** The first day of the week holding `date`, for weeks starting on `startDow`. */
export function weekStart(date: string, startDow: number): string {
    return addDays(date, -((dayOfWeek(date) - startDow + 7) % 7));
}

/** Shifts with a date and both times: the only ones any rule can place. */
export function scheduledShifts(shifts: readonly V8Shift[]): V8Shift[] {
    return shifts.filter(s => shiftDateOf(s) !== '' && !!s.start_time && !!s.end_time);
}

/**
 * The shifts the change adds. Callers that flag candidates are taken at their
 * word; a caller that flags none is a legacy single-check path, where every
 * shift not marked as history is evaluable (the convention in V8Shift).
 */
export function candidateShifts(shifts: readonly V8Shift[]): V8Shift[] {
    const flagged = shifts.filter(s => s.is_candidate === true);
    return flagged.length > 0 ? flagged : shifts.filter(s => s.is_candidate !== false);
}

export function workedMinutes(s: V8Shift): number {
    return Math.max(0, shiftDurationMinutes(s.start_time, s.end_time) - (s.unpaid_break_minutes || 0));
}

/** Worked minutes per local date; a shift counts on the day it starts. */
export function minutesByDate(shifts: readonly V8Shift[]): Map<string, number> {
    const out = new Map<string, number>();
    for (const s of shifts) {
        const d = shiftDateOf(s);
        out.set(d, (out.get(d) ?? 0) + workedMinutes(s));
    }
    return out;
}

/** Minutes worked on dates in [from, to]. */
export function minutesBetween(byDate: ReadonlyMap<string, number>, from: string, to: string): number {
    let total = 0;
    for (const [d, m] of byDate) if (d >= from && d <= to) total += m;
    return total;
}

/** The shift as [start, end) in minutes since 1970-01-01 on the local wall clock. */
export function wallInterval(s: V8Shift): [number, number] {
    const start = epochDay(shiftDateOf(s)) * MINUTES_PER_DAY + parseTimeToMinutes(s.start_time);
    return [start, start + shiftDurationMinutes(s.start_time, s.end_time)];
}

export const dayStartMinute = (date: string): number => epochDay(date) * MINUTES_PER_DAY;

/**
 * Whether a consent covers a date (and, for a shift-scoped consent, one of the
 * shifts on it). A withdrawal looks forward: from the day it was withdrawn,
 * the consent covers nothing.
 */
export function consentCovers(
    consent: V8Consent,
    kind: ConsentKind,
    date: string,
    shiftIds: readonly string[] = [],
): boolean {
    if (consent.kind !== kind) return false;
    if (consent.withdrawn_at && consent.withdrawn_at.slice(0, 10) <= date) return false;
    if (consent.shift_ids && consent.shift_ids.length > 0) {
        return shiftIds.some(id => consent.shift_ids!.includes(id));
    }
    return (!consent.from || consent.from <= date) && (!consent.to || date <= consent.to);
}

/** The employee's first consent of this kind covering the date, if any. */
export function coveringConsent(
    ctx: V8RuleContext,
    kind: ConsentKind,
    date: string,
    shiftIds: readonly string[] = [],
): V8Consent | undefined {
    const consents = ctx.config.context?.consentsByEmployee?.[ctx.employee.id] ?? [];
    return consents.find(c => consentCovers(c, kind, date, shiftIds));
}

/** Ids of the shifts on a date, for shift-scoped consents. */
export function shiftIdsOn(shifts: readonly V8Shift[], date: string): string[] {
    return shifts.filter(s => shiftDateOf(s) === date).map(s => s.id);
}

/**
 * The instant (ms) a wall-clock time in an IANA zone denotes. Two passes settle
 * the offset on either side of a daylight-saving change.
 */
export function zonedWallTimeToEpochMs(date: string, time: string, timeZone: string): number {
    const wall = epochDay(date) * DAY_MS + parseTimeToMinutes(time) * 60_000;
    const first = wall - zoneOffsetMs(wall, timeZone);
    return wall - zoneOffsetMs(first, timeZone);
}

function zoneOffsetMs(epochMs: number, timeZone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(epochMs));
    const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return asUtc - Math.floor(epochMs / 1000) * 1000;
}
