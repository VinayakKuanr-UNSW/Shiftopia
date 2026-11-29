/**
 * Group Mode Projector (Worker-Safe)
 *
 * Transforms a flat WorkerShiftDTO[] + optional WorkerRosterStructureDTO[]
 * (from the live `shift_groups` / `shift_subgroups` lists) into a
 * GroupProjection. NO React, NO DOM, NO raw Shift entities.
 */

import type {
  ProjectedSubGroup,
  ProjectedGroup,
  GroupProjection,
  GroupStats,
  SubGroupStats,
} from '../types';
import type {
  WorkerShiftDTO,
  WorkerRosterStructureDTO,
  ProjectedShiftResult,
} from '../worker/protocol';
import { minutesToHours } from '../utils/duration';
import { coverageHealth } from '../utils/coverage';
import { statsFromProjectedShifts } from './stats.util';
import { toProjectedShift } from './shared';

const UNASSIGNED_GROUP_ID = 'unassigned';

function subGroupStats(shifts: ProjectedShiftResult[]): SubGroupStats {
  const assigned = shifts.filter(s => !!s.employeeId).length;
  const netMins = shifts.reduce((acc, s) => acc + s.netMinutes, 0);

  return {
    totalShifts: shifts.length,
    assignedShifts: assigned,
    totalHours: minutesToHours(netMins),
  };
}

function groupStatsFrom(subGroups: ProjectedSubGroup[]): GroupStats {
  const allShifts = subGroups.flatMap(sg =>
    Object.values(sg.shiftsByDate).flat(),
  ) as unknown as ProjectedShiftResult[];

  const assigned = allShifts.filter(s => !!s.employeeId).length;
  const netMins = allShifts.reduce((acc, s) => acc + s.netMinutes, 0);

  return {
    totalShifts: allShifts.length,
    assignedShifts: assigned,
    subGroupCount: subGroups.length,
    totalHours: minutesToHours(netMins),
  };
}

interface SubGroupSlot {
  id: string;
  name: string;
  sortOrder: number;
  subDepartmentId: string | null;
  subDepartmentName: string | null;
  systemKey: 'administration' | null;
  archived: boolean;
  shiftsByDate: Map<string, ProjectedShiftResult[]>;
}

interface GroupSlot {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  systemKey: 'office' | null;
  archived: boolean;
  isUnassigned: boolean;
  subGroups: Map<string, SubGroupSlot>;
}

interface GroupProjectorContext {
  rosterStructures?: WorkerRosterStructureDTO[];
}

export function projectGroup(
  shifts: WorkerShiftDTO[],
  ctx: GroupProjectorContext = {},
): GroupProjection {
  const groupsById = new Map<string, GroupSlot>();
  const groupIdBySubgroupId = new Map<string, string>();
  const hasStructure = (ctx.rosterStructures ?? []).some(r => r.groups.length > 0);

  // 1. Seed skeleton from the organisation's live group & subgroup lists.
  //    Empty active groups remain visible even with zero subgroups or shifts.
  for (const structure of ctx.rosterStructures ?? []) {
    for (const g of structure.groups) {
      let groupSlot = groupsById.get(g.id);
      if (!groupSlot) {
        groupSlot = {
          id: g.id,
          name: g.name,
          color: g.color || 'slate',
          sortOrder: g.sortOrder,
          systemKey: g.systemKey ?? null,
          archived: Boolean(g.archived),
          isUnassigned: false,
          subGroups: new Map(),
        };
        groupsById.set(g.id, groupSlot);
      }

      for (const sg of g.subGroups) {
        groupIdBySubgroupId.set(sg.id, g.id);
        if (!groupSlot.subGroups.has(sg.id)) {
          groupSlot.subGroups.set(sg.id, {
            id: sg.id,
            name: sg.name,
            sortOrder: sg.sortOrder,
            subDepartmentId: sg.subDepartmentId ?? null,
            subDepartmentName: sg.subDepartmentName ?? null,
            systemKey: sg.systemKey ?? null,
            archived: Boolean(sg.archived),
            shiftsByDate: new Map(),
          });
        }
      }
    }
  }

  // 2. Place every shift strictly by groupId / subgroupId (never by name guessing).
  const allProjected: ProjectedShiftResult[] = [];

  for (const shift of shifts) {
    const resolvedGroupId =
      shift.groupId ??
      (shift.subgroupId ? groupIdBySubgroupId.get(shift.subgroupId) ?? null : null) ??
      UNASSIGNED_GROUP_ID;

    let groupSlot = groupsById.get(resolvedGroupId);
    if (!groupSlot) {
      const isUnassigned = resolvedGroupId === UNASSIGNED_GROUP_ID;
      groupSlot = {
        id: resolvedGroupId,
        name: isUnassigned ? 'Unassigned' : (shift.groupName?.trim() || 'Unknown Group'),
        color: isUnassigned ? 'slate' : (shift.groupColor || 'slate'),
        sortOrder: isUnassigned
          ? Number.MAX_SAFE_INTEGER
          : (shift.groupSort ?? Number.MAX_SAFE_INTEGER - 1),
        systemKey: isUnassigned ? null : (shift.groupSystemKey ?? null),
        // If active structure was provided and didn't include this group, it is archived.
        archived: !isUnassigned && hasStructure,
        isUnassigned,
        subGroups: new Map(),
      };
      groupsById.set(resolvedGroupId, groupSlot);
    }

    const subGroupName = shift.subGroupName?.trim() || 'General';
    const subgroupKey = shift.subgroupId ?? `adhoc-${resolvedGroupId}-${subGroupName}`;

    let subSlot = groupSlot.subGroups.get(subgroupKey);
    if (!subSlot) {
      subSlot = {
        id: subgroupKey,
        name: subGroupName,
        sortOrder: shift.subgroupSort ?? Number.MAX_SAFE_INTEGER,
        subDepartmentId: shift.subDepartmentId ?? null,
        subDepartmentName: shift.subDepartmentName ?? null,
        systemKey: shift.subgroupSystemKey ?? null,
        archived: !groupSlot.isUnassigned && hasStructure && Boolean(shift.subgroupId),
        shiftsByDate: new Map(),
      };
      groupSlot.subGroups.set(subgroupKey, subSlot);
    }

    const dateList = subSlot.shiftsByDate.get(shift.shiftDate) ?? [];
    const ps = toProjectedShift(shift);
    dateList.push(ps);
    subSlot.shiftsByDate.set(shift.shiftDate, dateList);
    allProjected.push(ps);
  }

  // 3. Sort groups & subgroups deterministically and emit immutable snapshots.
  const sortedGroups = Array.from(groupsById.values()).sort((a, b) => {
    if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
    return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
  });

  const groups: ProjectedGroup[] = [];

  for (const g of sortedGroups) {
    const sortedSubs = Array.from(g.subGroups.values()).sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.name.localeCompare(b.name) ||
        (a.subDepartmentName ?? '').localeCompare(b.subDepartmentName ?? '') ||
        a.id.localeCompare(b.id),
    );

    const subGroups: ProjectedSubGroup[] = sortedSubs.map(sg => {
      const shiftsByDate: Record<string, ProjectedShiftResult[]> = {};
      sg.shiftsByDate.forEach((dayShifts, date) => {
        shiftsByDate[date] = dayShifts;
      });
      const allShifts = Object.values(shiftsByDate).flat();
      const assigned = allShifts.filter(s => !!s.employeeId).length;

      return {
        id: sg.id,
        name: sg.name,
        sortOrder: sg.sortOrder,
        subDepartmentId: sg.subDepartmentId,
        subDepartmentName: sg.subDepartmentName,
        systemKey: sg.systemKey,
        archived: sg.archived,
        shiftsByDate: shiftsByDate as any,
        coverage: coverageHealth(assigned, allShifts.length),
        stats: subGroupStats(allShifts),
      };
    });

    if (g.isUnassigned && !subGroups.some(sg => Object.keys(sg.shiftsByDate).length > 0)) {
      continue;
    }

    groups.push({
      id: g.id,
      name: g.name,
      color: g.color,
      sortOrder: g.sortOrder,
      systemKey: g.systemKey,
      archived: g.archived,
      isUnassigned: g.isUnassigned,
      subGroups,
      stats: groupStatsFrom(subGroups),
    });
  }

  return {
    groups,
    stats: statsFromProjectedShifts(allProjected),
  };
}
