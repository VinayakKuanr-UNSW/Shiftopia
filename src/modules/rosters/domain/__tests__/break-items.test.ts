import { describe, it, expect, vi } from 'vitest';

vi.mock('@/platform/supabase/client', () => ({ supabase: {} }));

import { completedBreakMinutes, parseScheduledBreaks, parseTimesheetBreaks } from '../break-items';
import { normalizeShiftRow } from '../../api/shifts.queries';

describe('parseScheduledBreaks', () => {
    it('numbers rows, trims times to HH:mm and keeps a numeric duration', () => {
        expect(parseScheduledBreaks([
            { start: '12:00:00', end: '12:30:00', duration: 30 },
            { sno: 7, start: '16:00', end: '16:15' },
        ])).toEqual([
            { sno: 1, start: '12:00', end: '12:30', duration: 30 },
            { sno: 7, start: '16:00', end: '16:15' },
        ]);
    });

    it('treats anything but an array, and junk rows, as no breaks', () => {
        expect(parseScheduledBreaks(null)).toEqual([]);
        expect(parseScheduledBreaks({})).toEqual([]);
        expect(parseScheduledBreaks([null])).toEqual([{ sno: 1, start: '', end: '' }]);
    });
});

describe('parseTimesheetBreaks / completedBreakMinutes', () => {
    const punches = [
        { id: 'b2', timesheet_id: 't', shift_id: 's', break_seq: 2, break_start: '2026-11-04T05:00:00Z', break_end: null, duration_minutes: null },
        { id: 'b1', timesheet_id: 't', shift_id: 's', break_seq: 1, break_start: '2026-11-04T02:00:00Z', break_end: '2026-11-04T02:30:00Z', duration_minutes: 30 },
    ];

    it('orders punches by break_seq', () => {
        expect(parseTimesheetBreaks(punches).map((b) => b.id)).toEqual(['b1', 'b2']);
    });

    it('sums only completed punches, and is null when none were punched (zero-fallback)', () => {
        expect(completedBreakMinutes(parseTimesheetBreaks(punches))).toBe(30);
        expect(completedBreakMinutes(parseTimesheetBreaks([]))).toBeNull();
        expect(completedBreakMinutes(parseTimesheetBreaks(undefined))).toBeNull();
    });
});

describe('normalizeShiftRow — group fields', () => {
    // Shifts carry subgroup_id and embed shift_subgroup -> shift_groups (the
    // organisation's live group/subgroup lists). normalizeShiftRow flattens the
    // identity, display name, colour, sort order and system keys onto Shift.
    it('derives group and subgroup metadata from shift_subgroup → shift_groups', () => {
        const shift = normalizeShiftRow({
            id: 's1',
            subgroup_id: 'sub-1',
            shift_subgroup: {
                id: 'sub-1',
                name: 'AM Base',
                group_id: 'grp-1',
                sort_order: 2,
                system_key: null,
                shift_groups: {
                    id: 'grp-1',
                    name: 'Theatre',
                    color: 'red',
                    sort_order: 3,
                    system_key: null,
                },
            },
        });
        expect(shift.subgroup_id).toBe('sub-1');
        expect(shift.sub_group_name).toBe('AM Base');
        expect(shift.subgroup_sort).toBe(2);
        expect(shift.subgroup_system_key).toBeNull();
        expect(shift.group_id).toBe('grp-1');
        expect(shift.group_name).toBe('Theatre');
        expect(shift.group_color).toBe('red');
        expect(shift.group_sort).toBe(3);
        expect(shift.group_system_key).toBeNull();
    });

    it('preserves locked system_key values for Office / Administration', () => {
        const shift = normalizeShiftRow({
            id: 's2',
            subgroup_id: 'sub-admin',
            shift_subgroup: {
                id: 'sub-admin',
                name: 'Administration',
                group_id: 'grp-office',
                sort_order: 0,
                system_key: 'administration',
                shift_groups: {
                    id: 'grp-office',
                    name: 'Office',
                    color: 'cyan',
                    sort_order: 5,
                    system_key: 'office',
                },
            },
        });
        expect(shift.group_system_key).toBe('office');
        expect(shift.subgroup_system_key).toBe('administration');
        expect(shift.group_name).toBe('Office');
        expect(shift.sub_group_name).toBe('Administration');
    });
});
