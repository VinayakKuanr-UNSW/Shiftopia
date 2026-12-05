/**
 * An Administrator's draft Policy set. Policy-editable rules can be switched
 * off and retiered; any rule's parameters can be changed (the merge keeps the
 * stricter of Policy and Agreement, so loosening one has no effect). The
 * database refuses what a Policy set may not do and, on publish, anything
 * weaker than Statute; its reason is shown as given.
 */
import React, { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { Input } from '@/modules/core/ui/primitives/input';
import { Label } from '@/modules/core/ui/primitives/label';
import { Switch } from '@/modules/core/ui/primitives/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/modules/core/ui/primitives/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/modules/core/ui/primitives/table';
import { toast } from '@/modules/core/ui/primitives/use-toast';
import {
    policyParamsError, ruleSetErrorMessage, type OrgRuleSet, type OrgRuleSets, type RuleSetRule, type RuleTierValue,
} from '../../api/ruleSets.api';
import { addableRules, paramFields, paramsFromFields, registryTier, ruleName, type ParamField } from './policyDraft';
import type { useComplianceRuleSets } from './useComplianceRuleSets';

type Actions = Pick<ReturnType<typeof useComplianceRuleSets>, 'upsertRule' | 'removeRule' | 'discardDraft' | 'publishDraft'>;

const POLICY_CITATION = 'Organisation policy';

const showError = (title: string, err: unknown) =>
    toast({ title, description: ruleSetErrorMessage(err), variant: 'destructive' });

interface RowProps {
    draft: OrgRuleSet;
    rule: RuleSetRule;
    editable: boolean;
    busy: boolean;
    actions: Actions;
}

const PolicyRuleRow: React.FC<RowProps> = ({ draft, rule, editable, busy, actions }) => {
    const [enabled, setEnabled] = useState(rule.enabled);
    const [tier, setTier] = useState<RuleTierValue>(rule.tier);
    const [fields, setFields] = useState<ParamField[]>(() => paramFields(rule.params));
    const [invalid, setInvalid] = useState<string | null>(null);

    const original = useMemo(() => paramFields(rule.params), [rule.params]);
    const dirty = enabled !== rule.enabled || tier !== rule.tier
        || fields.some((f, i) => f.text !== original[i]?.text);

    const setField = (key: string, text: string) =>
        setFields((prev) => prev.map((f) => (f.key === key ? { ...f, text } : f)));

    const save = () => {
        const params = paramsFromFields(fields);
        const problem = policyParamsError(rule.ruleId, params);
        setInvalid(problem);
        if (problem) return;
        actions.upsertRule.mutate(
            { ruleSetId: draft.id, ruleId: rule.ruleId, enabled, tier, params, citation: rule.citation },
            { onError: (e) => showError('Rule not saved', e) },
        );
    };
    const remove = () => actions.removeRule.mutate(
        { ruleSetId: draft.id, ruleId: rule.ruleId },
        { onError: (e) => showError('Rule not removed', e) },
    );

    return (
        <TableRow>
            <TableCell>
                <div className="font-medium">{ruleName(rule.ruleId)}</div>
                <div className="text-[11px] text-muted-foreground">{rule.ruleId}</div>
                {invalid && <div className="text-[11px] text-destructive mt-1">{invalid}</div>}
            </TableCell>
            <TableCell>
                <Switch
                    checked={enabled}
                    onCheckedChange={setEnabled}
                    disabled={!editable || busy}
                    aria-label={`${ruleName(rule.ruleId)} on`}
                />
            </TableCell>
            <TableCell>
                <Select value={tier} onValueChange={(v) => setTier(v as RuleTierValue)} disabled={!editable || busy}>
                    <SelectTrigger className="w-[120px]" aria-label={`${ruleName(rule.ruleId)} tier`}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="BLOCKING">Blocking</SelectItem>
                        <SelectItem value="WARNING">Warning</SelectItem>
                    </SelectContent>
                </Select>
            </TableCell>
            <TableCell>
                {fields.length === 0 && <span className="text-muted-foreground">—</span>}
                <div className="flex flex-col gap-1.5">
                    {fields.map((f) => (
                        <Label key={f.key} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                            <span className="min-w-[150px]">{f.key}</span>
                            {f.kind === 'boolean' ? (
                                <Switch
                                    checked={f.text === 'true'}
                                    onCheckedChange={(v) => setField(f.key, String(v))}
                                    disabled={busy}
                                />
                            ) : (
                                <Input
                                    className="h-8 w-[140px]"
                                    inputMode={f.kind === 'number' ? 'numeric' : 'text'}
                                    value={f.text}
                                    onChange={(e) => setField(f.key, e.target.value)}
                                    disabled={busy}
                                />
                            )}
                        </Label>
                    ))}
                </div>
            </TableCell>
            <TableCell>
                <div className="flex items-center justify-end gap-1.5">
                    <Button size="sm" onClick={save} disabled={!dirty || busy}>Save</Button>
                    <Button size="sm" variant="ghost" onClick={remove} disabled={busy} aria-label={`Remove ${ruleName(rule.ruleId)}`}>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                </div>
            </TableCell>
        </TableRow>
    );
};

interface EditorProps {
    data: OrgRuleSets;
    draft: OrgRuleSet;
    actions: Actions;
}

export const PolicyDraftEditor: React.FC<EditorProps> = ({ data, draft, actions }) => {
    const [adding, setAdding] = useState('');
    const [validFrom, setValidFrom] = useState(data.asOfDate);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const busy = actions.upsertRule.isPending || actions.removeRule.isPending
        || actions.discardDraft.isPending || actions.publishDraft.isPending;

    const editable = useMemo(() => new Set(data.policyEditableRuleIds), [data.policyEditableRuleIds]);
    const candidates = useMemo(() => addableRules(data, draft), [data, draft]);

    const add = () => {
        const c = candidates.find((x) => x.ruleId === adding);
        if (!c) return;
        actions.upsertRule.mutate(
            {
                ruleSetId: draft.id,
                ruleId: c.ruleId,
                enabled: true,
                tier: editable.has(c.ruleId) ? c.from.tier : registryTier(c.ruleId),
                params: c.from.params,
                citation: POLICY_CITATION,
            },
            { onSuccess: () => setAdding(''), onError: (e) => showError('Rule not added', e) },
        );
    };
    const publish = () => actions.publishDraft.mutate(
        { ruleSetId: draft.id, validFrom },
        {
            onSuccess: () => toast({ title: 'Policy published', description: `In force from ${validFrom}.` }),
            onError: (e) => showError('Policy not published', e),
        },
    );
    const discard = () => actions.discardDraft.mutate(draft.id, { onError: (e) => showError('Draft not discarded', e) });

    return (
        <div className="rounded-2xl bg-card border border-border/80 shadow-xs">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-border/60">
                <span className="text-[13px] font-semibold text-foreground">{draft.name}</span>
                <span className="text-[11px] text-muted-foreground">v{draft.version} · Draft</span>
            </div>
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Rule</TableHead>
                        <TableHead>On</TableHead>
                        <TableHead>Tier</TableHead>
                        <TableHead>Parameters</TableHead>
                        <TableHead><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {draft.rules.map((r) => (
                        <PolicyRuleRow
                            key={`${r.ruleId}:${JSON.stringify(r.params)}:${r.enabled}:${r.tier}`}
                            draft={draft}
                            rule={r}
                            editable={editable.has(r.ruleId)}
                            busy={busy}
                            actions={actions}
                        />
                    ))}
                </TableBody>
            </Table>
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-t border-border/60">
                <Select value={adding} onValueChange={setAdding} disabled={busy || candidates.length === 0}>
                    <SelectTrigger className="w-[280px]" aria-label="Rule to add">
                        <SelectValue placeholder={candidates.length === 0 ? 'No rules to add' : 'Add a rule'} />
                    </SelectTrigger>
                    <SelectContent>
                        {candidates.map((c) => (
                            <SelectItem key={c.ruleId} value={c.ruleId}>{ruleName(c.ruleId)}</SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Button size="sm" variant="outline" onClick={add} disabled={!adding || busy}>
                    <Plus className="h-3.5 w-3.5 mr-1" aria-hidden="true" />Add
                </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-t border-border/60">
                <Label htmlFor="policy-valid-from" className="text-[13px]">In force from</Label>
                <Input
                    id="policy-valid-from"
                    type="date"
                    className="h-8 w-[160px]"
                    min={data.asOfDate}
                    value={validFrom}
                    onChange={(e) => setValidFrom(e.target.value)}
                    disabled={busy}
                />
                <Button size="sm" onClick={publish} disabled={busy || !validFrom || validFrom < data.asOfDate}>Publish</Button>
                <div className="flex-1" />
                {confirmDiscard ? (
                    <>
                        <span className="text-[13px] text-muted-foreground">Discard this draft?</span>
                        <Button size="sm" variant="destructive" onClick={discard} disabled={busy}>Discard</Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)} disabled={busy}>Keep</Button>
                    </>
                ) : (
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)} disabled={busy}>Discard draft</Button>
                )}
            </div>
        </div>
    );
};
