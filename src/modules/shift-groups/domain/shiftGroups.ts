/**
 * Shift groups and subgroups as the app sees them (tables shift_groups /
 * shift_subgroups). A group belongs to one organisation; a subgroup to one
 * sub-department, under one of its organisation's groups. Office (systemKey
 * 'office') and each sub-department's Administration are locked: the database
 * refuses renaming, archiving or deleting them.
 */
import type { ShiftGroupColor } from './palette';

export interface ShiftGroup {
    id: string;
    organizationId: string;
    name: string;
    color: ShiftGroupColor;
    sortOrder: number;
    /** 'office' for the locked full-time group; null for every group an organisation makes. */
    systemKey: 'office' | null;
    archivedAt: string | null;
}

export interface ShiftSubgroup {
    id: string;
    organizationId: string;
    subDepartmentId: string;
    groupId: string;
    name: string;
    sortOrder: number;
    requiredHeadcount: number;
    minHeadcount: number;
    /** 'administration' for Office's locked subgroup; null otherwise. */
    systemKey: 'administration' | null;
    archivedAt: string | null;
}

export const isLocked = (row: { systemKey: string | null }): boolean => row.systemKey !== null;
export const isArchived = (row: { archivedAt: string | null }): boolean => row.archivedAt !== null;

/** Display order: by sortOrder, then name, so equal orders stay stable. */
export function byDisplayOrder<T extends { sortOrder: number; name: string }>(rows: readonly T[]): T[] {
    return [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** The order a new row should take: after everything already there. */
export function nextSortOrder(rows: readonly { sortOrder: number }[]): number {
    return rows.reduce((max, r) => Math.max(max, r.sortOrder), 0) + 1;
}

/**
 * Moving one row up or down among its siblings. Returns the sort orders to
 * write — every row renumbered 1..n in the new order, but only the rows whose
 * number changed — or [] when the move is not possible (already first/last,
 * unknown id). Renumbering heals duplicate or gapped orders as a side effect.
 */
export function reorderMoves<T extends { id: string; sortOrder: number; name: string }>(
    rows: readonly T[],
    id: string,
    direction: 'up' | 'down',
): { id: string; sortOrder: number }[] {
    const ordered = byDisplayOrder(rows);
    const from = ordered.findIndex((r) => r.id === id);
    const to = direction === 'up' ? from - 1 : from + 1;
    if (from < 0 || to < 0 || to >= ordered.length) return [];
    const moved = [...ordered];
    [moved[from], moved[to]] = [moved[to], moved[from]];
    return moved
        .map((r, i) => ({ id: r.id, sortOrder: i + 1, was: r.sortOrder }))
        .filter((r) => r.sortOrder !== r.was)
        .map(({ id: rowId, sortOrder }) => ({ id: rowId, sortOrder }));
}

/** A name the database will accept (trimmed, 1–60 chars), or the reason it won't. */
export function validateName(raw: string): { ok: true; name: string } | { ok: false; reason: string } {
    const name = raw.trim();
    if (name.length === 0) return { ok: false, reason: 'Enter a name.' };
    if (name.length > 60) return { ok: false, reason: 'Keep the name to 60 characters or fewer.' };
    return { ok: true, name };
}
