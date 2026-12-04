/**
 * Completion stage actual-hours adapter (Phase 4, Step 6 — Q5 / D3).
 *
 * Converts a normalized shift (produced by `normalizeShiftRow`, the same
 * mapping Live Rules consumes) into compliance `ShiftFacts` using actual worked
 * times:
 *   1. Manual manager overrides (`adjusted_start` / `adjusted_end` when
 *      `adjusted_*_is_manual` or `adjusted_*_source === 'manual'`)
 *   2. Ground-truth clock punches (`actual_start` / `actual_end` formatted in
 *      the shift's or venue's explicit IANA timezone — never hardcoded Sydney)
 *   3. Scheduled `start_time` / `end_time` fallback (so future rostered shifts
 *      in the same calendar window naturally use rostered hours)
 *
 * Unworked no-show shifts (no clock punches and no manual billable overrides)
 * return `null` so they contribute zero worked hours.
 */

import type { ShiftFacts } from './types';
import type { ScheduledBreakItem } from '../shape/types';

/**
 * Structural slice of a `normalizeShiftRow` output (kept structural so the
 * compliance module never imports from `@/modules/rosters`, respecting
 * `module-boundary.test.ts`).
 */
export interface ActualShiftLike {
    id?: string | null;
    shift_date?: string | null;
    start_time?: string | null;
    end_time?: string | null;
    actual_start?: string | null;
    actual_end?: string | null;
    adjusted_start?: string | null;
    adjusted_end?: string | null;
    adjusted_start_is_manual?: boolean | null;
    adjusted_end_is_manual?: boolean | null;
    adjusted_is_manual?: boolean | null;
    adjusted_start_source?: 'manual' | 'snapped' | 'auto' | null;
    adjusted_end_source?: 'manual' | 'snapped' | 'auto' | null;
    unpaid_break_minutes?: number | null;
    paid_break_minutes?: number | null;
    actual_unpaid_break_minutes?: number | null;
    billable_unpaid_break_minutes?: number | null;
    billable_unpaid_break_is_manual?: boolean | null;
    timesheet_breaks?: ReadonlyArray<{ break_start?: string | null; break_end?: string | null; duration_minutes?: number | null }> | null;
    unpaid_breaks?: ScheduledBreakItem[] | null;
    break_start?: string | null;
    break_end?: string | null;
    is_no_show?: boolean | null;
    attendance_status?: string | null;
    assignment_outcome?: string | null;
    timesheet_status?: string | null;
    organization_id?: string | null;
    department_id?: string | null;
    sub_department_id?: string | null;
    role_id?: string | null;
    user_contract_id?: string | null;
    is_training?: boolean | null;
    target_employment_type?: string | null;
    target_requires_flexible?: boolean | null;
    timezone?: string | null;
    jurisdiction?: string | null;
}

const BLANK_SENTINELS = new Set(['', '-', '—', 'NIL']);

function nonBlank(v: string | null | undefined): string | null {
    if (v == null) return null;
    const trimmed = v.trim();
    return BLANK_SENTINELS.has(trimmed) ? null : trimmed;
}

/**
 * Convert an ISO timestamp (in explicit `timeZone`) or `HH:mm[:ss]` string to
 * `HH:mm`. Never falls back to a hardcoded venue timezone.
 */
function toWallHHMM(value: string | null | undefined, timeZone: string): string | null {
    const raw = nonBlank(value);
    if (!raw) return null;

    if (raw.includes('T') || (raw.length > 8 && raw.includes('-'))) {
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return null;
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            hour: '2-digit',
            minute: '2-digit',
        }).formatToParts(d);
        const hh = parts.find(p => p.type === 'hour')?.value ?? '00';
        const mm = parts.find(p => p.type === 'minute')?.value ?? '00';
        return `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`;
    }

    const [hStr, mStr] = raw.split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function isManualSide(
    explicitFlag: boolean | null | undefined,
    source: 'manual' | 'snapped' | 'auto' | null | undefined,
    legacyBothFlag: boolean | null | undefined,
): boolean {
    if (explicitFlag !== undefined && explicitFlag !== null) return explicitFlag;
    if (source !== undefined && source !== null) return source === 'manual';
    return Boolean(legacyBothFlag);
}

/**
 * Resolve actual worked `ShiftFacts` from a `normalizeShiftRow` shift.
 *
 * Returns `null` when the shift was an unworked no-show (no punches and no
 * manual billable override) or lacks a date / resolvable start or end time.
 */
export function actualShiftToComplianceFacts(
    shift: ActualShiftLike,
    timezone: string,
): ShiftFacts | null {
    const shiftDate = nonBlank(shift.shift_date);
    if (!shiftDate) return null;

    const tz = nonBlank(shift.timezone) ?? timezone;

    const manualStart = isManualSide(
        shift.adjusted_start_is_manual,
        shift.adjusted_start_source,
        shift.adjusted_is_manual,
    ) ? toWallHHMM(shift.adjusted_start, tz) : null;

    const manualEnd = isManualSide(
        shift.adjusted_end_is_manual,
        shift.adjusted_end_source,
        shift.adjusted_is_manual,
    ) ? toWallHHMM(shift.adjusted_end, tz) : null;

    const actualStart = toWallHHMM(shift.actual_start, tz);
    const actualEnd = toWallHHMM(shift.actual_end, tz);

    const flaggedNoShow = Boolean(
        shift.is_no_show ||
        (shift.attendance_status ?? '').toLowerCase() === 'no_show' ||
        (shift.assignment_outcome ?? '').toLowerCase() === 'no_show' ||
        (shift.timesheet_status ?? '').toLowerCase() === 'no_show',
    );
    if (flaggedNoShow && !manualStart && !manualEnd && !actualStart && !actualEnd) {
        return null;
    }

    const startTime = manualStart ?? actualStart ?? toWallHHMM(shift.start_time, tz);
    const endTime = manualEnd ?? actualEnd ?? toWallHHMM(shift.end_time, tz);
    if (!startTime || !endTime) return null;

    const hasActualTimes = Boolean(manualStart || manualEnd || actualStart || actualEnd);
    const hasCompletedTimesheetBreaks = Boolean(
        shift.timesheet_breaks?.some(b => Boolean(b.break_end)),
    );

    let unpaidBreakMinutes: number;
    if (shift.billable_unpaid_break_is_manual && shift.billable_unpaid_break_minutes != null) {
        unpaidBreakMinutes = shift.billable_unpaid_break_minutes;
    } else if (hasCompletedTimesheetBreaks && shift.actual_unpaid_break_minutes != null) {
        unpaidBreakMinutes = shift.actual_unpaid_break_minutes;
    } else if (hasActualTimes && shift.billable_unpaid_break_minutes != null) {
        unpaidBreakMinutes = shift.billable_unpaid_break_minutes;
    } else if (hasActualTimes && shift.actual_unpaid_break_minutes != null) {
        unpaidBreakMinutes = shift.actual_unpaid_break_minutes;
    } else {
        unpaidBreakMinutes = shift.unpaid_break_minutes ?? 0;
    }

    return {
        id: shift.id ?? undefined,
        shiftDate,
        startTime,
        endTime,
        unpaidBreakMinutes: Math.max(0, Math.round(unpaidBreakMinutes)),
        paidBreakMinutes: shift.paid_break_minutes ?? 0,
        breakStart: shift.break_start ?? null,
        breakEnd: shift.break_end ?? null,
        unpaidBreaks: shift.unpaid_breaks ?? null,
        organizationId: shift.organization_id ?? null,
        departmentId: shift.department_id ?? null,
        subDepartmentId: shift.sub_department_id ?? null,
        roleId: shift.role_id ?? null,
        userContractId: shift.user_contract_id ?? null,
        isTraining: shift.is_training ?? false,
        targetEmploymentType: shift.target_employment_type ?? null,
        targetRequiresFlexible: shift.target_requires_flexible ?? false,
        jurisdiction: shift.jurisdiction ?? null,
    };
}
