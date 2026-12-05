/**
 * The organization's compliance rule sets, for Settings → Compliance.
 *
 * Reads go through list_org_compliance_rule_sets (every member sees what is in
 * force; Administrators also see Policy drafts). Writes go through the definer
 * RPCs in 20261205150000_compliance_policy_authoring_rpcs.sql and
 * publish_compliance_rule_set: the database decides who may write, what a
 * Policy set may change, and refuses anything weaker than Statute. The checks
 * here only stop a bad value before the round trip.
 */
import { supabase } from '@/platform/supabase/client';
import { RULE_PARAM_SCHEMAS, RuleSetError, validateRuleParams, type RegisteredRuleId } from '../registry';
import type { ComplianceRuleSetLayer } from '../registry';
import type { Json } from '@/platform/supabase/types';

export type RuleTierValue = 'BLOCKING' | 'WARNING';
export type RuleSetScope = 'jurisdiction' | 'organization' | 'contract';

export interface RuleSetRule {
    ruleId: string;
    enabled: boolean;
    tier: RuleTierValue;
    params: Record<string, unknown>;
    citation: string | null;
}

export interface OrgRuleSet {
    id: string;
    code: string;
    name: string;
    instrument: string | null;
    jurisdiction: string | null;
    layer: ComplianceRuleSetLayer;
    status: 'draft' | 'published';
    version: number;
    publishedAt: string | null;
    validFrom: string | null;
    validTo: string | null;
    inForce: boolean;
    scope: RuleSetScope;
    rules: RuleSetRule[];
}

export interface OrgRuleSets {
    organizationId: string;
    organizationName: string;
    jurisdiction: string | null;
    asOfDate: string;
    isAdmin: boolean;
    policyEditableRuleIds: string[];
    platformInvariantRuleIds: string[];
    statute: OrgRuleSet[];
    agreement: OrgRuleSet[];
    policy: OrgRuleSet[];
}

type Raw = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const rows = (v: unknown): Raw[] => (Array.isArray(v) ? (v as Raw[]) : []);

function toRule(r: Raw): RuleSetRule {
    return {
        ruleId: String(r.rule_id),
        enabled: r.enabled === true,
        tier: r.tier === 'BLOCKING' ? 'BLOCKING' : 'WARNING',
        params: r.params && typeof r.params === 'object' ? (r.params as Record<string, unknown>) : {},
        citation: str(r.citation),
    };
}

function toRuleSet(r: Raw): OrgRuleSet {
    return {
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        instrument: str(r.instrument),
        jurisdiction: str(r.jurisdiction),
        layer: r.layer as ComplianceRuleSetLayer,
        status: r.status === 'draft' ? 'draft' : 'published',
        version: Number(r.version),
        publishedAt: str(r.published_at),
        validFrom: str(r.valid_from),
        validTo: str(r.valid_to),
        inForce: r.in_force === true,
        scope: (str(r.scope) ?? 'organization') as RuleSetScope,
        rules: rows(r.rules).map(toRule),
    };
}

/** The RPC's jsonb, as typed data. Exported for the parse test. */
export function parseOrgRuleSets(raw: unknown): OrgRuleSets {
    if (!raw || typeof raw !== 'object') throw new Error('Compliance rule sets: empty response');
    const r = raw as Raw;
    return {
        organizationId: String(r.organization_id),
        organizationName: String(r.organization_name ?? ''),
        jurisdiction: str(r.jurisdiction),
        asOfDate: String(r.as_of_date),
        isAdmin: r.is_admin === true,
        policyEditableRuleIds: strList(r.policy_editable_rule_ids),
        platformInvariantRuleIds: strList(r.platform_invariant_rule_ids),
        statute: rows(r.statute_sets).map(toRuleSet),
        agreement: rows(r.agreement_sets).map(toRuleSet),
        policy: rows(r.policy_sets).map(toRuleSet),
    };
}

/**
 * Null when the params fit the rule's schema, else why not. The database runs
 * the same check against the keys and JSON types it knows.
 */
export function policyParamsError(ruleId: string, params: unknown): string | null {
    if (!(ruleId in RULE_PARAM_SCHEMAS)) return `Unknown rule ${ruleId}`;
    try {
        validateRuleParams(ruleId as RegisteredRuleId, params);
        return null;
    } catch (e) {
        return e instanceof RuleSetError ? e.message : String(e);
    }
}

export async function listOrgRuleSets(organizationId: string): Promise<OrgRuleSets> {
    const { data, error } = await supabase.rpc('list_org_compliance_rule_sets', { p_organization_id: organizationId });
    if (error) throw error;
    return parseOrgRuleSets(data);
}

/** A new Policy draft, copied from the latest published Policy set. */
export async function createPolicyDraft(organizationId: string): Promise<string> {
    const { data, error } = await supabase.rpc('create_policy_rule_set_draft', { p_organization_id: organizationId });
    if (error) throw error;
    return String(data);
}

export interface PolicyRuleInput {
    ruleSetId: string;
    ruleId: string;
    enabled: boolean;
    tier: RuleTierValue;
    params: Record<string, unknown>;
    citation: string | null;
}

export async function upsertPolicyRule(input: PolicyRuleInput): Promise<void> {
    const invalid = policyParamsError(input.ruleId, input.params);
    if (invalid) throw new RuleSetError(invalid);
    const { error } = await supabase.rpc('upsert_policy_rule_set_rule', {
        p_rule_set_id: input.ruleSetId,
        p_rule_id: input.ruleId,
        p_enabled: input.enabled,
        p_tier: input.tier,
        p_params: input.params as Json,
        p_citation: input.citation ?? undefined,
    });
    if (error) throw error;
}

export async function removePolicyRule(ruleSetId: string, ruleId: string): Promise<void> {
    const { error } = await supabase.rpc('remove_policy_rule_set_rule', { p_rule_set_id: ruleSetId, p_rule_id: ruleId });
    if (error) throw error;
}

export async function discardPolicyDraft(ruleSetId: string): Promise<void> {
    const { error } = await supabase.rpc('discard_policy_rule_set_draft', { p_rule_set_id: ruleSetId });
    if (error) throw error;
}

/** Publishes the draft and puts it in force for the organization from validFrom. */
export async function publishPolicyDraft(ruleSetId: string, validFrom: string): Promise<void> {
    const { error } = await supabase.rpc('publish_compliance_rule_set', {
        p_rule_set_id: ruleSetId,
        p_valid_from: validFrom,
    });
    if (error) throw error;
}

/** What to show for a refused write: the database's own reason where it gave one. */
export function ruleSetErrorMessage(error: unknown): string {
    const e = (error ?? {}) as { code?: string; message?: string };
    const message = String(e.message ?? '').trim();
    switch (e.code) {
        case '42501':
            return message || "Only this organisation's Administrator can change its compliance policy.";
        case '55000':
            return message || 'That rule set is published and cannot be changed. Start a new draft.';
        case '23P01': // org_compliance_rule_sets_no_overlap: a policy already starts that day
            return 'A policy already takes effect on that date. Choose a later date.';
        case '23514':
        case '22023':
            return message || "That change isn't allowed.";
        default:
            return message || 'The change could not be saved. Try again.';
    }
}
