/**
 * Manager consents panel: lists employee consents visible in the manager's
 * scope (enforced by row-level security), opens signed paper evidence copies,
 * allows withdrawal, and records new paper consents with a required signed
 * attachment.
 */
import React, { useMemo, useState } from 'react';
import { ExternalLink, FileUp, Undo2 } from 'lucide-react';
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
    type ConsentEmployeeOption,
    type ConsentScope,
    type ConsentWithEmployee,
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

export interface ManagerConsentsPanelProps {
    consents: readonly ConsentWithEmployee[];
    employees: readonly ConsentEmployeeOption[];
    isLoading: boolean;
    error: unknown;
    onRetry?: () => void;
    ruleSets: OrgRuleSets | null;
    canRecordPaper: boolean;
    isRecording: boolean;
    isWithdrawing: boolean;
    onRecordConsent: (
        args: {
            targetEmployeeId: string;
            scope: Omit<ConsentScope, 'organizationId'>;
            evidence: File;
        },
        callbacks: { onSuccess: () => void; onError: (err: unknown) => void },
    ) => void;
    onWithdrawConsent: (
        consentId: string,
        callbacks: { onSuccess: () => void; onError: (err: unknown) => void },
    ) => void;
}

export const ManagerConsentsPanel: React.FC<ManagerConsentsPanelProps> = ({
    consents,
    employees,
    isLoading,
    error,
    onRetry,
    ruleSets,
    canRecordPaper,
    isRecording,
    isWithdrawing,
    onRecordConsent,
    onWithdrawConsent,
}) => {
    const defaultKind = useMemo<ConsentKind>(() => {
        for (const k of CONSENT_KINDS) {
            if (resolveConsentRuleInfo(k, ruleSets).activeInOrg) return k;
        }
        return 'overtime';
    }, [ruleSets]);

    const [open, setOpen] = useState(false);
    const [employeeId, setEmployeeId] = useState<string>('');
    const [kind, setKind] = useState<ConsentKind>(defaultKind);
    const [validFrom, setValidFrom] = useState<string>(localTodayIso);
    const [validTo, setValidTo] = useState<string>('');
    const [note, setNote] = useState<string>('');
    const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
    const [formError, setFormError] = useState<string | null>(null);

    const selectedInfo = useMemo(() => resolveConsentRuleInfo(kind, ruleSets), [kind, ruleSets]);

    const openDialog = () => {
        setEmployeeId(employees[0]?.id ?? '');
        setKind(defaultKind);
        setValidFrom(localTodayIso());
        setValidTo('');
        setNote('');
        setEvidenceFile(null);
        setFormError(null);
        setOpen(true);
    };

    const handleSubmit = () => {
        if (!employeeId) {
            setFormError('Select an employee in your scope.');
            return;
        }
        if (!validFrom) {
            setFormError('Choose a start date for this consent.');
            return;
        }
        if (validTo && validTo < validFrom) {
            setFormError('End date cannot be earlier than the start date.');
            return;
        }
        if (!evidenceFile) {
            setFormError('Attach a signed copy of the paper consent before recording it.');
            return;
        }
        setFormError(null);
        onRecordConsent(
            {
                targetEmployeeId: employeeId,
                scope: {
                    kind,
                    validFrom,
                    validTo: validTo || null,
                    note: note.trim() || null,
                },
                evidence: evidenceFile,
            },
            {
                onSuccess: () => {
                    setOpen(false);
                    toast({
                        title: 'Paper consent recorded',
                        description: `${selectedInfo.label} recorded with signed copy attached.`,
                    });
                },
                onError: (err) => {
                    const msg = consentErrorMessage(err);
                    setFormError(msg);
                    toast({ title: 'Paper consent not recorded', description: msg, variant: 'destructive' });
                },
            },
        );
    };

    const handleWithdraw = (c: ConsentWithEmployee) => {
        onWithdrawConsent(c.id, {
            onSuccess: () => {
                toast({
                    title: 'Consent withdrawn',
                    description: `${c.employeeName}'s ${CONSENT_KIND_META[c.kind].label.toLowerCase()} consent was withdrawn for future shifts.`,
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
                    Consents recorded for employees in your scope. Paper consents require a signed copy attachment.
                </p>
                {canRecordPaper && (
                    <Button size="sm" variant="outline" onClick={openDialog}>
                        <FileUp className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
                        Record paper consent
                    </Button>
                )}
            </div>

            <div className="rounded-2xl bg-card border border-border/80 shadow-xs overflow-hidden">
                {isLoading ? (
                    <PageState state="loading" scope="section" title="Loading team consents" />
                ) : error ? (
                    <PageState
                        state="error"
                        scope="section"
                        title="Team consents could not be loaded"
                        description={consentErrorMessage(error)}
                        onRetry={onRetry}
                    />
                ) : consents.length === 0 ? (
                    <PageState
                        state="empty"
                        scope="section"
                        title="No consents in scope"
                        description="No employee consents are currently recorded in your scope."
                    />
                ) : (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Employee</TableHead>
                                <TableHead>Consent</TableHead>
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
                                        <TableCell className="font-medium text-foreground">
                                            {c.employeeName}
                                        </TableCell>
                                        <TableCell>
                                            <div className="font-medium text-foreground">{ruleInfo.label}</div>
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
                                                {canRecordPaper && !isWithdrawn && (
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
                            <FileUp className="h-4 w-4 text-primary" aria-hidden="true" />
                            Record paper consent
                        </DialogTitle>
                        <DialogDescription>
                            Upload the signed copy before recording. The record shows who entered it and can
                            be withdrawn at any time for future shifts.
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4">
                        <div className="space-y-1.5">
                            <Label htmlFor="manager-consent-employee" className="text-[13px]">
                                Employee
                            </Label>
                            <Select value={employeeId} onValueChange={setEmployeeId}>
                                <SelectTrigger id="manager-consent-employee" aria-label="Employee">
                                    <SelectValue placeholder="Select an employee" />
                                </SelectTrigger>
                                <SelectContent>
                                    {employees.map((emp) => (
                                        <SelectItem key={emp.id} value={emp.id}>
                                            {emp.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="manager-consent-kind" className="text-[13px]">
                                Consent type
                            </Label>
                            <Select value={kind} onValueChange={(v) => setKind(v as ConsentKind)}>
                                <SelectTrigger id="manager-consent-kind" aria-label="Consent type">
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
                                <Label htmlFor="manager-consent-from" className="text-[13px]">
                                    Valid from
                                </Label>
                                <Input
                                    id="manager-consent-from"
                                    type="date"
                                    value={validFrom}
                                    onChange={(e) => setValidFrom(e.target.value)}
                                />
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="manager-consent-to" className="text-[13px]">
                                    Valid to (optional)
                                </Label>
                                <Input
                                    id="manager-consent-to"
                                    type="date"
                                    value={validTo}
                                    onChange={(e) => setValidTo(e.target.value)}
                                />
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="manager-consent-evidence" className="text-[13px]">
                                Signed consent copy (required)
                            </Label>
                            <Input
                                id="manager-consent-evidence"
                                type="file"
                                accept=".pdf,image/*,.doc,.docx"
                                onChange={(e) => {
                                    setEvidenceFile(e.target.files?.[0] ?? null);
                                    setFormError(null);
                                }}
                            />
                            {evidenceFile && (
                                <p className="text-[11px] text-muted-foreground">
                                    Attached: {evidenceFile.name}
                                </p>
                            )}
                        </div>

                        <div className="space-y-1.5">
                            <Label htmlFor="manager-consent-note" className="text-[13px]">
                                Note (optional)
                            </Label>
                            <Input
                                id="manager-consent-note"
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="e.g. Signed form received at shift briefing"
                            />
                        </div>

                        {formError && (
                            <p className="text-[13px] text-destructive" role="alert">
                                {formError}
                            </p>
                        )}
                    </div>

                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={isRecording}>
                            Cancel
                        </Button>
                        <Button type="button" onClick={handleSubmit} disabled={isRecording}>
                            Record paper consent
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
};
