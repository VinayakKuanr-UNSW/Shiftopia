/**
 * Compliance Module Boundary Guard (Phase 1 Step 4).
 *
 * Enforces two invariants from multi-organization.md §16 (decision M1):
 *   1. Nothing outside `src/modules/compliance/` imports past its two public
 *      surfaces (`@/modules/compliance` and `@/modules/compliance/ui`).
 *   2. Nothing inside `src/modules/compliance/` (excluding cross-module
 *      characterisation tests) imports from `@/modules/rosters`.
 *
 * During Step 5, `LEGACY_DEEP_IMPORT_ALLOWLIST` records the remaining deep
 * importers and shrinks with every workflow commit until it is empty.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SRC_ROOT = join(process.cwd(), 'src');
const COMPLIANCE_DIR = join(SRC_ROOT, 'modules', 'compliance');
const CHARACTERISATION_DIR = join(COMPLIANCE_DIR, '__tests__', 'characterisation');

const TESTING_SURFACE = '@/modules/compliance/testing';

const ALLOWED_SPECIFIERS = new Set([
    '@/modules/compliance',
    '@/modules/compliance/ui',
    TESTING_SURFACE,
]);

/** Test files: `*.test.ts(x)`, `__tests__/`, and the shared `src/test/` helpers. */
function isTestFile(relPath: string): boolean {
    return /\.test\.tsx?$/.test(relPath) || relPath.includes('/__tests__/') || relPath.startsWith('src/test/');
}

/**
 * Phase 1 migration allow-list — completely empty now that all callers import
 * strictly through `@/modules/compliance` or `@/modules/compliance/ui`.
 */
const LEGACY_DEEP_IMPORT_ALLOWLIST: readonly string[] = [];

function walkTsFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry === '__snapshots__') continue;
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            out.push(...walkTsFiles(full));
        } else if (/\.(ts|tsx)$/.test(entry)) {
            out.push(full);
        }
    }
    return out;
}

/** Strip block and line comments so doc references don't count as imports. */
function stripComments(src: string): string {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const IMPORT_RE =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](@\/modules\/compliance(?:\/[^'"]*)?)['"]|import\(\s*['"](@\/modules\/compliance(?:\/[^'"]*)?)['"]\s*\)|vi\.mock\(\s*['"](@\/modules\/compliance(?:\/[^'"]*)?)['"]/g;

const ROSTERS_IMPORT_RE =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](@\/modules\/rosters(?:\/[^'"]*)?)['"]|import\(\s*['"](@\/modules\/rosters(?:\/[^'"]*)?)['"]\s*\)/g;

function normalizeRel(absPath: string): string {
    return relative(process.cwd(), absPath).split(sep).join('/');
}

function findExternalDeepImports(): Map<string, string[]> {
    const violations = new Map<string, string[]>();
    for (const file of walkTsFiles(SRC_ROOT)) {
        if (file.startsWith(COMPLIANCE_DIR + sep)) continue;
        const code = stripComments(readFileSync(file, 'utf8'));
        const deepSpecs = new Set<string>();
        for (const m of code.matchAll(IMPORT_RE)) {
            const spec = m[1] || m[2] || m[3];
            if (spec && !ALLOWED_SPECIFIERS.has(spec)) {
                deepSpecs.add(spec);
            }
        }
        if (deepSpecs.size > 0) {
            violations.set(normalizeRel(file), [...deepSpecs].sort());
        }
    }
    return violations;
}

describe('compliance module boundary', () => {
    it('forbids deep imports of @/modules/compliance/<path> outside the module', () => {
        const allowSet = new Set(LEGACY_DEEP_IMPORT_ALLOWLIST);
        const found = findExternalDeepImports();

        const unexpected: string[] = [];
        for (const [file, specs] of [...found.entries()].sort()) {
            if (!allowSet.has(file)) {
                unexpected.push(`${file}: ${specs.join(', ')}`);
            }
        }

        const staleAllowlist = LEGACY_DEEP_IMPORT_ALLOWLIST.filter(f => !found.has(f));

        expect(
            unexpected,
            `Unexpected deep imports past @/modules/compliance public surfaces:\n${unexpected.join('\n')}`,
        ).toEqual([]);

        expect(
            staleAllowlist,
            `Remove migrated files from LEGACY_DEEP_IMPORT_ALLOWLIST:\n${staleAllowlist.join('\n')}`,
        ).toEqual([]);
    });

    it('keeps the ICC test fixture out of production code', () => {
        // The fixture is ICC's seed. Production code that could import it
        // would have an ICC fallback again, which is what Phase 2 removed.
        const violations: string[] = [];
        for (const file of walkTsFiles(SRC_ROOT)) {
            const rel = normalizeRel(file);
            if (isTestFile(rel) || rel === 'src/modules/compliance/testing.ts') continue;
            const code = stripComments(readFileSync(file, 'utf8'));
            for (const m of code.matchAll(IMPORT_RE)) {
                const spec = m[1] || m[2] || m[3];
                if (spec === TESTING_SURFACE) violations.push(rel);
            }
            if (/from\s+['"](?:\.\.?\/)+(?:[\w-]+\/)*(?:testing|icc-seed)['"]/.test(code)) violations.push(rel);
        }
        expect(violations).toEqual([]);
    });

    it('forbids imports of @/modules/rosters from inside src/modules/compliance', () => {
        const violations: string[] = [];
        for (const file of walkTsFiles(COMPLIANCE_DIR)) {
            if (file.startsWith(CHARACTERISATION_DIR + sep)) continue;
            const code = stripComments(readFileSync(file, 'utf8'));
            for (const m of code.matchAll(ROSTERS_IMPORT_RE)) {
                const spec = m[1] || m[2];
                if (spec) violations.push(`${normalizeRel(file)}: ${spec}`);
            }
        }
        expect(violations).toEqual([]);
    });
});
