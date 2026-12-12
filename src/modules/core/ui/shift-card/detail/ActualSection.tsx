import React from 'react';
import { cn } from '@/modules/core/lib/utils';
import type { ShiftRuleBadge } from '@/modules/rosters/domain/shift-ui';
import { BreaksLine, PayLine, RulePill, TimeRange } from '@/modules/core/ui/shift-card/parts';
import { DetailSection, PendingWord } from './DetailSection';

interface ActualSectionProps {
    id: string;
    open: boolean;
    collapsible: boolean;
    onToggle: () => void;
    className?: string;
    arrival: ShiftRuleBadge | null;
    departure: ShiftRuleBadge | null;
    clockIn?: string | null;
    clockOut?: string | null;
    paidBreak: number;
    unpaidBreak: number;
    breakStart?: string | null;
    breakEnd?: string | null;
}

/** What was clocked: the live arrival/departure rules, the clock times, gross and net. */
export const ActualSection: React.FC<ActualSectionProps> = ({
    id, open, collapsible, onToggle, className, arrival, departure, clockIn, clockOut, paidBreak, unpaidBreak, breakStart, breakEnd,
}) => {
    const clocked = !!(clockIn && clockOut);
    return (
        <DetailSection
            id={id}
            title="Actual"
            open={open}
            collapsible={collapsible}
            onToggle={onToggle}
            className={className}
            bodyClassName="space-y-1.5"
            badges={arrival || departure ? (
                <div className="flex items-center gap-1">
                    {arrival && <RulePill badge={arrival} tone="live" />}
                    {departure && <RulePill badge={departure} tone="live" />}
                </div>
            ) : <PendingWord />}
        >
            <div className="text-[13px] font-bold text-foreground/90">
                Timings: <TimeRange start={clockIn} end={clockOut} />
            </div>
            <div className="text-[11px] font-mono font-bold text-muted-foreground">
                Breaks: {clockIn || clockOut ? <BreaksLine variant="ledger" paid={paidBreak} unpaid={unpaidBreak} windowStart={breakStart} windowEnd={breakEnd} /> : '--'}
            </div>
            <div className={cn('text-[13px] font-mono font-semibold', clocked ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground/40')}>
                <PayLine start={clockIn} end={clockOut} unpaidBreak={unpaidBreak} available={clocked} />
            </div>
        </DetailSection>
    );
};
