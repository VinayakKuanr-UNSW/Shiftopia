/**
 * The active organisation's compliance rule sets and the Policy-draft writes.
 * Every write refreshes the list; the database decides what is allowed
 * (`isAdmin` comes from the same server check the writes use).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/platform/auth/useAuth';
import {
    createPolicyDraft, discardPolicyDraft, listOrgRuleSets, publishPolicyDraft, removePolicyRule,
    upsertPolicyRule, type OrgRuleSets, type PolicyRuleInput,
} from '../../api/ruleSets.api';

export const COMPLIANCE_RULE_SETS_KEY = 'compliance-rule-sets';

/** Rule sets change rarely, and every write here invalidates the list. */
const LIST_STALE_MS = 5 * 60 * 1000;

export function useComplianceRuleSets(organizationIdOverride?: string | null) {
    const { accessScope } = useAuth();
    const organizationId = organizationIdOverride ?? accessScope?.organizationId ?? null;
    const queryClient = useQueryClient();

    const query = useQuery<OrgRuleSets>({
        queryKey: [COMPLIANCE_RULE_SETS_KEY, organizationId],
        queryFn: () => listOrgRuleSets(organizationId as string),
        enabled: organizationId !== null,
        staleTime: LIST_STALE_MS,
    });

    const refresh = () => queryClient.invalidateQueries({ queryKey: [COMPLIANCE_RULE_SETS_KEY] });

    const createDraft = useMutation({
        mutationFn: () => createPolicyDraft(organizationId as string),
        onSettled: refresh,
    });
    const upsertRule = useMutation({
        mutationFn: (input: PolicyRuleInput) => upsertPolicyRule(input),
        onSettled: refresh,
    });
    const removeRule = useMutation({
        mutationFn: ({ ruleSetId, ruleId }: { ruleSetId: string; ruleId: string }) => removePolicyRule(ruleSetId, ruleId),
        onSettled: refresh,
    });
    const discardDraft = useMutation({
        mutationFn: (ruleSetId: string) => discardPolicyDraft(ruleSetId),
        onSettled: refresh,
    });
    const publishDraft = useMutation({
        mutationFn: ({ ruleSetId, validFrom }: { ruleSetId: string; validFrom: string }) =>
            publishPolicyDraft(ruleSetId, validFrom),
        onSettled: refresh,
    });

    return {
        data: query.data ?? null,
        isLoading: query.isLoading,
        error: query.error,
        organizationId,
        createDraft,
        upsertRule,
        removeRule,
        discardDraft,
        publishDraft,
    };
}
