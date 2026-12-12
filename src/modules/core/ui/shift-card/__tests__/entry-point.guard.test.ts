import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

/**
 * The shift card has one entry point (consolidation plan, Phase 7).
 *
 * There used to be six shift cards, each converting its own row and spelling
 * its own times, and a seventh could start life anywhere under a name like
 * `MobileShiftCard`. Now a shift is drawn by `core/ui/shift-card` alone, at one
 * of three densities, and these checks keep it that way:
 *
 * - code outside the folder imports from its index only, so the layouts and
 *   their helpers stay private and can change freely;
 * - no component outside the folder is named like a shift card;
 * - each density gets its data from the folder's mappers, never a hand-built
 *   object. (`ShiftDetail` callers are checked in shift-card-contract.test.ts.)
 *
 * Comments are stripped first: a source-reading test in this repo once passed
 * against the comment describing its own bug.
 */

const SRC = join(process.cwd(), 'src');
const FOLDER = 'modules/core/ui/shift-card/';

const stripComments = (src: string) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' || name === '__dumps__' ? [] : sourceFiles(path);
        return /\.tsx?$/.test(name) && !/\.(test|bench)\.tsx?$/.test(name) ? [path] : [];
    });
}

/** Source outside the folder (tests excluded: they may mock what they like). */
const outside = sourceFiles(SRC)
    .map((path) => ({ rel: relative(SRC, path), code: stripComments(readFileSync(path, 'utf8')) }))
    .filter(({ rel }) => !rel.startsWith(FOLDER) && !rel.startsWith('test/shift-card-dom/'));

describe('the shift card has one entry point', () => {
    it('scans the app (guards against an empty scan)', () => {
        expect(outside.length).toBeGreaterThan(500);
        expect(outside.some(({ code }) => code.includes("from '@/modules/core/ui/shift-card'"))).toBe(true);
    });

    it('code outside the folder imports from its index, never a file behind it', () => {
        const deep = outside.flatMap(({ rel, code }) =>
            [...code.matchAll(/from\s+'([^']*core\/ui\/shift-card\/[^']*)'/g)].map((m) => `${rel}: ${m[1]}`),
        );
        expect(deep).toEqual([]);
    });

    it('no component outside the folder is named like a shift card', () => {
        const declared = outside.flatMap(({ rel, code }) =>
            [...code.matchAll(/\b(?:const|let|function|class|interface|type)\s+([A-Z]\w*(?:ShiftCard|ShiftPill)(?:Props|Impl)?)\b/g)]
                .map((m) => `${rel}: ${m[1]}`),
        );
        const files = outside
            .map(({ rel }) => rel)
            .filter((rel) => /(ShiftCard|ShiftPill)\.tsx$/.test(basename(rel)));
        expect([...declared, ...files]).toEqual([]);
    });

    it('every ShiftSummary gets its facts from a summary mapper', () => {
        const handBuilt = outside
            .filter(({ code }) => /<ShiftSummary\b/.test(code))
            .filter(({ code }) => !/\bsummaryFrom(Shift|TemplateShift)\(/.test(code))
            .map(({ rel }) => rel);
        expect(handBuilt).toEqual([]);
    });

    it('every ShiftTile gets its times from shiftTimes', () => {
        const users = outside.filter(({ code }) => /<ShiftTile\b/.test(code));
        expect(users.length).toBeGreaterThan(0);
        expect(users.filter(({ code }) => !/\bshiftTimes\(/.test(code)).map(({ rel }) => rel)).toEqual([]);
    });
});
