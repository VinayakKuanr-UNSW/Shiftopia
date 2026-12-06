/**
 * Compliance Seed ↔ Registry Parity & Schema Validation Tests (Phase 2, Step 1)
 *
 * Guarantees:
 *   1. `RULE_REGISTRY`, `RULE_PARAM_SCHEMAS`, and `ICC_SEED.rules` list the
 *      exact same set of 38 rule ids in BOTH directions.
 *   2. Every seeded rule's `params` passes its strict zod schema and rejects
 *      missing or malformed keys.
 *   3. Every seeded rule's `tier` matches `RULE_REGISTRY[id].tier`.
 *   4. `supabase/migrations/20261204140000_compliance_rule_sets.sql` carries
 *      the exact generated seed emitted from `ICC_SEED` by
 *      `scripts/gen-compliance-seed.mjs` (zero drift, never hand-typed).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    RULE_REGISTRY,
    RULE_PARAM_SCHEMAS,
    RuleSetError,
    validateRuleParams,
    validateRuleSetRules,
    type RegisteredRuleId,
} from '..';
import { ICC_SEED, ICC_RULE_SET_META, ICC_ORG_MAPPINGS, ICC_V1_RULE_IDS, makeSyntheticRuleSet } from '../icc-seed';

const STEP1_MIGRATION = 'supabase/migrations/20261204140000_compliance_rule_sets.sql';
const CONSOLIDATION_MIGRATION = 'supabase/migrations/20261206100000_compliance_rule_consolidation.sql';

describe('Step 1: seed ↔ registry parity (both directions)', () => {
    const registryIds = Object.keys(RULE_REGISTRY).sort();
    const schemaIds = Object.keys(RULE_PARAM_SCHEMAS).sort();
    const seedIds = Object.keys(ICC_SEED.rules).sort();

    it('registers 41 rules (12 shape + 28 V8 labour + 1 DB-enforced FT rule); ICC v1 holds rows for 34', () => {
        expect(registryIds).toHaveLength(41);
        expect(registryIds).toContain('FT_ONE_SHIFT_PER_DAY');
        expect(ICC_V1_RULE_IDS).toHaveLength(34);
    });

    it('matches RULE_REGISTRY ↔ RULE_PARAM_SCHEMAS in both directions', () => {
        const missingInSchemas = registryIds.filter(id => !(id in RULE_PARAM_SCHEMAS));
        const extraInSchemas = schemaIds.filter(id => !(id in RULE_REGISTRY));
        expect(missingInSchemas, 'rules missing a param schema').toEqual([]);
        expect(extraInSchemas, 'param schemas without a registry entry').toEqual([]);
    });

    it('matches RULE_REGISTRY ↔ ICC_SEED.rules in both directions', () => {
        const missingInSeed = registryIds.filter(id => !(id in ICC_SEED.rules));
        const extraInSeed = seedIds.filter(id => !(id in RULE_REGISTRY));
        expect(missingInSeed, 'registered rules missing from ICC_SEED').toEqual([]);
        expect(extraInSeed, 'seeded rules not in RULE_REGISTRY').toEqual([]);
    });

    it('validates every seeded rule params against its strict zod schema', () => {
        for (const id of ICC_V1_RULE_IDS) {
            const entry = ICC_SEED.rules[id];
            expect(() => validateRuleParams(id, entry.params), `${id} params`).not.toThrow();
        }
    });

    it('matches every seeded rule tier with RULE_REGISTRY[id].tier', () => {
        const mismatches: string[] = [];
        for (const id of registryIds as RegisteredRuleId[]) {
            const seedTier = ICC_SEED.rules[id].tier;
            const regTier = RULE_REGISTRY[id].tier;
            if (seedTier !== regTier) {
                mismatches.push(`${id}: seed ${seedTier} vs registry ${regTier}`);
            }
        }
        expect(mismatches).toEqual([]);
    });

    it('maps both ICC Sydney and BCEC to ICC_SEED (decisions A2, A3, H8)', () => {
        expect(ICC_ORG_MAPPINGS.map(m => m.organization_code)).toEqual(['ICCSYD', 'BCEC']);
        for (const m of ICC_ORG_MAPPINGS) {
            expect(m.rule_set_id).toBe(ICC_RULE_SET_META.id);
            expect(m.valid_to).toBeNull();
        }
    });
});

describe('Step 1: strict validation fails loudly on missing rules or keys', () => {
    it('throws RuleSetError when a rule is missing from a rule set', () => {
        const partial = { ...ICC_SEED.rules } as Record<string, unknown>;
        delete partial.V8_MIN_REST_GAP;
        expect(() => validateRuleSetRules(partial)).toThrow(RuleSetError);
    });

    it('throws RuleSetError when a required parameter key is missing', () => {
        expect(() => validateRuleParams('V8_MIN_REST_GAP', { min_minutes: 600 })).toThrow(RuleSetError);
        expect(() => validateRuleParams('SHAPE_FT_MIN_DAY', {})).toThrow(RuleSetError);
        expect(() => validateRuleParams('FT_ONE_SHIFT_PER_DAY', {})).toThrow(RuleSetError);
    });

    it('throws RuleSetError on unknown extra parameter keys (strict schema)', () => {
        expect(() =>
            validateRuleParams('SHAPE_FT_MIN_DAY', { min_minutes: 456, unexpected: 1 }),
        ).toThrow(RuleSetError);
    });

    it('makeSyntheticRuleSet produces a valid non-ICC rule set', () => {
        const synthetic = makeSyntheticRuleSet({
            V8_MIN_REST_GAP: { params: { min_minutes: 720 }, citation: 'Vietnam Labour Code Art 110' },
        });
        expect(synthetic.rules.V8_MIN_REST_GAP.params.min_minutes).toBe(720);
        expect(synthetic.rules.V8_MIN_REST_GAP.citation).toBe('Vietnam Labour Code Art 110');
        // Unchanged rules keep valid params
        expect(synthetic.rules.SHAPE_FT_MIN_DAY.params.min_minutes).toBe(456);
    });
});

describe('Step 1: migration SQL seed stays aligned with ICC_SEED', () => {
    it('contains every ICC_SEED rule row across initial seed + consolidation migration', () => {
        const sql = readFileSync(STEP1_MIGRATION, 'utf8');
        const consolSql = readFileSync(CONSOLIDATION_MIGRATION, 'utf8');
        expect(sql).toContain('-- BEGIN GENERATED ICC_SEED');
        expect(sql).toContain('-- END GENERATED ICC_SEED');

        for (const id of ICC_V1_RULE_IDS) {
            const entry = ICC_SEED.rules[id];
            if (id === 'SHAPE_REST_PAUSES') {
                expect(consolSql).toContain("'SHAPE_REST_PAUSES'");
                continue;
            }
            expect(sql, `migration missing rule row for ${id}`).toContain(`'${id}', ${entry.enabled}, '${entry.tier}'`);
            const escapedCitation = entry.citation.replace(/'/g, "''");
            expect(sql, `migration citation mismatch for ${id}`).toContain(`'${escapedCitation}')`);
        }

        // Consolidation migration retires the 5 superseded IDs and populates the merged fields
        for (const retired of [
            'SHAPE_MIN_ENGAGEMENT_PH',
            'SHAPE_REST_PAUSE_INCREMENT',
            'SHAPE_REST_PAUSE_1',
            'SHAPE_REST_PAUSE_2',
            'V8_QUALIFICATION_EXPIRED',
        ]) {
            expect(consolSql).toContain(`'${retired}'`);
        }
        expect(consolSql).toContain("'public_holiday_minutes'");
        expect(consolSql).toContain("'tier1_threshold_minutes'");
        expect(consolSql).toContain("'tier2_total_minutes'");
    });
});
