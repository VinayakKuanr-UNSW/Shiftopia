import { describe, it, expect } from 'vitest';
import { formatWindowEnd, formatWindowStart, formatTimeWindow } from '../time-window';

describe('formatWindowStart', () => {
    it.each([
        ['00:00:00', '00:00'],
        ['18:00:00', '18:00'],
        ['12:00 AM', '12:00 AM'],
        ['--:--', '--:--'],
    ])('renders start %s as %s (midnight START stays 00:00)', (start, expected) => {
        expect(formatWindowStart(start)).toBe(expected);
    });
});

/**
 * Availability windows are half-open [start, end) within one day. An END of
 * 00:00 is the midnight that closes the day, so it reads as 24:00 — never
 * 23:59, which would leave the day's last minute uncovered.
 */
describe('formatWindowEnd', () => {
    it.each([
        ['00:00', '24:00'],
        ['00:00:00', '24:00'],
        ['17:00:00', '17:00'],
        ['09:30', '09:30'],
    ])('renders end %s as %s', (end, expected) => {
        expect(formatWindowEnd(end)).toBe(expected);
    });

    // Safe to wrap around ANY end label: only a 24-hour time is touched.
    it.each(['12:00 AM', '6:30 PM', '--:--', '—', ''])('passes %j through unchanged', (label) => {
        expect(formatWindowEnd(label)).toBe(label);
    });

    it('passes null/undefined through so optional chains keep their fallbacks', () => {
        expect(formatWindowEnd(null)).toBeNull();
        expect(formatWindowEnd(undefined)).toBeUndefined();
    });
});

describe('formatTimeWindow', () => {
    it('renders an all-day window as 00:00–24:00', () => {
        expect(formatTimeWindow('00:00:00', '00:00:00')).toBe('00:00–24:00');
    });

    it('renders an until-midnight window as 16:00–24:00', () => {
        expect(formatTimeWindow('16:00', '00:00')).toBe('16:00–24:00');
    });

    it('leaves an ordinary window alone and drops seconds', () => {
        expect(formatTimeWindow('06:00:00', '15:00:00')).toBe('06:00–15:00');
    });

    it('accepts a custom separator for spoken labels', () => {
        expect(formatTimeWindow('16:00', '00:00', ' to ')).toBe('16:00 to 24:00');
    });
});
