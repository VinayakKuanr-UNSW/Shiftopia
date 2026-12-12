import React, { forwardRef, useMemo } from 'react';
import { cn } from '@/modules/core/lib/utils';
import {
    getTimeRule,
    getLiveRuleBadges,
    getPayrollRuleBadges,
    isShiftAssigned,
    type ShiftDotInput,
    type ShiftRuleBadge,
} from '@/modules/rosters/domain/shift-ui';
import type { ShiftStateDisplay } from '@/modules/rosters/domain/shift-fsm';

interface ComplianceBadgesProps {
    /** Minimal schedule + attendance fields needed to derive both rules. */
    shift: ShiftDotInput;
    className?: string;
    /**
     * State descriptor for the leading "State" row. When provided, the card
     * shows a consistent State / Time Rules / Live Rules block. Omit to keep the
     * legacy two-row (Time / Live) layout.
     */
    state?: ShiftStateDisplay | null;
    /**
     * Whether the shift has an assigned worker. Unassigned shifts can never
     * accrue attendance, so the Live Rules row is suppressed entirely when this
     * is false. Defaults to deriving from the shift's assignment fields.
     */
    assigned?: boolean;
    /** Render the rows inside a quiet, tinted footer "band" (job-card style). */
    band?: boolean;
    /** For unassigned shifts: 'hide' drops the Live Rules row (default); 'na' keeps the row and shows "N/A". */
    liveRulesUnassigned?: 'hide' | 'na';
    /** When true, adds a "Payroll Rules" row showing the billable-window badges.
     *  Opt-in so planner/offer cards (where billable is always empty) stay clean. */
    showPayrollRules?: boolean;
}

/** A single labelled row — shared by State / Time / Live. */
const RuleRow: React.FC<{ label: string; children?: React.ReactNode }> = ({ label, children }) => {
    return (
        <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
            <span className="font-black text-muted-foreground/40 uppercase tracking-widest shrink-0">
                {label}
            </span>
            {children}
        </div>
    );
};

/** Render the arrival + departure halves of the Live Rules model side by side. */
const LiveBadges: React.FC<{ badges: { arrival: ShiftRuleBadge | null; departure: ShiftRuleBadge | null } }> = ({ badges }) => {
    const { arrival, departure } = badges;
    if (!arrival && !departure) return null;
    const textCls = 'font-black font-mono tracking-tight text-[11px] uppercase leading-none';
    return (
        <div className="flex items-center gap-1.5 justify-end flex-wrap">
            {arrival && <span className={textCls} style={{ color: arrival.color }}>{arrival.label}</span>}
            {arrival && departure && <span className="text-muted-foreground/30">·</span>}
            {departure && <span className={textCls} style={{ color: departure.color }}>{departure.label}</span>}
        </div>
    );
};

const ComplianceBadgesImpl: React.FC<ComplianceBadgesProps> = ({ shift, className, state, assigned, band, liveRulesUnassigned = 'hide', showPayrollRules }) => {
    const time = useMemo(() => getTimeRule(shift), [
        shift.start_at, shift.end_at, shift.start_time, shift.end_time, shift.shift_date,
    ]);
    const live = useMemo(() => getLiveRuleBadges(shift), [
        shift.start_at, shift.end_at, shift.start_time, shift.end_time, shift.shift_date,
        shift.actual_start, shift.actual_end, shift.attendance_status,
        shift.adjusted_start, shift.adjusted_end,
    ]);
    const payroll = useMemo(
        () => (showPayrollRules ? getPayrollRuleBadges(shift) : { arrival: null, departure: null }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [showPayrollRules, shift.start_at, shift.end_at, shift.start_time, shift.end_time,
         shift.shift_date, shift.adjusted_start, shift.adjusted_end, shift.actual_start, shift.actual_end],
    );
    const showPayroll = showPayrollRules && !!(payroll.arrival || payroll.departure);

    const isDraft = shift.lifecycle_status === 'Draft';

    // Unassigned shifts have no attendance → no Live Rules row at all. The
    // explicit prop wins; otherwise defer to the shared domain helper so this
    // component and the badge derivations can't drift apart on what "assigned"
    // means. (The derivations now return empty for unassigned shifts too, so
    // this is belt-and-braces for callers that pass `assigned` explicitly.)
    const isAssigned = assigned !== undefined ? assigned : isShiftAssigned(shift);

    const showLive = isDraft || (isAssigned && !!(live.arrival || live.departure));

    // Band mode is a self-contained tinted footer block. It renders the
    // State / Time Rules / Live Rules rows as a quiet job-card style band.
    if (band) {
        // Unassigned shifts: 'hide' omits the Live Rules row entirely, 'na'
        // keeps the row but shows a muted "N/A" with no status dot.
        const showLiveBand = isDraft || (isAssigned ? !!(live.arrival || live.departure) : liveRulesUnassigned === 'na');
        if (!state && !time && !showLiveBand) return null;

        const labelCls = 'text-[11px] font-bold uppercase tracking-widest text-slate-400 dark:text-slate-500 shrink-0';
        const valueBandCls = 'text-[11px] font-semibold text-right truncate min-w-0';

        return (
            <div className={cn('mt-3 rounded-xl border-t border-slate-200/70 dark:border-white/10 bg-slate-50/80 dark:bg-white/[0.04] px-3 py-2 space-y-1', className)}>
                {state && (
                    <div className="flex justify-between items-center gap-2">
                        <span className={labelCls}>State</span>
                        <span className={valueBandCls} style={{ color: state.color }}>
                            {state.id} · {state.label}
                        </span>
                    </div>
                )}
                <div className="flex justify-between items-center gap-2">
                    <span className={labelCls}>Time Rules</span>
                    <span className={valueBandCls}>
                        {time && (
                            <span className="inline-flex items-center gap-1.5 justify-end">
                                <span className="inline-block h-1.5 w-1.5 rounded-full shrink-0" style={{ background: time.color }} />
                                <span style={{ color: time.color }}>{time.label}</span>
                            </span>
                        )}
                    </span>
                </div>
                {showLiveBand && (
                    <div className="flex justify-between items-center gap-2">
                        <span className={labelCls}>Live Rules</span>
                        <span className={valueBandCls}>
                            {isDraft ? (
                                <span className="text-slate-400 dark:text-slate-500 font-semibold text-[11px] uppercase">N/A</span>
                            ) : isAssigned ? (
                                <span className="inline-flex items-center gap-1.5 justify-end">
                                    {live.arrival && (
                                        <span className="inline-block h-1.5 w-1.5 rounded-full shrink-0" style={{ background: live.arrival.color }} />
                                    )}
                                    {live.arrival && (
                                        <span style={{ color: live.arrival.color }}>{live.arrival.label}</span>
                                    )}
                                    {live.arrival && live.departure && <span className="text-muted-foreground/30">·</span>}
                                    {live.departure && (
                                        <span style={{ color: live.departure.color }}>{live.departure.label}</span>
                                    )}
                                </span>
                            ) : (
                                <span className="text-slate-400 dark:text-slate-500 font-semibold text-[11px] uppercase">N/A</span>
                            )}
                        </span>
                    </div>
                )}
                {showPayroll && (
                    <div className="flex justify-between items-center gap-2">
                        <span className={labelCls}>Payroll Rules</span>
                        <span className={valueBandCls}>
                            <span className="inline-flex items-center gap-1.5 justify-end">
                                {payroll.arrival && (
                                    <span className="inline-block h-1.5 w-1.5 rounded-full shrink-0" style={{ background: payroll.arrival.color }} />
                                )}
                                {payroll.arrival && (
                                    <span style={{ color: payroll.arrival.color }}>{payroll.arrival.label}</span>
                                )}
                                {payroll.arrival && payroll.departure && <span className="text-muted-foreground/30">·</span>}
                                {payroll.departure && (
                                    <span style={{ color: payroll.departure.color }}>{payroll.departure.label}</span>
                                )}
                            </span>
                        </span>
                    </div>
                )}
            </div>
        );
    }

    if (!state && !time && !showLive) return null;

    const valueCls = 'font-black font-mono tracking-tight text-[11px] uppercase text-right leading-none truncate min-w-0';

    return (
        <div className={cn('flex flex-col gap-1.5 w-full', className)}>
            {state && (
                <RuleRow label="State">
                    <span className={valueCls} style={{ color: state.color }}>
                        {state.id} · {state.label}
                    </span>
                </RuleRow>
            )}
            <RuleRow label="Time Rules">
                {time && <span className={valueCls} style={{ color: time.color }}>{time.label}</span>}
            </RuleRow>
            {showLive && (
                <RuleRow label="Live Rules">
                    {isDraft ? (
                        <span className={cn("font-semibold uppercase text-slate-400 dark:text-slate-500", "text-[11px]")}>
                            N/A
                        </span>
                    ) : (
                        <LiveBadges badges={live} />
                    )}
                </RuleRow>
            )}
            {showPayroll && (
                <RuleRow label="Payroll Rules">
                    <LiveBadges badges={payroll} />
                </RuleRow>
            )}
        </div>
    );
};

/** A shift's Time / Live / Payroll rule rows (formerly `ShiftRuleHeader`). */
export const ComplianceBadges = React.memo(ComplianceBadgesImpl);

const RULE_PILL_BASE = 'text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border';

interface RulePillProps extends React.HTMLAttributes<HTMLSpanElement> {
    badge: { label: string; color: string };
    /** `live`: the timecard's Scheduled / Actual headers. `payroll`: the Payroll header, fainter. */
    tone: 'live' | 'payroll';
    /** A payroll pill with a reason behind it: help cursor and a shadow. */
    explained?: boolean;
}

/**
 * One rule badge as a coloured pill, tinted with the badge's own colour.
 * Forwards its ref and props so a tooltip trigger can wrap it.
 */
export const RulePill = forwardRef<HTMLSpanElement, RulePillProps>(
    ({ badge, tone, explained = false, className, style, ...rest }, ref) => {
        const isLive = tone === 'live';
        const extra = isLive ? ' shadow-sm' : explained ? ' cursor-help shadow-sm' : '';
        const [fill, edge] = isLive ? ['25', '50'] : ['15', '30'];
        return (
            <span
                ref={ref}
                {...rest}
                className={[`${RULE_PILL_BASE}${extra}`, className].filter(Boolean).join(' ')}
                style={{ backgroundColor: `${badge.color}${fill}`, color: badge.color, borderColor: `${badge.color}${edge}`, ...style }}
            >
                {badge.label}
            </span>
        );
    },
);
RulePill.displayName = 'RulePill';

