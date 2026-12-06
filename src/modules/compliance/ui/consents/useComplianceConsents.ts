/**
 * React Query state and mutations for employee and manager compliance consents.
 *
 * Reads are filtered by row-level security (own consents for employees, plus
 * employees whose schedule a manager can view). Writes run through the guarded
 * definer RPCs (`give_compliance_consent`, `record_compliance_consent`,
 * `withdraw_compliance_consent`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/platform/auth/useAuth';
import { holdingFrom, managerialMode } from '@/platform/auth/accessSuites';
import {
    giveConsent,
    listConsents,
    listConsentScopeEmployees,
    listScopedConsents,
    recordConsent,
    withdrawConsent,
    type ComplianceConsent,
    type ConsentEmployeeOption,
    type ConsentScope,
    type ConsentWithEmployee,
} from '../../api/consents.api';

export const COMPLIANCE_CONSENTS_KEY = 'compliance-consents';

export interface UseComplianceConsentsOptions {
    /** Override the organisation ID (e.g. from the Compliance Studio scope filter). */
    organizationId?: string | null;
}

export function useComplianceConsents(options?: UseComplianceConsentsOptions) {
    const { user, accessScope } = useAuth();
    const organizationId = options?.organizationId ?? accessScope?.organizationId ?? null;
    const employeeId = user?.id ?? null;
    const holding = holdingFrom(user?.certificates, user?.contracts);
    const mode = managerialMode(holding);
    const canViewTeam = mode === 'view' || mode === 'full';
    const canRecordPaper = mode === 'full';
    const queryClient = useQueryClient();

    const myConsentsQuery = useQuery<ComplianceConsent[]>({
        queryKey: [COMPLIANCE_CONSENTS_KEY, 'self', organizationId, employeeId],
        queryFn: async () => {
            const byEmp = await listConsents([employeeId as string], organizationId);
            return byEmp[employeeId as string] ?? [];
        },
        enabled: employeeId !== null && organizationId !== null,
        staleTime: 30 * 1000,
    });

    const teamConsentsQuery = useQuery<ConsentWithEmployee[]>({
        queryKey: [COMPLIANCE_CONSENTS_KEY, 'team', organizationId],
        queryFn: () => listScopedConsents(organizationId as string),
        enabled: canViewTeam && organizationId !== null,
        staleTime: 30 * 1000,
    });

    const scopeEmployeesQuery = useQuery<ConsentEmployeeOption[]>({
        queryKey: [COMPLIANCE_CONSENTS_KEY, 'employees', organizationId],
        queryFn: () => listConsentScopeEmployees(organizationId as string),
        enabled: canRecordPaper && organizationId !== null,
        staleTime: 5 * 60 * 1000,
    });

    const refresh = () => queryClient.invalidateQueries({ queryKey: [COMPLIANCE_CONSENTS_KEY] });

    const give = useMutation({
        mutationFn: (scope: Omit<ConsentScope, 'organizationId'>) =>
            giveConsent({ ...scope, organizationId: organizationId as string }),
        onSettled: refresh,
    });

    const record = useMutation({
        mutationFn: ({
            targetEmployeeId,
            scope,
            evidence,
        }: {
            targetEmployeeId: string;
            scope: Omit<ConsentScope, 'organizationId'>;
            evidence: File;
        }) => recordConsent(targetEmployeeId, { ...scope, organizationId: organizationId as string }, evidence),
        onSettled: refresh,
    });

    const withdraw = useMutation({
        mutationFn: (consentId: string) => withdrawConsent(consentId),
        onSettled: refresh,
    });

    return {
        organizationId,
        employeeId,
        canViewTeam,
        canRecordPaper,
        myConsents: myConsentsQuery.data ?? [],
        isLoadingMine: myConsentsQuery.isLoading,
        mineError: myConsentsQuery.error,
        refetchMine: myConsentsQuery.refetch,
        teamConsents: teamConsentsQuery.data ?? [],
        isLoadingTeam: teamConsentsQuery.isLoading,
        teamError: teamConsentsQuery.error,
        refetchTeam: teamConsentsQuery.refetch,
        scopeEmployees: scopeEmployeesQuery.data ?? [],
        isLoadingEmployees: scopeEmployeesQuery.isLoading,
        give,
        record,
        withdraw,
    };
}
