/**
 * useCompliancePanel — Shared hook for V8 compliance evaluation.
 *
 * Accepts either `buildRequest` (the Phase 1 front-door path through
 * `checkCompliance`) or legacy `buildInputs` (kept during Step 5 migration).
 */

import { useState, useCallback, useRef } from 'react';
import { checkCompliance } from '../api/checkCompliance';
import type { CheckRequest } from '../api/types';
import { runV8Orchestrator } from '@/modules/compliance/v8';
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
    /** Phase 1 front-door builder — preferred. */
    buildRequest?: () => Promise<CheckRequest>;
    /** Legacy V8 orchestrator input builder — retired after Step 5 migration. */
    buildInputs?: () => Promise<[any] | [any, any]>;
    stage?: 'DRAFT' | 'PUBLISH';
}

export interface UseCompliancePanelReturn {
    status:               PanelStatus;
    result:               PanelResult | null;
    error:                string | null;
    warningsAcknowledged: boolean;
    canProceed:           boolean;
    run:                  () => Promise<void>;
    acknowledgeWarnings:  (ack: boolean) => void;
    markStale:            () => void;
    reset:                () => void;
}

function buildPanelResultFromV8(
    rawResult: V8OrchestratorResult,
    rawResultB?: V8OrchestratorResult,
): PanelResult {
    if (rawResultB) {
        const bucketsA = classifyBuckets(rawResult.hits);
        const summaryA = getV8BucketSummary(bucketsA);
        const bucketsB = classifyBuckets(rawResultB.hits);
        const summaryB = getV8BucketSummary(bucketsB);

        const combinedSummary: BucketSummary = {
            blockers:    summaryA.blockers + summaryB.blockers,
            warnings:    summaryA.warnings + summaryB.warnings,
            passed:      0,
            systemFails: summaryA.systemFails + summaryB.systemFails,
        };

        const mergedBuckets = classifyBuckets([...rawResult.hits, ...rawResultB.hits]);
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

    const buckets = classifyBuckets(rawResult.hits);
    const summary = getV8BucketSummary(buckets);
    return { buckets, summary, evaluatedAt: new Date(), rawResult };
}

export function useCompliancePanel(opts: UseCompliancePanelOptions): UseCompliancePanelReturn {
    const [status,               setStatus]               = useState<PanelStatus>('idle');
    const [result,               setResult]               = useState<PanelResult | null>(null);
    const [error,                setError]                = useState<string | null>(null);
    const [warningsAcknowledged, setWarningsAcknowledged] = useState(false);
    const runningRef = useRef(false);
    const stage = opts.stage ?? 'PUBLISH';

    const run = useCallback(async () => {
        if (runningRef.current) return;
        runningRef.current = true;
        setStatus('running');
        setError(null);
        setWarningsAcknowledged(false);

        try {
            if (opts.buildRequest) {
                const request = await opts.buildRequest();
                const verdict = await checkCompliance({
                    ...request,
                    v8StageOverride: request.v8StageOverride ?? stage,
                });
                const v8Map = verdict.raw?.v8 ?? {};
                const empIds = request.changes.map(c => c.employeeId);
                const rawResult = v8Map[empIds[0]] ?? Object.values(v8Map)[0];
                const rawResultB = empIds.length >= 2 ? v8Map[empIds[1]] : undefined;
                if (!rawResult) {
                    throw new Error('V8 compliance check returned no result');
                }
                setResult(buildPanelResultFromV8(rawResult, rawResultB));
            } else if (opts.buildInputs) {
                const inputs = await opts.buildInputs();
                if (inputs.length === 2) {
                    const rawResult  = runV8Orchestrator(inputs[0], { stage });
                    const rawResultB = runV8Orchestrator(inputs[1], { stage });
                    setResult(buildPanelResultFromV8(rawResult, rawResultB));
                } else {
                    const rawResult = runV8Orchestrator(inputs[0], { stage });
                    setResult(buildPanelResultFromV8(rawResult));
                }
            } else {
                throw new Error('useCompliancePanel requires buildRequest or buildInputs');
            }
            setStatus('results');
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : 'V8 compliance check failed';
            setError(msg);
            setStatus('error');
        } finally {
            runningRef.current = false;
        }
    }, [opts, stage]);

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
        run,
        acknowledgeWarnings: setWarningsAcknowledged,
        markStale,
        reset,
    };
}
