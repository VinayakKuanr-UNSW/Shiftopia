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

const ALLOWED_SPECIFIERS = new Set([
    '@/modules/compliance',
    '@/modules/compliance/ui',
]);

/**
 * Temporary Phase 1 migration allow-list. Must shrink each commit in Step 5
 * and be completely empty (`[]`) before Phase 1 completes.
 */
const LEGACY_DEEP_IMPORT_ALLOWLIST: readonly string[] = [
    'src/modules/availability/domain/contract-basis.ts',
    'src/modules/availability/domain/hours-compliance.ts',
    'src/modules/core/lib/__tests__/multi-jurisdiction-holidays.test.tsx',
    'src/modules/leave/api/leave.api.ts',
    'src/modules/payroll/data/grossPay.read.api.ts',
    'src/modules/planning/bidding/ui/views/OpenBidsView/__tests__/useBidsCompliancePanel.race.test.tsx',
    'src/modules/planning/bidding/ui/views/OpenBidsView/index.tsx',
    'src/modules/planning/swapping/api/__tests__/swap-lifecycle.e2e.test.ts',
    'src/modules/planning/swapping/api/swaps.api.ts',
    'src/modules/planning/swapping/ui/components/ManagerComplianceApprovalModal.tsx',
    'src/modules/planning/unified/__tests__/compliance/builders.test.ts',
    'src/modules/planning/unified/compliance/input-builder.ts',
    'src/modules/rosters/api/shift-shape-gate.ts',
    'src/modules/rosters/domain/break-items.ts',
    'src/modules/rosters/domain/commands/assignShift.command.ts',
    'src/modules/rosters/domain/projections/utils/cost/index.ts',
    'src/modules/rosters/pages/AttendancePage.tsx',
    'src/modules/rosters/services/compliance.service.ts',
    'src/modules/rosters/services/shiftSynthesizer.orchestrator.ts',
    'src/modules/rosters/ui/components/SmartShiftCard.tsx',
    'src/modules/rosters/ui/dialogs/DndAssignModal.tsx',
    'src/modules/rosters/ui/dialogs/EnhancedAddShiftModal/components/BreaksEditor.tsx',
    'src/modules/rosters/ui/dialogs/EnhancedAddShiftModal/components/ShiftFormDrawerContent.tsx',
    'src/modules/rosters/ui/dialogs/EnhancedAddShiftModal/components/ShiftFormSheet.tsx',
    'src/modules/rosters/ui/dialogs/EnhancedAddShiftModal/hooks/useShiftFormOrchestrator.ts',
    'src/modules/rosters/ui/dialogs/EnhancedAddShiftModal/types.ts',
    'src/modules/rosters/ui/dialogs/ShiftAuditDialog.tsx',
    'src/modules/rosters/ui/dialogs/__tests__/DndAssignModal.scope.test.tsx',
    'src/modules/rosters/ui/my-roster/ShiftDetailsDialog.tsx',
    'src/modules/scheduling/__tests__/mode-casual.test.ts',
    'src/modules/scheduling/__tests__/mode-fpt.test.ts',
    'src/modules/scheduling/__tests__/mode-ft-security.test.ts',
    'src/modules/scheduling/__tests__/mode-ft-standard.test.ts',
    'src/modules/scheduling/__tests__/mode-pt.test.ts',
    'src/modules/scheduling/auto-scheduler.controller.ts',
    'src/modules/scheduling/data/roster-fetcher.ts',
    'src/modules/scheduling/validation/engine/compliance-evaluator.ts',
    'src/modules/scheduling/validation/engine/scenario-loader.ts',
    'src/modules/scheduling/validation/types.ts',
    'src/modules/templates/model/templateShape.ts',
    'src/modules/timesheets/api/timesheets.supabase.api.ts',
    'src/modules/timesheets/model/timesheet.types.ts',
    'src/modules/users/ui/components/contract-wizard/ContractWizard.tsx',
    'src/router/AppRouter.tsx',
    'src/router/routePrefetch.ts',
];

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
