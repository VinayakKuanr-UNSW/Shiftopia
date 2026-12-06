/**
 * V8 Compliance Engine — Rule Metadata
 *
 * DERIVED VIEW. The source of truth is `@/modules/compliance/registry`; this
 * module projects the LABOUR-layer rules into the shape the compliance panel and
 * the orchestrator's aggregator already consume. Do not add entries here.
 *
 * It used to be a hand-maintained table, and it had drifted the way every such
 * table does. It listed 12 rules while V8 emitted 19, and one of the 12 —
 * `V8_MAX_CONSECUTIVE_DAYS` — was an id no rule has ever raised. Two live
 * consequences, both in `ui/bucket-map.ts`:
 *
 *   • Bucket C ("Passed") is built from `Object.values(V8_RULE_METADATA)`, so
 *     the phantom id was reported as a passing rule on every evaluation, while
 *     the eight real rules missing from the table could never appear as passed.
 *
 *   • Bucket D ("System / Quals") is chosen by `category === 'SKILL'`. With
 *     expired-credential checks previously absent from the hand-maintained
 *     table, their metadata lookup returned undefined and fell through to
 *     bucket A instead.
 *
 * Deriving fixes both, and `registry/__tests__/registry-parity.test.ts` makes the
 * drift impossible to reintroduce: a rule V8 emits that is not registered fails
 * the build, and vice versa.
 */

import { RULE_REGISTRY } from '../registry/rules';
import type { ComplianceRuleSet } from '../registry/param-schemas';
import type { RuleSpec } from '../registry/types';

/** The five categories this projection can express. `STRUCTURE` is shape-only. */
const V8_CATEGORIES = ['TIME', 'LEGAL', 'CONTRACT', 'SKILL', 'AVAILABILITY'] as const;

type V8RuleCategory = (typeof V8_CATEGORIES)[number];

interface V8RuleMeta {
    id:          string;
    name:        string;
    category:    V8RuleCategory;
    description: string;
    /** See RuleSpec.optIn: never listed as checked or passed without the rule set. */
    optIn:       boolean;
}

function isV8Category(c: RuleSpec['category']): c is V8RuleCategory {
    return (V8_CATEGORIES as readonly string[]).includes(c);
}

/**
 * Every LABOUR-layer rule, keyed by id.
 *
 * Shape rules are excluded on purpose: they are decided at shift creation and
 * their findings are rendered by the form, never reaching the compliance panel
 * this feeds. Including them would put permanently-"passed" rows in bucket C —
 * the same class of lie the phantom id used to tell.
 */
export const V8_RULE_METADATA: Record<string, V8RuleMeta> = Object.freeze(
    Object.fromEntries(
        Object.values(RULE_REGISTRY)
            .filter(r => r.layer === 'LABOUR' && r.engines.v8)
            .filter(r => isV8Category(r.category))
            .map(r => [r.id, {
                id:          r.id,
                name:        r.name,
                category:    r.category as V8RuleCategory,
                description: r.description,
                optIn:       r.optIn === true,
            }]),
    ),
);

/**
 * Rules active for display (idle rule lists and Bucket C "Passed") given the
 * governing compliance rule set (flag #59).
 *
 * - Without a resolved set: falls back to non-opt-in rules so callers without
 *   org context never show unconfigured country rules as checked/passed.
 * - With a resolved set: includes every opt-in rule enabled by the set (e.g.
 *   VN overtime cap / weekly rest, HK 468, BCEC v2 weekend cap / notice /
 *   consecutive days) and omits any non-opt-in rule explicitly disabled by the
 *   set (e.g. BCEC v2 disabling V8_STREAK_LIMIT). For ICC Sydney this matches
 *   the exact non-opt-in list.
 */
export function activeV8RuleMetadata(ruleSet?: ComplianceRuleSet | null): V8RuleMeta[] {
    const all = Object.values(V8_RULE_METADATA);
    if (!ruleSet) {
        return all.filter(r => !r.optIn);
    }
    return all.filter(r => {
        const entry = ruleSet.rules[r.id];
        if (r.optIn) return entry?.enabled === true;
        return entry?.enabled !== false;
    });
}
