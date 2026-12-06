import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Per-venue timezone guard (multi-organization.md §10 & flag #60).
 *
 * Every organization carries its own IANA timezone (`public.organizations.timezone`),
 * surfaced on the client via `venueZone(orgId)` / `shiftZone(shift)` in
 * `src/modules/core/lib/venue.ts`. Production code must never hardcode
 * `'Australia/Sydney'` directly — only `DEFAULT_VENUE_ZONE` in `venue.ts` holds
 * the fallback literal.
 */

const SRC = resolve(process.cwd(), 'src');
const ALLOWED = new Set(['src/modules/core/lib/venue.ts']);

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
        return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [path] : [];
    });
}

const stripComments = (code: string) =>
    code
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');

const SYDNEY_LITERAL = /['"`]Australia\/Sydney['"`]/;

describe('no production file hardcodes Australia/Sydney outside venue.ts', () => {
    const files = sourceFiles(SRC);

    it('scans the source tree', () => {
        expect(files.length).toBeGreaterThan(500);
    });

    it('contains zero bare Australia/Sydney runtime literals outside venue.ts', () => {
        const offenders = files
            .map((path) => relative(process.cwd(), path))
            .filter((rel) => !ALLOWED.has(rel))
            .filter((rel) => SYDNEY_LITERAL.test(stripComments(readFileSync(rel, 'utf8'))));

        expect(offenders).toEqual([]);
    });
});
