import React, { forwardRef } from 'react';
import { Clock } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { cardTokens } from '@/modules/core/ui/primitives/card';
import { getLiveRuleBadges, getPayrollRuleBadges, getTimeRule } from '@/modules/rosters/domain/shift-ui';
import { groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { useShiftGroupOf } from '@/modules/shift-groups/state/shiftGroupStore';
import { IdentityGrid, type IdentityCell, type ShiftIdentityField } from '@/modules/core/ui/shift-card/parts';
import { ALL_DETAIL_SECTIONS, type DetailSectionId } from './detail/DetailSection';
import { ScheduledSection } from './detail/ScheduledSection';
import { ActualSection } from './detail/ActualSection';
import { PayrollSection } from './detail/PayrollSection';
import { VarianceSection } from './detail/VarianceSection';

export type { DetailSectionId, ShiftIdentityField };

type BillableSource = 'manual' | 'snapped' | 'auto' | null;

/** A shift row as the detail reads it. Every field is optional: callers pass what they selected. */
type ShiftRowData = Record<string, any>;

/** The shift's facts: what `toShiftDetailProps(model)` supplies. */
export interface ShiftDetailData {
    organization: string;
    department: string;
    subDepartment?: string;
    /** Roster group (e.g. "Harbour Terrace"). Derived from the live shift group when omitted. */
    group?: string;
    subGroup?: string;
    role: string;
    employeeName?: string;
    /** Calendar date, yyyy-MM-dd. */
    shiftDate: string;
    startTime: string;
    endTime: string;
    paidBreak: number;
    unpaidBreak: number;
    rosteredBreakStart?: string | null;
    rosteredBreakEnd?: string | null;
    actualBreakStart?: string | null;
    actualBreakEnd?: string | null;
    clockIn?: string | null;
    clockOut?: string | null;
    adjustedStart?: string | null;
    adjustedEnd?: string | null;
    /** Billable-time provenance (F16): drives the icons on the billable row. */
    adjustedStartSource?: BillableSource;
    adjustedEndSource?: BillableSource;
    arrivalVarianceReason?: string | null;
    departureVarianceReason?: string | null;
    /** EBA minimum-engagement floor: the billable net was raised to the minimum. */
    wasToppedUpToMinEngagement?: boolean;
    /** The EBA minimum (minutes) that applied when topped up. */
    requiredEngagementMinutes?: number | null;
    /** Time in lieu the approved day earned (salaried contracts only), in minutes. */
    toilMinutes?: number;
    lifecycleStatus?: string;
    /** The shift's group: its id, name or legacy key, or a shift-shaped row. Defaults to shiftData. */
    groupRef?: unknown;
    /** The shift row itself, for the rule badges and facts not spelled out above. */
    shiftData?: ShiftRowData;
}

export interface ShiftDetailProps extends ShiftDetailData {
    /** Which panes to show, in this order. All four by default. */
    sections?: readonly DetailSectionId[];
    /** Which panes start open. None by default; ignored by `columns`, where all are open. */
    openSections?: readonly DetailSectionId[];
    /**
     * `stack` (the default) is one pane under another, for a card in a list or
     * grid cell. `columns` gives the card the whole width, as in the Office
     * expand dialog: Scheduled · Actual · Payroll as three equal panes, Variance
     * full width beneath them, every pane open and none collapsible.
     */
    sectionLayout?: 'stack' | 'columns';
    /**
     * Which identity cells lead the card, in order. All seven by default. A
     * surface that has already stated some of these facts names a subset: the
     * roster drill-down is scoped to one group, sub-group and date, so it shows
     * just `['role', 'employee']`. There are no pay cells: pay is shown in Gross
     * Pay alone (decision 2026-10-09).
     */
    identityFields?: ShiftIdentityField[];
    timerText?: string | null;
    isExpired?: boolean;
    isPast?: boolean;
    /** Removes the border, shadow and padding, for a card embedded in a dialog or list. */
    isFlat?: boolean;
    topContent?: React.ReactNode;
    footerActions?: React.ReactNode;
    /** Puts topContent in the bottom row beside footerActions. */
    moveTopContentToBottom?: boolean;
    className?: string;
    /** Clicking the card. Clicks on its own controls (section toggles, slot buttons, inputs) do not count. */
    onClick?: () => void;
}

const DEFAULT_IDENTITY: ShiftIdentityField[] = ['org', 'dept', 'subDept', 'group', 'subGroup', 'role', 'employee'];

/** A control inside the card: a click on one is that control's, not the card's. */
const CONTROL = 'button, a, input, select, textarea, label, [role="button"], [role="checkbox"]';

const str = (v?: string | null) => (v?.trim() ? v : null);
const first = (v: unknown) => (Array.isArray(v) ? v[0] : v) as ShiftRowData | undefined;

/**
 * The identity cells. Derived here rather than at each call site so every
 * surface shows the same facts under the same labels, in the same order; a
 * fact the caller did not spell out comes off `shiftData`.
 */
function identityCells(p: ShiftDetailProps, groupName: string | undefined): IdentityCell[] {
    const row = p.shiftData;
    const sub = first(row?.shift_subgroup);
    const sg = first(sub?.shift_groups);
    // An unfilled shift is a real state, so it reads "Unassigned", but only on
    // positive evidence: the row carries an empty `assigned_employee_id`. A
    // caller that never selected an assignee has told us nothing.
    const unassigned = !!row && 'assigned_employee_id' in row && !row.assigned_employee_id;
    const byField: Record<ShiftIdentityField, IdentityCell> = {
        org: { label: 'Org', value: str(p.organization) ?? str(row?.organizations?.name) },
        dept: { label: 'Dept', value: str(p.department) ?? str(row?.departments?.name) },
        subDept: { label: 'Sub-Dept', value: str(p.subDepartment) ?? str(row?.sub_departments?.name) },
        group: {
            label: 'Group',
            value: str(p.group) ?? str(groupName) ?? str(row?.group) ?? str(row?.group_name) ?? str(sg?.name),
        },
        subGroup: {
            label: 'Sub-Group',
            value: str(p.subGroup) ?? str(row?.sub_group_name) ?? str(row?.subGroupName) ?? str(row?.subGroup) ?? str(sub?.name),
        },
        role: { label: 'Role', value: str(p.role) ?? str(row?.roles?.name) },
        employee: { label: 'Employee', value: str(p.employeeName) ?? (unassigned ? 'Unassigned' : null) },
    };
    return (p.identityFields ?? DEFAULT_IDENTITY).map((field) => byField[field]);
}

/** The shift is over: billable and variance have something to say. */
function isFinished(lifecycleStatus: string | undefined, row: ShiftRowData | undefined, timeRuleLabel?: string): boolean {
    if (lifecycleStatus === 'Completed' || row?.lifecycle_status === 'Completed') return true;
    // A REAL clock-out only: the `clockOut` prop is a display string ('—' when
    // empty), so an unclocked shift would look finished and unlock billable.
    if (row?.actual_end) return true;
    if ((row?.attendance_status || '').toLowerCase() === 'no_show') return true;
    if (['approved', 'verified', 'submitted'].includes((row?.timesheet_status || '').toLowerCase())) return true;
    return timeRuleLabel === 'Closed';
}

/** The section open state: the caller's opening set, then the person's toggles. */
function useOpenSections(initial: readonly DetailSectionId[] | undefined) {
    const [open, setOpen] = React.useState<ReadonlySet<DetailSectionId>>(() => new Set(initial ?? []));
    const toggle = React.useCallback((id: DetailSectionId) => setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    }), []);
    return [open, toggle] as const;
}

/**
 * The full shift: identity, then Scheduled · Actual · Payroll · Variance.
 * Layout only: every fact is a part from `parts/`, every pane a file in `detail/`.
 */
export const ShiftDetail = forwardRef<HTMLDivElement, ShiftDetailProps>((props, ref) => {
    const {
        shiftDate, startTime, endTime, paidBreak, unpaidBreak,
        rosteredBreakStart, rosteredBreakEnd, actualBreakStart, actualBreakEnd,
        clockIn, clockOut, adjustedStart, adjustedEnd, lifecycleStatus, groupRef, shiftData,
        sections = ALL_DETAIL_SECTIONS, openSections, sectionLayout = 'stack',
        timerText, isExpired, isPast = false, isFlat = false,
        topContent, footerActions, moveTopContentToBottom = false, className, onClick,
    } = props;

    const shiftGroup = useShiftGroupOf(groupRef ?? shiftData);
    const toneStyle = groupToneStyle(shiftGroup?.color);
    const cells = identityCells(props, shiftGroup?.name);
    const sectionIdBase = React.useId();
    const [openSet, toggle] = useOpenSections(openSections);
    const isColumns = sectionLayout === 'columns';

    const ruleRow = React.useMemo(() => shiftData ?? {
        lifecycle_status: lifecycleStatus || 'Published',
        start_time: startTime,
        end_time: endTime,
        shift_date: shiftDate,
        actual_start: clockIn,
        actual_end: clockOut,
        adjusted_start: adjustedStart,
        adjusted_end: adjustedEnd,
        adjusted_start_source: props.adjustedStartSource,
        adjusted_end_source: props.adjustedEndSource,
    }, [shiftData, lifecycleStatus, startTime, endTime, shiftDate, clockIn, clockOut, adjustedStart, adjustedEnd, props.adjustedStartSource, props.adjustedEndSource]);
    const timeRule = React.useMemo(() => getTimeRule(ruleRow), [ruleRow]);
    const live = React.useMemo(() => getLiveRuleBadges(ruleRow), [ruleRow]);
    const payroll = React.useMemo(() => getPayrollRuleBadges(ruleRow), [ruleRow]);
    const finished = isFinished(lifecycleStatus, shiftData, timeRule?.label);

    const isCardPast = isPast || isExpired;
    const billableStart = adjustedStart || clockIn || startTime;
    const billableEnd = adjustedEnd || clockOut || endTime;
    const arrivalReason = props.arrivalVarianceReason || shiftData?.arrival_variance_reason;
    const departureReason = props.departureVarianceReason || shiftData?.departure_variance_reason;
    // The billable breaks follow the clocked window when both ends were clocked.
    const clockedBreak = !!(actualBreakStart && actualBreakEnd);

    const pane = (id: DetailSectionId) => ({
        id: `${sectionIdBase}-${id}`,
        open: isColumns || openSet.has(id),
        collapsible: !isColumns,
        onToggle: () => toggle(id),
    });
    const column = isColumns ? 'flex h-full flex-col' : undefined;

    const renderSection = (id: DetailSectionId) => {
        switch (id) {
            case 'scheduled':
                return (
                    <ScheduledSection key={id} {...pane(id)} className={column} date={shiftDate} timeRule={timeRule}
                        start={startTime} end={endTime} paidBreak={paidBreak} unpaidBreak={unpaidBreak}
                        breakStart={rosteredBreakStart} breakEnd={rosteredBreakEnd} />
                );
            case 'actual':
                return (
                    <ActualSection key={id} {...pane(id)} className={column} arrival={live.arrival} departure={live.departure}
                        clockIn={clockIn} clockOut={clockOut} paidBreak={paidBreak} unpaidBreak={unpaidBreak}
                        breakStart={actualBreakStart} breakEnd={actualBreakEnd} />
                );
            case 'payroll':
                return (
                    <PayrollSection key={id} {...pane(id)} className={column} arrival={payroll.arrival} departure={payroll.departure}
                        finished={finished} billableStart={billableStart} billableEnd={billableEnd}
                        hasAdjustedStart={!!adjustedStart} hasAdjustedEnd={!!adjustedEnd}
                        adjustedStartSource={props.adjustedStartSource} adjustedEndSource={props.adjustedEndSource}
                        arrivalReason={arrivalReason} departureReason={departureReason} notes={shiftData?.notes}
                        paidBreak={paidBreak} unpaidBreak={unpaidBreak}
                        breakStart={clockedBreak ? actualBreakStart : rosteredBreakStart}
                        breakEnd={clockedBreak ? actualBreakEnd : rosteredBreakEnd}
                        wasToppedUp={props.wasToppedUpToMinEngagement} requiredMinutes={props.requiredEngagementMinutes}
                        toilMinutes={props.toilMinutes} />
                );
            case 'variance':
                return (
                    <VarianceSection key={id} {...pane(id)} className={isColumns ? 'sm:col-span-3' : undefined}
                        finished={finished} scheduledStart={startTime} scheduledEnd={endTime}
                        billableStart={billableStart} billableEnd={billableEnd} unpaidBreak={unpaidBreak} />
                );
        }
    };

    const handleClick = onClick
        ? (e: React.MouseEvent<HTMLDivElement>) => {
            const control = (e.target as Element).closest(CONTROL);
            if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return;
            onClick();
        }
        : undefined;
    const handleKeyDown = onClick
        ? (e: React.KeyboardEvent<HTMLDivElement>) => {
            if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
            e.preventDefault();
            onClick();
        }
        : undefined;

    return (
        <div
            ref={ref}
            role={onClick ? 'button' : undefined}
            tabIndex={onClick ? 0 : undefined}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
            className={cn(
                'relative overflow-hidden transition-all duration-300',
                isCardPast ? 'bg-muted/40 border-border/60 grayscale-[0.85] opacity-60 saturate-50' : 'dept-card-glass-base group-card-glass',
                !isFlat && cn(cardTokens.shell, cardTokens.pad, 'border'),
                // No border: the group glass rules set `border-<colour>` with
                // `!important`, so any width at all drew a coloured hairline.
                isFlat && 'rounded-xl p-4 border-0 dept-card-glass-flat',
                onClick && !isCardPast && cardTokens.interactive,
                className,
            )}
            style={{
                ...toneStyle,
                ...(!isFlat && { borderColor: isCardPast ? 'rgba(100, 116, 139, 0.25)' : 'rgb(var(--gc) / 0.25)' }),
            }}
        >
            {!moveTopContentToBottom && topContent && (
                <div className="flex justify-end mb-3">{topContent}</div>
            )}

            {timerText && (
                <div className={cn(
                    'mb-4 px-3 py-2 rounded-xl text-[11px] font-semibold font-mono flex items-center justify-center gap-2 tracking-widest transition-colors border',
                    isExpired
                        ? 'bg-rose-500/10 text-rose-500 border-rose-500/20'
                        : 'bg-amber-500/10 text-amber-500 border-amber-500/20',
                )}>
                    <Clock className="w-3.5 h-3.5" />
                    <span className="uppercase">{isExpired ? 'CLOSED' : timerText}</span>
                </div>
            )}

            <IdentityGrid cells={cells} />

            <div className={isColumns ? 'mb-6 grid gap-4 sm:grid-cols-3' : 'space-y-4 mb-6'}>
                {sections.map(renderSection)}
            </div>

            {(footerActions || (moveTopContentToBottom && topContent)) && (
                <div className="pt-3 border-t border-border/40 flex items-center justify-center gap-3 w-full">
                    {moveTopContentToBottom && topContent && (
                        <div className="flex items-center gap-2 shrink-0">{topContent}</div>
                    )}
                    {footerActions && (
                        <div className="flex-1 w-full min-w-0 flex items-center justify-center">{footerActions}</div>
                    )}
                </div>
            )}
        </div>
    );
});
ShiftDetail.displayName = 'ShiftDetail';
