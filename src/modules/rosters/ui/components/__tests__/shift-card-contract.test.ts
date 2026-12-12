import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every shift card gets its data from the one card model.
 *
 * Each surface used to convert its own row into the shift card's props, and
 * the copies drifted: times sliced, passed raw or formatted three ways; net
 * from the billable window, the DB column or HH:mm arithmetic; a missing
 * organisation printed as "ICC Sydney"; the group left out, so the card lost
 * its Settings colour. `fromShift` / `fromTimesheetRow` now convert once and
 * `toShiftDetailProps` hands `ShiftDetail` its data (groupRef and shiftData
 * included), so a call site sets presentation only. The identity grid is no
 * longer opt-in (Phase 6), so there is no prop left to forget. What the model computes is
 * pinned in `core/ui/shift-card/__tests__/model.test.ts`.
 *
 * These read the source, with comments stripped first: a source-reading test
 * in this repo once passed against the comment describing its own bug.
 */

const ROOT = join(process.cwd(), 'src');

const stripComments = (src: string) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' || name === 'test' ? [] : sourceFiles(path);
        return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
    });
}

/** The text of each `<ShiftDetail …>` opening element, braces balanced. */
function openingElements(src: string): string[] {
    const out: string[] = [];
    for (const match of src.matchAll(/<ShiftDetail\b/g)) {
        let i = match.index + match[0].length;
        let depth = 0;
        for (; i < src.length; i++) {
            const c = src[i];
            if (c === '{') depth++;
            else if (c === '}') depth--;
            else if (depth === 0 && c === '>') break;
        }
        out.push(src.slice(match.index, i));
    }
    return out;
}

/** The element's own attributes: everything inside `{…}` (nested JSX, expressions) blanked out. */
function topLevel(element: string): string {
    let depth = 0;
    let out = '';
    for (const c of element) {
        if (c === '{') depth++;
        if (depth === 0) out += c;
        if (c === '}') depth--;
    }
    return out;
}

/** The props `toShiftDetailProps` supplies; a call site that sets one by hand is converting a row again. */
const DATA_PROPS = [
    'organization', 'department', 'subDepartment', 'group', 'subGroup', 'role', 'employeeName',
    'shiftDate', 'startTime', 'endTime', 'paidBreak', 'unpaidBreak',
    'rosteredBreakStart', 'rosteredBreakEnd', 'actualBreakStart', 'actualBreakEnd',
    'clockIn', 'clockOut', 'adjustedStart', 'adjustedEnd', 'adjustedStartSource', 'adjustedEndSource',
    'arrivalVarianceReason', 'departureVarianceReason',
    'wasToppedUpToMinEngagement', 'requiredEngagementMinutes', 'toilMinutes',
    'lifecycleStatus', 'groupRef', 'shiftData',
];

const callSites = () => sourceFiles(ROOT).flatMap((file) =>
    openingElements(stripComments(readFileSync(file, 'utf8')))
        .map((element) => ({ file: file.slice(process.cwd().length + 1), element })),
);

describe('shift card contract', () => {
    it('finds the call sites it checks', () => {
        expect(callSites().length).toBeGreaterThan(10);
    });

    it('every ShiftDetail takes its data (and its group) from the card model', () => {
        const bypassing = callSites()
            .filter(({ element }) => !/\{\s*\.\.\.toShiftDetailProps\(/.test(element))
            .map(({ file }) => file);
        expect(bypassing).toEqual([]);
    });

    it('no call site sets a data prop by hand', () => {
        const handSet = callSites().flatMap(({ file, element }) =>
            DATA_PROPS.filter((prop) => new RegExp(`\\s${prop}=`).test(topLevel(element))).map((prop) => `${file}: ${prop}`),
        );
        expect(handSet).toEqual([]);
    });
});
