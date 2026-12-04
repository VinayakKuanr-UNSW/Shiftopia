/**
 * Phase 3 Step 4 — Source-reading & Per-branch Citation Parity Guard
 *
 * Enforces flags #34, #37, and #46:
 *   1. No "ICC EBA" or "ICC Sydney EBA" literals remain in compliance engines,
 *      scheduling engines, SQL engine/leave migrations, or Python solver code
 *      (checked with comments stripped).
 *   2. Per-branch citations (`citation_variants`) surface the branch's clause
 *      for both ICC Sydney and BCEC across Shape and V8 engines.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluateShiftShape } from '../../shape/evaluate';
import { V8Engine } from '../../v8/engine';
import type { V8Employee, V8Shift } from '../../v8/types';
import {
    BCEC_SHAPE_CONFIG,
    BCEC_V8_CONFIG,
    ICC_SHAPE_CONFIG,
    ICC_V8_CONFIG,
} from '../../testing';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');

function stripTsComments(src: string): string {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '');
}

function stripSqlComments(src: string): string {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
        .replace(/--[^\n]*/g, '');
}

function stripPyCommentsAndDocstrings(src: string): string {
    // Strip triple-quoted docstrings and line comments.
    return src
        .replace(/"""[\s\S]*?"""/g, m => m.replace(/[^\n]/g, ' '))
        .replace(/'''[\s\S]*?'''/g, m => m.replace(/[^\n]/g, ' '))
        .replace(/#[^\n]*/g, '');
}

function collectTsFiles(dir: string, skipFiles: Set<string>, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            collectTsFiles(full, skipFiles, out);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
            const rel = full.slice(REPO_ROOT.length + 1);
            if (!skipFiles.has(rel)) out.push(rel);
        }
    }
    return out;
}

const SKIP_TS_FILES = new Set([
    // Fixture/seed files that define ICC Sydney's own rules/citations by design.
    'src/modules/compliance/registry/icc-seed.ts',
    'src/modules/compliance/registry/bcec-seed.ts',
    'src/modules/compliance/testing.ts',
    // Static rule catalogue documentation metadata (not runtime violation messages).
    'src/modules/compliance/registry/rules.ts',
    // Flag #35 (explicitly deferred — pinned by Phase 1 UI DOM snapshots).
    'src/modules/rosters/ui/components/ComplianceTabContent.tsx',
]);

describe('Phase 3 Step 4: zero ICC EBA literals in engines (comments stripped)', () => {
    it('finds no "ICC EBA" or "ICC Sydney" literals in TS compliance and scheduling engines', () => {
        const files = [
            ...collectTsFiles(join(REPO_ROOT, 'src/modules/compliance'), SKIP_TS_FILES),
            ...collectTsFiles(join(REPO_ROOT, 'src/modules/scheduling'), SKIP_TS_FILES),
            'src/modules/rosters/ui/dialogs/ShiftExpandDialog.tsx',
            'src/modules/rosters/ui/dialogs/ShiftAuditDialog.tsx',
            'src/modules/rosters/ui/dialogs/EnhancedAddShiftModal/components/ShiftFormDrawerContent.tsx',
            'src/modules/rosters/ui/modes/GroupModeView.tsx',
        ];

        const offenders: string[] = [];
        for (const rel of files) {
            const stripped = stripTsComments(readFileSync(join(REPO_ROOT, rel), 'utf8'));
            const lines = stripped.split('\n');
            lines.forEach((line, idx) => {
                if (/ICC EBA|ICC Sydney/i.test(line)) {
                    offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
                }
            });
        }
        expect(offenders).toEqual([]);
    });

    it('finds no "ICC EBA" or "ICC Sydney" literals in Phase 3 SQL engine and leave migrations', () => {
        const sqlFiles = [
            'supabase/migrations/20261205100100_sql_readers_use_layered_resolver.sql',
            'supabase/migrations/20261205110000_sql_engines_honour_enabled_and_tier.sql',
            'supabase/migrations/20261205130000_citations_and_leave_messages.sql',
        ];
        const offenders: string[] = [];
        for (const rel of sqlFiles) {
            const stripped = stripSqlComments(readFileSync(join(REPO_ROOT, rel), 'utf8'));
            stripped.split('\n').forEach((line, idx) => {
                if (/ICC EBA|ICC Sydney/i.test(line)) {
                    offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
                }
            });
        }
        expect(offenders).toEqual([]);
    });

    it('finds no "ICC EBA" or "ICC Sydney" literals in Python solver code (comments & docstrings stripped)', () => {
        const pyFiles = [
            'optimizer-service/model_builder.py',
            'optimizer-service/ortools_runner.py',
        ];
        const offenders: string[] = [];
        for (const rel of pyFiles) {
            const stripped = stripPyCommentsAndDocstrings(readFileSync(join(REPO_ROOT, rel), 'utf8'));
            stripped.split('\n').forEach((line, idx) => {
                if (/ICC EBA|ICC Sydney/i.test(line)) {
                    offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
                }
            });
        }
        expect(offenders).toEqual([]);
    });
});

describe('Phase 3 Step 4: per-branch citations in Shape and V8 engines', () => {
    it('V8_ORD_HOURS_AVG cites Sch 3 §3.1(d) for ICC FT security and Security MOA (c) for BCEC FT security', () => {
        const emp: V8Employee = {
            id: 'ft-sec',
            name: 'FT Security',
            contract_type: 'FULL_TIME',
            contracted_weekly_hours: 42,
            is_security_role: true,
        };
        const shifts: V8Shift[] = [];
        const base = new Date(Date.UTC(2026, 9, 5)); // 2026-10-05
        for (let i = 0; i < 28; i++) {
            const d = new Date(base.getTime() + i * 2 * 86_400_000).toISOString().slice(0, 10);
            shifts.push({
                id: `s-${i}`,
                date: d,
                shift_date: d,
                start_time: '06:00',
                end_time: '18:00',
                unpaid_break_minutes: 0,
                paid_break_minutes: 0,
                break_start: '11:00',
                break_end: '11:30',
                is_candidate: false,
            });
        }
        shifts.push({
            id: 'cand',
            date: '2026-11-29',
            shift_date: '2026-11-29',
            start_time: '06:00',
            end_time: '07:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 0,
            is_candidate: true,
        });

        const iccHit = new V8Engine(ICC_V8_CONFIG).evaluate(emp, shifts).hits.find(h => h.rule_id === 'V8_ORD_HOURS_AVG');
        expect(iccHit?.citation).toBe('ICC EBA Sch 3 §3.1(d)');
        expect(iccHit?.details).toContain('ICC EBA Sch 3 §3.1(d)');

        const bcecHit = new V8Engine(BCEC_V8_CONFIG).evaluate(emp, shifts).hits.find(h => h.rule_id === 'V8_ORD_HOURS_AVG');
        expect(bcecHit?.citation).toBe('BCEC UCA 2009 Security MOA (c)');
        expect(bcecHit?.details).toContain('BCEC UCA 2009 Security MOA (c)');
    });

    it('SHAPE_MEAL_BREAK and V8_DAILY_MEAL_BREAK cite venue-specific security clauses', () => {
        const bcecSecShape = evaluateShiftShape({
            shift_date: '2026-11-02',
            start_time: '08:00',
            end_time: '15:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 15,
            target_employment_type: 'Casual',
            is_security: true,
            jurisdiction: 'AU-QLD',
        }, BCEC_SHAPE_CONFIG);
        const mealHit = bcecSecShape.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK');
        expect(mealHit?.citation).toBe('BCEC UCA 2009 Security MOA (d)');
        expect(mealHit?.details).toContain('BCEC UCA 2009 Security MOA (d)');
        expect(mealHit?.details).not.toContain('ICC');

        const iccFtSecShape = evaluateShiftShape({
            shift_date: '2026-11-02',
            start_time: '06:00',
            end_time: '18:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 30,
            target_employment_type: 'FT',
            is_security: true,
            jurisdiction: 'AU-NSW',
        }, ICC_SHAPE_CONFIG);
        const iccMealHit = iccFtSecShape.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK');
        expect(iccMealHit?.citation).toBe('ICC EBA Sch 3 §3.2(a)');
        expect(iccMealHit?.details).toContain('ICC EBA Sch 3 §3.2(a)');
    });

    it('V8_MIN_REST_GAP cites multi-hire and agreement variants per rule set', () => {
        const emp: V8Employee = {
            id: 'cas-1',
            name: 'Casual',
            contract_type: 'CASUAL',
            contracted_weekly_hours: 0,
        };
        const multiShifts: V8Shift[] = [
            {
                id: 's1', date: '2026-11-02', shift_date: '2026-11-02',
                start_time: '14:00', end_time: '23:00', unpaid_break_minutes: 30, paid_break_minutes: 0,
                shift_type: 'MULTI_HIRE', is_candidate: false,
            },
            {
                id: 's2', date: '2026-11-03', shift_date: '2026-11-03',
                start_time: '06:30', end_time: '10:30', unpaid_break_minutes: 0, paid_break_minutes: 0,
                is_candidate: true,
            },
        ];

        const iccHit = new V8Engine(ICC_V8_CONFIG).evaluate(emp, multiShifts).hits.find(h => h.rule_id === 'V8_MIN_REST_GAP');
        expect(iccHit?.citation).toBe('ICC EBA cl 40.3 / cl 13.1(f)');

        const bcecHit = new V8Engine(BCEC_V8_CONFIG).evaluate(emp, multiShifts).hits.find(h => h.rule_id === 'V8_MIN_REST_GAP');
        expect(bcecHit?.citation).toBe('BCEC UCA 2009 cl 2.4(e)');

        const agreedShifts: V8Shift[] = [
            { ...multiShifts[0], shift_type: undefined },
            multiShifts[1],
        ];
        const agreedHit = new V8Engine({ ...ICC_V8_CONFIG, min_rest_gap_minutes: 480 })
            .evaluate(emp, agreedShifts)
            .hits.find(h => h.rule_id === 'V8_MIN_REST_GAP');
        expect(agreedHit?.citation).toBe('ICC EBA cl 40.2');
    });
});
