/**
 * A shift card takes its colour from its group, as set on the Settings page:
 * SharedShiftCard looks the group up (useShiftGroupOf) from `groupRef`, or from
 * `shiftData` when there is no `groupRef`. A call site that passes neither gets
 * the neutral slate default whatever the group's colour; SwapDetailDrawer did,
 * so every shift in the /my-swaps detail drawer was grey.
 *
 * Every <SharedShiftCard> in production code must pass one of them.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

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

/** The text of each `<SharedShiftCard …>` opening element, braces balanced. */
function openingElements(src: string): string[] {
    const out: string[] = [];
    for (const match of src.matchAll(/<SharedShiftCard\b/g)) {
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

describe('every SharedShiftCard knows its group', () => {
    it('passes groupRef or shiftData at every call site', () => {
        const missing = sourceFiles(ROOT).flatMap((file) =>
            openingElements(stripComments(readFileSync(file, 'utf8')))
                .filter((el) => !/\b(groupRef|shiftData)=/.test(el))
                .map(() => file.slice(process.cwd().length + 1)),
        );
        expect(missing).toEqual([]);
    });

    it('finds the call sites it checks', () => {
        const count = sourceFiles(ROOT)
            .reduce((n, file) => n + openingElements(stripComments(readFileSync(file, 'utf8'))).length, 0);
        expect(count).toBeGreaterThan(10);
    });
});
