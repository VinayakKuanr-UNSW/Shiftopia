/**
 * day-boundary-convention.test.ts — one definition of "a day"
 * ────────────────────────────────────────────────────────────────────────────
 * A day is the half-open interval [local midnight, next local midnight) in the
 * VENUE's timezone (see `venueDayBounds` in date.utils.ts):
 *
 *   - timestamptz columns: `gte(start)` + `lt(endExclusive)` from
 *     `venueDayBounds(date, venueZone(orgId))`;
 *   - date columns, and leave_requests (calendar dates stored as UTC midnight,
 *     end inclusive): plain `YYYY-MM-DD` strings, `lte(start, to)` +
 *     `gte(end, from)`, exactly as leave.api.ts writes them.
 *
 * A closed end such as `T23:59:59` cannot name the last instant of a day — it
 * drops everything after it (Postgres keeps microseconds), ignores DST, and
 * without an offset is read in the session's zone, not the venue's. Ten query
 * sites used one; this stops the eleventh.
 *
 * Comments are stripped before matching so prose that explains the old bound
 * does not trip the guard, and the detector is checked against a known-bad
 * sample so the guard cannot pass vacuously.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC_ROOT = join(__dirname, '../../../..');
const CLOSED_DAY_END = /T23:59:59/;

function stripComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function hasClosedDayEnd(source: string): boolean {
    return CLOSED_DAY_END.test(stripComments(source));
}

function productionSourceFiles(): string[] {
    return (readdirSync(SRC_ROOT, { recursive: true }) as string[])
        .filter((p) => /\.(ts|tsx)$/.test(p))
        .filter((p) => !/(^|\/)__tests__\//.test(p) && !/\.(test|spec)\.tsx?$/.test(p))
        .map((p) => join(SRC_ROOT, p));
}

describe('day-boundary convention', () => {
    it('the detector flags a closed day end in code but not in comments', () => {
        expect(hasClosedDayEnd(".lte('start_date', `${to}T23:59:59`)")).toBe(true);
        expect(hasClosedDayEnd("fromZonedTime(`${d}T23:59:59.999`, tz)")).toBe(true);
        expect(hasClosedDayEnd('// the old T23:59:59 suffix dropped the last second')).toBe(false);
        expect(hasClosedDayEnd('/* was: T23:59:59Z */ const x = 1;')).toBe(false);
        expect(hasClosedDayEnd("const url = 'https://example.com'; // T23:59:59")).toBe(false);
    });

    it('scans a real source tree', () => {
        expect(productionSourceFiles().length).toBeGreaterThan(500);
    });

    it('no production source closes a day at 23:59:59 — use venueDayBounds or plain dates', () => {
        const offenders = productionSourceFiles()
            .filter((file) => hasClosedDayEnd(readFileSync(file, 'utf8')))
            .map((file) => relative(SRC_ROOT, file));
        expect(offenders).toEqual([]);
    });
});
