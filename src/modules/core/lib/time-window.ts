/**
 * THE display of a wall-clock time range — scheduled shifts and availability
 * windows alike. A range is half-open [start, end), and an END of 00:00 is the
 * midnight that closes the day (every reader wraps `end <= start → +1440`).
 * It is shown as 24:00 so "until midnight" never reads as "from midnight".
 *
 * Display only: format the final text, never the value. Components that also
 * compute with the end time (durations, compliance payloads) must keep "00:00".
 * The app shows every clock time on a 24-hour clock (HH:mm); the
 * clock-format-convention test keeps it that way.
 */

/** A 24-hour wall-clock time, "HH:MM" or "HH:MM:SS[.fff]". */
const CLOCK_24H = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?$/;

/** Drops seconds from a 24-hour time; any other label is returned unchanged. */
const toHHMM = (time: string): string => (CLOCK_24H.test(time) ? time.slice(0, 5) : time);

/**
 * End time for display; the closing midnight reads 24:00. Safe to wrap around
 * any end label, and idempotent: '24:00', a placeholder (`--:--`), a legacy
 * 12-hour string or null/undefined is returned as is, so call sites keep their
 * own fallbacks.
 */
export function formatWindowEnd<T extends string | null | undefined>(end: T): T {
    if (end == null) return end;
    const hhmm = toHHMM(end);
    return (hhmm === '00:00' ? '24:00' : hhmm) as T;
}

/** Start time for display: seconds dropped; a midnight START stays 00:00. */
export function formatWindowStart<T extends string | null | undefined>(start: T): T {
    return (start == null ? start : toHHMM(start)) as T;
}

/** "06:00–15:00", "16:00–24:00", "00:00–24:00" (all day). */
export function formatTimeWindow(start: string, end: string, separator = '–'): string {
    return `${formatWindowStart(start)}${separator}${formatWindowEnd(end)}`;
}
