import type { Shift } from './shift.entity';
import type { GroupableFields } from '@/modules/core/lib/row-grouping';
import type { GroupBySelectorOption } from '@/modules/core/ui/components/GroupBySelector';

/** Attendance-status vocabulary — shared between the status tabs and Group By labels. */
export const ATTENDANCE_STATUS_LABELS: Record<string, string> = {
    all: 'All',
    checked_in: 'Completed',
    late: 'Late In',
    no_show: 'No Show',
    unknown: 'No Record',
};

export function extractAttendanceGroupFields(shift: Shift): GroupableFields {
    return {
        date: shift.shift_date,
        group: (shift.group_name || shift.shift_subgroup?.shift_groups?.name || '').trim(),
        subGroup: shift.sub_group_name || '',
        role: shift.roles?.name || '',
        status: shift.attendance_status ?? 'unknown',
    };
}

export function attendanceGroupLabelFor(field: 'group' | 'status', raw: string): string {
    if (field === 'group') return raw;
    return ATTENDANCE_STATUS_LABELS[raw] ?? raw;
}

export const ATTENDANCE_GROUP_BY_OPTIONS: GroupBySelectorOption[] = [
    { value: 'date', label: 'Date' },
    { value: 'group', label: 'Group' },
    { value: 'subGroup', label: 'Sub-Group' },
    { value: 'role', label: 'Role' },
    { value: 'status', label: 'Attendance Status' },
    { value: 'none', label: 'None' },
];
