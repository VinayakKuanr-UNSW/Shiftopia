/**
 * Employee self-service consents: review the governing rule and citation from
 * the organisation's resolved rule sets, accept or decline an offer to work
 * past a limit (overtime, extra consecutive day, rest day, etc.), and view or
 * withdraw existing consents.
 */
import React, { useMemo, useState } from 'react';
import { ExternalLink, FileCheck2, Plus, Undo2 } from 'lucide-react';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { Button } from '@/modules/core/ui/primitives/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/modules/core/ui/primitives/dialog';
import { Input } from '@/modules/core/ui/primitives/input';
import { Label } from '@/modules/core/ui/primitives/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/modules/core/ui/primitives/select';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/modules/core/ui/primitives/table';
import { PageState } from '@/modules/core/ui/components/PageState';
import { toast } from '@/modules/core/ui/primitives/use-toast';
import {
    CONSENT_KINDS,
    evidenceUrl,
    type ComplianceConsent,
    type ConsentScope,
} from '../../api/consents.api';
import type { OrgRuleSets } from '../../api/ruleSets.api';
import type { ConsentKind } from '../../v8/types';
import {
    CONSENT_KIND_META,
    consentErrorMessage,
    formatConsentMethod,
    formatConsentScope,
    resolveConsentRuleInfo,
} from './consentRules';
import { ConsentRuleNotice } from './ConsentRuleNotice';

function localTodayIso(): string {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

export interface EmployeeConsentsPanelProps {
    consents: readonly ComplianceConsent[];
    isLoading: boolean;
    error: unknown;
    onRetry?: () => void;
    ruleSets: OrgRuleSets | null;
    isGiving: boolean;
    isWithdrawing: boolean;
    onGiveConsent: (
        scope: Omit<ConsentScope, 'organizationId'>,
        callbacks: { onSuccess: () => void; onError: (err: unknown) => void },
    ) => void;
    onWithdrawConsent: (
        consentId: string,
        callbacks: { onSuccess: () => void; onError: (err: unknown) => void },
    ) => void;
}

export const EmployeeConsentsPanel: React.FC<EmployeeConsentsPanelProps> = ({
    consents,
    isLoading,
    error,
    onRetry,
    ruleSets,
    isGiving,
    isWithdrawing,
    onGiveConsent,
    onWithdrawConsent,
}) => {
    const defaultKind = useMemo<ConsentKind>(() => {
        for (const k of CONSENT_KINDS) {
            if (resolveConsentRuleInfo(k, ruleSets).activeInOrg) return k;
        }
        return 'overtime';
    }, [ruleSets]);

    const [open, setOpen] = useState(false);
    const [kind, setKind] = useState<ConsentKind>(defaultKind);
    const [validFrom, setValidFrom] = useState<string>(localTodayIso);
    const [validTo, setValidTo] = useState<string>('');
    const [note, setNote] = useState<string>('');
    const [formError, setFormError] = useState<string | null>(null);

    const selectedInfo = useMemo(() => resolveConsentRuleInfo(kind, ruleSets), [kind, ruleSets]);

    const openDialog = () => {
        setKind(defaultKind);
        setValidFrom(localTodayIso());
        setValidTo('');
        setNote('');
        setFormError(null);
        setOpen(true);
    };

    const handleDecline = () => {
        setOpen(false);
        setFormError(null);
        toast({
            title: 'Offer declined',
            description: `No consent was recorded for ${selectedInfo.label.toLowerCase()}.`,
        });
    };

    const handleAccept = () => {
        if (!validFrom) {
            setFormError('Choose a start date for this consent.');
            return;
        }
        if (validTo && validTo < validFrom) {
            setFormError('End date cannot be earlier than the start date.');
            return;
        }
        setFormError(null);
        onGiveConsent(
            {
                kind,
                validFrom,
                validTo: validTo || null,
                note: note.trim() || null,
            },
            {
                onSuccess: () => {
                    setOpen(false);
                    toast({
                        title: 'Consent recorded',
                        description: `${selectedInfo.label} consent active from ${validFrom}.`,
                    });
                },
                onError: (err) => {
                    const msg = consentErrorMessage(err);
                    setFormError(msg);
                    toast({ title: 'Consent not recorded', description: msg, variant: 'destructive' });
                },
            },
        );
    };

    const handleWithdraw = (c: ComplianceConsent) => {
        onWithdrawConsent(c.id, {
            onSuccess: () => {
                toast({
                    title: 'Consent withdrawn',
                    description: `${CONSENT_KIND_META[c.kind].label} consent no longer applies to future shifts.`,
                });
            },
            onError: (err) => {
                toast({
                    title: 'Consent not withdrawn',
                    description: consentErrorMessage(err),
                    variant: 'destructive',
                });
            },
        });
    };

    const handleOpenEvidence = async (path: string) => {
        try {
            const url = await evidenceUrl(path);
            window.open(url, '_blank', 'noopener,noreferrer');
        } catch (err) {
            toast({
                title: 'Could not open signed copy',
                description: consentErrorMessage(err),
                variant: 'destructive',
            });
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-[13px] text-muted-foreground">
                    Consents apply only within their scope and can be withdrawn at any time for future shifts.
                </p>
                <Button size="sm" variant="outline" onClick={openDialog}>
                    <Plus className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                    Give or respond to consent
                </Button>
            </div>

            <div className="rounded-2xl bg-card border border-border/80 shadow-xs overflow-hidden">
                {isLoading ? (
                    <PageState state="loading" scope="section" title="Loading your consents" />
                ) : error ? (
                    <PageState
                        state="error"
                        scope="section"
                        title="Your consents could not be loaded"
                        description={consentErrorMessage(error)}
                        onRetry={onRetry}
                    />
                ) : consents.length === 0 ? (
                    <PageState
                        state="empty"
                        scope="section"
                        title="No consents recorded"
                        description="You have not given any consents to work past standard limits."
                    />
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Consent</TableHead>
                                <TableHead>Governing rule</TableHead>
                                <TableHead>Scope</TableHead>
                                <TableHead>Source</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {consents.map((c) => {
                                const ruleInfo = resolveConsentRuleInfo(c.kind, ruleSets);
                                const isWithdrawn = Boolean(c.withdrawn_at);
                                return (
                                    <TableRow key={c.id}>
                                        <TableCell>
                                            <div className="font-medium text-foreground">{ruleInfo.label}</div>
                                            {c.note && (
                                                <div className="text-[11px] text-muted-foreground">{c.note}</div>
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            <div className="text-foreground">{ruleInfo.ruleName}</div>
                                            <div className="text-[11px] text-muted-foreground">
                                                {ruleInfo.citation ?? ruleInfo.ruleId}
                                            </div>
                                        </TableCell>
                                        <TableCell className="text-muted-foreground">
                                            {formatConsentScope(c)}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground">
                                            {formatConsentMethod(c.method)}
                                        </TableCell>
                                        <TableCell>
                                            {isWithdrawn ? (
                                                <Badge variant="outline" className="text-[11px] text-muted-foreground">
                                                    Withdrawn
                                                </Badge>
                                            ) : (
                                                <Badge
                                                    variant="outline"
                                                    className="text-[11px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                                >
                                                    Active
                                                </Badge>
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex items-center gap-1.5">
                                                {c.evidencePath && (
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => handleOpenEvidence(c.evidencePath!)}
                                                    >
                                                        <ExternalLink className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                                                        Signed copy
                                                    </Button>
                                                )}
                                                {!isWithdrawn && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        disabled={isWithdrawing}
                                                        onClick={() => handleWithdraw(c)}
                                                    >
                                                        <Undo2 className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                                                        Withdraw
                                                    </Button>
                                                )}
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                );
                            })}
                        </TableBody>
                    </Table>
                )}
            </div>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent size="md">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <FileCheck2 className="h-4 w-4 text-primary" aria-hidden="true" />
                            Respond to a compliance consent
                        </DialogTitle>
                        <DialogDescription>
                            Review the governing rule and citation before accepting. You may decline without
                            recording anything, or withdraw an accepted consent later for future shifts.
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4">
                        <div className="space-y-1.5">
                            <Label htmlFor="employee-consent-kind" className="text-[13px]">
                                Consent type
                            </Label>
                            <Select value={kind} onValueChange={(v) => setKind(v as ConsentKind)}>
                                <SelectTrigger id="employee-consent-kind" aria-label="Consent type">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {CONSENT_KINDS.map((k) => (
                                        <SelectItem key={k} value={k}>
                                            {CONSENT_KIND_META[k].label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <ConsentRuleNotice info={selectedInfo} />

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                                <Label htmlFor="employee-consent-from" className="text-[13px]">
                                    Valid from
                                </Label>
                                <Input
                                    id="employee-consent-from"
                                    type="date"
                                    value={validFrom}
                                    onChange={(e) => setValidFrom(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="employee-consent-to" className="text-[13px]">
                                    Valid to (optional)
                                </Label>
                                <Input
                                    id="employee-consent-to"
                                    type="date"
                                    value={validTo}
                                    onChange={(e) => setValidTo(e.target.value)}
                                />
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="employee-consent-note" className="text-[13px]">
                                Note (optional)
                            </Label>
                            <Input
                                id="employee-consent-note"
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="e.g. Overtime offer for weekend event"
                            />
                        </div>

                        {formError && (
                            <p className="text-[13px] text-destructive" role="alert">
                                {formError}
                            </p>
                        )}
                    </div>

                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={handleDecline} disabled={isGiving}>
                            Decline
                        </Button>
                        <Button type="button" onClick={handleAccept} disabled={isGiving || !validFrom}>
                            Accept &amp; consent
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
};
