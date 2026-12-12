/**
 * THE conversion from a source row to the facts a shift card shows.
 *
 * Every card surface used to convert its own row: times sliced, passed raw or
 * formatted three ways; net taken from the billable window, the DB column or
 * HH:mm string arithmetic; "ICC Sydney" invented for a missing organisation.
 * Each mapper here reads one source shape and every derivation is shared, so
 * a fact is computed once and reads the same on every surface.
 *
 * Times in the model are the venue's wall clock, "HH:mm". An `end` of "00:00"
 * is the midnight that closes the shift; `endLabel` is how it reads ("24:00").
 * Presentation (date format, which sections show) stays with the surface.
 */
import { formatCalendarDate, formatClockTime, formatShiftTime } from '@/modules/core/lib/date.utils';
import { formatWindowEnd } from '@/modules/core/lib/time-window';
import { getShiftDayType } from '@/modules/core/lib/holidays';
import { isSecurityRoleName } from '@/modules/compliance';
import {
    applyMinEngagementFloor,
    calculateNetMinutes,
    isShiftFinished,
    resolveBillableSide,
    type BillableSide,
} from '@/modules/timesheets/domain/billable-time';
import type { TimesheetRow } from '@/modules/timesheets/model/timesheet.types';

export type AdjustedSource = 'manual' | 'snapped' | 'auto' | null;

export interface ShiftCardModel {
    /** The row the card reads rule badges and identity fallbacks from. */
    raw: Record<string, unknown>;
    /** What the card resolves the shift's Settings group (and colour) from. */
    groupRef: unknown;

    organization: string;
    department: string;
    subDepartment?: string;
    group?: string;
    subGroup?: string;
    role: string;
    employeeName?: string;

    /** Venue calendar date, yyyy-MM-dd; null for a template shift. */
    date: string | null;
    start: string | null;
    end: string | null;
    endLabel: string | null;

    paidBreakMinutes: number;
    unpaidBreakMinutes: number;
    rosteredBreakStart: string | null;
    rosteredBreakEnd: string | null;
    actualBreakStart: string | null;
    actualBreakEnd: string | null;

    /** Start to end, breaks included. */
    scheduledLengthMinutes: number;
    scheduledNetMinutes: number;
    /** The billable (post-floor) net once the shift is worked, else the scheduled net. */
    netMinutes: number;
    wasToppedUp: boolean;
    requiredMinutes: number | null;
    toilMinutes?: number;

    clockIn: string | null;
    clockOut: string | null;
    adjustedStart: string | null;
    adjustedEnd: string | null;
    adjustedStartSource: AdjustedSource;
    adjustedEndSource: AdjustedSource;
    arrivalVarianceReason?: string | null;
    departureVarianceReason?: string | null;

    lifecycleStatus?: string;
    timesheetStatus?: string;
}

/* ── Shared derivations ─────────────────────────────────────────────────── */

const clock = (value: unknown): string | null =>
    typeof value === 'string' ? formatClockTime(value, 'HH:mm', null) : null;

const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value : undefined;

const minutes = (value: unknown): number | null => {
    const n = typeof value === 'string' ? Number.parseInt(value, 10) : value;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** Wall-clock minutes from start to end; an end at or before the start is the next day. */
function wallClockLength(start: string | null, end: string | null): number {
    if (!start || !end) return 0;
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    if ([sh, sm, eh, em].some(Number.isNaN)) return 0;
    const diff = eh * 60 + em - (sh * 60 + sm);
    return diff <= 0 ? diff + 1440 : diff;
}

/** "H:mm" (the timesheet's net) or a bare minute count, to minutes. */
function durationMinutes(value: string | null | undefined): number {
    if (!value) return 0;
    const [h, m] = value.split(':').map(Number);
    if (value.includes(':')) return Number.isNaN(h) || Number.isNaN(m) ? 0 : h * 60 + m;
    return minutes(value) ?? 0;
}

const sourceOf = (side: BillableSide): AdjustedSource =>
    side.source === 'missing' ? null : side.source;

/* ── Mappers ────────────────────────────────────────────────────────────── */

/** A shift row with its usual embeds; every field is optional because sources select differently. */
export type ShiftRowLike = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- untyped DB rows

export interface ShiftCardContext {
    /** The shift's jurisdiction, for the Sunday / public-holiday floor (`useJurisdiction`). */
    jurisdiction: string;
    employeeName?: string | null;
    group?: string | null;
    subGroup?: string | null;
    /** The basis when the row carries none (preview rows): the viewer's or the profile's. */
    employmentType?: string | null;
}

function profileName(row: ShiftRowLike): string | undefined {
    const p = row.assigned_profiles;
    if (!p) return undefined;
    return text(`${p.first_name ?? ''} ${p.last_name ?? ''}`.trim());
}

export interface ShiftTimes {
    start: string | null;
    end: string | null;
    endLabel: string | null;
    /** Start to end, breaks included. */
    lengthMinutes: number;
}

/**
 * A shift's scheduled times only: what a tile on a busy grid needs, without the
 * billable derivation. `fromShift` builds on it, so the two always agree.
 */
export function shiftTimes(row: ShiftRowLike): ShiftTimes {
    const start = clock(row.start_time) ?? (text(formatShiftTime(row, 'start', 'HH:mm', '')) ?? null);
    const end = clock(row.end_time) ?? (text(formatShiftTime(row, 'end', 'HH:mm', '')) ?? null);
    return {
        start,
        end,
        endLabel: formatWindowEnd(end),
        lengthMinutes: minutes(row.scheduled_length_minutes) ?? wallClockLength(start, end),
    };
}

/** Any shift row: rosters, My Roster, bids, swaps, offers, templates, the unfilled list. */
export function fromShift(row: ShiftRowLike, ctx: ShiftCardContext): ShiftCardModel {
    const { start, end, endLabel, lengthMinutes: length } = shiftTimes(row);
    const unpaid = minutes(row.unpaid_break_minutes) ?? 0;
    const scheduledNet = minutes(row.net_length_minutes) ?? Math.max(0, length - unpaid);

    // The billable window: a manager's edit, else the snapped clock once the shift is over.
    const date: string | null = text(row.shift_date) ?? null;
    const finished = !!date && !!start && !!end
        && isShiftFinished(date, row.start_time, row.end_time, row.actual_end ?? null);
    const billStart = resolveBillableSide(row.adjusted_start ?? null, row.actual_start ?? null, finished);
    const billEnd = resolveBillableSide(row.adjusted_end ?? null, row.actual_end ?? null, finished);
    const billableNet = calculateNetMinutes(billStart, billEnd, unpaid);
    const { isSunday, isPublicHoliday } = getShiftDayType(date, ctx.jurisdiction);
    const floor = billableNet === null ? null : applyMinEngagementFloor(billableNet, {
        isTraining: row.is_training === true,
        isSunday,
        isPublicHoliday,
        // The basis THIS shift is worked on; a person can hold several contracts.
        employmentType: row.target_employment_type ?? row.assigned_profiles?.employment_type ?? ctx.employmentType ?? null,
        isSecurityRole: isSecurityRoleName(row.roles?.name),
    });

    return {
        raw: {
            ...row,
            adjusted_start: billStart.hhmm,
            adjusted_end: billEnd.hhmm,
            adjusted_start_source: sourceOf(billStart),
            adjusted_end_source: sourceOf(billEnd),
        },
        groupRef: row,
        organization: text(row.organizations?.name) ?? text(row.organization_name) ?? '',
        department: text(row.departments?.name) ?? '',
        subDepartment: text(row.sub_departments?.name),
        group: text(ctx.group),
        subGroup: text(ctx.subGroup) ?? text(row.sub_group_name),
        role: text(row.roles?.name) ?? 'Shift',
        employeeName: text(ctx.employeeName) ?? profileName(row),
        date,
        start,
        end,
        endLabel,
        paidBreakMinutes: minutes(row.paid_break_minutes) ?? 0,
        unpaidBreakMinutes: unpaid,
        rosteredBreakStart: clock(row.break_start),
        rosteredBreakEnd: clock(row.break_end),
        actualBreakStart: null,
        actualBreakEnd: null,
        scheduledLengthMinutes: length,
        scheduledNetMinutes: scheduledNet,
        netMinutes: floor?.netMinutes ?? scheduledNet,
        wasToppedUp: floor?.wasToppedUp ?? false,
        requiredMinutes: floor?.requiredMins || null,
        clockIn: clock(row.actual_start),
        clockOut: clock(row.actual_end),
        adjustedStart: clock(billStart.hhmm),
        adjustedEnd: clock(billEnd.hhmm),
        adjustedStartSource: sourceOf(billStart),
        adjustedEndSource: sourceOf(billEnd),
        lifecycleStatus: text(row.lifecycle_status),
        timesheetStatus: text(row.timesheet_status),
    };
}

/** A Timesheets row: its billable window and floor are already resolved upstream. */
export function fromTimesheetRow(entry: TimesheetRow): ShiftCardModel {
    const start = clock(entry.scheduledStart);
    const end = clock(entry.scheduledEnd);
    const unpaid = minutes(entry.unpaidBreak) ?? 0;
    const length = wallClockLength(start, end);
    const date = entry.date ? String(entry.date) : null;
    return {
        raw: {
            lifecycle_status: entry.liveStatus,
            timesheet_status: entry.timesheetStatus,
            assignment_outcome: entry.attendanceStatus,
            attendance_status: entry.attendanceStatus,
            actual_start: clock(entry.rawActualStart) ?? clock(entry.clockIn),
            actual_end: clock(entry.rawActualEnd) ?? clock(entry.clockOut),
            adjusted_start: entry.adjustedStart,
            adjusted_end: entry.adjustedEnd,
            adjusted_start_is_manual: entry.adjustedStartSource === 'manual',
            adjusted_end_is_manual: entry.adjustedEndSource === 'manual',
            adjusted_is_manual: entry.isAdjustedManual,
            adjusted_start_source: entry.adjustedStartSource,
            adjusted_end_source: entry.adjustedEndSource,
            arrival_variance_reason: entry.arrivalVarianceReason,
            departure_variance_reason: entry.departureVarianceReason,
            start_at: entry.rawStartAt,
            end_at: entry.rawEndAt,
            shift_date: entry.date,
            start_time: entry.scheduledStart,
            end_time: entry.scheduledEnd,
        },
        groupRef: entry.groupId || entry.groupType || entry.group,
        organization: entry.organization ?? '',
        department: entry.department ?? '',
        subDepartment: text(entry.subDepartment),
        group: text(entry.group),
        subGroup: text(entry.subGroup),
        role: text(entry.role) ?? 'Shift',
        employeeName: text(entry.employee),
        date,
        start,
        end,
        endLabel: formatWindowEnd(end),
        paidBreakMinutes: minutes(entry.paidBreak) ?? 0,
        unpaidBreakMinutes: unpaid,
        rosteredBreakStart: entry.rosteredBreakStart ?? null,
        rosteredBreakEnd: entry.rosteredBreakEnd ?? null,
        actualBreakStart: entry.actualBreakStart ?? null,
        actualBreakEnd: entry.actualBreakEnd ?? null,
        scheduledLengthMinutes: length,
        scheduledNetMinutes: Math.max(0, length - unpaid),
        netMinutes: durationMinutes(entry.netLength),
        wasToppedUp: entry.wasToppedUpToMinEngagement ?? false,
        requiredMinutes: entry.requiredEngagementMinutes ?? null,
        toilMinutes: entry.toilMinutes,
        clockIn: clock(entry.clockIn),
        clockOut: clock(entry.clockOut),
        adjustedStart: clock(entry.adjustedStart),
        adjustedEnd: clock(entry.adjustedEnd),
        adjustedStartSource: entry.adjustedStartSource ?? null,
        adjustedEndSource: entry.adjustedEndSource ?? null,
        arrivalVarianceReason: entry.arrivalVarianceReason,
        departureVarianceReason: entry.departureVarianceReason,
        lifecycleStatus: text(entry.liveStatus),
        timesheetStatus: text(entry.timesheetStatus),
    };
}

/* ── To the card ────────────────────────────────────────────────────────── */

export interface ShiftCardPropOptions {
    /** date-fns format for the date line; the calendar date (yyyy-MM-dd) when omitted. */
    dateFormat?: string;
}

/**
 * A billable side not resolved (the shift is not over, or nobody clocked it).
 * SharedShiftCard falls back to the scheduled time for an empty side, which
 * would price an unworked shift as worked, so the gap is passed explicitly.
 */
const UNRESOLVED_CLOCK = '--:--';

/** SharedShiftCard's data props, from the model. Presentation props stay at the call site. */
export function toSharedShiftCardProps(model: ShiftCardModel, options: ShiftCardPropOptions = {}) {
    return {
        organization: model.organization,
        department: model.department,
        subDepartment: model.subDepartment,
        group: model.group,
        subGroup: model.subGroup,
        role: model.role,
        employeeName: model.employeeName,
        shiftDate: options.dateFormat ? formatCalendarDate(model.date, options.dateFormat, '') : (model.date ?? ''),
        startTime: model.start ?? '--:--',
        endTime: model.end ?? '--:--',
        netLength: model.netMinutes,
        paidBreak: model.paidBreakMinutes,
        unpaidBreak: model.unpaidBreakMinutes,
        rosteredBreakStart: model.rosteredBreakStart,
        rosteredBreakEnd: model.rosteredBreakEnd,
        actualBreakStart: model.actualBreakStart,
        actualBreakEnd: model.actualBreakEnd,
        clockIn: model.clockIn,
        clockOut: model.clockOut,
        adjustedStart: model.adjustedStart ?? UNRESOLVED_CLOCK,
        adjustedEnd: model.adjustedEnd ?? UNRESOLVED_CLOCK,
        adjustedStartSource: model.adjustedStartSource,
        adjustedEndSource: model.adjustedEndSource,
        arrivalVarianceReason: model.arrivalVarianceReason,
        departureVarianceReason: model.departureVarianceReason,
        wasToppedUpToMinEngagement: model.wasToppedUp,
        requiredEngagementMinutes: model.requiredMinutes,
        toilMinutes: model.toilMinutes,
        lifecycleStatus: model.lifecycleStatus,
        timesheetStatus: model.timesheetStatus,
        groupRef: model.groupRef,
        shiftData: model.raw,
    };
}
