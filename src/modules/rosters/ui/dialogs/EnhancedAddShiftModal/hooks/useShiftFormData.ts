import React from 'react';
import {
    useRoles,
    useRemunerationLevels,
    useEmployees,
    useSkills,
    useLicenses,
    useEvents,
    useShiftsByDate,
} from '@/modules/rosters/state/useRosterShifts';
import { useRosterStructure } from '@/modules/rosters/state/useRosterStructure';
import type { RosterGroupStructure } from '@/modules/rosters/model/roster.types';
import type {
    Role,
    RemunerationLevel,
    Employee,
    Skill,
    License,
    Event,
    Roster,
    ShiftContext,
} from '../types';

const EMPTY_ARRAY: any[] = [];
const EMPTY_OBJECT: Record<string, string[]> = {};

interface UseShiftFormDataProps {
    isOpen: boolean;
    context: ShiftContext;
    editMode: boolean;
    existingShift?: any;
    selectedRosterId: string;
    setSelectedRosterId: (id: string) => void;
    selectedV8RoleId?: string;
    selectedSkills?: string[];
    selectedLicenses?: string[];
}

interface UseShiftFormDataReturn {
    roles: Role[];
    remunerationLevels: RemunerationLevel[];
    employees: Employee[];
    skills: Skill[];
    licenses: License[];
    events: Event[];
    rosters: Roster[];
    availableGroups: RosterGroupStructure[];
    rosterStructure: { groupId: string; subgroupId: string; subGroupName: string }[];
    activeSubGroups: Record<string, string[]>;
    isLoadingData: boolean;
}

export function useShiftFormData({
    isOpen,
    context,
    editMode,
    existingShift,
    selectedV8RoleId,
    selectedSkills,
    selectedLicenses,
}: UseShiftFormDataProps): UseShiftFormDataReturn {
    const contextDeptId = (editMode && existingShift?.department_id) || context.departmentId;
    const contextSubDeptId = (editMode && existingShift?.sub_department_id) || context.subDepartmentId;

    const departmentIds = React.useMemo(
        () => (contextDeptId ? [contextDeptId] : (context.departmentIds ?? [])),
        [contextDeptId, context.departmentIds],
    );
    const subDepartmentIds = React.useMemo(
        () => (contextSubDeptId ? [contextSubDeptId] : (context.subDepartmentIds ?? [])),
        [contextSubDeptId, context.subDepartmentIds],
    );

    // 1. Live organisation groups & scoped subgroups (`shift_groups` / `shift_subgroups`).
    const { data: structures = EMPTY_ARRAY, isLoading: isLoadingStructure } = useRosterStructure(
        isOpen ? context.organizationId : undefined,
        null,
        null,
        { departmentIds, subDepartmentIds },
    );

    const availableGroups: RosterGroupStructure[] = React.useMemo(
        () => structures[0]?.groups ?? EMPTY_ARRAY,
        [structures],
    );

    const rosterStructure = React.useMemo(
        () =>
            availableGroups.flatMap((g) =>
                g.subGroups.map((sg) => ({
                    groupId: g.id,
                    subgroupId: sg.id,
                    subGroupName: sg.name,
                })),
            ),
        [availableGroups],
    );

    // 2. Metadata hooks
    const { data: remunerationLevels = EMPTY_ARRAY, isLoading: isLoadingRem } = useRemunerationLevels();
    const { data: skills = EMPTY_ARRAY, isLoading: isLoadingSkills } = useSkills();
    const { data: licenses = EMPTY_ARRAY, isLoading: isLoadingLicenses } = useLicenses();
    const { data: events = EMPTY_ARRAY, isLoading: isLoadingEvents } = useEvents(
        isOpen ? context.organizationId : undefined,
    );

    const { data: employees = EMPTY_ARRAY, isLoading: isLoadingEmps } = useEmployees(
        isOpen ? context.organizationId : undefined,
        isOpen ? contextDeptId : undefined,
        isOpen ? contextSubDeptId : undefined,
        isOpen ? selectedV8RoleId : undefined,
        undefined,
        undefined,
        isOpen ? selectedSkills : undefined,
        isOpen ? selectedLicenses : undefined,
    );

    const { data: roles = EMPTY_ARRAY } = useRoles(
        isOpen ? context.organizationId : undefined,
        isOpen ? contextDeptId : undefined,
        isOpen ? contextSubDeptId : undefined,
    );

    // 3. Active subgroups hint for CREATE flow
    const { data: existingShifts = EMPTY_ARRAY } = useShiftsByDate(
        isOpen && !editMode ? context.organizationId ?? null : null,
        isOpen && !editMode ? context.date || null : null,
    );

    const activeSubGroups = React.useMemo(() => {
        if (!existingShifts.length) return EMPTY_OBJECT;

        const mapping: Record<string, Set<string>> = {};
        existingShifts.forEach((s) => {
            const grpId = s.group_id ?? s.shift_subgroup?.group_id;
            const sgId = s.subgroup_id ?? s.shift_subgroup?.id;
            if (!grpId || !sgId) return;
            if (!mapping[grpId]) mapping[grpId] = new Set();
            mapping[grpId].add(sgId);
        });

        const result: Record<string, string[]> = {};
        for (const [k, v] of Object.entries(mapping)) {
            result[k] = Array.from(v);
        }
        return result;
    }, [existingShifts]);

    const isLoadingData =
        isLoadingRem ||
        isLoadingEmps ||
        isLoadingSkills ||
        isLoadingLicenses ||
        isLoadingEvents ||
        isLoadingStructure;

    return {
        roles: roles as Role[],
        remunerationLevels: remunerationLevels as RemunerationLevel[],
        employees: employees as Employee[],
        skills: skills as Skill[],
        licenses: licenses as License[],
        events: events as Event[],
        rosters: EMPTY_ARRAY as Roster[],
        availableGroups,
        rosterStructure,
        activeSubGroups,
        isLoadingData,
    };
}
