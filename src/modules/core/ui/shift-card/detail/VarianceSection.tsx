import React from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { formatSignedMins, grossMinutes } from '@/modules/core/ui/shift-card/parts';
import { DetailSection, LockedUntilEnd } from './DetailSection';

interface VarianceSectionProps {
    id: string;
    open: boolean;
    collapsible: boolean;
    onToggle: () => void;
    className?: string;
    finished: boolean;
    scheduledStart: string;
    scheduledEnd: string;
    billableStart?: string | null;
    billableEnd?: string | null;
    unpaidBreak: number;
}

/** Billable minus scheduled, null when either side is unknown. */
function delta(scheduled: number | null, billable: number | null): number | null {
    return scheduled !== null && billable !== null ? billable - scheduled : null;
}

function deltaColour(d: number | null): string {
    if (d == null) return 'text-muted-foreground/40';
    if (d === 0) return 'text-muted-foreground';
    return d < 0 ? 'text-red-500 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400';
}

/**
 * Scheduled vs billable, at a glance.
 *
 * Gross and net are derived separately for each side, never shared, so a stale
 * value cannot make the two sides agree by accident.
 */
export const VarianceSection: React.FC<VarianceSectionProps> = ({
    id, open, collapsible, onToggle, className, finished,
    scheduledStart, scheduledEnd, billableStart, billableEnd, unpaidBreak,
}) => {
    const schedGross = grossMinutes(scheduledStart, scheduledEnd);
    const billGross = grossMinutes(billableStart, billableEnd);
    const net = (gross: number | null) => (gross !== null ? Math.max(0, gross - unpaidBreak) : null);
    const rows = [
        { label: 'Gross', delta: delta(schedGross, billGross) },
        { label: 'Net', delta: delta(net(schedGross), net(billGross)) },
    ];
    return (
        <DetailSection id={id} title="Variance" open={open} collapsible={collapsible} onToggle={onToggle} className={className}>
            {!finished ? (
                <LockedUntilEnd>Variance is available once the shift ends</LockedUntilEnd>
            ) : (
                <div className="grid grid-cols-2 rounded-xl border border-border/80 bg-muted/20 dark:bg-zinc-900/60 overflow-hidden divide-x divide-border/80">
                    {rows.map((row) => {
                        const Icon = row.delta == null || row.delta === 0 ? Minus : row.delta < 0 ? ArrowDownRight : ArrowUpRight;
                        return (
                            <div key={row.label} className="p-3.5 min-w-0">
                                <span className="block text-[11px] font-semibold uppercase tracking-widest text-muted-foreground truncate">
                                    {row.label}
                                </span>
                                <div className={cn('mt-1 text-[13px] font-bold tabular-nums flex items-center gap-0.5 truncate', deltaColour(row.delta))}>
                                    <Icon className="h-3.5 w-3.5 shrink-0" />
                                    <span>{formatSignedMins(row.delta)}</span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </DetailSection>
    );
};
