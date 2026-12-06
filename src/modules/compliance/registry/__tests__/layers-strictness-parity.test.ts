/**
 * Compliance Phase 3, Step 2 — Layers, Strictness & SQL Parity Tests
 *
 * Guarantees:
 *   1. `RULE_PARAM_STRICTNESS` declares a strictness direction for EVERY
 *      parameter key in `RULE_PARAM_SCHEMAS` in both directions (zero drift).
 *   2. `supabase/migrations/20261205100000_compliance_layers_lifecycle_merge.sql`
 *      carries the exact generated `internal.compliance_param_strictness` block
 *      emitted by `scripts/gen-compliance-strictness.mjs`.
 *   3. `PLATFORM_INVARIANT_RULE_IDS` and `POLICY_EDITABLE_RULE_IDS` match the
 *      SQL helpers in `20261205100000`.
 *   4. `20261205100100_sql_readers_use_layered_resolver.sql` routes all SQL
 *      readers through `internal.compliance_rules_for_shift` and returns
 *      `decided_by` from `compliance_check`.
 */

import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import {
    RULE_REGISTRY,
    RULE_PARAM_SCHEMAS,
    RULE_PARAM_STRICTNESS,
    PLATFORM_INVARIANT_RULE_IDS,
    POLICY_EDITABLE_RULE_IDS,
    getParamStrictness,
    RuleSetError,
    type RegisteredRuleId,
} from '..';

const STEP2B_MIGRATION = 'supabase/migrations/20261205100100_sql_readers_use_layered_resolver.sql';

/** The last migration whose text contains `marker`: the definition the database runs. */
function latestMigrationWith(marker: string): string {
    const dir = 'supabase/migrations';
    const hits = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
        .filter(f => readFileSync(`${dir}/${f}`, 'utf8').includes(marker));
    if (hits.length === 0) throw new Error(`no migration contains ${marker}`);
    return `${dir}/${hits[hits.length - 1]}`;
}

const LATEST_STRICTNESS_MIGRATION = latestMigrationWith('-- BEGIN GENERATED PARAM_STRICTNESS');
const LATEST_REGISTERED_RULES_MIGRATION = latestMigrationWith('FUNCTION internal.compliance_registered_rules()');
const LATEST_INVARIANTS_MIGRATION = latestMigrationWith('FUNCTION internal.compliance_platform_invariant_rules()');
const LATEST_POLICY_EDITABLE_MIGRATION = latestMigrationWith('FUNCTION internal.compliance_policy_editable_rule(');

describe('Phase 3 Step 2: RULE_PARAM_STRICTNESS completeness', () => {
    const registryIds = Object.keys(RULE_REGISTRY).sort() as RegisteredRuleId[];

    it('covers every registered rule id in both directions', () => {
        const strictIds = Object.keys(RULE_PARAM_STRICTNESS).sort();
        expect(strictIds).toEqual(registryIds);
    });

    it('declares a strictness direction for every parameter key in RULE_PARAM_SCHEMAS (both directions)', () => {
        const missing: string[] = [];
        const extra: string[] = [];

        for (const id of registryIds) {
            const schemaShape = RULE_PARAM_SCHEMAS[id].shape as Record<string, unknown>;
            const schemaKeys = Object.keys(schemaShape).sort();
            const strictKeys = RULE_PARAM_STRICTNESS[id].map(s => s.key).sort();

            for (const k of schemaKeys) {
                if (!strictKeys.includes(k)) missing.push(`${id}.${k}`);
            }
            for (const k of strictKeys) {
                if (!schemaKeys.includes(k)) extra.push(`${id}.${k}`);
            }
        }

        expect(missing, 'schema params missing strictness direction').toEqual([]);
        expect(extra, 'strictness declarations without schema param').toEqual([]);
    });

    it('fails loudly via getParamStrictness when a parameter has no strictness direction', () => {
        expect(getParamStrictness('V8_MIN_REST_GAP', 'min_minutes')).toBe('higher');
        expect(getParamStrictness('V8_MAX_DAILY_HOURS', 'max_minutes')).toBe('lower');
        expect(() => getParamStrictness('V8_MIN_REST_GAP', 'nonexistent_key')).toThrow(RuleSetError);
    });
});

describe('Phase 3 Step 2: SQL strictness & layer parity', () => {
    it('keeps internal.compliance_param_strictness byte-identical to scripts/gen-compliance-strictness.mjs', () => {
        const out = execFileSync(process.execPath, [
            'scripts/gen-compliance-strictness.mjs',
            '--check',
            LATEST_STRICTNESS_MIGRATION,
        ], { encoding: 'utf8' });
        expect(out).toContain('matches RULE_PARAM_STRICTNESS');
    });

    it('registers exactly RULE_REGISTRY in the latest internal.compliance_registered_rules', () => {
        const sql = readFileSync(LATEST_REGISTERED_RULES_MIGRATION, 'utf8');
        const body = sql.match(/FUNCTION internal\.compliance_registered_rules\(\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/);
        expect(body, LATEST_REGISTERED_RULES_MIGRATION).not.toBeNull();
        const sqlIds = [...body![1].matchAll(/"([A-Z0-9_]+)":/g)].map(m => m[1]).sort();
        expect(sqlIds).toEqual(Object.keys(RULE_REGISTRY).sort());
    });

    it('matches PLATFORM_INVARIANT_RULE_IDS and POLICY_EDITABLE_RULE_IDS with the latest SQL helpers', () => {
        const invSql = readFileSync(LATEST_INVARIANTS_MIGRATION, 'utf8');
        const polSql = readFileSync(LATEST_POLICY_EDITABLE_MIGRATION, 'utf8');

        const invMatch = invSql.match(/FUNCTION internal\.compliance_platform_invariant_rules\(\)[\s\S]*?ARRAY\[([\s\S]*?)\]::text\[\]/);
        expect(invMatch, LATEST_INVARIANTS_MIGRATION).not.toBeNull();
        const sqlInv = [...invMatch![1].matchAll(/'([A-Z0-9_]+)'/g)].map(m => m[1]).sort();
        expect(sqlInv).toEqual([...PLATFORM_INVARIANT_RULE_IDS].sort());

        const polMatch = polSql.match(/FUNCTION internal\.compliance_policy_editable_rule\([\s\S]*?IN\s*\(([\s\S]*?)\)/);
        expect(polMatch, LATEST_POLICY_EDITABLE_MIGRATION).not.toBeNull();
        const sqlPol = [...polMatch![1].matchAll(/'([A-Z0-9_]+)'/g)].map(m => m[1]).sort();
        expect(sqlPol).toEqual([...POLICY_EDITABLE_RULE_IDS].sort());
    });

    it('routes all SQL compliance readers through compliance_rules_for_shift and emits decided_by', () => {
        const sql = readFileSync(STEP2B_MIGRATION, 'utf8');
        expect(sql).not.toContain('internal.compliance_rule_set_for(');
        expect(sql).toContain('internal.compliance_rules_for_shift(');
        expect(sql).toContain('layer text, decided_by text, citation text');
    });
});
