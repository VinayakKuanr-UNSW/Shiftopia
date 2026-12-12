import { describe, it, expect } from 'vitest';
import { validateAvailabilityForm } from '../validation.utils';
import type { AvailabilityFormPayload } from '../../model/availability.types';

/**
 * The editor must be able to say "until midnight". A window is half-open
 * [start, end) within one day, and an END of 00:00 is the midnight that closes
 * it — the same convention every reader uses (team-coverage, availability-check,
 * the solver, fairness SQL). Before this, the only way to reach midnight was
 * 23:59, which left the day's last minute uncovered and failed a shift ending
 * at 00:00.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

function payload(start_time: string | null, end_time: string | null): AvailabilityFormPayload {
    const start = new Date(Date.now() + 7 * DAY_MS);
    return {
        start_date: start,
        end_date: start,
        start_time,
        end_time,
        repeat_type: 'none',
    };
}

const errorsFor = (start: string | null, end: string | null) =>
    validateAvailabilityForm(payload(start, end)).errors;

describe('validateAvailabilityForm — time window', () => {
    it('accepts an until-midnight window (16:00–00:00)', () => {
        expect(errorsFor('16:00', '00:00')).toEqual([]);
    });

    it('accepts an all-day window (00:00–00:00)', () => {
        expect(errorsFor('00:00', '00:00')).toEqual([]);
    });

    it('still accepts an ordinary window', () => {
        expect(errorsFor('06:00', '15:00')).toEqual([]);
    });

    it('still rejects a window that crosses midnight into the next day', () => {
        expect(errorsFor('18:00', '02:00')).toContain('Start time must be before end time');
    });

    it('still rejects a zero-length window that is not all-day', () => {
        expect(errorsFor('10:00', '10:00')).toContain('Time window cannot be zero length');
    });

    it('still rejects 24:00 as input — midnight is written 00:00', () => {
        expect(errorsFor('16:00', '24:00')).toContain('Invalid time format. Use HH:MM');
    });
});
