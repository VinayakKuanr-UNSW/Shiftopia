import React from 'react';
import { Bot, Clock, User } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/modules/core/ui/primitives/tooltip';
import type { ShiftRuleBadge } from '@/modules/rosters/domain/shift-ui';
import {
    BreaksLine,
    clockText,
    endClockText,
    PayFloorBadges,
    PayLine,
    RulePill,
} from '@/modules/core/ui/shift-card/parts';
import { DetailSection, LockedUntilEnd, PendingWord } from './DetailSection';

type BillableSource = 'manual' | 'snapped' | 'auto' | null;

const TOOLTIP_CLS = 'bg-popover border border-border shadow-xl text-[11px] font-semibold text-foreground p-2 rounded-xl z-[999]';

/* Billable-time provenance icon (F16), shared with the desktop timesheet table. */
const BILLABLE_SOURCE_META = {
    manual: { Icon: User, cls: 'text-indigo-500', label: 'Manager adjusted' },
    snapped: { Icon: Clock, cls: 'text-sky-500', label: 'Snapped to nearest 15 min' },
    auto: { Icon: Bot, cls: 'text-amber-500', label: 'Auto clock-out (needs review)' },
} as const;

const BillableSourceIcon: React.FC<{
    source?: BillableSource;
    hasValue: boolean;
    varianceReason?: string | null;
    labelPrefix: string;
}> = ({ source, hasValue, varianceReason, labelPrefix }) => {
    const effectiveSource = source || (varianceReason ? 'manual' : null);
    if (!effectiveSource || (effectiveSource !== 'auto' && !hasValue && !varianceReason)) return null;
    const { Icon, cls, label } = BILLABLE_SOURCE_META[effectiveSource] ?? BILLABLE_SOURCE_META.manual;
    const tooltipText = varianceReason ? `${labelPrefix} Reason: "${varianceReason}"` : label;
    return (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <span className="cursor-help inline-flex items-center">
                        <Icon className={cn('inline-block h-3.5 w-3.5 ml-1 align-middle', cls)} aria-label={tooltipText} />
                    </span>
                </TooltipTrigger>
                <TooltipContent className={TOOLTIP_CLS}>{tooltipText}</TooltipContent>
            </Tooltip>
        </TooltipProvider>
    );
};

/** A payroll rule pill; when a variance reason stands behind it, the reason is its tooltip. */
const PayrollRulePill: React.FC<{ badge: ShiftRuleBadge; reason?: string | null; reasonLabel: string }> = ({
    badge,
    reason,
    reasonLabel,
}) =>
    reason ? (
        <TooltipProvider>
            <Tooltip>
                <TooltipTrigger asChild>
                    <RulePill badge={badge} tone="payroll" explained />
                </TooltipTrigger>
                <TooltipContent className={TOOLTIP_CLS}>
                    <span className="font-bold text-amber-500">{reasonLabel}:</span> {reason}
                </TooltipContent>
            </Tooltip>
        </TooltipProvider>
    ) : (
        <RulePill badge={badge} tone="payroll" />
    );

interface PayrollSectionProps {
    id: string;
    open: boolean;
    collapsible: boolean;
    onToggle: () => void;
    className?: string;
    arrival: ShiftRuleBadge | null;
    departure: ShiftRuleBadge | null;
    /** Billable is shown only once the shift is over. */
    finished: boolean;
    /** The billable window: adjusted, else clocked, else scheduled. */
    billableStart: string;
    billableEnd: string;
    hasAdjustedStart: boolean;
    hasAdjustedEnd: boolean;
    adjustedStartSource?: BillableSource;
    adjustedEndSource?: BillableSource;
    arrivalReason?: string | null;
    departureReason?: string | null;
    notes?: string | null;
    paidBreak: number;
    unpaidBreak: number;
    breakStart?: string | null;
    breakEnd?: string | null;
    wasToppedUp?: boolean;
    requiredMinutes?: number | null;
    toilMinutes?: number;
}

/** What is paid: the payroll rules, the billable window and its provenance, the pay floor and TOIL. */
export const PayrollSection: React.FC<PayrollSectionProps> = (p) => {
    const note = [
        p.arrivalReason ? `Arrival: "${p.arrivalReason}"` : null,
        p.departureReason ? `Departure: "${p.departureReason}"` : null,
        p.notes ? `"${p.notes}"` : null,
    ].filter(Boolean).join(' · ');
    return (
        <DetailSection
            id={p.id}
            title="Payroll"
            open={p.open}
            collapsible={p.collapsible}
            onToggle={p.onToggle}
            className={p.className}
            bodyClassName="space-y-1.5"
            badges={p.arrival || p.departure ? (
                <div className="flex items-center gap-1">
                    {p.arrival && <PayrollRulePill badge={p.arrival} reason={p.arrivalReason} reasonLabel="Arrival Reason" />}
                    {p.departure && <PayrollRulePill badge={p.departure} reason={p.departureReason} reasonLabel="Departure Reason" />}
                </div>
            ) : <PendingWord />}
        >
            {!p.finished ? (
                // No value is shown, or editable, while the shift is still live.
                <LockedUntilEnd>Billable is locked until the shift ends</LockedUntilEnd>
            ) : (
                <>
                    <div className="text-[13px] font-bold text-foreground/90 flex items-center">
                        Timings:&nbsp;{clockText(p.billableStart)}
                        <BillableSourceIcon source={p.adjustedStartSource} hasValue={p.hasAdjustedStart} varianceReason={p.arrivalReason} labelPrefix="Arrival" />
                        <span className="mx-1">–</span>
                        {endClockText(p.billableEnd)}
                        <BillableSourceIcon source={p.adjustedEndSource} hasValue={p.hasAdjustedEnd} varianceReason={p.departureReason} labelPrefix="Departure" />
                    </div>
                    <div className="text-[11px] font-mono font-bold text-muted-foreground">
                        Breaks: <BreaksLine variant="ledger" paid={p.paidBreak} unpaid={p.unpaidBreak} windowStart={p.breakStart} windowEnd={p.breakEnd} />
                    </div>
                    <div className="text-[13px] font-mono font-semibold text-indigo-600 dark:text-indigo-400">
                        <PayLine start={p.billableStart} end={p.billableEnd} unpaidBreak={p.unpaidBreak} />
                    </div>
                    <PayFloorBadges wasToppedUp={p.wasToppedUp} requiredMinutes={p.requiredMinutes} toilMinutes={p.toilMinutes} />
                    {note && (
                        <div className="text-[11px] font-medium text-muted-foreground/90 italic pt-1 border-t border-border/20 font-mono flex items-start gap-1 flex-wrap">
                            <span className="font-bold text-amber-500/90 not-italic uppercase tracking-wider text-[11px] shrink-0">NOTE:</span>
                            <span className="text-foreground/80">{note}</span>
                        </div>
                    )}
                </>
            )}
        </DetailSection>
    );
};
