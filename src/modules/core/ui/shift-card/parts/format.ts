/**
 * How a shift card spells a shift's facts: times, durations, breaks, role and
 * employment type. Every card's text comes from here, so two cards cannot print
 * the same shift two ways; `card-formatting-guard.test.ts` keeps time formatting
 * out of the card files themselves.
 */
import { formatWindowEnd } from '@/modules/core/lib/time-window';
import { formatInTimezone } from '@/modules/core/lib/date.utils';
import { venueZone } from '@/modules/core/lib/venue';
import {
    TARGET_EMPLOYMENT_TYPE_LABELS,
    toTargetEmploymentType,
} from '@/modules/core/model/employment.types';

/** A clock time the card does not have. */
export const CLOCK_PLACEHOLDER = '--:--';

/** A clock time, or the placeholder. */
export const clockText = (time?: string | null): string => time || CLOCK_PLACEHOLDER;

/** The end of a range: a closing midnight reads 24:00, a missing end the placeholder. */
export const endClockText = (end?: string | null): string => clockText(formatWindowEnd(end));

/** "09:00 – 17:00": every card's ranges (scheduled, clocked, billable) end the same way. */
export function timeRangeText(start?: string | null, end?: string | null, separator = ' – '): string {
    return `${clockText(start)}${separator}${endClockText(end)}`;
}

/** Minutes past venue midnight for "HH:mm", a 12-hour label or an ISO timestamp; null for a placeholder. */
function parseTimeToMinutes(time?: string | null): number | null {
    if (!time || time === CLOCK_PLACEHOLDER || time === '-' || time === '—') return null;
    if (time.includes('T')) {
        const d = new Date(time);
        if (!isNaN(d.getTime())) {
            const [h, m] = formatInTimezone(d, venueZone(), 'HH:mm').split(':').map(Number);
            return h * 60 + m;
        }
    }
    const clean = time.trim();
    const match = clean.match(/(\d{1,2}):(\d{2})/);
    if (!match) return null;
    let h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (/pm/i.test(clean) && h < 12) h += 12;
    if (/am/i.test(clean) && h === 12) h = 0;
    return h * 60 + m;
}

/** Start to end in minutes, wrapping past midnight; null when either side is missing. */
export function grossMinutes(start?: string | null, end?: string | null): number | null {
    const s = parseTimeToMinutes(start);
    let e = parseTimeToMinutes(end);
    if (s === null || e === null) return null;
    if (e < s) e += 1440;
    return e - s;
}

/** "7h 30m", "8h", "45m"; "--" when unknown. */
export function formatMins(mins: number | null): string {
    if (mins === null || isNaN(mins) || mins < 0) return '--';
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    if (h > 0) return `${h}h${m > 0 ? ` ${m}m` : ''}`;
    return `${m}m`;
}

/** "+1h 30m", "-45m", "±0": a signed difference in minutes. */
export function formatSignedMins(deltaMins: number | null): string {
    if (deltaMins === null || isNaN(deltaMins)) return '--';
    if (deltaMins === 0) return '±0';
    const sign = deltaMins > 0 ? '+' : '-';
    return `${sign}${formatMins(Math.abs(deltaMins))}`;
}

/** "7.5h": decimal hours, rounded to `decimals` places with no trailing zeros. */
export function formatHours(mins: number, decimals = 2): string {
    const scale = 10 ** decimals;
    return `${Math.round((mins / 60) * scale) / scale}h`;
}

/** "Paid 15m · Unpaid 30m (12:00–12:30)": the window only when both ends are known. */
export function breakLedgerText(
    paid: number,
    unpaid: number,
    windowStart?: string | null,
    windowEnd?: string | null,
): string {
    const window = windowStart && windowEnd ? ` (${windowStart}–${windowEnd})` : '';
    return `Paid ${paid}m · Unpaid ${unpaid}m${window}`;
}

/** "15m paid + 30m unpaid", leaving out a side that is zero. */
export function breakSplitText(paid: number, unpaid: number): string {
    return [paid > 0 ? `${paid}m paid` : null, unpaid > 0 ? `${unpaid}m unpaid` : null]
        .filter(Boolean)
        .join(' + ');
}

const EVENT_SETUP = 'Event Setup ';

/**
 * A role as a dense row shows it: "Event Setup Hall A" reads "Event Setup · Hall A",
 * and a sub-department the role does not already name leads it ("Bars · Bartender").
 */
export function roleDisplayName(role: string, subDepartment?: string | null): string {
    if (role.includes('·')) return role;
    if (role.startsWith(EVENT_SETUP) && role.length > EVENT_SETUP.length) {
        return `Event Setup · ${role.substring(EVENT_SETUP.length)}`;
    }
    if (subDepartment && !role.toLowerCase().includes(subDepartment.toLowerCase())) {
        return `${subDepartment} · ${role}`;
    }
    return role;
}

/** "Full-Time", "Flexible Part-Time", "Casual"; null when the type is unknown. */
export function employmentLabel(type?: string | null, requiresFlexible = false): string | null {
    const target = type ? toTargetEmploymentType(type) : null;
    if (!target) return null;
    if (target === 'PT' && requiresFlexible) return 'Flexible Part-Time';
    return TARGET_EMPLOYMENT_TYPE_LABELS[target] || target;
}
