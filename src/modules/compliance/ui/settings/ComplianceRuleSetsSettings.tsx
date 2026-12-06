/**
 * Compliance Studio — Rule Sets & Policy: the rule sets that decide the
 * selected organisation's compliance, by layer. Statute (the law where the
 * organisation is) and Agreement (its industrial instrument) are read-only
 * here; the organisation's Administrator authors the Policy layer as a draft
 * and publishes it with the date it takes effect. Stricter wins across layers.
 */
import React from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { PageState } from '@/modules/core/ui/components/PageState';
import { toast } from '@/modules/core/ui/primitives/use-toast';
import { ruleSetErrorMessage, type OrgRuleSet } from '../../api/ruleSets.api';
import { RuleSetRulesTable } from './RuleSetRulesTable';
import { PolicyDraftEditor } from './PolicyDraftEditor';
import { useComplianceRuleSets } from './useComplianceRuleSets';

const SCOPE_LABEL: Record<OrgRuleSet['scope'], string> = {
    jurisdiction: 'Jurisdiction',
    organization: 'Organisation default',
    contract: 'Pinned on contracts',
};

function inForceText(set: OrgRuleSet): string {
    if (set.scope === 'contract') return 'Applies to the contracts that name it';
    if (!set.validFrom) return 'Not in force';
    const range = `From ${set.validFrom}${set.validTo ? ` to ${set.validTo}` : ''}`;
    return set.inForce ? `In force · ${range}` : range;
}

const RuleSetBlock: React.FC<{ set: OrgRuleSet }> = ({ set }) => (
    <div className="rounded-2xl bg-card border border-border/80 shadow-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 border-b border-border/60">
            <span className="text-[13px] font-semibold text-foreground">{set.name}</span>
            <span className="text-[11px] text-muted-foreground">
                v{set.version} · {SCOPE_LABEL[set.scope]} · {inForceText(set)}
            </span>
            {set.instrument && set.instrument !== set.name && (
                <span className="basis-full text-[11px] text-muted-foreground">{set.instrument}</span>
            )}
        </div>
        <RuleSetRulesTable rules={set.rules} />
    </div>
);

const LayerSection: React.FC<{ title: string; description: string; children: React.ReactNode }> = ({
    title, description, children,
}) => (
    <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 md:gap-8 items-start">
        <div>
            <h3 className="text-[14px] font-semibold text-foreground">{title}</h3>
            <p className="text-[13px] text-muted-foreground mt-1">{description}</p>
        </div>
        <div className="space-y-4 min-w-0">{children}</div>
    </div>
);

const NoSets: React.FC<{ text: string }> = ({ text }) => (
    <p className="rounded-2xl bg-card border border-border/80 shadow-xs p-5 text-[13px] text-muted-foreground">{text}</p>
);

export interface ComplianceRuleSetsSettingsProps {
    /** Override the active organisation ID (e.g. from the Compliance Studio scope filter). */
    organizationId?: string | null;
}

export const ComplianceRuleSetsSettings: React.FC<ComplianceRuleSetsSettingsProps> = ({
    organizationId,
}) => {
    const { data, isLoading, error, createDraft, upsertRule, removeRule, discardDraft, publishDraft } =
        useComplianceRuleSets(organizationId);

    if (isLoading) return <PageState state="loading" title="Loading compliance rules" />;
    if (error || !data) {
        return <PageState state="error" title="Compliance rules could not be loaded" description={ruleSetErrorMessage(error)} />;
    }

    const draft = data.policy.find((s) => s.status === 'draft') ?? null;
    const published = data.policy.filter((s) => s.status === 'published');
    const newDraft = () => createDraft.mutate(undefined, {
        onError: (e) => toast({ title: 'Draft not created', description: ruleSetErrorMessage(e), variant: 'destructive' }),
    });

    return (
        <div className="space-y-10">
            <LayerSection
                title="Statute"
                description={`The law in ${data.jurisdiction ?? 'the organisation\'s jurisdiction'}. Set by the platform.`}
            >
                {data.statute.length === 0 ? <NoSets text="No statute rule set is mapped." /> : data.statute.map((s) => <RuleSetBlock key={s.id} set={s} />)}
            </LayerSection>

            <LayerSection
                title="Agreement"
                description="The industrial instrument for this organisation, and any a contract names instead. Set by the platform."
            >
                {data.agreement.length === 0 ? <NoSets text="No agreement rule set is mapped." /> : data.agreement.map((s) => <RuleSetBlock key={s.id} set={s} />)}
            </LayerSection>

            <LayerSection
                title="Policy"
                description="This organisation's own rules. They can only tighten the layers above: the stricter value always wins."
            >
                {!data.isAdmin && (
                    <p className="text-[11px] text-muted-foreground">Only your organisation's Administrator can change the policy.</p>
                )}
                {data.isAdmin && draft && (
                    <PolicyDraftEditor data={data} draft={draft} actions={{ upsertRule, removeRule, discardDraft, publishDraft }} />
                )}
                {data.isAdmin && !draft && (
                    <div>
                        <Button size="sm" variant="outline" onClick={newDraft} disabled={createDraft.isPending}>
                            <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />New draft
                        </Button>
                    </div>
                )}
                {published.length === 0 ? <NoSets text="No policy rule set is published." /> : published.map((s) => <RuleSetBlock key={s.id} set={s} />)}
            </LayerSection>
        </div>
    );
};
