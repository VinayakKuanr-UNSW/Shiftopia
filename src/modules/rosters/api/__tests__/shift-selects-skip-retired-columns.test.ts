import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Migration 20261129080000_retire_legacy_roster_groups dropped
 * `shifts.roster_id`, `shifts.roster_subgroup_id` and `shifts.shift_group_id`.
 * PostgREST fails the WHOLE select when one named column is missing, so a list
 * select still naming them returns 400 and the Rosters planner gets no shifts.
 *
 * Reads the select strings in shifts.queries.ts (the `*_SELECT` constants).
 */

const SOURCE = readFileSync(
    resolve(process.cwd(), 'src/modules/rosters/api/shifts.queries.ts'),
    'utf8',
);

const selects = [...SOURCE.matchAll(/const (\w+_SELECT)\s*=\s*`([\s\S]*?)`/g)].map(
    ([, name, body]) => ({ name, columns: body.split(/[\s,()]+/).filter(Boolean) }),
);

describe('shift selects name no retired columns', () => {
    it('finds the select constants (guards against an empty match)', () => {
        expect(selects.map((s) => s.name)).toContain('SHIFT_SELECT');
    });

    it.each(['roster_id', 'roster_subgroup_id', 'shift_group_id'])('no select names shifts.%s', (column) => {
        const offenders = selects.filter((s) => s.columns.includes(column)).map((s) => s.name);
        expect(offenders).toEqual([]);
    });
});
