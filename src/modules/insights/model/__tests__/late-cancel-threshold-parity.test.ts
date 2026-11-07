/**
 * One late-cancellation threshold: 24 hours to the shift's start.
 *
 * A drop made more than 24 hours before the start is a standard cancellation;
 * a drop inside 24 hours is a late (critical) one. Three places classify drops
 * independently, and they must draw the same line:
 *
 *   sm_employee_drop_shift       logs CANCELLED vs LATE_CANCELLED at drop time
 *   v_shift_assignment_episodes  cancelled_standard vs cancelled_late
 *   sm_refresh_shift_snapshots   dropped_std vs dropped_late in assignment_snapshots,
 *                                which feeds reliability_score
 *
 * The snapshot function said 4 hours while the other two said 24, so a drop
 * 10 hours out was "critical" on the Cancellations tab and "standard" in the
 * employee's reliability score. This reads the newest definition of each from
 * the migration source, comments stripped.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { allMigrationFiles } from '@/test/migrations';

const stripSqlComments = (sql: string) => sql.replace(/--.*$/gm, '');

/** The last match of `definitionPattern` in the newest migration that has one. */
function newestDefinition(definitionPattern: RegExp): string {
    for (const { path } of allMigrationFiles().reverse()) {
        const defs = stripSqlComments(readFileSync(path, 'utf8')).match(definitionPattern);
        if (defs?.length) return defs[defs.length - 1];
    }
    throw new Error(`no migration matches ${definitionPattern}`);
}

const DEFINITIONS = [
    {
        name: 'sm_employee_drop_shift',
        pattern: /CREATE (?:OR REPLACE )?FUNCTION public\.sm_employee_drop_shift\b[\s\S]*?\$function\$[\s\S]*?\$function\$/g,
        threshold: /v_cancel_cutoff\s+constant interval := interval '([^']+)'/,
    },
    {
        name: 'v_shift_assignment_episodes',
        pattern: /CREATE (?:OR REPLACE )?VIEW public\.v_shift_assignment_episodes\b[\s\S]*?late_cancel_threshold AS \(\s*SELECT [^)]*\)/g,
        threshold: /late_cancel_threshold AS \(\s*SELECT (?:interval )?'([^']+)'/,
    },
    {
        name: 'sm_refresh_shift_snapshots',
        pattern: /CREATE (?:OR REPLACE )?FUNCTION public\.sm_refresh_shift_snapshots\b[\s\S]*?\$function\$[\s\S]*?\$function\$/g,
        threshold: /late_cancel_threshold AS \(\s*SELECT (?:interval )?'([^']+)'/,
    },
];

/** '24 hours' and '24:00:00' both mean 24. */
const toHours = (v: string): number => {
    const hms = v.match(/^(\d+):(\d{2}):(\d{2})$/);
    if (hms) return Number(hms[1]) + Number(hms[2]) / 60;
    const hrs = v.match(/^(\d+)\s*hours?$/);
    if (hrs) return Number(hrs[1]);
    throw new Error(`unrecognised interval '${v}'`);
};

describe('late-cancellation threshold', () => {
    it.each(DEFINITIONS)('$name classifies at 24 hours', ({ pattern, threshold }) => {
        const value = newestDefinition(pattern).match(threshold)?.[1];
        expect(value, 'threshold not found in the definition').toBeDefined();
        expect(toHours(value!)).toBe(24);
    });
});
