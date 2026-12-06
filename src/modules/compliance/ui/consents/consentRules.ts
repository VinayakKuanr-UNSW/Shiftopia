/**
 * Maps each ConsentKind to its governing compliance rule and resolves the
 * rule's live citation from the organisation's active rule sets.
 *
 * Citations are read from the organisation's resolved rule sets (never
 * hardcoded to a single agreement), so an employee or manager always sees the
 * clause or statutory article that governs their organisation.
 */
import type { ConsentKind } from '../../v8/types';
import type { OrgRuleSet, OrgRuleSets } from '../../api/ruleSets.api';
import { RULE_REGISTRY } from '../../registry/rules';

export interface ConsentKindMeta {
    kind: ConsentKind;
    label: string;
    ruleId: string;
    prompt: string;
}

export const CONSENT_KIND_META: Readonly<Record<ConsentKind, ConsentKindMeta>> = Object.freeze({
    overtime: {
        kind: 'overtime',
        label: 'Overtime',
        ruleId: 'V8_OVERTIME_CAP',
        prompt: 'Agree to work overtime hours within the statutory daily, monthly and annual caps.',
    },
    work_on_rest_day: {
        kind: 'work_on_rest_day',
        label: 'Work on a rest day',
        ruleId: 'V8_WEEKLY_REST',
        prompt: 'Agree to work on a scheduled statutory weekly rest day.',
    },
    weekend_over_cap: {
        kind: 'weekend_over_cap',
        label: 'Weekend days over annual cap',
        ruleId: 'V8_WEEKEND_DAYS_CAP',
        prompt: 'Agree to work weekend days beyond the annual cap.',
    },
    extra_consecutive_day: {
        kind: 'extra_consecutive_day',
        label: 'Extra consecutive working day',
        ruleId: 'V8_CONSECUTIVE_DAYS',
        prompt: 'Agree to work additional consecutive days within the extended limit.',
    },
    shorter_rest_gap: {
        kind: 'shorter_rest_gap',
        label: 'Shorter rest gap between shifts',
        ruleId: 'V8_MIN_REST_GAP',
        prompt: 'Agree to the reduced minimum rest break between consecutive shifts.',
    },
    short_notice_change: {
        kind: 'short_notice_change',
        label: 'Short-notice roster change',
        ruleId: 'V8_ROSTER_CHANGE_NOTICE',
        prompt: 'Agree to a roster change made inside the standard notice period.',
    },
});

export interface ResolvedConsentRuleInfo {
    kind: ConsentKind;
    label: string;
    ruleId: string;
    ruleName: string;
    description: string;
    prompt: string;
    /** Exact citation from the organisation's active rule set, or null if rule is not enabled. */
    citation: string | null;
    /** Governing instrument / rule set name in force, or null if not enabled. */
    ruleSetName: string | null;
    activeInOrg: boolean;
}

function inForceSets(ruleSets: OrgRuleSets | null): OrgRuleSet[] {
    if (!ruleSets) return [];
    // Prefer organisation-default in-force Agreement, then Statute, then published Policy.
    const ordered = [...ruleSets.agreement, ...ruleSets.statute, ...ruleSets.policy];
    return ordered.filter((s) => s.status === 'published' && (s.inForce || s.scope === 'contract'));
}

export function resolveConsentRuleInfo(
    kind: ConsentKind,
    ruleSets: OrgRuleSets | null,
): ResolvedConsentRuleInfo {
    const meta = CONSENT_KIND_META[kind];
    const spec = RULE_REGISTRY[meta.ruleId];
    const sets = inForceSets(ruleSets);

    let citation: string | null = null;
    let ruleSetName: string | null = null;
    let activeInOrg = false;

    for (const set of sets) {
        const match = set.rules.find((r) => r.ruleId === meta.ruleId && r.enabled);
        if (match) {
            activeInOrg = true;
            citation = match.citation?.trim() || null;
            ruleSetName = set.instrument || set.name;
            break;
        }
    }

    return {
        kind,
        label: meta.label,
        ruleId: meta.ruleId,
        ruleName: spec?.name ?? meta.label,
        description: spec?.description ?? meta.prompt,
        prompt: meta.prompt,
        citation,
        ruleSetName,
        activeInOrg,
    };
}

export function formatConsentScope(consent: {
    from?: string | null;
    to?: string | null;
    shift_ids?: readonly string[] | null;
}): string {
    if (consent.shift_ids && consent.shift_ids.length > 0) {
        const n = consent.shift_ids.length;
        return `${n} shift${n === 1 ? '' : 's'}`;
    }
    if (consent.from && consent.to) return `${consent.from} to ${consent.to}`;
    if (consent.from) return `From ${consent.from}`;
    return 'Open-ended';
}

export function formatConsentMethod(method: 'in_app' | 'recorded_by_manager' | 'migrated'): string {
    switch (method) {
        case 'in_app':
            return 'In app';
        case 'recorded_by_manager':
            return 'Paper copy';
        case 'migrated':
            return 'Migrated';
    }
}

export function consentErrorMessage(err: unknown): string {
    if (err instanceof Error && err.message) return err.message;
    return 'The consent change could not be saved.';
}
