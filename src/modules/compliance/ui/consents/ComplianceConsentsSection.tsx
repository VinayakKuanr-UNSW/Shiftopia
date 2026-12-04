/**
 * Compliance consents settings section: employee self-service consents for
 * every member, plus manager-scoped team consents and paper consent recording
 * for managers and administrators.
 */
import React from 'react';
import { useComplianceRuleSets } from '../settings/useComplianceRuleSets';
import { useComplianceConsents } from './useComplianceConsents';
import { EmployeeConsentsPanel } from './EmployeeConsentsPanel';
import { ManagerConsentsPanel } from './ManagerConsentsPanel';

const SectionRow: React.FC<{ title: string; description: string; children: React.ReactNode }> = ({
    title,
    description,
    children,
}) => (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 md:gap-8 items-start">
        <div>
            <h3 className="text-[14px] font-semibold text-foreground">{title}</h3>
            <p className="text-[13px] text-muted-foreground mt-1">{description}</p>
        </div>
        <div className="space-y-4 min-w-0">{children}</div>
    </div>
);

export const ComplianceConsentsSection: React.FC = () => {
    const { data: ruleSets } = useComplianceRuleSets();
    const consents = useComplianceConsents();

    return (
        <div className="space-y-10">
            <SectionRow
                title="My consents"
                description="Your recorded agreements to work overtime, extra consecutive days, rest days, or shorter rest gaps."
            >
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
            </SectionRow>

            {consents.canViewTeam && (
                <SectionRow
                    title="Team consents"
                    description="Consents for employees in your scope, and paper consent recording with signed attachments."
                >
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
                </SectionRow>
            )}
        </div>
    );
};

/** Standalone manager consents view for the Compliance Admin page (`RejectionsPage`). */
export const ComplianceTeamConsentsView: React.FC<{ organizationId?: string | null }> = ({
    organizationId,
}) => {
    const { data: ruleSets } = useComplianceRuleSets();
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
