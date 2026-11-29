import { format } from 'date-fns';
import type { TimesheetRow } from '../model/timesheet.types';
import type { GroupableFields } from '@/modules/core/lib/row-grouping';
import type { GroupBySelectorOption } from '@/modules/core/ui/components/GroupBySelector';

export function extractTimesheetGroupFields(row: TimesheetRow): GroupableFields {
    return {
        date: typeof row.date === 'string' ? row.date : format(row.date, 'yyyy-MM-dd'),
        group: (row.group || '').trim(),
        subGroup: row.subGroup,
        role: row.role,
        status: row.timesheetStatus,
    };
}

/** Group names are already live display names; status keys get title-cased. */
export function timesheetGroupLabelFor(field: 'group' | 'status', raw: string): string {
    if (field === 'group') return raw;
    return raw.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

export const TIMESHEET_GROUP_BY_OPTIONS: GroupBySelectorOption[] = [
    { value: 'date', label: 'Date' },
    { value: 'group', label: 'Group' },
    { value: 'subGroup', label: 'Sub-Group' },
    { value: 'role', label: 'Role' },
    { value: 'status', label: 'Timesheet Status' },
    { value: 'none', label: 'None' },
];
