/**
 * Swap rows for the shift-card dumps, shared by swaps.dom.test.tsx and
 * swap-modals.dom.test.tsx.
 *
 * The mappers are COPIES of swaps.api.ts's module-private `mapDbToSwapRequest`
 * / `mapDbShift` / `mapDbEmployee` (reached only through Supabase reads).
 * Phase 1 replaces them with `fromSwapShift`; the dumps then show any difference.
 * Rows carry the `shift_subgroup` embed because that is the only place a swap
 * row's group comes from.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- untyped DB rows, as in swaps.api.ts */
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import { GROUPS, caseByKey } from './fixtures';

export const VIEWER = 'viewer-1';

/** A shift row as the swaps queries embed it: group data only via shift_subgroup. */
export function asSwapShiftRow(s: Shift) {
    const g = GROUPS.find((x) => x.id === s.group_id);
    const { group_id: _g, group_name: _n, group_color: _c, ...rest } = s as any;
    return {
        ...rest,
        shift_subgroup: { id: s.subgroup_id, name: s.sub_group_name, group_id: g?.id, shift_groups: g ? { id: g.id, name: g.name, color: g.color } : null },
    };
}

/** COPY of swaps.api.ts mapDbShift. */
export function mapDbShift(shift: any): any {
    if (!shift) return undefined;
    const sub = Array.isArray(shift.shift_subgroup) ? shift.shift_subgroup[0] : shift.shift_subgroup;
    const sg = Array.isArray(sub?.shift_groups) ? sub?.shift_groups[0] : sub?.shift_groups;
    return {
        ...shift,
        id: shift.id,
        organizationId: shift.organization_id,
        departmentId: shift.department_id,
        subDepartmentId: shift.sub_department_id,
        shiftDate: shift.shift_date,
        startTime: shift.start_time,
        endTime: shift.end_time,
        roleId: shift.role_id,
        netLength: shift.net_length_minutes,
        paidBreakDuration: shift.paid_break_minutes ?? 0,
        unpaidBreakDuration: shift.unpaid_break_minutes ?? 0,
        lifecycleStatus: shift.lifecycle_status,
        stateId: undefined,
        subgroup_id: shift.subgroup_id ?? sub?.id ?? null,
        group_id: sg?.id ?? sub?.group_id ?? null,
        group_name: sg?.name ?? null,
        group_color: sg?.color ?? null,
        sub_group_name: sub?.name ?? null,
        shift_subgroup: sub ?? null,
        roles: shift.roles,
        departments: shift.departments,
        sub_departments: shift.sub_departments,
        organizations: shift.organizations,
    };
}

/** COPY of swaps.api.ts mapDbEmployee. */
export function mapDbEmployee(p: any): any {
    if (!p) return undefined;
    return {
        ...p, id: p.id, firstName: p.first_name, lastName: p.last_name,
        fullName: p.first_name && p.last_name ? `${p.first_name} ${p.last_name}`.trim() : (p.full_name || p.email),
        avatarUrl: p.avatar_url, email: p.email,
    };
}

/** COPY of swaps.api.ts mapDbToSwapRequest. */
export function mapDbToSwapRequest(row: any): any {
    const originalShift = mapDbShift(row.requester_shift);
    const requestedShift = mapDbShift(row.target_shift);
    const requestorEmployee = mapDbEmployee(row.requested_by);
    const targetEmployee = mapDbEmployee(row.swap_with);
    return {
        id: row.id,
        original_shift_id: row.requester_shift_id,
        requested_by_employee_id: row.requester_id,
        swap_with_employee_id: row.target_id,
        offered_shift_id: row.target_shift_id,
        status: row.status, reason: row.reason, created_at: row.created_at, updated_at: row.updated_at,
        originalShift, requestedShift, requestorEmployee, targetEmployee,
        swap_offers: (row.swap_offers || []).map((o: any) => ({ ...o, offered_shift: mapDbShift(o.offered_shift), offerer: mapDbEmployee(o.offerer) })),
        requester_shift: originalShift,
        requested_by: requestorEmployee,
        requester_shift_id: row.requester_shift_id,
        requester_id: row.requester_id,
        target_shift_id: row.target_shift_id,
    };
}

/** A swap of the case's shift; the viewer has offered the casual-level shift for it. */
export function swapRow(s: Shift) {
    const offered = caseByKey('casual-level').shift;
    return {
        id: `swap-${s.id}`,
        requester_shift_id: s.id,
        requester_id: s.assigned_employee_id ?? 'emp-1',
        target_id: null,
        target_shift_id: null,
        status: 'OPEN',
        reason: 'Family event',
        created_at: '2026-09-25T00:00:00Z',
        updated_at: '2026-09-25T00:00:00Z',
        requester_shift: asSwapShiftRow(s),
        requested_by: (s as any).assigned_profiles ?? { id: 'emp-1', first_name: 'Alex', last_name: 'Nguyen' },
        target_shift: null,
        swap_with: null,
        swap_offers: [{
            id: `offer-${s.id}`, swap_request_id: `swap-${s.id}`, offerer_id: VIEWER, offered_shift_id: offered.id, status: 'PENDING',
            created_at: '2026-09-26T00:00:00Z', offered_shift: asSwapShiftRow({ ...offered, id: 'sh-offered' } as Shift),
            offerer: { id: VIEWER, first_name: 'Viewer', last_name: 'Person' },
        }],
    };
}
