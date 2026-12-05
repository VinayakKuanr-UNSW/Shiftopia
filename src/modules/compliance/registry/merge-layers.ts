/**
 * Layered Compliance Rule-Set Merge (Phase 3, Step 3 — M4 / M5)
 *
 * Pure TypeScript mirror of SQL `internal.compliance_merge_rule_layers`.
 * Layers are evaluated from lowest to highest authority:
 *   Platform (invariants) → Statute → Agreement → Policy
 *
 * Merge semantics (stricter wins):
 *   1. Platform invariants (`PLATFORM_INVARIANT_RULE_IDS`) are always enabled
 *      and BLOCKING; higher layers may supply citations only.
 *   2. A rule enabled in a binding layer (Statute or Agreement) cannot be
 *      disabled by a Policy layer. Only Policy-origin rules
 *      (`POLICY_EDITABLE_RULE_IDS`) may be disabled by Policy.
 *   3. Tier: `'BLOCKING'` beats `'WARNING'`.
 *   4. Parameters: merged key-by-key using `RULE_PARAM_STRICTNESS`:
 *        - `'lower'`  (numeric) : `Math.min(a, b)`
 *        - `'higher'` (numeric) : `Math.max(a, b)`
 *        - boolean              : `a || b` (`true` is stricter than `false`)
 *        - number[]             : sorted union of both arrays
 *        - `'equal'` (an anchor): the layers must agree; a disagreement throws
 *      Any parameter without a registered strictness direction throws
 *      `RuleSetError` (fail loudly).
 *   5. Attribution (`layer`, `decided_by`): tracks the layer that tightened the
 *      rule (or first enabled it), formatted as `${code}@v${version}`.
 */

import { RULE_REGISTRY } from './rules';
import type { RuleTier } from './types';
import {
    PLATFORM_INVARIANT_RULE_IDS,
    POLICY_EDITABLE_RULE_IDS,
    type ComplianceDecisionLayer,
    type ComplianceRuleEntry,
    type ComplianceRuleSetLayer,
    type ComplianceRuleSetRules,
    type RegisteredRuleId,
    RuleSetError,
    getParamStrictness,
    validateRuleSetRules,
} from './param-schemas';

export interface ComplianceRuleLayerEntry {
    enabled: boolean;
    tier: RuleTier;
    params: Record<string, unknown>;
    citation: string;
    citation_variants?: Readonly<Record<string, string>> | null;
}

export interface ComplianceRuleLayerInput {
    layer: ComplianceRuleSetLayer;
    code: string;
    version: number;
    rules: Partial<Record<RegisteredRuleId, ComplianceRuleLayerEntry>>;
}

const INVARIANT_SET = new Set<string>(PLATFORM_INVARIANT_RULE_IDS);
const POLICY_EDITABLE_SET = new Set<string>(POLICY_EDITABLE_RULE_IDS);

function tierRank(tier: RuleTier): number {
    return tier === 'BLOCKING' ? 2 : 1;
}

function mergeParamValue(ruleId: RegisteredRuleId, key: string, a: unknown, b: unknown): unknown {
    if (a === undefined) return b;
    if (b === undefined) return a;
    const dir = getParamStrictness(ruleId, key);

    if (dir === 'equal') {
        if (!valuesEqual(a, b)) {
            throw new RuleSetError(
                `Layers disagree on ${ruleId}.${key} (${JSON.stringify(a)} vs ${JSON.stringify(b)}); it is an anchor, not a threshold`,
            );
        }
        return a;
    }

    if (typeof a === 'boolean' && typeof b === 'boolean') {
        return dir === 'higher' ? (a || b) : (a && b);
    }

    if (Array.isArray(a) && Array.isArray(b)) {
        const merged = Array.from(new Set([...(a as number[]), ...(b as number[])])).sort((x, y) => x - y);
        return merged;
    }

    if (typeof a === 'number' && typeof b === 'number') {
        return dir === 'lower' ? Math.min(a, b) : Math.max(a, b);
    }

    throw new RuleSetError(
        `Cannot merge ${ruleId}.${key}: incompatible types (${typeof a} vs ${typeof b})`,
    );
}

export function isWeakerParamValue(
    ruleId: RegisteredRuleId,
    key: string,
    baseline: unknown,
    candidate: unknown,
): boolean {
    if (baseline === undefined || candidate === undefined) return false;
    const dir = getParamStrictness(ruleId, key);

    // An anchor that differs would make the merge throw for everyone: refuse it at write time.
    if (dir === 'equal') return !valuesEqual(baseline, candidate);

    if (typeof baseline === 'boolean' && typeof candidate === 'boolean') {
        return dir === 'higher' ? (baseline && !candidate) : (!baseline && candidate);
    }

    if (Array.isArray(baseline) && Array.isArray(candidate)) {
        const candSet = new Set(candidate);
        return baseline.some(item => !candSet.has(item));
    }

    if (typeof baseline === 'number' && typeof candidate === 'number') {
        return dir === 'lower' ? candidate > baseline : candidate < baseline;
    }

    return false;
}

function valuesEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((v, i) => v === b[i]);
    }
    return false;
}

/**
 * Merge ordered compliance layers (`statute` → `agreement` → `policy`) under
 * stricter-wins rules and validate the resulting 38-rule set.
 */
export function mergeRuleLayers(layers: readonly ComplianceRuleLayerInput[]): ComplianceRuleSetRules {
    const out: Record<string, ComplianceRuleEntry> = {};

    // 1. Seed Platform invariant rules.
    for (const id of PLATFORM_INVARIANT_RULE_IDS) {
        out[id] = {
            enabled: true,
            tier: 'BLOCKING',
            params: {} as never,
            citation: '',
            citation_variants: null,
            layer: 'platform',
            decided_by: 'platform',
        };
    }

    // 2. Fold layers in order (statute → agreement → policy).
    for (const layerInput of layers) {
        const decidedTag = `${layerInput.code}@v${layerInput.version}`;
        for (const [rawId, incoming] of Object.entries(layerInput.rules)) {
            if (!incoming) continue;
            if (!(rawId in RULE_REGISTRY)) {
                throw new RuleSetError(`Unknown rule id "${rawId}" in layer "${layerInput.code}"`);
            }
            const id = rawId as RegisteredRuleId;

            if (INVARIANT_SET.has(id)) {
                const cur = out[id];
                const nextVariants = incoming.citation_variants
                    ? { ...(cur.citation_variants ?? {}), ...incoming.citation_variants }
                    : cur.citation_variants ?? null;
                out[id] = {
                    ...cur,
                    enabled: true,
                    tier: 'BLOCKING',
                    citation: incoming.citation ? incoming.citation : cur.citation,
                    citation_variants: nextVariants,
                    layer: 'platform',
                    decided_by: 'platform',
                };
                continue;
            }

            const existing = out[id];
            if (!existing) {
                out[id] = {
                    enabled: incoming.enabled,
                    tier: incoming.tier,
                    params: { ...incoming.params } as never,
                    citation: incoming.citation,
                    citation_variants: incoming.citation_variants ? { ...incoming.citation_variants } : null,
                    layer: layerInput.layer,
                    decided_by: decidedTag,
                };
                continue;
            }

            // Disabled existing + enabled incoming → incoming enables it.
            if (!existing.enabled && incoming.enabled) {
                out[id] = {
                    enabled: true,
                    tier: incoming.tier,
                    params: { ...incoming.params } as never,
                    citation: incoming.citation,
                    citation_variants: incoming.citation_variants ? { ...incoming.citation_variants } : null,
                    layer: layerInput.layer,
                    decided_by: decidedTag,
                };
                continue;
            }

            // Enabled existing + disabled incoming → only Policy may disable Policy-editable rules.
            if (existing.enabled && !incoming.enabled) {
                const canDisable =
                    layerInput.layer === 'policy'
                    && existing.layer === 'policy'
                    && POLICY_EDITABLE_SET.has(id);
                if (canDisable) {
                    out[id] = {
                        ...existing,
                        enabled: false,
                        citation: incoming.citation || existing.citation,
                        layer: layerInput.layer,
                        decided_by: decidedTag,
                    };
                }
                continue;
            }

            // Both disabled → keep latest citation / attribution.
            if (!existing.enabled && !incoming.enabled) {
                out[id] = {
                    ...existing,
                    citation: incoming.citation || existing.citation,
                    layer: layerInput.layer,
                    decided_by: decidedTag,
                };
                continue;
            }

            // Both enabled → stricter wins on tier and every parameter key.
            let tightened = false;
            let mergedTier: RuleTier = existing.tier;
            if (tierRank(incoming.tier) > tierRank(existing.tier)) {
                mergedTier = incoming.tier;
                tightened = true;
            }

            const mergedParams: Record<string, unknown> = { ...(existing.params as Record<string, unknown>) };
            const allKeys = new Set([
                ...Object.keys(mergedParams),
                ...Object.keys(incoming.params),
            ]);
            for (const key of allKeys) {
                const prevVal = mergedParams[key];
                const nextVal = incoming.params[key];
                const mergedVal = mergeParamValue(id, key, prevVal, nextVal);
                mergedParams[key] = mergedVal;
                if (nextVal !== undefined && !valuesEqual(mergedVal, prevVal)) {
                    tightened = true;
                }
            }

            const mergedVariants = incoming.citation_variants
                ? { ...(existing.citation_variants ?? {}), ...incoming.citation_variants }
                : existing.citation_variants ?? null;

            const nextLayer: ComplianceDecisionLayer = tightened
                ? layerInput.layer
                : (existing.layer ?? layerInput.layer);
            const nextDecidedBy = tightened
                ? decidedTag
                : (existing.decided_by ?? decidedTag);
            const nextCitation = (tightened && incoming.citation)
                ? incoming.citation
                : (existing.citation || incoming.citation);

            out[id] = {
                enabled: true,
                tier: mergedTier,
                params: mergedParams as never,
                citation: nextCitation,
                citation_variants: mergedVariants,
                layer: nextLayer,
                decided_by: nextDecidedBy,
            };
        }
    }

    // 3. Fill any registered rule absent from all layers as disabled.
    for (const id of Object.keys(RULE_REGISTRY) as RegisteredRuleId[]) {
        if (!out[id]) {
            out[id] = {
                enabled: false,
                tier: RULE_REGISTRY[id].tier,
                params: {} as never,
                citation: '',
                citation_variants: null,
                layer: 'platform',
                decided_by: 'absent',
            };
        }
    }

    return validateRuleSetRules(out);
}
