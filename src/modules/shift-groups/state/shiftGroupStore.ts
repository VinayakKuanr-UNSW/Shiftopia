/**
 * The active organisation's groups, held where any card can read them without
 * a provider (tests render cards bare). ShiftGroupsSync fills it from
 * useShiftGroups, so a rename or recolour in Settings reaches every card.
 *
 * findShiftGroup answers "which group is this shift in?" for any shift-shaped
 * object: by group id first, then by systemKey (e.g. 'office'), then by the
 * live group's name. All lookups use Map (never plain-object property access)
 * so hostile keys like '__proto__' or 'toString' are inert.
 */
import { create } from 'zustand';
import type { ShiftGroup } from '../domain/shiftGroups';
import { isShiftGroupColor, type ShiftGroupColor } from '../domain/palette';

export interface ShiftGroupIndex {
    byId: ReadonlyMap<string, ShiftGroup>;
    byName: ReadonlyMap<string, ShiftGroup>;
    bySystemKey: ReadonlyMap<string, ShiftGroup>;
}

const EMPTY: ShiftGroupIndex = {
    byId: new Map(),
    byName: new Map(),
    bySystemKey: new Map(),
};

export function indexGroups(groups: readonly ShiftGroup[]): ShiftGroupIndex {
    const bySystemKey = new Map<string, ShiftGroup>();
    for (const g of groups) {
        if (g.systemKey) bySystemKey.set(g.systemKey.trim().toLowerCase(), g);
    }
    return {
        byId: new Map(groups.map((g) => [g.id, g])),
        byName: new Map(groups.map((g) => [g.name.trim().toLowerCase(), g])),
        bySystemKey,
    };
}

interface ShiftGroupStore {
    index: ShiftGroupIndex;
    setGroups: (groups: readonly ShiftGroup[]) => void;
}

export const useShiftGroupStore = create<ShiftGroupStore>((set) => ({
    index: EMPTY,
    setGroups: (groups) => set({ index: indexGroups(groups) }),
}));

type Loose = Record<string, unknown> | null | undefined;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const firstObj = (v: unknown): Loose => {
    if (Array.isArray(v)) return firstObj(v[0]);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
};

/** Extract the nested subgroup & group embeds (unwrapping PostgREST 1-element arrays). */
function embedsOf(s: Loose): { sub: Loose; grp: Loose } {
    if (!s) return { sub: null, grp: null };
    const sub = firstObj(s.subgroup) ?? firstObj(s.shift_subgroup) ?? firstObj(s.shift_subgroups);
    const grp = firstObj(s.group) ?? firstObj(sub?.group) ?? firstObj(sub?.shift_groups);
    return { sub, grp };
}

/** The group id a row carries, if any. */
function groupIdOf(s: Loose): string | null {
    if (!s) return null;
    const { sub, grp } = embedsOf(s);
    return str(s.group_id) ?? str(s.groupId) ?? str(sub?.group_id) ?? str(grp?.id);
}

/** The systemKey a row carries, if any (e.g. 'office'). */
function systemKeyOf(s: Loose): string | null {
    if (!s) return null;
    const { grp } = embedsOf(s);
    return str(s.system_key) ?? str(s.systemKey) ?? str(grp?.system_key) ?? str(grp?.systemKey);
}

/** The live group names a row carries, most specific first. */
function groupNamesOf(s: Loose): string[] {
    if (!s) return [];
    const { grp } = embedsOf(s);
    return [str(s.group_name), str(s.groupName), str(grp?.name), str(s.group)]
        .filter((n): n is string => n !== null);
}

/** The group a shift (or a bare group id / systemKey / name) belongs to, or null when it is not one of the organisation's. */
export function findShiftGroup(ref: unknown, index: ShiftGroupIndex): ShiftGroup | null {
    if (typeof ref === 'string') {
        const trimmed = ref.trim();
        if (!trimmed) return null;
        const lower = trimmed.toLowerCase();
        return index.byId.get(trimmed)
            ?? index.bySystemKey.get(lower)
            ?? index.byName.get(lower)
            ?? null;
    }
    const s = firstObj(ref);
    const id = groupIdOf(s);
    if (id && index.byId.has(id)) return index.byId.get(id) ?? null;
    const sysKey = systemKeyOf(s);
    if (sysKey) {
        const bySys = index.bySystemKey.get(sysKey.trim().toLowerCase());
        if (bySys) return bySys;
    }
    for (const name of groupNamesOf(s)) {
        const g = index.byName.get(name.trim().toLowerCase());
        if (g) return g;
    }
    return null;
}

/** Hook form: the group for a shift-shaped value, re-rendering when the groups change. */
export function useShiftGroupOf(ref: unknown): ShiftGroup | null {
    const index = useShiftGroupStore((st) => st.index);
    return findShiftGroup(ref, index);
}

/** The current index, for components that resolve several shifts with findShiftGroup. */
export function useShiftGroupIndex(): ShiftGroupIndex {
    return useShiftGroupStore((st) => st.index);
}

/**
 * The colour for a card: an explicit palette token wins; otherwise the group
 * named by `explicit` (id, name or legacy key), then the one the shift itself
 * names. Null means neutral.
 */
export function resolveGroupColor(explicit: unknown, shift: unknown, index: ShiftGroupIndex): ShiftGroupColor | null {
    if (isShiftGroupColor(explicit)) return explicit;
    return findShiftGroup(explicit, index)?.color ?? findShiftGroup(shift, index)?.color ?? null;
}
