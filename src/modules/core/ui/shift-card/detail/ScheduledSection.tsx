import React from 'react';
import { formatCalendarDate } from '@/modules/core/lib/date.utils';
import type { ShiftRuleBadge } from '@/modules/rosters/domain/shift-ui';
import { BreaksLine, PayLine, RulePill, TimeRange } from '@/modules/core/ui/shift-card/parts';
import { DetailSection } from './DetailSection';

interface ScheduledSectionProps {
    id: string;
    open: boolean;
    collapsible: boolean;
    onToggle: () => void;
    className?: string;
    /** Calendar date (yyyy-MM-dd). */
    date?: string;
    timeRule: ShiftRuleBadge | null;
    start: string;
    end: string;
    paidBreak: number;
    unpaidBreak: number;
    breakStart?: string | null;
    breakEnd?: string | null;
}

/** What was rostered: the date, the times, the breaks, gross and net. */
export const ScheduledSection: React.FC<ScheduledSectionProps> = ({
    id, open, collapsible, onToggle, className, date, timeRule, start, end, paidBreak, unpaidBreak, breakStart, breakEnd,
}) => {
    // The date sits in the header, so a collapsed card still says which day it is.
    const dateLabel = date ? formatCalendarDate(date, 'EEE, MMM d, yyyy', '') : '';
    return (
        <DetailSection
            id={id}
            title="Scheduled"
            open={open}
            collapsible={collapsible}
            onToggle={onToggle}
            className={className}
            bodyClassName="space-y-1.5"
            aside={dateLabel ? <span className="text-[13px] font-semibold text-muted-foreground tabular-nums">{dateLabel}</span> : undefined}
            badges={timeRule && <RulePill badge={timeRule} tone="live" />}
        >
            <div className="text-[13px] font-bold text-foreground/90">
                Timings: <TimeRange start={start} end={end} />
            </div>
            <div className="text-[11px] font-mono font-bold text-muted-foreground">
                Breaks: <BreaksLine variant="ledger" paid={paidBreak} unpaid={unpaidBreak} windowStart={breakStart} windowEnd={breakEnd} />
            </div>
            <div className="text-[13px] font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                {/* Derived from the scheduled span, so this line can never mirror
                    the billable net in the Payroll section and hide a variance. */}
                <PayLine start={start} end={end} unpaidBreak={unpaidBreak} />
            </div>
        </DetailSection>
    );
};
