/* ============================================================
   ENUMS & TYPES - Must match database
   ============================================================ */

import type { KickoffCancelCode } from './shift-fsm';
import type { TargetEmploymentType } from '@/modules/core/model/employment.types';
import type { ShiftPayTermsField } from './projections/utils/cost/types';

export type ShiftStatus =
    | 'open'
    | 'assigned'
    | 'confirmed'
    | 'completed'
    | 'cancelled';

export type AttendanceStatus = 'unknown' | 'checked_in' | 'no_show' | 'late' | 'excused' | 'auto_clock_out';
export type ArrivalTrack = 'early_in' | 'on_time' | 'late_in' | 'missing';
export type DepartureTrack = 'early_out' | 'on_time' | 'late_out' | 'missing';

export type TemplateGroupType = 'convention_centre' | 'exhibition_centre' | 'theatre' | 'the_cutaway' | 'office';

type AssignmentStatusText =
    | 'unassigned'
    | 'assigned'
    | 'pending'
    | 'declined';

/* ============================================================
   INTERFACES
   ============================================================ */

export interface TimesheetBreakItem {
    id: string;
    timesheet_id: string;
    shift_id: string;
    break_seq: number;
    break_start: string;
    break_end: string | null;
    duration_minutes: number | null;
}

export interface Shift {
    id: string;
    organization_id: string | null;
    department_id: string;
    sub_department_id: string | null;
    created_by_user_id: string | null;
    created_at: string;
    updated_at: string;
    version: number;
    roster_id: string | null;
    shift_date: string;
    template_id: string | null;
    is_from_template: boolean;
    template_instance_id: string | null;
    /** Dynamic shift-groups catalogue identity (Phase 1–6). */
    subgroup_id?: string | null;
    group_id?: string | null;
    group_name?: string | null;
    group_color?: string | null;
    group_sort?: number | null;
    subgroup_sort?: number | null;
    group_system_key?: 'office' | null;
    subgroup_system_key?: 'administration' | null;
    /** @deprecated Legacy group key — cleared from rosters in Phase 6; kept only for Phase 7 sweep. */
    group_type?: TemplateGroupType | null;
    sub_group_name: string | null;
    display_order: number;
    shift_group_id: string | null;
    shift_subgroup_id: string | null;
    role_id: string | null;
    remuneration_level?: number | null;
    /** The assignee's contract this shift is worked under (trg_shift_z_link_contract). */
    user_contract_id?: string | null;
    /**
     * Computed field: the linked contract's pay terms on the shift date
     * (migration 20261008232922). The app no longer selects it — money is
     * shown in Gross Pay alone, which reads hr.contract_pay_terms itself — but
     * the cost adapters still price on it when a caller supplies it; see
     * resolveShiftPayInputs.
     */
    shift_pay_terms?: ShiftPayTermsField | null;
    start_time: string;
    end_time: string;
    is_overnight?: boolean;
    scheduled_length_minutes: number | null;
    break_minutes?: number | null;
    /** The paid rest pauses (cl 37) only. */
    paid_break_minutes: number;
    /** The meal-break window's length, or 0 where the meal break is paid (security). */
    unpaid_break_minutes: number;
    /** Rostered meal-break start, `HH:mm:ss`, resolved against `start_time` across midnight. */
    break_start?: string | null;
    break_end?: string | null;
    /** Ordered scheduled unpaid breaks (`[{ sno, start, end, duration }]`). */
    unpaid_breaks?: Array<{ sno?: number; start: string; end: string; duration?: number }> | null;
    net_length_minutes: number | null;
    total_hours?: number | null;
    timezone: string;

    // New UTC-at-Rest fields
    start_at?: string | null;
    end_at?: string | null;
    tz_identifier?: string | null;

    assigned_employee_id: string | null;

    assigned_at: string | null;

    lifecycle_status: 'Draft' | 'Published' | 'InProgress' | 'Completed' | 'Cancelled';
    assignment_status?: AssignmentStatusText; // Made optional as sometimes missing from simple queries
    assignment_outcome?: 'confirmed' | 'no_show' | 'emergency_assigned' | 'pending' | null;
    fulfillment_status: 'scheduled' | 'bidding' | 'offered' | 'none';
    is_draft?: boolean;
    is_cancelled: boolean;
    is_on_bidding?: boolean;
    cancelled_at: string | null;
    kickoff_cancel_code?: KickoffCancelCode | null;

    offer_expires_at?: string | null; // Made optional as not in all views
    bidding_status: 'not_on_bidding' | 'on_bidding' | 'on_bidding_normal' | 'on_bidding_urgent' | 'bidding_closed_no_winner';

    trade_requested_at: string | null;
    is_trade_requested?: boolean;
    trading_status?: 'NoTrade' | 'TradeRequested' | 'TradeAccepted';

    // Attendance (hydrated from public.timesheets)
    attendance_status?: AttendanceStatus;
    arrival_track?: ArrivalTrack | null;
    departure_track?: DepartureTrack | null;
    is_no_show?: boolean;
    timesheet_id?: string | null;
    /** Actual break punches hydrated from public.timesheet_breaks (ordered by break_seq). */
    timesheet_breaks?: TimesheetBreakItem[];
    /** Sum of completed actual break durations, or null when no breaks were punched. */
    actual_unpaid_break_minutes?: number | null;
    /** True when an unpaid break has been punched in (`break_end IS NULL`) and not yet ended. */
    has_open_break?: boolean;
    /** The active open break row, if any. */
    open_break?: TimesheetBreakItem | null;
    /** Billable unpaid break minutes (actuals or manager override; null if unpunched & not overridden). */
    billable_unpaid_break_minutes?: number | null;
    /** True when a manager explicitly overrode unpaid break minutes on billables. */
    billable_unpaid_break_is_manual?: boolean;
    required_skills: string[];
    required_licenses: string[];
    event_ids: string[];
    tags: string[];

    is_published?: boolean;
    published_at: string | null;
    actual_start: string | null;
    actual_end: string | null;
    last_modified_by: string | null;
    last_modified_reason: string | null;
    notes: string | null;
    is_training: boolean;
    // Joined Billable / Verification Data (hydrated from public.billables)
    billable_id?: string | null;
    payroll_exported?: boolean;
    timesheet_status?: string | null;
    timesheet_notes?: string | null;
    timesheet_rejected_reason?: string | null;
    timesheet_start_time?: string | null;
    timesheet_end_time?: string | null;
    /**
     * Billable (adjusted) clock times, mirrored from the joined timesheet so
     * Live Rules derive identically on roster and timesheet surfaces.
     * Present ONLY when a manager manually committed an override (the timesheet
     * stores nothing here for auto/snapped billable times).
     */
    adjusted_start?: string | null;
    adjusted_end?: string | null;
    /** True when the billable times above were manually set by a manager. */
    adjusted_is_manual?: boolean;
    /**
     * Per-side override provenance — only the manually edited side gets its
     * `*`. `*_source` carries manual|snapped|null; the booleans are the
     * equivalent flag form. normalizeShiftRow sets both.
     */
    adjusted_start_source?: 'manual' | 'snapped' | 'auto' | null;
    adjusted_end_source?: 'manual' | 'snapped' | 'auto' | null;
    adjusted_start_is_manual?: boolean;
    adjusted_end_is_manual?: boolean;

    organizations?: { id: string; name: string; jurisdiction?: string } | null;
    departments?: { id: string; name: string } | null;
    sub_departments?: { id: string; name: string } | null;
    roles?: { id: string; name: string } | null;
    remuneration_levels?: {
        level_number: number;
        level_name: string;
    } | null;
    assigned_profiles?: {
        first_name: string;
        last_name: string;
        employment_type?: string | null;
    } | null;
    shift_subgroup?: {
        id: string;
        name: string;
        group_id: string;
        sort_order: number;
        system_key?: string | null;
        shift_groups?: {
            id: string;
            name: string;
            color: string;
            sort_order: number;
            system_key?: string | null;
        } | null;
    } | null;
    roster_subgroup?: {
        name: string;
        roster_group?: {
            name: string;
            external_id: string | null;
        } | null;
    } | null;

    // Labor Forecasting Metadata
    demand_source?: 'baseline' | 'ml_predicted' | 'derived' | null;
    // 'Unassigned' was never a legal value here: `shifts_target_employment_type_check`
    // only admits FT/PT/Casual, and nothing ever compared against the token. Dropped
    // so this declaration matches the DB and the solver.
    target_employment_type?: TargetEmploymentType | null;
    /** Narrows a 'PT' target to Flexible Part-Time staff only. */
    target_requires_flexible?: boolean;
    demand_group_id?: string | null;

    /**
     * cl 28.2 — READ-ONLY computed field (`public.is_first_aid_duty(shifts)`):
     * true when the assignee holds a first-aid appointment covering
     * shift_date. Present only when explicitly selected; `select('*')` omits
     * computed fields. Feed the cost engines via `resolveShiftAllowances`.
     */
    is_first_aid_duty?: boolean | null;

    // Allowances
    allowances?: {
        meal?: boolean;
        firstAid?: boolean;
        proteinSpill?: boolean;
        splitShift?: boolean;
    };

    // Leave Entitlements
    isAnnualLeave?: boolean;
    isPersonalLeave?: boolean;
    isCarerLeave?: boolean;

    // Apprentice Information
    apprenticeInfo?: {
        year: number;
        completedYear12: boolean;
        isAdultApprentice: boolean;
    }

    previousWage?: number
}

/* ============================================================
   HELPERS - FIXED UUID VALIDATION
   ============================================================ */

/**
 * Check if value is a valid UUID (accepts all standard UUID formats)
 * This regex accepts:
 * - Standard UUIDs (v1-v5)
 * - Nil UUIDs (00000000-0000-0000-0000-000000000000)
 * - Custom UUIDs with any hex characters
 */
export const isValidUuid = (value: string | null | undefined): boolean => {
    if (!value || typeof value !== 'string') return false;
    // More permissive UUID regex - accepts any 8-4-4-4-12 hex pattern
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        value
    );
};

/** Safe UUID - returns null for invalid/mock UUIDs */
export const safeUuid = (value?: string | null): string | null => {
    if (!value || value.trim() === '') return null;
    if (!isValidUuid(value)) {
        console.warn(`Invalid UUID detected: "${value}", returning null`);
        return null;
    }
    return value;
};

/* ============================================================
   UTILITY FUNCTIONS
   ============================================================ */

export function calculateMinutesBetweenTimes(
    startTime: string,
    endTime: string
): number {
    const [startHour, startMin] = startTime.split(':').map(Number);
    const [endHour, endMin] = endTime.split(':').map(Number);

    const startMinutes = startHour * 60 + startMin;
    let endMinutes = endHour * 60 + endMin;

    if (endMinutes <= startMinutes) {
        endMinutes += 24 * 60;
    }

    return endMinutes - startMinutes;
}

/**
 * A shift truly crosses midnight if it has duration in the day AFTER its start day.
 * 
 * Logic:
 * 1. If explicitly marked as `is_overnight`, it's overnight.
 * 2. If `end_time < start_time` (chronologically), it's overnight UNLESS the
 *    end time is exactly midnight (00:00:00), as that has zero duration in the next day.
 */
export function doesShiftTrulyCrossMidnight(shift: {
    start_time: string;
    end_time: string;
    is_overnight?: boolean;
}): boolean {
    if (shift.is_overnight) return true;

    // Use minutes for robust comparison regardless of string formatting/padding
    const [startH, startM] = (shift.start_time || '00:00').split(':').map(Number);
    const [endH, endM] = (shift.end_time || '00:00').split(':').map(Number);

    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    // If it ends exactly at midnight (0), it doesn't "cross" into the next day with duration
    if (endMinutes === 0 && startMinutes > 0) return false;

    return endMinutes < startMinutes;
}


/**
 * A shift plus the denormalised group labels the My Roster surfaces render.
 *
 * Lives HERE, next to `Shift`, and not in `model/roster.types.ts`, because there
 * are two different `Shift` interfaces in this module — this one, and
 * `model/shift.types.ts#Shift`, which is what `@/modules/core/types` re-exports.
 * The My Roster views all import `Shift` from the module barrel, i.e. this file.
 * Declaring the wrapper anywhere else silently binds it to the other `Shift`.
 *
 * Six files had their own identical copy (`useMyRoster`, `MyRosterCalendar` and
 * each of the four calendar views) — which is how a shared component and its
 * callers drift apart. One definition, imported.
 *
 * Instances are built once per fetch by `useMyRoster`'s date index and are
 * referentially stable; that is what lets the card components be `React.memo`d.
 */
export interface ShiftWithDetails {
    shift: Shift;
    groupName: string;
    groupColor: string;
    subGroupName: string;
}
