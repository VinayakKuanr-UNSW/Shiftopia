/**
 * Reads and writes of the organisation's group list and a sub-department's
 * subgroup list. Plain table access: RLS decides who may write (groups: the
 * organisation's Administrator; subgroups: whoever edits rosters or manages
 * templates there), and triggers enforce the rest (names trimmed and unique,
 * Office and Administration locked, archive refused while upcoming shifts
 * remain). A write RLS refuses touches no row, so every targeted write asks for
 * the count and goes through assertWrote.
 */
import { supabase } from '@/platform/supabase/client';
import { assertWrote } from '@/platform/supabase/writes';
import { DEFAULT_SHIFT_GROUP_COLOR, isShiftGroupColor, type ShiftGroupColor } from '../domain/palette';
import type { ShiftGroup, ShiftSubgroup } from '../domain/shiftGroups';

/** The only system keys the database allows (CHECKs on system_key). */
const OFFICE_KEY = 'office' as const;
const ADMINISTRATION_KEY = 'administration' as const;

const GROUP_COLUMNS = 'id, organization_id, name, color, sort_order, system_key, archived_at';
const SUBGROUP_COLUMNS =
    'id, organization_id, sub_department_id, group_id, name, sort_order, required_headcount, min_headcount, system_key, archived_at';

interface GroupRow {
    id: string; organization_id: string; name: string; color: string; sort_order: number;
    system_key: string | null; archived_at: string | null;
}
interface SubgroupRow {
    id: string; organization_id: string; sub_department_id: string; group_id: string; name: string;
    sort_order: number; required_headcount: number; min_headcount: number;
    system_key: string | null; archived_at: string | null;
}

export function toShiftGroup(r: GroupRow): ShiftGroup {
    return {
        id: r.id,
        organizationId: r.organization_id,
        name: r.name,
        color: isShiftGroupColor(r.color) ? r.color : DEFAULT_SHIFT_GROUP_COLOR,
        sortOrder: r.sort_order,
        systemKey: r.system_key === OFFICE_KEY ? OFFICE_KEY : null,
        archivedAt: r.archived_at,
    };
}

export function toShiftSubgroup(r: SubgroupRow): ShiftSubgroup {
    return {
        id: r.id,
        organizationId: r.organization_id,
        subDepartmentId: r.sub_department_id,
        groupId: r.group_id,
        name: r.name,
        sortOrder: r.sort_order,
        requiredHeadcount: r.required_headcount,
        minHeadcount: r.min_headcount,
        systemKey: r.system_key === ADMINISTRATION_KEY ? ADMINISTRATION_KEY : null,
        archivedAt: r.archived_at,
    };
}

// ── Groups ──────────────────────────────────────────────────────────────────

export async function listShiftGroups(organizationId: string): Promise<ShiftGroup[]> {
    const { data, error } = await supabase
        .from('shift_groups')
        .select(GROUP_COLUMNS)
        .eq('organization_id', organizationId)
        .order('sort_order')
        .order('name');
    if (error) throw error;
    return (data ?? []).map(toShiftGroup);
}

export interface NewShiftGroup {
    organizationId: string;
    name: string;
    color: ShiftGroupColor;
    sortOrder: number;
}

export async function createShiftGroup(input: NewShiftGroup): Promise<ShiftGroup> {
    const { data, error } = await supabase
        .from('shift_groups')
        .insert({
            organization_id: input.organizationId,
            name: input.name,
            color: input.color,
            sort_order: input.sortOrder,
        })
        .select(GROUP_COLUMNS)
        .single();
    if (error) throw error;
    return toShiftGroup(data);
}

export interface ShiftGroupPatch {
    name?: string;
    color?: ShiftGroupColor;
    sortOrder?: number;
    /** An ISO timestamp archives; null restores. */
    archivedAt?: string | null;
}

export async function updateShiftGroup(id: string, patch: ShiftGroupPatch): Promise<void> {
    const res = await supabase
        .from('shift_groups')
        .update(
            {
                ...(patch.name !== undefined && { name: patch.name }),
                ...(patch.color !== undefined && { color: patch.color }),
                ...(patch.sortOrder !== undefined && { sort_order: patch.sortOrder }),
                ...(patch.archivedAt !== undefined && { archived_at: patch.archivedAt }),
            },
            { count: 'exact' },
        )
        .eq('id', id);
    if (res.error) throw res.error;
    assertWrote(res, 'change this group');
}

// ── Subgroups ───────────────────────────────────────────────────────────────

export async function listShiftSubgroups(subDepartmentId: string): Promise<ShiftSubgroup[]> {
    const { data, error } = await supabase
        .from('shift_subgroups')
        .select(SUBGROUP_COLUMNS)
        .eq('sub_department_id', subDepartmentId)
        .order('sort_order')
        .order('name');
    if (error) throw error;
    return (data ?? []).map(toShiftSubgroup);
}

export interface NewShiftSubgroup {
    organizationId: string;
    subDepartmentId: string;
    groupId: string;
    name: string;
    sortOrder: number;
}

export async function createShiftSubgroup(input: NewShiftSubgroup): Promise<ShiftSubgroup> {
    const { data, error } = await supabase
        .from('shift_subgroups')
        .insert({
            organization_id: input.organizationId,
            sub_department_id: input.subDepartmentId,
            group_id: input.groupId,
            name: input.name,
            sort_order: input.sortOrder,
        })
        .select(SUBGROUP_COLUMNS)
        .single();
    if (error) throw error;
    return toShiftSubgroup(data);
}

export interface ShiftSubgroupPatch {
    name?: string;
    sortOrder?: number;
    archivedAt?: string | null;
}

export async function updateShiftSubgroup(id: string, patch: ShiftSubgroupPatch): Promise<void> {
    const res = await supabase
        .from('shift_subgroups')
        .update(
            {
                ...(patch.name !== undefined && { name: patch.name }),
                ...(patch.sortOrder !== undefined && { sort_order: patch.sortOrder }),
                ...(patch.archivedAt !== undefined && { archived_at: patch.archivedAt }),
            },
            { count: 'exact' },
        )
        .eq('id', id);
    if (res.error) throw res.error;
    assertWrote(res, 'change this subgroup');
}

// ── Errors in plain words ───────────────────────────────────────────────────

/**
 * What to tell the person when a write fails. The rule triggers already raise
 * sentences written for people (locked group, upcoming shifts, archived group),
 * so those pass through; database codes become a reason and what to do.
 */
export function shiftGroupErrorMessage(error: unknown, what: 'group' | 'subgroup' = 'group'): string {
    const e = (error ?? {}) as { code?: string; message?: string };
    const message = String(e.message ?? '').trim();
    switch (e.code) {
        case '23505':
            return what === 'group'
                ? 'This organisation already has a group with that name. Choose another name.'
                : 'That group already has a subgroup with that name here. Choose another name.';
        case '23514': // check_violation: the rule triggers' own explanation
            return message || `That change to the ${what} isn't allowed.`;
        case '42501':
        case 'PERMISSION_DENIED':
            return what === 'group'
                ? "Only this organisation's Administrator can change its groups. Refresh and try again."
                : "You can't change subgroups in this sub-department, or it no longer exists. Refresh and try again.";
        default:
            return message
                ? `The ${what} could not be saved: ${message}`
                : `The ${what} could not be saved. Try again.`;
    }
}
