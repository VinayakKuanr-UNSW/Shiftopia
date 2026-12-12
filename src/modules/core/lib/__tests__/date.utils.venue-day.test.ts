import { describe, it, expect } from 'vitest';
import { venueDayBounds } from '../date.utils';

/**
 * A day is the half-open interval [local midnight, next local midnight) in the
 * VENUE's zone. Expected instants are written out by hand so the test does not
 * reuse the code under test. Holds under any process TZ (try `TZ=Asia/Singapore`).
 */
const HOUR_MS = 60 * 60 * 1000;
const hoursIn = (b: { start: string; endExclusive: string }): number =>
    (Date.parse(b.endExclusive) - Date.parse(b.start)) / HOUR_MS;

describe('venueDayBounds — one venue day as a half-open UTC interval', () => {
    it('maps an ordinary Sydney winter day (AEST, +10) to local midnight → next local midnight', () => {
        expect(venueDayBounds('2026-07-13', 'Australia/Sydney')).toEqual({
            start: '2026-07-12T14:00:00.000Z',
            endExclusive: '2026-07-13T14:00:00.000Z',
        });
    });

    it('gives the DST-start day in Sydney its true 23 hours', () => {
        const b = venueDayBounds('2026-10-04', 'Australia/Sydney');
        expect(b).toEqual({
            start: '2026-10-03T14:00:00.000Z', // 00:00 AEST
            endExclusive: '2026-10-04T13:00:00.000Z', // 00:00 AEDT
        });
        expect(hoursIn(b)).toBe(23);
    });

    it('gives the DST-end day in Sydney its true 25 hours', () => {
        const b = venueDayBounds('2026-04-05', 'Australia/Sydney');
        expect(b).toEqual({
            start: '2026-04-04T13:00:00.000Z', // 00:00 AEDT
            endExclusive: '2026-04-05T14:00:00.000Z', // 00:00 AEST
        });
        expect(hoursIn(b)).toBe(25);
    });

    it('uses the venue zone, not Sydney: the same date in Brisbane (no DST) is 24 hours', () => {
        const b = venueDayBounds('2026-10-04', 'Australia/Brisbane');
        expect(b).toEqual({
            start: '2026-10-03T14:00:00.000Z',
            endExclusive: '2026-10-04T14:00:00.000Z',
        });
        expect(hoursIn(b)).toBe(24);
    });

    it('works for a non-Australian venue (London DST start, 23 hours)', () => {
        const b = venueDayBounds('2026-03-29', 'Europe/London');
        expect(b).toEqual({
            start: '2026-03-29T00:00:00.000Z', // 00:00 GMT
            endExclusive: '2026-03-29T23:00:00.000Z', // 00:00 BST
        });
        expect(hoursIn(b)).toBe(23);
    });

    it('rolls over month and year ends', () => {
        expect(venueDayBounds('2026-12-31', 'Australia/Sydney')).toEqual({
            start: '2026-12-30T13:00:00.000Z',
            endExclusive: '2026-12-31T13:00:00.000Z',
        });
    });

    it('tiles consecutive days exactly: no gap, no overlap', () => {
        const today = venueDayBounds('2026-10-04', 'Australia/Sydney');
        const tomorrow = venueDayBounds('2026-10-05', 'Australia/Sydney');
        expect(today.endExclusive).toBe(tomorrow.start);
    });

    it('contains the last instant of the day and excludes the next midnight', () => {
        const b = venueDayBounds('2026-07-13', 'Australia/Sydney');
        const lastMs = Date.parse('2026-07-13T23:59:59.999+10:00');
        const nextMidnight = Date.parse('2026-07-14T00:00:00+10:00');
        const inDay = (t: number) => t >= Date.parse(b.start) && t < Date.parse(b.endExclusive);
        expect(inDay(lastMs)).toBe(true);
        expect(inDay(nextMidnight)).toBe(false);
    });

    it.each(['2026-02-30', '2026-13-01', '13/07/2026', '2026-07-13T00:00:00'])(
        'rejects %s rather than silently rolling it to another day',
        (bad) => {
            expect(() => venueDayBounds(bad, 'Australia/Sydney')).toThrow(/YYYY-MM-DD/);
        },
    );
});
