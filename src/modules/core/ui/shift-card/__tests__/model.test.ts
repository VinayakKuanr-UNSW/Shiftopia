/**
 * The shift-card model: one conversion from a row to the facts a card shows.
 *
 * Each case is a bug an earlier per-surface adapter had; each fails against
 * that adapter's logic (quoted in the case).
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_JURISDICTION } from '@/modules/core/lib/holidays';
import { fromShift, fromTimesheetRow, toSharedShiftCardProps } from '../model';

const ctx = { jurisdiction: DEFAULT_JURISDICTION };

/** A finished weekday shift (Thu 20 Aug 2026), so its billable window resolves. */
const finished = {
    id: 's1',
    shift_date: '2026-08-20',
    start_time: '10:00:00',
    end_time: '12:00:00',
    unpaid_break_minutes: 0,
    paid_break_minutes: 0,
    net_length_minutes: 120,
    actual_start: '2026-08-20T00:00:00+00:00', // 10:00 Sydney
    actual_end: '2026-08-20T02:00:00+00:00', //   12:00 Sydney
    target_employment_type: 'Casual',
    organizations: { name: 'Org A' },
    departments: { name: 'Dept A' },
    roles: { name: 'Usher' },
};

describe('fromShift', () => {
    it('shows a UTC clock-in in venue time (SmartShiftCard once sliced "00:25" out of the ISO string)', () => {
        const m = fromShift({ ...finished, actual_start: '2026-08-20T00:25:05+00' }, ctx);
        expect(m.clockIn).toBe('10:25');
    });

    it('drops seconds from a scheduled start (the drill-down passed "10:00:00" raw: #68)', () => {
        const m = fromShift(finished, ctx);
        expect(m.start).toBe('10:00');
        expect(m.end).toBe('12:00');
    });

    it('carries the billable, floored net and the floor flags (casual 2 h, EBA floor above it)', () => {
        const m = fromShift(finished, ctx);
        expect(m.scheduledNetMinutes).toBe(120);
        expect(m.wasToppedUp).toBe(true);
        expect(m.requiredMinutes).toBeGreaterThan(120);
        expect(m.netMinutes).toBe(m.requiredMinutes);
    });

    it('reads the closing midnight as 24:00 but keeps 00:00 as the value', () => {
        const m = fromShift({ ...finished, start_time: '18:00:00', end_time: '00:00:00', net_length_minutes: 360 }, ctx);
        expect(m.end).toBe('00:00');
        expect(m.endLabel).toBe('24:00');
    });

    it('prices on the shift\'s own basis before the profile\'s (FT has no floor)', () => {
        const m = fromShift(
            { ...finished, target_employment_type: 'FT', assigned_profiles: { first_name: 'A', last_name: 'B', employment_type: 'Casual' } },
            ctx,
        );
        expect(m.wasToppedUp).toBe(false);
        expect(m.netMinutes).toBe(120);
    });

    it('builds a template row with no date: no billable, scheduled net from the times', () => {
        const m = fromShift({ start_time: '09:00', end_time: '17:00', unpaid_break_minutes: 30 }, ctx);
        expect(m.date).toBeNull();
        expect(m.adjustedStart).toBeNull();
        expect(m.netMinutes).toBe(450);
    });

    it('measures a shift across midnight forwards (the unfilled panel got a negative length: #70)', () => {
        const m = fromShift({ shift_date: '2030-01-07', start_time: '22:00', end_time: '06:00' }, ctx);
        expect(m.scheduledLengthMinutes).toBe(480);
    });

    it('never invents an organisation (three adapters fell back to "ICC Sydney")', () => {
        const m = fromShift({ start_time: '09:00', end_time: '17:00' }, ctx);
        expect(m.organization).toBe('');
    });

    it('names the assignee from the embedded profile when the caller gives none', () => {
        const m = fromShift({ ...finished, assigned_profiles: { first_name: 'Ada', last_name: 'Lovelace' } }, ctx);
        expect(m.employeeName).toBe('Ada Lovelace');
    });

    it('carries the rostered meal-break window', () => {
        const m = fromShift({ ...finished, break_start: '11:00:00', break_end: '11:30:00' }, ctx);
        expect([m.rosteredBreakStart, m.rosteredBreakEnd]).toEqual(['11:00', '11:30']);
    });

    it('hands the card a row whose adjusted window is the resolved billable one', () => {
        const m = fromShift(finished, ctx);
        expect(m.raw).toMatchObject({ adjusted_start: '10:00', adjusted_start_source: 'snapped' });
    });
});

describe('a finished shift nobody clocked', () => {
    it('reads its billable window as missing, not as the schedule (My Roster priced it as worked)', () => {
        const m = fromShift({ ...finished, actual_start: null, actual_end: null }, ctx);
        expect(m.adjustedStart).toBeNull();
        expect(toSharedShiftCardProps(m).adjustedStart).toBe('--:--');
        expect(m.netMinutes).toBe(120);
    });
});

describe('fromTimesheetRow', () => {
    it('reads an empty clock-in as null, not the "—" placeholder the card took for a clock-in', () => {
        const m = fromTimesheetRow({
            id: 't1', date: '2026-08-20', employeeId: 'e', employee: 'E', organization: 'O', department: 'D',
            subDepartment: 'S', group: 'G', subGroup: 'SG', role: 'R', remunerationLevel: '', scheduledStart: '10:00:00',
            scheduledEnd: '00:00:00', clockIn: '-', clockOut: '', adjustedStart: '', adjustedEnd: '', isAdjustedManual: false,
            length: '', paidBreak: '0', unpaidBreak: '30', netLength: '5:30', differential: '', liveStatus: 'Active',
            timesheetStatus: 'DRAFT',
        });
        expect(m.clockIn).toBeNull();
        expect(m.start).toBe('10:00');
        expect(m.endLabel).toBe('24:00');
        expect(m.netMinutes).toBe(330);
    });
});

describe('toSharedShiftCardProps', () => {
    it('formats the date only when asked, from the calendar date', () => {
        const m = fromShift(finished, ctx);
        expect(toSharedShiftCardProps(m).shiftDate).toBe('2026-08-20');
        expect(toSharedShiftCardProps(m, { dateFormat: 'EEE, MMM d' }).shiftDate).toBe('Thu, Aug 20');
    });
});
