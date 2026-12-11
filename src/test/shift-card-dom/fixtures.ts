/**
 * Shift-card DOM-dump fixtures (shift-card consolidation plan, Phase 0).
 *
 * One canonical shift per case. Every surface's dump test converts these to its
 * own source shape, so a later change in how a surface ADAPTS a row shows up as
 * a dump diff. Do not edit a case once its dumps are committed: add a new one.
 *
 * Clock: "now" is Thu 1 Oct 2026 12:00 in Sydney (AEST, UTC+10). Every dated
 * case falls in the Monday-start week 28 Sep – 4 Oct, so one week view holds
 * them all. Sun 4 Oct is the AEDT changeover (02:00 → 03:00).
 */
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import type { ShiftGroup } from '@/modules/shift-groups/domain/shiftGroups';
import { DEFAULT_VENUE_ZONE } from '@/modules/core/lib/venue';

export const NOW = new Date('2026-10-01T02:00:00Z');
export const VENUE_TZ = DEFAULT_VENUE_ZONE;
export const WEEK_START = '2026-09-28';
export const WEEK_DATES = [
    '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
] as const;

export const ORG_ID = 'org-1';
export const DEPT_ID = 'dept-1';
export const SUBDEPT_ID = 'subdept-1';

export const GROUPS: ShiftGroup[] = [
    { id: 'grp-cc', organizationId: ORG_ID, name: 'Convention Centre', color: 'blue', sortOrder: 1, systemKey: null, archivedAt: null },
    { id: 'grp-th', organizationId: ORG_ID, name: 'Theatre', color: 'violet', sortOrder: 2, systemKey: null, archivedAt: null },
];

const EMPLOYEE = { id: 'emp-1', first_name: 'Alex', last_name: 'Nguyen', employment_type: 'Casual' };

/** Every field a hydrated roster row carries; cases override what they test. */
export function baseShift(id: string, overrides: Partial<Shift>): Shift {
    return {
        id,
        organization_id: ORG_ID,
        department_id: DEPT_ID,
        sub_department_id: SUBDEPT_ID,
        created_by_user_id: 'mgr-1',
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-09-01T00:00:00Z',
        version: 1,
        shift_date: '2026-10-02',
        template_id: null,
        is_from_template: false,
        template_instance_id: null,
        subgroup_id: 'sg-1',
        group_id: 'grp-cc',
        group_name: 'Convention Centre',
        group_color: 'blue',
        sub_group_name: 'Bars',
        display_order: 0,
        role_id: 'role-1',
        remuneration_level: 2,
        start_time: '09:00:00',
        end_time: '17:00:00',
        is_overnight: false,
        scheduled_length_minutes: 480,
        break_minutes: 30,
        paid_break_minutes: 0,
        unpaid_break_minutes: 30,
        net_length_minutes: 450,
        timezone: VENUE_TZ,
        tz_identifier: VENUE_TZ,
        assigned_employee_id: EMPLOYEE.id,
        assigned_at: '2026-09-15T00:00:00Z',
        lifecycle_status: 'Published',
        assignment_status: 'assigned' as Shift['assignment_status'],
        assignment_outcome: 'confirmed',
        fulfillment_status: 'scheduled',
        is_cancelled: false,
        cancelled_at: null,
        bidding_status: 'not_on_bidding',
        trade_requested_at: null,
        trading_status: 'NoTrade',
        required_skills: [],
        required_licenses: [],
        event_ids: [],
        tags: [],
        published_at: '2026-09-15T00:00:00Z',
        actual_start: null,
        actual_end: null,
        last_modified_by: null,
        last_modified_reason: null,
        notes: null,
        is_training: false,
        target_employment_type: 'Casual',
        roles: { id: 'role-1', name: 'Bartender' },
        organizations: { id: ORG_ID, name: 'Harbour Venues', jurisdiction: 'AU-NSW' },
        departments: { id: DEPT_ID, name: 'Food & Beverage' },
        sub_departments: { id: SUBDEPT_ID, name: 'Bars' },
        assigned_profiles: EMPLOYEE,
        ...overrides,
    } as unknown as Shift;
}

export interface ShiftCase {
    /** File-name safe; the dump file is `<surface>/<key>.html`. */
    key: string;
    /** What the case exists to catch. */
    why: string;
    shift: Shift;
}

export const CASES: readonly ShiftCase[] = [
    {
        key: 'midnight-end',
        why: 'An end of 00:00 is the closing midnight: labels must read 24:00 (flag #66).',
        shift: baseShift('sh-midnight', { shift_date: '2026-10-01', start_time: '18:00:00', end_time: '00:00:00', scheduled_length_minutes: 360, net_length_minutes: 330 }),
    },
    {
        key: 'overnight',
        why: 'Crosses midnight: the end is the next day\'s wall clock, not 24:00.',
        shift: baseShift('sh-overnight', { shift_date: '2026-10-02', start_time: '22:00:00', end_time: '06:00:00', is_overnight: true }),
    },
    {
        key: 'dst-day',
        why: 'Sun 4 Oct 2026 is the AEDT changeover: 01:00–05:00 lasts 3 real hours.',
        shift: baseShift('sh-dst', { shift_date: '2026-10-04', start_time: '01:00:00', end_time: '05:00:00', scheduled_length_minutes: 240, unpaid_break_minutes: 0, break_minutes: 0, net_length_minutes: 240, group_id: 'grp-th', group_name: 'Theatre', group_color: 'violet' }),
    },
    {
        key: 'topped-up',
        why: 'A worked 2h casual shift under the 3h EBA floor: billable net is the floor and the "Topped Up to Min" badge shows. Actuals are UTC timestamptz, so a viewer-zone leak shows here.',
        shift: baseShift('sh-topped', {
            shift_date: '2026-09-28', start_time: '10:00:00', end_time: '12:00:00',
            scheduled_length_minutes: 120, unpaid_break_minutes: 0, break_minutes: 0, net_length_minutes: 120,
            lifecycle_status: 'Completed', attendance_status: 'checked_in', departure_track: 'on_time',
            actual_start: '2026-09-28T00:05:00Z', actual_end: '2026-09-28T02:00:00Z',
            timesheet_id: 'ts-1', timesheet_status: 'submitted',
        }),
    },
    {
        key: 'casual-level',
        why: 'A casual on remuneration level 3: pay basis and level labels.',
        shift: baseShift('sh-casual', { shift_date: '2026-10-02', remuneration_level: 3 }),
    },
    {
        key: 'salaried',
        why: 'A full-time (salaried) shift: no per-engagement floor, no casual loading.',
        shift: baseShift('sh-salaried', {
            shift_date: '2026-10-01', start_time: '13:00:00', end_time: '21:00:00',
            target_employment_type: 'FT' as Shift['target_employment_type'],
            assigned_profiles: { ...EMPLOYEE, id: 'emp-2', first_name: 'Sam', last_name: 'Lee', employment_type: 'Full-Time' },
            assigned_employee_id: 'emp-2', group_id: 'grp-th', group_name: 'Theatre', group_color: 'violet',
        } as Partial<Shift>),
    },
    {
        key: 'cancelled',
        why: 'Cancelled: lifecycle badge and struck/greyed styling.',
        shift: baseShift('sh-cancelled', { shift_date: '2026-10-03', lifecycle_status: 'Cancelled', is_cancelled: true, cancelled_at: '2026-09-30T00:00:00Z' }),
    },
    {
        key: 'past',
        why: 'A past published shift with no clocking.',
        shift: baseShift('sh-past', { shift_date: '2026-09-29' }),
    },
    {
        key: 'locked',
        why: 'Already started (in progress): edits are locked.',
        shift: baseShift('sh-locked', {
            shift_date: '2026-10-01', start_time: '08:00:00', end_time: '16:00:00',
            lifecycle_status: 'InProgress', attendance_status: 'checked_in' as Shift['attendance_status'],
            actual_start: '2026-09-30T22:02:00Z',
        }),
    },
    {
        key: 'unassigned',
        why: 'An open draft with no assignee.',
        shift: baseShift('sh-unassigned', {
            shift_date: '2026-10-03', lifecycle_status: 'Draft', assigned_employee_id: null, assigned_at: null,
            assigned_profiles: null, assignment_status: 'unassigned' as Shift['assignment_status'],
            assignment_outcome: null, fulfillment_status: 'none', published_at: null,
        } as Partial<Shift>),
    },
];

export const caseByKey = (key: string): ShiftCase => {
    const found = CASES.find((c) => c.key === key);
    if (!found) throw new Error(`no shift case "${key}"`);
    return found;
};
