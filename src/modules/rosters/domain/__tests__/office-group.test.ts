/**
 * Dynamic shift groups — guards that stay after per-group maps were retired
 * (Phase 6: rosters read the organisation's live `shift_groups` / `shift_subgroups`
 * lists and place shifts by `subgroup_id`).
 *
 * Shift colour and names now come from the organisation's group list
 * (shift-groups: `findShiftGroup` / `groupToneStyle`), tested in
 * `shiftGroupStore.test.ts`. What must not come back is:
 *  - any surface guessing a group from free text (".includes('<venue>')") —
 *    "Box Office" is not Office;
 *  - per-venue CSS classes replacing `.group-card-glass` CSS variables;
 *  - the rosters module re-introducing fixed `GROUP_COLORS` / `ALL_GROUP_TYPES`
 *    / `resolveGroupType` maps.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(process.cwd(), 'src');

const stripComments = (code: string) =>
    code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) return name === '__tests__' ? [] : walk(p);
        return /\.(ts|tsx)$/.test(name) ? [p] : [];
    });

describe('no surface guesses a group from free text', () => {
    it('has no .includes("<venue>") matcher anywhere in src', () => {
        const VENUE_MATCH = /\.includes\(\s*['"](convention|exhibition|theatre|theater|cutaway)['"]\s*\)/;
        const offenders = walk(SRC)
            .filter((p) => VENUE_MATCH.test(stripComments(readFileSync(p, 'utf-8'))))
            .map((p) => p.slice(SRC.length + 1));
        expect(offenders).toEqual([]);
    });

    it('has no per-venue CSS left', () => {
        const css = readFileSync(join(SRC, 'index.css'), 'utf-8');
        expect(css).not.toMatch(/\.dept-(badge|row)-|\.dept-card-glass-(convention|exhibition|theatre|cutaway|office|default)/);
        expect(css).toMatch(/\.light \.group-card-glass/);
    });
});

describe('rosters and swept surfaces do not revive retired fixed-group maps or legacy tables', () => {
    const MODULES = resolve(SRC, 'modules');
    const PHASE7_MODULES = ['planning', 'timesheets', 'payroll', 'shift-groups'].map((m) =>
        resolve(MODULES, m),
    );

    it('has no GROUP_COLORS, UNASSIGNED_COLORS, ALL_GROUP_TYPES, GROUP_DISPLAY_NAMES, or resolveGroupType in src', () => {
        const RETIRED = /\b(GROUP_COLORS|UNASSIGNED_COLORS|ALL_GROUP_TYPES|GROUP_DISPLAY_NAMES|resolveGroupType)\b/;
        const offenders = walk(SRC)
            .filter((p) => RETIRED.test(stripComments(readFileSync(p, 'utf-8'))))
            .map((p) => p.slice(SRC.length + 1));
        expect(offenders).toEqual([]);
    });

    it('has no queries selecting from rosters, roster_groups, or roster_subgroups anywhere in src/modules or get-roster-view', () => {
        const LEGACY_QUERY = /roster_(?:sub)?groups\s*\(|\.from\(\s*['"](?:rosters|roster_(?:sub)?groups)['"]\s*\)/;
        const offenders = walk(MODULES)
            .filter((p) => LEGACY_QUERY.test(stripComments(readFileSync(p, 'utf-8'))))
            .map((p) => p.slice(SRC.length + 1));
        expect(offenders).toEqual([]);

        const bff = stripComments(
            readFileSync(resolve(process.cwd(), 'supabase/functions/get-roster-view/index.ts'), 'utf-8'),
        );
        expect(bff).not.toMatch(/\b(roster_id|roster_subgroup_id|shift_group_id|roster_subgroups|roster_groups)\b/);
        expect(bff).toContain('subgroup_id');
        expect(bff).toContain('shift_subgroup:shift_subgroups(');
    });

    it('has no roster_groups, roster_subgroups, or hardcoded venue keys in planning, timesheets, payroll, or shift-groups', () => {
        const LEGACY_TOKEN = /\b(roster_groups|roster_subgroups|roster_subgroup|convention_centre|exhibition_centre|the_cutaway)\b/;
        const offenders = PHASE7_MODULES.flatMap(walk)
            .filter((p) => LEGACY_TOKEN.test(stripComments(readFileSync(p, 'utf-8'))))
            .map((p) => p.slice(SRC.length + 1));
        expect(offenders).toEqual([]);
    });
});
