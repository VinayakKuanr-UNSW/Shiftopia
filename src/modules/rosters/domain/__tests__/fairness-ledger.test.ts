import { describe, expect, it } from 'vitest';
import {
    categoryMinutes,
    effectiveDebtsByEmployee,
    type FairnessStanding,
} from '../fairness-ledger';

const PH = new Set(['2026-12-25', '2026-12-26']);
const isPH = (d: string) => PH.has(d);

const standing = (over: Partial<FairnessStanding>): FairnessStanding => ({
    employeeId: 'A',
    metric: 'total_hours',
    actualHours: 0,
    expectedHours: 0,
    debtHours: 0,
    opportunityCount: 1,
    confidence: 0.1,
    windowStart: '2026-11-07',
    windowEnd: '2026-12-31',
    ...over,
});

describe('categoryMinutes — mirrors public.fairness_category_minutes', () => {
    // Same cases, same numbers as section 1 of supabase/tests/casual_fairness_engine.sql.
    it.each([
        ['Sunday day',                   '2026-12-06', '09:00', '17:00', 480, { total: 480, saturday: 0,   sunday: 480, public_holiday: 0,   night: 0 }],
        ['Sat→Sun overnight, 30m break', '2026-12-05', '20:00', '04:00', 450, { total: 450, saturday: 225, sunday: 225, public_holiday: 0,   night: 337.5 }],
        ['Christmas (Fri)',              '2026-12-25', '10:00', '14:00', 240, { total: 240, saturday: 0,   sunday: 0,   public_holiday: 240, night: 0 }],
        ['Boxing Day is a Saturday',     '2026-12-26', '10:00', '14:00', 240, { total: 240, saturday: 240, sunday: 0,   public_holiday: 240, night: 0 }],
        ['evening reaches 22:00',        '2026-12-07', '20:00', '23:00', 180, { total: 180, saturday: 0,   sunday: 0,   public_holiday: 0,   night: 60 }],
        ['early morning before 06:00',   '2026-12-07', '05:00', '07:00', 120, { total: 120, saturday: 0,   sunday: 0,   public_holiday: 0,   night: 60 }],
        ['Christmas Eve night into PH',  '2026-12-24', '22:00', '06:00', 480, { total: 480, saturday: 0,   sunday: 0,   public_holiday: 360, night: 480 }],
    ])('%s', (_label, date, start, end, net, expected) => {
        expect(categoryMinutes(date, start, end, net, isPH)).toEqual(expected);
    });

    it('a shift ending at midnight is not night work', () => {
        expect(categoryMinutes('2026-12-07', '18:00', '00:00', 360, isPH).night).toBe(120);
        expect(categoryMinutes('2026-12-07', '12:00', '22:00', 600, isPH).night).toBe(0);
    });
});

describe('effectiveDebtsByEmployee', () => {
    it('weights each debt by its confidence, keyed by employee and metric', () => {
        const map = effectiveDebtsByEmployee([
            standing({ employeeId: 'A', metric: 'sunday_hours', debtHours: -4, confidence: 0.4 }),
            standing({ employeeId: 'A', metric: 'total_hours', debtHours: -9, confidence: 1 }),
            standing({ employeeId: 'C', metric: 'sunday_hours', debtHours: 4, confidence: 0.1 }),
        ]);
        expect(map.get('A')).toEqual({ sunday_hours: -1.6, total_hours: -9 });
        expect(map.get('C')).toEqual({ sunday_hours: 0.4 });
        expect(map.has('B')).toBe(false);
    });
});
