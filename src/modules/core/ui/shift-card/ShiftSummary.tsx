import React, { forwardRef } from 'react';
import { Briefcase, CalendarDays, Clock, Coffee, User } from 'lucide-react';
import { cardTokens } from '@/modules/core/ui/primitives/card';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { cn } from '@/modules/core/lib/utils';
import { formatCalendarDate } from '@/modules/core/lib/date.utils';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import {
    BreaksLine,
    EmploymentBadge,
    NetHours,
    RoleHeading,
    TimeRange,
    TradeLabel,
} from '@/modules/core/ui/shift-card/parts';
import type { ShiftSummaryFacts } from './summary';

export interface ShiftSummaryProps {
    facts: ShiftSummaryFacts;
    /** The shift's Settings group colour, resolved by the caller; neutral when null. */
    groupColor?: string | null;
    /** Show the shift's date (a list that mixes days). */
    showDate?: boolean;
    /** Controls at the end of the role line (the template editor's overflow menu). Clicks stay inside. */
    actions?: React.ReactNode;
    /** Makes the card a button. */
    onClick?: () => void;
    /** Merged onto the root: drag state, spacing. */
    className?: string;
}

/** The card's accents, in the shift's group colour (variables set on the card root). */
const TONE = {
    bg: 'bg-[rgb(var(--gc)/0.05)] dark:bg-[rgb(var(--gc)/0.10)]',
    bgHover: 'hover:bg-[rgb(var(--gc)/0.10)] dark:hover:bg-[rgb(var(--gc)/0.20)]',
    border: 'border-[rgb(var(--gc)/0.2)] dark:border-[rgb(var(--gc)/0.3)]',
    text: GROUP_TONE.text,
} as const;

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * THE summary card: one shift in a list (My Roster's agenda and drawers, the
 * template editor, the unfilled panel). Role and level, times and net, breaks,
 * employment type. The ref reaches the root, so a list can make it a drag source.
 */
export const ShiftSummary = forwardRef<HTMLDivElement, ShiftSummaryProps>(
    ({ facts, groupColor, showDate = false, actions, onClick, className }, ref) => {
        const totalBreak = facts.paidBreakMinutes + facts.unpaidBreakMinutes;
        const interactive = Boolean(onClick);

        return (
            <div
                ref={ref}
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : undefined}
                onClick={onClick}
                onKeyDown={interactive ? (e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onClick?.();
                    }
                } : undefined}
                style={groupToneStyle(groupColor)}
                className={cn(
                    cardTokens.shell,
                    interactive && cardTokens.interactive,
                    cardTokens.pad,
                    'group relative',
                    TONE.bg,
                    interactive && TONE.bgHover,
                    TONE.border,
                    className,
                )}
            >
                {/* Row 1: <Role> <Remuneration Level> */}
                <div className={cn('flex items-start gap-2 mb-2', actions && 'pr-7')}>
                    <div className={cn('w-6 h-6 rounded flex items-center justify-center shrink-0 mt-0.5', TONE.bg)}>
                        <User className={cn('h-3.5 w-3.5', TONE.text)} />
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-1.5 flex-wrap">
                            <RoleHeading
                                as="h4"
                                role={facts.role}
                                fallback="Unnamed Shift"
                                className={cn(cardTokens.title, 'truncate')}
                            />
                            {facts.remunerationLabel && (
                                <span className={cn(cardTokens.meta, 'shrink-0')}>{facts.remunerationLabel}</span>
                            )}
                            <TradeLabel tradingStatus={facts.tradingStatus} variant="badge" />
                        </div>
                        {facts.subtitle && facts.subtitle !== facts.role && (
                            <p className={cn(cardTokens.meta, 'truncate')}>{facts.subtitle}</p>
                        )}
                    </div>
                </div>
                {/* Pinned to the corner so the role line keeps every card's height. */}
                {actions && (
                    <div className="absolute top-3 right-3" onClick={stop} onKeyDown={stop}>
                        {actions}
                    </div>
                )}

                {/* Row 2: <Date> */}
                {showDate && facts.date && (
                    <div className="flex items-center gap-2 mb-2">
                        <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                        <span className={cardTokens.meta}>{formatCalendarDate(facts.date, 'EEE, MMM d', '')}</span>
                    </div>
                )}

                {/* Row 3: Timings Net */}
                <div className="flex items-center gap-2 mb-2">
                    <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <span className="text-[13px] tabular-nums text-foreground/80">
                        <TimeRange start={facts.start} end={facts.end} separator=" - " />
                    </span>
                    <Badge variant="outline" className="text-[11px] px-1.5 py-0 text-muted-foreground border-border">
                        <NetHours minutes={facts.netMinutes} /> net
                    </Badge>
                </div>

                {/* Row 4: Breaks */}
                {totalBreak > 0 && (
                    <div className="flex items-center gap-2 mb-2">
                        <Coffee className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                        <span className={cardTokens.meta}>
                            <BreaksLine variant="split" paid={facts.paidBreakMinutes} unpaid={facts.unpaidBreakMinutes} />
                        </span>
                    </div>
                )}

                {/* Row 5: <target employment type> */}
                <div className="flex items-center gap-2">
                    <Briefcase className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <EmploymentBadge
                        type={facts.employmentType}
                        requiresFlexible={facts.requiresFlexible}
                        className={cardTokens.meta}
                        missing={<span className="text-[13px] text-amber-600 dark:text-amber-400">Employment type not set</span>}
                    />
                </div>
            </div>
        );
    },
);
ShiftSummary.displayName = 'ShiftSummary';
