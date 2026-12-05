/**
 * Compliance Rule-Set Loader (Promise-Cached, Never Caches Failures)
 *
 * Resolves the governing `ComplianceRuleSet` for `(organizationId, onDate)` via
 * `public.get_compliance_rule_set(p_organization_id, p_on_date)` and validates
 * every rule against `RULE_PARAM_SCHEMAS`.
 *
 * Caching contract (compliance-module-phase-2-plan.md Step 2):
 *   - Deduplicates concurrent in-flight requests by caching the promise.
 *   - Reuses resolved rule sets across dates within `[validFrom, validTo]` for
 *     the same organization (TTL: 5 minutes).
 *   - NEVER caches a failure: a rejected RPC or invalid payload immediately
 *     evicts the in-flight promise so the next call retries cleanly.
 *   - NEVER falls back to ICC literals: missing org/date/rule/key throws
 *     `RuleSetError`.
 */

import { supabase } from '@/platform/supabase/client';
import {
    type ComplianceRuleSet,
    type ComplianceRuleSetLayer,
    type ComplianceRuleSetLayerMeta,
    RuleSetError,
    validateRuleSetRules,
} from '../registry/param-schemas';

const CACHE_TTL_MS = 5 * 60 * 1000;

interface ResolvedCacheEntry {
    ruleSet: ComplianceRuleSet;
    validFrom: string;
    validTo: string | null;
    expiresAt: number;
}

const _resolvedByOrg = new Map<string, ResolvedCacheEntry[]>();
const _inFlight = new Map<string, Promise<ComplianceRuleSet>>();

function cacheBucketKey(organizationId: string, contractId?: string | null): string {
    return contractId ? `${organizationId}:${contractId}` : organizationId;
}

function coversDate(entry: ResolvedCacheEntry, onDate: string): boolean {
    if (entry.expiresAt <= Date.now()) return false;
    if (onDate < entry.validFrom) return false;
    if (entry.validTo !== null && onDate > entry.validTo) return false;
    return true;
}

/** Synchronous cache lookup for pure callers (useMemo, template validation, AutoScheduler). */
export function getCachedComplianceRuleSet(
    organizationId: string | null | undefined,
    onDate?: string | null,
    contractId?: string | null,
): ComplianceRuleSet | undefined {
    if (!organizationId) return undefined;
    const date = (onDate && /^\d{4}-\d{2}-\d{2}/.test(onDate) ? onDate.slice(0, 10) : new Date().toISOString().slice(0, 10));
    if (contractId) {
        const contractEntries = _resolvedByOrg.get(cacheBucketKey(organizationId, contractId));
        const contractHit = contractEntries?.find(e => coversDate(e, date));
        if (contractHit) return contractHit.ruleSet;
    }
    const entries = _resolvedByOrg.get(organizationId);
    if (!entries || entries.length === 0) return undefined;
    const hit = entries.find(e => coversDate(e, date));
    return hit?.ruleSet;
}

/** Populate the cache for an organization (test seam / server hydration). */
export function seedComplianceRuleSetCache(
    organizationId: string,
    ruleSet: ComplianceRuleSet,
    contractId?: string | null,
): void {
    const validFrom = ruleSet.validFrom ?? '1900-01-01';
    const validTo = ruleSet.validTo ?? null;
    const entry: ResolvedCacheEntry = {
        ruleSet,
        validFrom,
        validTo,
        expiresAt: Date.now() + CACHE_TTL_MS,
    };
    const bucket = cacheBucketKey(organizationId, contractId);
    const existing = (_resolvedByOrg.get(bucket) ?? []).filter(
        e => !(e.validFrom === validFrom && e.validTo === validTo),
    );
    existing.push(entry);
    _resolvedByOrg.set(bucket, existing);
}

/** Wipe all cached rule sets and in-flight promises (test seam). */
export function clearComplianceRuleSetCache(): void {
    _resolvedByOrg.clear();
    _inFlight.clear();
}

function normaliseDate(onDate?: string | null): string {
    if (onDate && /^\d{4}-\d{2}-\d{2}/.test(onDate)) {
        return onDate.slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
}

function parseRpcPayload(data: unknown, organizationId: string, onDate: string): ComplianceRuleSet {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new RuleSetError(
            `No compliance rule set configured for organization ${organizationId} on ${onDate}`,
        );
    }
    const raw = data as Record<string, unknown>;
    if (typeof raw.id !== 'string' || typeof raw.code !== 'string' || !raw.rules) {
        throw new RuleSetError(
            `Malformed compliance rule set payload for organization ${organizationId} on ${onDate}`,
        );
    }
    const rules = validateRuleSetRules(raw.rules);
    const validFrom =
        typeof raw.valid_from === 'string'
            ? raw.valid_from
            : typeof raw.validFrom === 'string'
                ? raw.validFrom
                : onDate;
    const validTo =
        typeof raw.valid_to === 'string'
            ? raw.valid_to
            : typeof raw.validTo === 'string'
                ? raw.validTo
                : null;
    const layer =
        raw.layer === 'statute' || raw.layer === 'agreement' || raw.layer === 'policy'
            ? (raw.layer as ComplianceRuleSetLayer)
            : undefined;
    const status =
        raw.status === 'draft' || raw.status === 'published'
            ? raw.status
            : undefined;
    const version = typeof raw.version === 'number' ? raw.version : undefined;
    const layers = Array.isArray(raw.layers)
        ? (raw.layers as ComplianceRuleSetLayerMeta[])
        : undefined;
    return {
        id: raw.id,
        code: raw.code,
        name: typeof raw.name === 'string' ? raw.name : raw.code,
        instrument: typeof raw.instrument === 'string' ? raw.instrument : '',
        jurisdiction: typeof raw.jurisdiction === 'string' ? raw.jurisdiction : null,
        ...(layer ? { layer } : {}),
        ...(status ? { status } : {}),
        ...(version !== undefined ? { version } : {}),
        ...(layers ? { layers } : {}),
        validFrom,
        validTo,
        rules,
    };
}

/**
 * Fetch and validate the compliance rule set for `(organizationId, onDate, contractId?)`.
 * Caches the promise while in-flight and the resolved set within its effective
 * period. Never caches failures; throws `RuleSetError` on any missing/invalid set.
 */
export function fetchComplianceRuleSet(
    organizationId: string | null | undefined,
    onDate?: string | null,
    contractId?: string | null,
): Promise<ComplianceRuleSet> {
    if (!organizationId) {
        return Promise.reject(
            new RuleSetError('Cannot resolve compliance rule set: organizationId is missing'),
        );
    }

    const date = normaliseDate(onDate);
    const cached = getCachedComplianceRuleSet(organizationId, date, contractId);
    if (cached) {
        return Promise.resolve(cached);
    }

    const key = contractId ? `${organizationId}:${contractId}:${date}` : `${organizationId}:${date}`;
    const existing = _inFlight.get(key);
    if (existing) {
        return existing;
    }

    const rpcParams: Record<string, unknown> = {
        p_organization_id: organizationId,
        p_on_date: date,
    };
    if (contractId) {
        rpcParams.p_contract_id = contractId;
    }

    const promise = (async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data, error } = await (supabase.rpc as any)('get_compliance_rule_set', rpcParams);
        if (error) {
            throw new RuleSetError(
                `Failed to load compliance rule set for organization ${organizationId} on ${date}: ${error.message ?? String(error)}`,
            );
        }
        const ruleSet = parseRpcPayload(data, organizationId, date);
        seedComplianceRuleSetCache(organizationId, ruleSet, contractId);
        return ruleSet;
    })();

    _inFlight.set(key, promise);

    // Always remove from in-flight map once settled; failures are never cached.
    promise.then(
        () => {
            if (_inFlight.get(key) === promise) _inFlight.delete(key);
        },
        () => {
            if (_inFlight.get(key) === promise) _inFlight.delete(key);
        },
    );

    return promise;
}
