/**
 * The active organisation's shift groups, one sub-department's subgroups, and
 * the writes on them. Every screen that colours or labels a shift reads groups
 * through SHIFT_GROUPS_KEY, so a rename or recolour here refreshes them all.
 *
 * canManage mirrors the database: groups need org.manage (zeta in this
 * organisation); subgroups need roster.edit there (gamma in the sub-department,
 * or zeta in the organisation). The database still decides; this only hides
 * controls that would be refused.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/platform/auth/useAuth';
import { allowsOrgManageIn, allowsShiftWriteAt } from '@/platform/auth/accessSuites';
import {
    createShiftGroup, createShiftSubgroup, listShiftGroups, listShiftSubgroups,
    updateShiftGroup, updateShiftSubgroup,
    type NewShiftGroup, type NewShiftSubgroup, type ShiftGroupPatch, type ShiftSubgroupPatch,
} from '../api/shiftGroups.api';
import type { ShiftGroup, ShiftSubgroup } from '../domain/shiftGroups';

export const SHIFT_GROUPS_KEY = 'shift-groups';
export const SHIFT_SUBGROUPS_KEY = 'shift-subgroups';

/** The list changes rarely, and every write here invalidates it. */
const LIST_STALE_MS = 5 * 60 * 1000;

export function useShiftGroups() {
    const { user, accessScope } = useAuth();
    const organizationId = accessScope?.organizationId ?? null;
    const queryClient = useQueryClient();

    const query = useQuery<ShiftGroup[]>({
        queryKey: [SHIFT_GROUPS_KEY, organizationId],
        queryFn: () => listShiftGroups(organizationId as string),
        enabled: organizationId !== null,
        staleTime: LIST_STALE_MS,
    });

    const refresh = () => queryClient.invalidateQueries({ queryKey: [SHIFT_GROUPS_KEY] });

    const create = useMutation({
        mutationFn: (input: Omit<NewShiftGroup, 'organizationId'>) =>
            createShiftGroup({ ...input, organizationId: organizationId as string }),
        onSuccess: refresh,
    });
    const update = useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: ShiftGroupPatch }) => updateShiftGroup(id, patch),
        onSettled: refresh,
    });
    const reorder = useMutation({
        mutationFn: async (moves: { id: string; sortOrder: number }[]) => {
            for (const m of moves) await updateShiftGroup(m.id, { sortOrder: m.sortOrder });
        },
        onSettled: refresh,
    });

    return {
        groups: query.data ?? [],
        isLoading: query.isLoading,
        error: query.error,
        organizationId,
        canManage: allowsOrgManageIn(user?.certificates, organizationId),
        create,
        update,
        reorder,
    };
}

export function useShiftSubgroups(subDepartmentId: string | null) {
    const { user, accessScope } = useAuth();
    const organizationId = accessScope?.organizationId ?? null;
    const queryClient = useQueryClient();

    const query = useQuery<ShiftSubgroup[]>({
        queryKey: [SHIFT_SUBGROUPS_KEY, subDepartmentId],
        queryFn: () => listShiftSubgroups(subDepartmentId as string),
        enabled: subDepartmentId !== null,
        staleTime: LIST_STALE_MS,
    });

    const refresh = () => queryClient.invalidateQueries({ queryKey: [SHIFT_SUBGROUPS_KEY] });

    const create = useMutation({
        mutationFn: (input: Omit<NewShiftSubgroup, 'organizationId' | 'subDepartmentId'>) =>
            createShiftSubgroup({
                ...input,
                organizationId: organizationId as string,
                subDepartmentId: subDepartmentId as string,
            }),
        onSuccess: refresh,
    });
    const update = useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: ShiftSubgroupPatch }) => updateShiftSubgroup(id, patch),
        onSettled: refresh,
    });
    const reorder = useMutation({
        mutationFn: async (moves: { id: string; sortOrder: number }[]) => {
            for (const m of moves) await updateShiftSubgroup(m.id, { sortOrder: m.sortOrder });
        },
        onSettled: refresh,
    });

    return {
        subgroups: query.data ?? [],
        isLoading: query.isLoading,
        error: query.error,
        canManage: allowsShiftWriteAt(user?.certificates, { organizationId, subDepartmentId }),
        create,
        update,
        reorder,
    };
}
