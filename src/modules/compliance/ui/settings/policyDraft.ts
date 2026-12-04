/**
 * Pure helpers for the Policy-draft editor: how a parameter is edited, how its
 * text becomes a value, and which rules a draft may add.
 *
 * A Policy set never invents a value: a rule added to a draft starts from the
 * parameters of the Agreement (else Statute) set in force, and the draft can
 * only tighten them (the merge keeps the stricter value; publishing refuses
 * anything weaker than Statute).
 */
import { RULE_PARAM_SCHEMAS } from '../../registry';
import { RULE_REGISTRY } from '../../registry/rules';
import type { OrgRuleSet, OrgRuleSets, RuleSetRule } from '../../api/ruleSets.api';

export type ParamKind = 'number' | 'boolean' | 'list';

export interface ParamField {
    key: string;
    kind: ParamKind;
    text: string;
}

export function paramKind(value: unknown): ParamKind {
    if (typeof value === 'boolean') return 'boolean';
    if (Array.isArray(value)) return 'list';
    return 'number';
}

export function paramFields(params: Record<string, unknown>): ParamField[] {
    return Object.keys(params).sort().map((key) => {
        const value = params[key];
        const kind = paramKind(value);
        const text = kind === 'list' ? (value as unknown[]).join(', ') : String(value);
        return { key, kind, text };
    });
}

/** The typed value for a field's text; NaN and empty entries are left for the schema to refuse. */
export function parseParamText(kind: ParamKind, text: string): unknown {
    if (kind === 'boolean') return text === 'true';
    if (kind === 'list') return text.split(',').map((s) => s.trim()).filter(Boolean).map(Number);
    return text.trim() === '' ? Number.NaN : Number(text);
}

export function paramsFromFields(fields: readonly ParamField[]): Record<string, unknown> {
    return Object.fromEntries(fields.map((f) => [f.key, parseParamText(f.kind, f.text)]));
}

export function formatParams(params: Record<string, unknown>): string {
    const fields = paramFields(params);
    return fields.length === 0 ? '—' : fields.map((f) => `${f.key} ${f.text}`).join(' · ');
}

export function ruleName(ruleId: string): string {
    return RULE_REGISTRY[ruleId]?.name ?? ruleId;
}

/** The rule's tier in the registry, which a Policy set may not change for a non-policy rule. */
export function registryTier(ruleId: string): 'BLOCKING' | 'WARNING' {
    return RULE_REGISTRY[ruleId]?.tier === 'BLOCKING' ? 'BLOCKING' : 'WARNING';
}

export interface AddableRule {
    ruleId: string;
    from: RuleSetRule;
    fromSet: OrgRuleSet;
}

/**
 * Rules the draft does not hold yet, each with the in-force entry it starts
 * from: the organization's Agreement first, then Statute. Platform invariants
 * are never offered; nor is a rule with no in-force entry to start from.
 */
export function addableRules(data: OrgRuleSets, draft: OrgRuleSet): AddableRule[] {
    const held = new Set(draft.rules.map((r) => r.ruleId));
    const invariant = new Set(data.platformInvariantRuleIds);
    const sources = [
        ...data.agreement.filter((s) => s.inForce && s.scope === 'organization'),
        ...data.statute.filter((s) => s.inForce),
    ];
    const out: AddableRule[] = [];
    for (const ruleId of Object.keys(RULE_PARAM_SCHEMAS).sort()) {
        if (held.has(ruleId) || invariant.has(ruleId)) continue;
        for (const set of sources) {
            const from = set.rules.find((r) => r.ruleId === ruleId && r.enabled);
            if (from) { out.push({ ruleId, from, fromSet: set }); break; }
        }
    }
    return out;
}
