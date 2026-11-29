import type { ShiftGroupColor } from '@/modules/shift-groups/domain/palette';

/** Live subgroup row in the organisation's roster structure (from `shift_subgroups`). */
export interface RosterSubGroupStructure {
    id: string;
    name: string;
    sortOrder: number;
    subDepartmentId: string;
    subDepartmentName?: string | null;
    systemKey: 'administration' | null;
    archivedAt: string | null;
}

/** Live group row in the organisation's roster structure (from `shift_groups`). */
export interface RosterGroupStructure {
    id: string;
    name: string;
    color: ShiftGroupColor;
    sortOrder: number;
    systemKey: 'office' | null;
    archivedAt: string | null;
    subGroups: RosterSubGroupStructure[];
}

/**
 * Group + subgroup skeleton for the live calendar.
 * Per-day rosters are gone; `groups` holds the organisation's active groups
 * paired with the active subgroups in the current scope.
 */
export interface RosterStructure {
    groups: RosterGroupStructure[];
    appliedTemplateIds: string[];
}
