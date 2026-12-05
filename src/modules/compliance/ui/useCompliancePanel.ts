/**
 * useCompliancePanel — Shared hook for compliance evaluation via `checkCompliance`.
 */

import { useState, useCallback, useEffect, useRef } from 'react';
import { checkCompliance } from '../api/checkCompliance';
import type { CheckRequest } from '../api/types';
import { fetchComplianceRuleSet } from '../context/rule-set';
import type { ComplianceRuleSet } from '../registry';
import type { V8OrchestratorResult } from '@/modules/compliance/v8/orchestrator/types';
import { classifyBuckets, getV8BucketSummary } from './bucket-map';
import type { BucketMap, BucketSummary } from './bucket-map';

export type PanelStatus = 'idle' | 'running' | 'results' | 'error' | 'stale';

export interface PanelResult {
    buckets:      BucketMap;
    summary:      BucketSummary;
    evaluatedAt:  Date;
    rawResult:    V8OrchestratorResult;
    partyB?: {
        buckets: BucketMap;
        summary: BucketSummary;
        rawResult: V8OrchestratorResult;
    };
}

interface UseCompliancePanelOptions {
    /** Front-door request builder dispatched through `checkCompliance`. */
    buildRequest: () => Promise<CheckRequest>;
    stage?: 'DRAFT' | 'PUBLISH';
    /** Optional pre-resolved compliance rule set so idle & passed lists include enabled opt-in rules. */
    ruleSet?: ComplianceRuleSet | null;
    /** Optional org id + date to resolve the governing rule set when `ruleSet` is not already in hand. */
    organizationId?: string | null;
    asOfDate?: string;
}

export interface UseCompliancePanelReturn {
    status:               PanelStatus;
    result:               PanelResult | null;
    error:                string | null;
    warningsAcknowledged: boolean;
    canProceed:           boolean;
    /** Governing rule set when known (drives idle & passed rule lists for opt-in country rules). */
    ruleSet?:             ComplianceRuleSet | null;
    run:                  () => Promise<void>;
    acknowledgeWarnings:  (ack: boolean) => void;
    markStale:            () => void;
    reset:                () => void;
}

function buildPanelResultFromV8(
    rawResult: V8OrchestratorResult,
    rawResultB?: V8OrchestratorResult,
    ruleSet?: ComplianceRuleSet | null,
): PanelResult {
    if (rawResultB) {
        const bucketsA = classifyBuckets(rawResult.hits, ruleSet);
        const summaryA = getV8BucketSummary(bucketsA);
        const bucketsB = classifyBuckets(rawResultB.hits, ruleSet);
        const summaryB = getV8BucketSummary(bucketsB);

        const combinedSummary: BucketSummary = {
            blockers:    summaryA.blockers + summaryB.blockers,
            warnings:    summaryA.warnings + summaryB.warnings,
            passed:      0,
            systemFails: summaryA.systemFails + summaryB.systemFails,
        };

        const mergedBuckets = classifyBuckets([...rawResult.hits, ...rawResultB.hits], ruleSet);
        combinedSummary.passed = mergedBuckets.C.length;

        return {
            buckets: mergedBuckets,
            summary: combinedSummary,
            evaluatedAt: new Date(),
            rawResult,
            partyB: {
                buckets: bucketsB,
                summary: summaryB,
                rawResult: rawResultB,
            },
        };
    }

    const buckets = classifyBuckets(rawResult.hits, ruleSet);
    const summary = getV8BucketSummary(buckets);
    return { buckets, summary, evaluatedAt: new Date(), rawResult };
}

export function useCompliancePanel(opts: UseCompliancePanelOptions): UseCompliancePanelReturn {
    const [status,               setStatus]               = useState<PanelStatus>('idle');
    const [result,               setResult]               = useState<PanelResult | null>(null);
    const [error,                setError]                = useState<string | null>(null);
    const [warningsAcknowledged, setWarningsAcknowledged] = useState(false);
    const [fetchedRuleSet,       setFetchedRuleSet]       = useState<ComplianceRuleSet | null>(null);
    const runningRef = useRef(false);
    const stage = opts.stage ?? 'PUBLISH';
    const activeRuleSet = opts.ruleSet ?? fetchedRuleSet;

    useEffect(() => {
        if (opts.ruleSet || !opts.organizationId) {
            if (!opts.organizationId) setFetchedRuleSet(null);
            return;
        }
        let cancelled = false;
        fetchComplianceRuleSet(opts.organizationId, opts.asOfDate)
            .then((rs) => { if (!cancelled) setFetchedRuleSet(rs); })
            .catch(() => { /* fall back to default non-opt-in rule list */ });
        return () => { cancelled = true; };
    }, [opts.ruleSet, opts.organizationId, opts.asOfDate]);

    const run = useCallback(async () => {
        if (runningRef.current) return;
        runningRef.current = true;
        setStatus('running');
        setError(null);
        setWarningsAcknowledged(false);

        try {
            const request = await opts.buildRequest();
            const reqOrgId = request.organizationId ?? request.changes[0]?.gains[0]?.organizationId;
            const reqDate = request.changes[0]?.gains[0]?.shiftDate ?? opts.asOfDate;
            let resolvedRuleSet = activeRuleSet;
            if (!resolvedRuleSet && reqOrgId) {
                resolvedRuleSet = await fetchComplianceRuleSet(reqOrgId, reqDate).catch(() => null);
                if (resolvedRuleSet) setFetchedRuleSet(resolvedRuleSet);
            }
            const verdict = await checkCompliance({
                ...request,
                v8StageOverride: request.v8StageOverride ?? stage,
            });
            const v8Map = verdict.raw?.v8 ?? {};
            const empIds = request.changes.map(c => c.employeeId);
            const rawResult = v8Map[empIds[0]] ?? Object.values(v8Map)[0];
            const rawResultB = empIds.length >= 2 ? v8Map[empIds[1]] : undefined;
            if (!rawResult) {
                throw new Error(verdict.ruleSetError ?? 'V8 compliance check returned no result');
            }
            setResult(buildPanelResultFromV8(rawResult, rawResultB, resolvedRuleSet));
            setStatus('results');
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : 'V8 compliance check failed';
            setError(msg);
            setStatus('error');
        } finally {
            runningRef.current = false;
        }
    }, [opts, stage, activeRuleSet]);

    const markStale = useCallback(() => {
        setStatus(prev => prev === 'results' ? 'stale' : prev);
    }, []);

    const reset = useCallback(() => {
        setStatus('idle');
        setResult(null);
        setError(null);
        setWarningsAcknowledged(false);
    }, []);

    const canProceed =
        status === 'results' &&
        result !== null &&
        result.buckets.A.length   === 0 &&
        result.summary.systemFails === 0 &&
        (result.buckets.B.length  === 0 || warningsAcknowledged);

    return {
        status,
        result,
        error,
        warningsAcknowledged,
        canProceed,
        ruleSet: activeRuleSet,
        run,
        acknowledgeWarnings: setWarningsAcknowledged,
        markStale,
        reset,
    };
}
