/**
 * `@/modules/compliance/testing` — ICC Sydney's rule set as a test fixture.
 *
 * A third public surface, for tests only: `module-boundary.test.ts` refuses any
 * non-test file that imports it, because an engine that could reach ICC's seed
 * would have an ICC fallback again.
 *
 * Production engines never fall back to ICC's numbers: they take a rule set
 * resolved for the shift's organization, and are UNCHECKED without one. Tests
 * that exercise ICC behaviour get it from here instead — the same seed the
 * migration and `supabase/seeds/reference.sql` are generated from.
 */

import {
    ICC_ORG_MAPPINGS,
    ICC_SEED,
    ICC_AGREEMENT_LAYER,
    ICC_POLICY_LAYER,
    makeSyntheticRuleSet,
} from './registry/icc-seed';
import {
    AU_STATUTE_LAYER,
    BCEC_AGREEMENT_LAYER,
    BCEC_POLICY_LAYER,
    BCEC_SEED,
} from './registry/bcec-seed';
import { shapeConfigFromRuleSet, v8ConfigFromRuleSet } from './registry/config-builders';
import { seedComplianceRuleSetCache } from './context/rule-set';
import type { ShapeConfig } from './shape/types';
import type { V8Config } from './v8/types';

export {
    ICC_SEED,
    BCEC_SEED,
    AU_STATUTE_LAYER,
    ICC_AGREEMENT_LAYER,
    ICC_POLICY_LAYER,
    BCEC_AGREEMENT_LAYER,
    BCEC_POLICY_LAYER,
    makeSyntheticRuleSet,
};

export const ICC_SHAPE_CONFIG: ShapeConfig = shapeConfigFromRuleSet(ICC_SEED);
export const ICC_V8_CONFIG: V8Config = v8ConfigFromRuleSet(ICC_SEED);
export const BCEC_SHAPE_CONFIG: ShapeConfig = shapeConfigFromRuleSet(BCEC_SEED);
export const BCEC_V8_CONFIG: V8Config = v8ConfigFromRuleSet(BCEC_SEED);

/** ICC's V8 config with test-specific overrides on top. */
export function iccV8Config(overrides: Partial<V8Config> = {}): V8Config {
    return { ...ICC_V8_CONFIG, ...overrides };
}

/** ICC's shape config with test-specific overrides on top. */
export function iccShapeConfig(overrides: Partial<ShapeConfig> = {}): ShapeConfig {
    return { ...ICC_SHAPE_CONFIG, ...overrides };
}

/**
 * The payload `get_compliance_rule_set` returns for ICC, for tests that mock
 * the Supabase client.
 */
export const ICC_RULE_SET_RPC_PAYLOAD = {
    id: ICC_SEED.id,
    code: ICC_SEED.code,
    name: ICC_SEED.name,
    instrument: ICC_SEED.instrument,
    jurisdiction: ICC_SEED.jurisdiction,
    valid_from: ICC_SEED.validFrom,
    valid_to: ICC_SEED.validTo ?? null,
    rules: ICC_SEED.rules,
};

/** Put ICC's rule set in the loader's cache for each organization, so sync callers find it. */
export function seedIccRuleSet(organizationIds: ReadonlyArray<string> = ICC_ORG_MAPPINGS.map(m => m.organization_id)): void {
    for (const id of organizationIds) seedComplianceRuleSetCache(id, ICC_SEED);
}
