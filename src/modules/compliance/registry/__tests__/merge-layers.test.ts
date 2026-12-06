/**
 * Compliance Phase 3, Step 3 — TS Layered Merge & Seed Parity Tests
 *
 * Guarantees:
 *   1. `mergeRuleLayers` enforces stricter-wins on 'lower' numeric caps,
 *      'higher' numeric floors, boolean `enforce`, array `peak_window_days`,
 *      and `BLOCKING` over `WARNING`.
 *   2. Policy cannot disable a Statute or Agreement rule; Policy CAN disable
 *      `POLICY_EDITABLE_RULE_IDS`. Platform invariants are always enabled and
 *      BLOCKING.
 *   3. Merging `AU_STATUTE_LAYER ∘ ICC_AGREEMENT_LAYER ∘ ICC_POLICY_LAYER`
 *      reproduces `ICC_SEED.rules` on every rule's `enabled`, `tier`, `params`,
 *      and `citation`, with accurate `layer` and `decided_by` provenance.
 *   4. `BCEC_SEED` matches the BCEC rows seeded in
 *      `supabase/migrations/20261205100000_compliance_layers_lifecycle_merge.sql`.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    mergeRuleLayers,
    isWeakerParamValue,
    RuleSetError,
    type ComplianceRuleLayerInput,
    type RegisteredRuleId,
} from '..';
import {
    ICC_SEED,
    BCEC_SEED,
    AU_STATUTE_LAYER,
    ICC_AGREEMENT_LAYER,
    ICC_POLICY_LAYER,
    BCEC_AGREEMENT_LAYER,
    BCEC_POLICY_LAYER,
} from '../../testing';

const STEP2A_MIGRATION = 'supabase/migrations/20261205100000_compliance_layers_lifecycle_merge.sql';

describe('Phase 3 Step 3: TS stricter-wins layer merge', () => {
    it('reproduces ICC_SEED identically when merging AU Statute ∘ ICC Agreement ∘ ICC Policy', () => {
        const merged = mergeRuleLayers([AU_STATUTE_LAYER, ICC_AGREEMENT_LAYER, ICC_POLICY_LAYER]);

        for (const id of Object.keys(ICC_SEED.rules) as RegisteredRuleId[]) {
            expect(merged[id].enabled, `${id}.enabled`).toBe(ICC_SEED.rules[id].enabled);
            expect(merged[id].tier, `${id}.tier`).toBe(ICC_SEED.rules[id].tier);
            expect(merged[id].params, `${id}.params`).toEqual(ICC_SEED.rules[id].params);
            expect(merged[id].citation, `${id}.citation`).toBe(ICC_SEED.rules[id].citation);
        }

        expect(merged.V8_NO_OVERLAP.layer).toBe('platform');
        expect(merged.V8_NO_OVERLAP.decided_by).toBe('platform');
        expect(merged.V8_STUDENT_VISA_LIMIT.layer).toBe('statute');
        expect(merged.V8_STUDENT_VISA_LIMIT.decided_by).toBe('au_statute_2025@v1');
        expect(merged.V8_MAX_DAILY_HOURS.layer).toBe('agreement');
        expect(merged.V8_MAX_DAILY_HOURS.decided_by).toBe('icc_sydney_ea_2025@v1');
        expect(merged.SHAPE_SPREAD_GUARDRAIL.layer).toBe('policy');
        expect(merged.SHAPE_SPREAD_GUARDRAIL.decided_by).toBe('icc_sydney_policy@v1');
    });

    it('merges numeric, boolean, array, and tier overrides with stricter-wins semantics', () => {
        const strictPolicy: ComplianceRuleLayerInput = {
            layer: 'policy',
            code: 'tight_policy',
            version: 2,
            rules: {
                // Stricter 'lower' cap: 600 < 720 wins; 780 > 720 loses.
                V8_MAX_DAILY_HOURS: {
                    enabled: true,
                    tier: 'WARNING', // weaker tier must NOT downgrade BLOCKING
                    params: { max_minutes: 600, security_max_minutes: 780 },
                    citation: 'House 10h daily cap',
                },
                // Stricter 'higher' floor: 660 > 600 wins; 420 < 480 loses.
                V8_MIN_REST_GAP: {
                    enabled: true,
                    tier: 'BLOCKING',
                    params: { min_minutes: 660, agreement_min_minutes: 420, multi_hire_min_minutes: 480 },
                    citation: 'House 11h rest gap',
                },
                // Tier tightening: WARNING → BLOCKING wins.
                V8_SPLIT_SHIFT: {
                    enabled: true,
                    tier: 'BLOCKING',
                    params: { max_gap_minutes: 180 },
                    citation: 'Strict split gap',
                },
                // Boolean stricter: true beats false.
                V8_FT_DAYS_OFF: {
                    enabled: true,
                    tier: 'WARNING',
                    params: { enforce: true, pair_length_days: 2, min_observable_window_days: 14 },
                    citation: 'Enforce RDOs',
                },
                // Array stricter: union of peak windows.
                V8_ORD_HOURS_PEAK: {
                    enabled: true,
                    tier: 'WARNING',
                    params: { peak_window_days: [14, 28] },
                    citation: 'Extended peak check',
                },
                // Policy attempts to weaken Statute visa limit (60h > 48h): Statute MUST win.
                V8_STUDENT_VISA_LIMIT: {
                    enabled: true,
                    tier: 'WARNING',
                    params: { max_hours: 60, window_days: 7 },
                    citation: 'Weakened visa',
                },
            },
        };

        const merged = mergeRuleLayers([AU_STATUTE_LAYER, ICC_AGREEMENT_LAYER, ICC_POLICY_LAYER, strictPolicy]);

        expect(merged.V8_MAX_DAILY_HOURS.tier).toBe('BLOCKING');
        expect(merged.V8_MAX_DAILY_HOURS.params).toEqual({ max_minutes: 600, security_max_minutes: 720 });
        expect(merged.V8_MAX_DAILY_HOURS.layer).toBe('policy');
        expect(merged.V8_MAX_DAILY_HOURS.decided_by).toBe('tight_policy@v2');

        expect(merged.V8_MIN_REST_GAP.params).toEqual({
            min_minutes: 660,
            agreement_min_minutes: 480,
            multi_hire_min_minutes: 480,
        });
        expect(merged.V8_MIN_REST_GAP.decided_by).toBe('tight_policy@v2');

        expect(merged.V8_SPLIT_SHIFT.tier).toBe('BLOCKING');
        expect(merged.V8_SPLIT_SHIFT.decided_by).toBe('tight_policy@v2');

        expect(merged.V8_FT_DAYS_OFF.params.enforce).toBe(true);
        expect(merged.V8_ORD_HOURS_PEAK.params.peak_window_days).toEqual([7, 14, 21, 28]);

        // Statute cannot be weakened by Policy
        expect(merged.V8_STUDENT_VISA_LIMIT.params).toEqual({ max_hours: 48, window_days: 14 });
        expect(merged.V8_STUDENT_VISA_LIMIT.tier).toBe('BLOCKING');
        expect(merged.V8_STUDENT_VISA_LIMIT.layer).toBe('statute');
        expect(merged.V8_STUDENT_VISA_LIMIT.decided_by).toBe('au_statute_2025@v1');
    });

    it('prevents Policy from disabling Agreement/Statute rules while allowing Policy-editable disables', () => {
        const policyDisabling: ComplianceRuleLayerInput = {
            layer: 'policy',
            code: 'relaxed_policy',
            version: 2,
            rules: {
                V8_MAX_DAILY_HOURS: { enabled: false, tier: 'BLOCKING', params: {}, citation: '' },
                V8_STUDENT_VISA_LIMIT: { enabled: false, tier: 'BLOCKING', params: {}, citation: '' },
                V8_NO_OVERLAP: { enabled: false, tier: 'WARNING', params: {}, citation: '' },
                SHAPE_SPREAD_GUARDRAIL: { enabled: false, tier: 'WARNING', params: {}, citation: 'Disabled by org' },
                V8_AVAILABILITY_CONFLICT: { enabled: false, tier: 'WARNING', params: {}, citation: 'Disabled by org' },
            },
        };

        const merged = mergeRuleLayers([AU_STATUTE_LAYER, ICC_AGREEMENT_LAYER, ICC_POLICY_LAYER, policyDisabling]);

        expect(merged.V8_MAX_DAILY_HOURS.enabled).toBe(true);
        expect(merged.V8_STUDENT_VISA_LIMIT.enabled).toBe(true);
        expect(merged.V8_NO_OVERLAP.enabled).toBe(true);
        expect(merged.V8_NO_OVERLAP.tier).toBe('BLOCKING');
        expect(merged.SHAPE_SPREAD_GUARDRAIL.enabled).toBe(false);
        expect(merged.V8_AVAILABILITY_CONFLICT.enabled).toBe(false);
    });

    it('detects weaker parameters via isWeakerParamValue and throws on unregistered parameter keys', () => {
        expect(isWeakerParamValue('V8_STUDENT_VISA_LIMIT', 'max_hours', 48, 50)).toBe(true);
        expect(isWeakerParamValue('V8_STUDENT_VISA_LIMIT', 'max_hours', 48, 40)).toBe(false);
        expect(isWeakerParamValue('V8_MIN_REST_GAP', 'min_minutes', 600, 540)).toBe(true);
        expect(isWeakerParamValue('V8_MIN_REST_GAP', 'min_minutes', 600, 660)).toBe(false);
        expect(() => isWeakerParamValue('V8_MIN_REST_GAP', 'unknown_key', 1, 2)).toThrow(RuleSetError);
    });

    it('keeps BCEC_AGREEMENT_LAYER in sync with 20261205100000 BCEC draft seed', () => {
        const sql = readFileSync(STEP2A_MIGRATION, 'utf8');
        const bcecMerged = mergeRuleLayers([AU_STATUTE_LAYER, BCEC_AGREEMENT_LAYER, BCEC_POLICY_LAYER]);

        expect(bcecMerged).toEqual(BCEC_SEED.rules);
        expect(bcecMerged.V8_STUDENT_VISA_LIMIT.layer).toBe('statute');
        expect(bcecMerged.V8_MAX_DAILY_ENGAGEMENTS.enabled).toBe(false);
        expect(bcecMerged.V8_20_IN_28.enabled).toBe(false);
        expect(bcecMerged.V8_SPLIT_SHIFT.enabled).toBe(false);
        expect(bcecMerged.SHAPE_SECURITY_PAID_BREAK.enabled).toBe(false);
        expect(bcecMerged.SHAPE_MEAL_BREAK.tier).toBe('WARNING');
        expect(bcecMerged.V8_DAILY_MEAL_BREAK.tier).toBe('WARNING');

        const consolSql = readFileSync('supabase/migrations/20261206100000_compliance_rule_consolidation.sql', 'utf8');
        for (const [id, entry] of Object.entries(BCEC_AGREEMENT_LAYER.rules)) {
            if (!entry) continue;
            if (id === 'SHAPE_REST_PAUSES') {
                expect(consolSql).toContain("'SHAPE_REST_PAUSES'");
                continue;
            }
            expect(sql, `20261205100000 missing BCEC row for ${id}`).toContain(
                `'10000000-0000-4000-8000-000000000002'::uuid, '${id}', ${entry.enabled}, '${entry.tier}'`,
            );
        }
    });
});
