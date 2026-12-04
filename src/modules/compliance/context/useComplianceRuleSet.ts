/**
 * React hook for resolving and caching the organization's compliance rule set.
 * Used by synchronous UI callers (EnhancedAddShiftModal, template authoring) so
 * they pass a real DB-resolved `ComplianceRuleSet` into `checkCompliance.sync`.
 */

import { useEffect, useState } from 'react';
import type { ComplianceRuleSet } from '../registry/param-schemas';
import {
    fetchComplianceRuleSet,
    getCachedComplianceRuleSet,
} from './rule-set';

export interface UseComplianceRuleSetResult {
    ruleSet: ComplianceRuleSet | undefined;
    isLoading: boolean;
    error: Error | null;
}

export function useComplianceRuleSet(
    organizationId?: string | null,
    onDate?: string | null,
): UseComplianceRuleSetResult {
    const cached = getCachedComplianceRuleSet(organizationId, onDate);
    const [ruleSet, setRuleSet] = useState<ComplianceRuleSet | undefined>(cached);
    const [error, setError] = useState<Error | null>(null);
    const [isLoading, setIsLoading] = useState<boolean>(Boolean(organizationId) && !cached);

    useEffect(() => {
        if (!organizationId) {
            setRuleSet(undefined);
            setError(null);
            setIsLoading(false);
            return;
        }

        const hit = getCachedComplianceRuleSet(organizationId, onDate);
        if (hit) {
            setRuleSet(hit);
            setError(null);
            setIsLoading(false);
            return;
        }

        let cancelled = false;
        setIsLoading(true);
        setError(null);

        fetchComplianceRuleSet(organizationId, onDate)
            .then(rs => {
                if (cancelled) return;
                setRuleSet(rs);
                setError(null);
                setIsLoading(false);
            })
            .catch(err => {
                if (cancelled) return;
                setRuleSet(undefined);
                setError(err instanceof Error ? err : new Error(String(err)));
                setIsLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [organizationId, onDate]);

    return {
        ruleSet: cached ?? ruleSet,
        isLoading: cached ? false : isLoading,
        error,
    };
}
