/**
 * Group colour classes for the bid and offer lists, built while their rows are
 * mapped (outside render), so they read the group list's current snapshot.
 * The group comes from the shift's own group fields — its id, name or legacy
 * key — never from a department or role name ("Box Office" is no group).
 */
import {
    GROUP_COLOR_CLASSES, NEUTRAL_COLOR_CLASSES, isShiftGroupColor, type GroupColorClasses,
} from '@/modules/shift-groups/domain/palette';
import {
    findShiftGroup,
    useShiftGroupStore,
    type ShiftGroupIndex,
} from '@/modules/shift-groups/state/shiftGroupStore';

export interface ResolvedBidShiftGroup {
    groupId: string | null;
    groupName: string;
    subGroupName: string;
    badgeClass: string;
}

/**
 * Resolve a bid/open shift's live group id, display name, subgroup name, and
 * colour badge from the organisation's `shift_groups` store with fallback to
 * the embedded `shift_subgroup -> shift_groups` relation.
 */
export function resolveBidShiftGroup(
    shift: Record<string, any>,
    index: ShiftGroupIndex = useShiftGroupStore.getState().index,
): ResolvedBidShiftGroup {
    const liveGroup = findShiftGroup(shift, index);
    const rawSub = shift.shift_subgroup;
    const sub = Array.isArray(rawSub) ? rawSub[0] : rawSub;
    const rawSg = sub?.shift_groups;
    const sg = Array.isArray(rawSg) ? rawSg[0] : rawSg;

    const groupId: string | null =
        liveGroup?.id ?? sg?.id ?? shift.group_id ?? sub?.group_id ?? null;
    const groupName: string =
        liveGroup?.name
        || sg?.name
        || shift.group_name
        || shift.departments?.name
        || 'General';
    const subGroupName: string =
        shift.sub_group_name
        || sub?.name
        || 'General';

    const colorClasses = liveGroup
        ? GROUP_COLOR_CLASSES[liveGroup.color]
        : (sg?.color && isShiftGroupColor(sg.color)
            ? GROUP_COLOR_CLASSES[sg.color]
            : NEUTRAL_COLOR_CLASSES);

    return { groupId, groupName, subGroupName, badgeClass: colorClasses.badge };
}

function classesFor(groupRef: unknown): GroupColorClasses {
    const group = findShiftGroup(groupRef, useShiftGroupStore.getState().index);
    return group ? GROUP_COLOR_CLASSES[group.color] : NEUTRAL_COLOR_CLASSES;
}

/** A badge in the group's colour. */
export function getDeptColor(groupRef: unknown): string {
    return classesFor(groupRef).badge;
}

/** A table row tinted in the group's colour, with a stripe on its first cell. */
export function getRowClass(groupRef: unknown): string {
    return classesFor(groupRef).row;
}

// Inline classes for mobile list rows (div-based, not table-row):
// a soft tint with a 4px left stripe, in the same colour as getRowClass.
export type DeptAccent = {
    bg: string;
    stripe: string;
    dot: string;
};

export function getDeptAccent(groupRef: unknown): DeptAccent {
    const c = classesFor(groupRef);
    return { bg: c.tint, stripe: c.stripe, dot: c.swatch };
}
