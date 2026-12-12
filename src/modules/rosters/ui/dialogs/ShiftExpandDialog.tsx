/**
 * A full-time shift, expanded: Scheduled · Actual · Payroll as three equal
 * panes and Variance full width beneath. Every section open; none collapses.
 * No pay: a shift's pay is shown in Gross Pay alone (decision 2026-10-09).
 *
 * Moved from the Office page's card (handover 2026-10-04, Phase 3) so the
 * Rosters page offers the same view from a shift's ⋯ menu. The roster keeps its
 * own card face — it names the employee, which the Office card could omit
 * because every Office row WAS one employee.
 *
 * IT IS HANDED THE RAW SHIFT ROW, NOT A VIEW MODEL. `shiftData` drives the
 * card's status dot, its Live Rules badges and its payroll rows, which a
 * hand-built camelCase object would silently lose.
 *
 * ITS DATA COMES FROM THE SHARED CARD MODEL (`fromShift`), as on every surface.
 */
import React from 'react';
import { format, parseISO } from 'date-fns';
import { AlertTriangle, Layers, X } from 'lucide-react';

import { useShiftCardModel } from '@/modules/core/ui/shift-card/useShiftCardModel';
import { shiftTimes, toSharedShiftCardProps } from '@/modules/core/ui/shift-card/model';
import { SharedShiftCard } from '@/modules/planning/ui/components/SharedShiftCard';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/modules/core/ui/primitives/tooltip';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/modules/core/ui/primitives/dialog';

interface ShiftExpandDialogProps {
    /** The raw shift row. Null keeps the dialog closed. */
    shift: Shift | null;
    /** Further shifts the same person holds that day — a cl 39.1 breach, said out loud. */
    alsoOnThisDay?: readonly Shift[];
    onOpenChange: (open: boolean) => void;
}

/** "7h 36m". */
function formatDuration(mins: number): string {
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    return m === 0 ? `${h}h` : h === 0 ? `${m}m` : `${h}h ${m}m`;
}

/** A second shift on the same day. Shown, never hidden. */
const SplitShiftBadge: React.FC<{ alsoOnThisDay: readonly Shift[] }> = ({ alsoOnThisDay }) => (
    <div className="flex items-center gap-1.5">
        <Tooltip>
            <TooltipTrigger asChild>
                <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-red-400 bg-red-500/10 border border-red-500/30">
                    <AlertTriangle className="h-2.5 w-2.5" />
                    Split shift
                </span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs">
                <p>
                    This employee holds {alsoOnThisDay.length + 1} shifts on this day.
                    A full-time split shift is not permitted.
                </p>
                <ul className="mt-1.5 space-y-0.5">
                    {alsoOnThisDay.map(s => (
                        <li key={s.id} className="tabular-nums">
                            {shiftTimes(s).start}
                            {' – '}
                            {shiftTimes(s).endLabel}
                        </li>
                    ))}
                </ul>
            </TooltipContent>
        </Tooltip>
        <Layers className="h-2.5 w-2.5 text-red-400/70" aria-hidden="true" />
    </div>
);

export const ShiftExpandDialog: React.FC<ShiftExpandDialogProps> = ({ shift, alsoOnThisDay = [], onOpenChange }) => {
    const row = (shift ?? {}) as unknown as Record<string, any>;
    const model = useShiftCardModel(shift ? row : null, {
        group: row.group_name ?? row.shift_subgroup?.shift_groups?.name,
    });

    if (!shift || !model) return null;

    const start = model.start ?? '--:--';
    const end = model.endLabel ?? '--:--';
    const unpaid = model.unpaidBreakMinutes;
    // The header states the roster: the SCHEDULED net. Payroll below gets the billable one.
    const net = model.scheduledNetMinutes;
    const dateLabel = row.shift_date ? format(parseISO(row.shift_date), 'EEE d MMM') : '';
    const who = model.employeeName ?? '';

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent
                hideClose
                className="max-h-[92dvh] w-[calc(100%-2rem)] overflow-y-auto border-0 p-0"
                size="2xl"
            >
                <SharedShiftCard
                    variant="timecard"
                    isFlat
                    identityGrid
                    // The header states who and when; the panes carry what differs.
                    identityFields={[]}
                    {...toSharedShiftCardProps(model)}
                    sectionLayout="columns"
                    hideBreadcrumbs
                    hideSegmentedBox
                    className="w-full rounded-3xl text-left"
                    topContent={<>
                        <div className="mb-3 flex items-start justify-between gap-2">
                            {/* Radix requires the dialog be titled and described. */}
                            <div className="min-w-0">
                                <DialogTitle className="tabular-nums">
                                    {dateLabel} · {start} – {end}
                                </DialogTitle>
                                <DialogDescription className="mt-0.5 opacity-80 tabular-nums">
                                    {[who, row.roles?.name ?? 'Shift', `Net ${formatDuration(net)}`, `Unpaid break ${unpaid}m`]
                                        .filter(Boolean).join(' · ')}
                                </DialogDescription>
                            </div>
                            <DialogClose className="-mr-2 -mt-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full opacity-70 hover:bg-white/30 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-white/10">
                                <X className="h-[18px] w-[18px]" aria-hidden="true" />
                                <span className="sr-only">Close</span>
                            </DialogClose>
                        </div>
                        {alsoOnThisDay.length > 0 && <SplitShiftBadge alsoOnThisDay={alsoOnThisDay} />}
                    </>}
                />
            </DialogContent>
        </Dialog>
    );
};

