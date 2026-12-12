/**
 * DOM dumps: the timesheet timecard (TimesheetMobileCard), as /timesheet on
 * mobile (manager, editable) and /my-attendance (employee, read-only) render it.
 *
 * Coverage gap: the row is built here, not by `getShiftsForTimesheet` (an
 * async multi-query Supabase read with its mapping inline). The builder below
 * mirrors that read plus TimesheetPage.tsx's `.map(shift => ({ ... }))`; the
 * floor/billable logic in the API mapping is not covered here; `fromTimesheetRow`
 * is pinned in core/ui/shift-card/__tests__/model.test.ts. See harness.tsx.
 */
import { describe, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { formatInTimezone } from '@/modules/core/lib/date.utils';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import type { TimesheetRow } from '@/modules/timesheets/model/timesheet.types';
import { TimesheetMobileCard } from '@/modules/timesheets/ui/components/TimesheetMobileCard';
import { CASES, VENUE_TZ } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));

setupDumpEnv();

/** TimesheetPage.tsx's formatMinutes. */
const hMm = (minutes: number): string => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
/** TimesheetPage.tsx's formatClockDisplay, for ISO actuals. */
const clock = (iso: string | null): string => (iso ? formatInTimezone(new Date(iso), VENUE_TZ, 'HH:mm') : '-');

const TOPPED_UP_FLOOR_MINUTES = 180;

function toTimesheetRow(s: Shift): TimesheetRow {
    const p = (s as any).assigned_profiles;
    const toppedUp = s.id === 'sh-topped';
    return {
        id: s.id,
        shiftId: s.id,
        timesheetId: s.timesheet_id ?? undefined,
        date: s.shift_date,
        employeeId: s.assigned_employee_id ?? '',
        employee: p ? `${p.first_name} ${p.last_name}` : 'Unassigned',
        organizationId: s.organization_id,
        organizationJurisdiction: 'AU-NSW',
        organization: (s as any).organizations?.name ?? '',
        department: (s as any).departments?.name ?? '',
        subDepartment: (s as any).sub_departments?.name ?? '',
        groupId: s.group_id ?? undefined,
        group: s.group_name ?? '',
        groupType: s.group_name ?? null,
        subGroup: s.sub_group_name ?? '',
        role: (s as any).roles?.name ?? '',
        remunerationLevel: s.remuneration_level ? `Level ${s.remuneration_level}` : '',
        remunerationLevelNumber: s.remuneration_level ?? null,
        scheduledStart: s.start_time,
        scheduledEnd: s.end_time,
        clockIn: clock(s.actual_start),
        clockOut: clock(s.actual_end),
        rawActualStart: s.actual_start,
        rawActualEnd: s.actual_end,
        // A clocked-out shift has billable times, snapped to the schedule when on time.
        adjustedStart: s.actual_end ? s.start_time.slice(0, 5) : '',
        adjustedEnd: s.actual_end ? s.end_time.slice(0, 5) : '',
        adjustedStartSource: s.actual_end ? 'snapped' : null,
        adjustedEndSource: s.actual_end ? 'snapped' : null,
        isAdjustedManual: false,
        length: hMm(s.scheduled_length_minutes ?? 0),
        netLength: hMm(s.net_length_minutes ?? 0),
        netLengthMinutes: s.net_length_minutes ?? 0,
        paidBreak: String(s.paid_break_minutes),
        unpaidBreak: String(s.unpaid_break_minutes),
        differential: '0',
        timesheetStatus: s.timesheet_status ?? 'draft',
        attendanceStatus: s.attendance_status ?? null,
        arrivalTrack: s.actual_start ? 'on_time' : null,
        departureTrack: s.actual_end ? 'on_time' : null,
        isNoShow: false,
        liveStatus: s.lifecycle_status,
        notes: null,
        isTraining: s.is_training,
        wasToppedUpToMinEngagement: toppedUp,
        requiredEngagementMinutes: toppedUp ? TOPPED_UP_FLOOR_MINUTES : null,
        employmentType: s.target_employment_type ?? null,
        isSecurityRole: false,
        completionWarnings: [],
    } as TimesheetRow;
}

const MODES = [
    { name: 'manager', readOnly: false, isManager: true },
    { name: 'employee', readOnly: true, isManager: false },
] as const;

describe.each(MODES)('TimesheetMobileCard $name', (mode) => {
    it.each(CASES.map((c) => [c.key, c] as const))('%s', async (_key, c) => {
        const { unmount } = render(
            <TooltipProvider>
                <TimesheetMobileCard entry={toTimesheetRow(c.shift)} isSelected={false} isSelectMode={false}
                    onToggleSelect={() => {}} onSave={() => {}} onMarkNoShow={() => {}}
                    readOnly={mode.readOnly} isManager={mode.isManager} />
            </TooltipProvider>,
        );
        await expectDumps(`timesheet-card-${mode.name}`, c.key);
        unmount();
    });
});
