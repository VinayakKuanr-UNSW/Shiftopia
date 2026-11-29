import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/platform/supabase/client';
import { RosterGroupStructure, RosterStructure, RosterSubGroupStructure } from '../model/roster.types';
import { isValidUuid } from '@/modules/rosters/api/shifts.api';
import { DEFAULT_SHIFT_GROUP_COLOR, isShiftGroupColor } from '@/modules/shift-groups/domain/palette';

export const ROSTER_STRUCTURE_KEY = 'rosterStructure';

interface ShiftGroupRow {
    id: string;
    name: string;
    color: string;
    sort_order: number;
    system_key: string | null;
    archived_at: string | null;
}

interface ShiftSubgroupRow {
    id: string;
    group_id: string;
    sub_department_id: string;
    name: string;
    sort_order: number;
    system_key: string | null;
    archived_at: string | null;
    sub_departments?: { name?: string | null; department_id?: string | null } | null;
}

/**
 * Fetches the active organisation group list (`shift_groups`) paired with the
 * active subgroup rows (`shift_subgroups`) scoped to the selected department /
 * sub-department filters. Empty groups always appear; archived groups/subgroups
 * are excluded from the skeleton (historical shifts surface them on demand).
 */
async function fetchRosterStructure(
    organizationId: string | undefined,
    filters?: { departmentIds?: string[]; subDepartmentIds?: string[] },
): Promise<RosterStructure[]> {
    if (!organizationId || !isValidUuid(organizationId)) return [];

    const validSubDeptIds = (filters?.subDepartmentIds ?? []).filter(isValidUuid);
    const validDeptIds = (filters?.departmentIds ?? []).filter(isValidUuid);

    let subgroupQuery = supabase
        .from('shift_subgroups')
        .select('id, group_id, sub_department_id, name, sort_order, system_key, archived_at, sub_departments!inner(name, department_id)')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .order('sort_order')
        .order('name');

    if (validSubDeptIds.length > 0) {
        subgroupQuery = subgroupQuery.in('sub_department_id', validSubDeptIds);
    } else if (validDeptIds.length > 0) {
        subgroupQuery = subgroupQuery.in('sub_departments.department_id', validDeptIds);
    }

    const [groupsRes, subgroupsRes] = await Promise.all([
        supabase
            .from('shift_groups')
            .select('id, name, color, sort_order, system_key, archived_at')
            .eq('organization_id', organizationId)
            .is('archived_at', null)
            .order('sort_order')
            .order('name'),
        subgroupQuery,
    ]);

    if (groupsRes.error) {
        console.error('Error fetching shift groups:', groupsRes.error);
        return [];
    }
    if (subgroupsRes.error) {
        console.error('Error fetching shift subgroups:', subgroupsRes.error);
        return [];
    }

    const groupRows = (groupsRes.data ?? []) as ShiftGroupRow[];
    const subgroupRows = (subgroupsRes.data ?? []) as ShiftSubgroupRow[];

    const subGroupsByGroupId = new Map<string, RosterSubGroupStructure[]>();
    for (const row of subgroupRows) {
        const list = subGroupsByGroupId.get(row.group_id) ?? [];
        list.push({
            id: row.id,
            name: row.name,
            sortOrder: row.sort_order,
            subDepartmentId: row.sub_department_id,
            subDepartmentName: row.sub_departments?.name ?? null,
            systemKey: row.system_key === 'administration' ? 'administration' : null,
            archivedAt: row.archived_at,
        });
        subGroupsByGroupId.set(row.group_id, list);
    }

    const groups: RosterGroupStructure[] = groupRows
        .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
        .map((g) => ({
            id: g.id,
            name: g.name,
            color: isShiftGroupColor(g.color) ? g.color : DEFAULT_SHIFT_GROUP_COLOR,
            sortOrder: g.sort_order,
            systemKey: g.system_key === 'office' ? 'office' : null,
            archivedAt: g.archived_at,
            subGroups: (subGroupsByGroupId.get(g.id) ?? []).sort(
                (a, b) =>
                    a.sortOrder - b.sortOrder ||
                    a.name.localeCompare(b.name) ||
                    (a.subDepartmentName ?? '').localeCompare(b.subDepartmentName ?? ''),
            ),
        }));

    return [{ groups, appliedTemplateIds: [] }];
}

export function useRosterStructure(
    organizationId: string | undefined,
    _startDate?: string | null,
    _endDate?: string | null,
    filters?: { departmentIds?: string[]; subDepartmentIds?: string[] },
) {
    return useQuery({
        queryKey: [
            ROSTER_STRUCTURE_KEY,
            organizationId,
            filters?.departmentIds ?? [],
            filters?.subDepartmentIds ?? [],
        ],
        queryFn: () => fetchRosterStructure(organizationId, filters),
        enabled: !!organizationId && isValidUuid(organizationId),
        staleTime: 1000 * 60 * 5,
    });
}
