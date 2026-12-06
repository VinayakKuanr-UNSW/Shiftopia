/**
 * Compliance consents views:
 * - `EmployeeMyConsentsSection`: employee self-service consents (mounted in My Profile).
 * - `ComplianceTeamConsentsView`: manager/admin scoped team consents & paper recording
 *   (mounted in Compliance Studio).
 */
import React from 'react';
import { useComplianceRuleSets } from '../settings/useComplianceRuleSets';
import { useComplianceConsents } from './useComplianceConsents';
import { EmployeeConsentsPanel } from './EmployeeConsentsPanel';
import { ManagerConsentsPanel } from './ManagerConsentsPanel';

/** Employee self-service consents section mounted in My Profile (`/profile`). */
export const EmployeeMyConsentsSection: React.FC = () => {
    const { data: ruleSets } = useComplianceRuleSets();
    const consents = useComplianceConsents();

    return (
        <div className="space-y-4">
            <div>
                <h3 className="text-[15px] font-bold tracking-tight text-foreground">My consents</h3>
                <p className="text-[13px] text-muted-foreground mt-0.5">
                    Your recorded agreements to work overtime, extra consecutive days, rest days, or shorter rest gaps.
                </p>
            </div>
            <EmployeeConsentsPanel
                consents={consents.myConsents}
                isLoading={consents.isLoadingMine}
                error={consents.mineError}
                onRetry={() => consents.refetchMine()}
                ruleSets={ruleSets}
                isGiving={consents.give.isPending}
                isWithdrawing={consents.withdraw.isPending}
                onGiveConsent={(scope, callbacks) => consents.give.mutate(scope, callbacks)}
                onWithdrawConsent={(id, callbacks) => consents.withdraw.mutate(id, callbacks)}
            />
        </div>
    );
};

/** Standalone manager/admin consents view mounted in Compliance Studio (`/compliance/studio`). */
export const ComplianceTeamConsentsView: React.FC<{ organizationId?: string | null }> = ({
    organizationId,
}) => {
    const { data: ruleSets } = useComplianceRuleSets(organizationId);
    const consents = useComplianceConsents({ organizationId });

    return (
        <div className="space-y-4">
            <div>
                <h3 className="text-[14px] font-bold text-foreground">Employee Consents in Scope</h3>
                <p className="text-[14px] text-muted-foreground mt-0.5">
                    Review active and withdrawn employee consents, open signed paper copies, or record a paper consent.
                </p>
            </div>
            <ManagerConsentsPanel
                consents={consents.teamConsents}
                employees={consents.scopeEmployees}
                isLoading={consents.isLoadingTeam}
                error={consents.teamError}
                onRetry={() => consents.refetchTeam()}
                ruleSets={ruleSets}
                canRecordPaper={consents.canRecordPaper}
                isRecording={consents.record.isPending}
                isWithdrawing={consents.withdraw.isPending}
                onRecordConsent={(args, callbacks) => consents.record.mutate(args, callbacks)}
                onWithdrawConsent={(id, callbacks) => consents.withdraw.mutate(id, callbacks)}
            />
        </div>
    );
};
