/**
 * clock-format-convention.test.ts — the app shows the clock in 24-hour time
 * ────────────────────────────────────────────────────────────────────────────
 * Every displayed time is 24-hour (`HH:mm`), and a range that ends at midnight
 * reads `24:00` (`formatWindowEnd` in time-window.ts). A 12-hour label cannot say
 * that: it renders the closing midnight as "12:00 AM", which reads as the START
 * of the day.
 *
 * Fails on the ways a 12-hour label gets written: a date-fns `h:mm` token, an
 * `AM`/`PM` literal, `hour12: true`, or `toLocaleTimeString()` (whose clock
 * depends on the viewer's locale). Comments are stripped first, and the detector
 * is checked against known-bad samples so the guard cannot pass vacuously.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC_ROOT = join(__dirname, '../../../..');

const TWELVE_HOUR = [
    /\bh{1,2}:mm\b/,        // date-fns 12-hour token ('h:mm a'); 'HH:mm' is upper-case
    /\b(AM|PM)\b/,          // hand-rolled meridiem
    /hour12:\s*true/,
    /toLocaleTimeString\(/,
];

/** Parsers that READ legacy 12-hour strings; they never produce one. */
const ALLOWED = new Set([
    'modules/rosters/domain/shift-ui.ts',
]);

function stripComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function hasTwelveHourClock(source: string): boolean {
    const code = stripComments(source);
    return TWELVE_HOUR.some((pattern) => pattern.test(code));
}

function productionSourceFiles(): string[] {
    return (readdirSync(SRC_ROOT, { recursive: true }) as string[])
        .filter((p) => /\.(ts|tsx)$/.test(p))
        .filter((p) => !/(^|\/)__tests__\//.test(p) && !/\.(test|spec)\.tsx?$/.test(p))
        .map((p) => join(SRC_ROOT, p));
}

describe('clock format convention', () => {
    it('the detector flags 12-hour formats in code but not in comments', () => {
        expect(hasTwelveHourClock("format(d, 'h:mm a')")).toBe(true);
        expect(hasTwelveHourClock("formatClockTime(t, 'hh:mm')")).toBe(true);
        expect(hasTwelveHourClock("const period = h >= 12 ? 'PM' : 'AM';")).toBe(true);
        expect(hasTwelveHourClock("new Intl.DateTimeFormat('en-AU', { hour12: true })")).toBe(true);
        expect(hasTwelveHourClock('d.toLocaleTimeString()')).toBe(true);
        expect(hasTwelveHourClock("format(d, 'HH:mm')")).toBe(false);
        expect(hasTwelveHourClock('// used to read 10:25 AM')).toBe(false);
        expect(hasTwelveHourClock("/* was 'h:mm a' */ const x = 1;")).toBe(false);
    });

    it('scans a real source tree', () => {
        expect(productionSourceFiles().length).toBeGreaterThan(500);
    });

    it('no production source formats a 12-hour clock — use HH:mm and formatWindowEnd', () => {
        const offenders = productionSourceFiles()
            .map((file) => relative(SRC_ROOT, file))
            .filter((file) => !ALLOWED.has(file))
            .filter((file) => hasTwelveHourClock(readFileSync(join(SRC_ROOT, file), 'utf8')));
        expect(offenders).toEqual([]);
    });
});
