/**
 * SmartShiftCard - Phase 2 Enterprise Component
 *
 * A "Smart Card" with two rendering modes:
 * - Compact: Minimal footprint for grid views (replaces ShiftCardCompact in dense layouts)
 * - Comfortable: the drill-down list card, rendered through SharedShiftCard
 */

import { formatWindowEnd } from '@/modules/core/lib/time-window';
import React, { useMemo, useCallback } from 'react';
import { MoreVertical } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import type { Shift } from '../../domain/shift.entity';
import { 
    getShiftUIContext, 
    getLockState, 
} from '../../domain/shift-ui';
import { EditingPresenceBadge } from './EditingPresenceBadge';
import { useShiftPresence } from '../presence/ShiftEditingPresenceProvider';
import type { ShiftEditor } from '../hooks/useShiftEditingPresence';
import { describeKickoffCancel } from '../../domain/shift-fsm';
import { ShiftStateCircleBadge } from './ShiftStateCircleBadge';
import { SharedShiftCard, type ShiftIdentityField } from '@/modules/planning/ui/components/SharedShiftCard';
import {
    resolveBillableSide,
    isShiftFinished as isShiftFinishedForBillable,
    calculateNetMinutes,
    applyMinEngagementFloor,
} from '@/modules/timesheets/domain/billable-time';
import { getShiftDayType } from '@/modules/core/lib/holidays';
import { useJurisdiction } from '@/modules/core/hooks/useJurisdiction';
import { formatClockTime } from '@/modules/core/lib/date.utils';
import { isSecurityRoleName } from '@/modules/compliance';
import { groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';

// ============================================================================
// TYPES & HELPERS
// ============================================================================

type ShiftCardVariant = 'compact' | 'comfortable';
export interface ComplianceInfo {
    status: 'compliant' | 'warning' | 'violation';
    violations: string[];
    warnings: string[];
    weeklyHours?: number;
    maxWeeklyHours?: number;
}

interface SmartShiftCardProps {
    shift: Shift;
    variant?: ShiftCardVariant;
    compliance?: ComplianceInfo;
    onClick?: (e: React.MouseEvent) => void;
    isSelected?: boolean;
    onSelect?: (shiftId: string) => void;
    isDragging?: boolean;
    isDragOver?: boolean;
    headerAction?: React.ReactNode;
    /** A palette colour, or the shift's group (id, name or legacy key). Defaults to the shift's own group. */
    groupColor?: string;
    /** Human-readable group name for the breadcrumb (e.g. "Convention Centre"). */
    groupName?: string;
    /**
     * Which identity cells the card shows. Defaults to all nine.
     *
     * The roster drill-down states its org → sub-group scope once in the panel
     * header, so its cards carry only what actually varies between them.
     */
    identityFields?: ShiftIdentityField[];
    /** Selection control (e.g. a checkbox) rendered at the card's top-left for consistent in-card selection. */
    selectionSlot?: React.ReactNode;
    isLocked?: boolean;
    isPast?: boolean;
    isDnDActive?: boolean;
    className?: string;
    compliancePending?: boolean;
    showStatusIcons?: boolean;
    /**
     * OTHER managers currently editing this shift (advisory presence). Rendered as
     * an amber overlay pill. Never gates interaction — the server version CAS is
     * the real concurrency guard. Injected by SmartShiftCard via useShiftPresence.
     */
    editors?: ShiftEditor[];
    isPeopleMode?: boolean;
}



/**
 * Bucket-row tones. Each row takes its group's hue so a column reads as one
 * venue at a glance; past rows drop the hue for a solid neutral that still
 * clears 4.5:1 contrast (an opacity fade made them unreadable in light mode).
 */
type RowTone = { row: string; primary: string; secondary: string; divider: string };
const GROUP_ROW_TONE: RowTone = {
    row: 'bg-[rgb(var(--gc)/0.08)] hover:bg-[rgb(var(--gc)/0.15)] border-[rgb(var(--gc)/0.25)] dark:bg-[rgb(var(--gc)/0.15)] dark:hover:bg-[rgb(var(--gc)/0.25)] dark:border-[rgb(var(--gc)/0.2)]',
    primary: 'text-slate-900 dark:text-slate-50',
    secondary: 'text-slate-700 dark:text-slate-200',
    divider: 'bg-[rgb(var(--gc)/0.35)] dark:bg-white/10',
};
const PAST_ROW_TONE: RowTone = { row: 'bg-slate-100 border-slate-200 dark:bg-slate-800/70 dark:border-white/5', primary: 'text-slate-600 dark:text-slate-300', secondary: 'text-slate-500 dark:text-slate-400', divider: 'bg-slate-300 dark:bg-white/10' };


/**
 * Sydney-pinned, via the shared formatter.
 *
 * This used to slice the time straight out of the ISO string and never convert,
 * so a clock-in stored as `2026-08-20T00:25:05+00` rendered here as "00:25"
 * while My Attendance showed the same punch as 10:25 AM — the whole AEST
 * offset, shown to a manager as the time someone started work.
 */
function formatTime(time: string | null): string {
    return formatClockTime(time, 'HH:mm', '--:--') ?? '--:--';
}



/**
 * Normalizes shift lifecycle status for inconsistent API responses.
 */
function getNormalizedStatus(shift: any): string {
    return (shift.lifecycle_status || shift.lifecycleStatus || 'draft').toLowerCase();
}




/**
 * Simple card shell that replaces the previous 3D tilt version.
 * This ensures UI stability and prevents child components (like dropdowns)
 * from unmounting during hover state transitions.
 */
interface CardShellProps {
    className?: string;
    onClick?: (e: React.MouseEvent) => void;
    children: React.ReactNode;
    style?: React.CSSProperties;
}

const CardShell: React.FC<CardShellProps> = ({ className, onClick, children, style }) => {
    return (
        <div
            className={className}
            onClick={onClick}
            style={style}
        >
            {children}
        </div>
    );
};

// ============================================================================
// COMPACT VARIANT
// ============================================================================

const CompactCard: React.FC<SmartShiftCardProps> = ({
    shift,
    onClick,
    isSelected,
    isDragging,
    isDragOver,
    isLocked,
    isPast,
    isDnDActive,
    headerAction,
    groupColor,
    className,
    editors,
}) => {

    const employeeName = (shift as any).employeeName
        || (shift as any).employee_name
        || (shift.assigned_employee_id
            ? ((shift as any).assigned_profiles
                ? `${(shift as any).assigned_profiles.first_name} ${(shift as any).assigned_profiles.last_name}`.trim()
                : (shift as any).profiles
                    ? `${(shift as any).profiles.first_name} ${(shift as any).profiles.last_name}`.trim()
                    : 'Assigned')
            : null);

    const roleName = shift.roles?.name
        || (shift as any).role_name
        || (shift as any).roleName
        || (shift as any).role
        || 'No Role';

    const ctx = useMemo(() => getShiftUIContext({
        lifecycle_status:   shift.lifecycle_status  ?? 'Draft',
        assignment_status:  shift.assignment_status ?? 'unassigned',
        assignment_outcome: shift.assignment_outcome ?? null,
        trading_status:     shift.trading_status    ?? null,
        is_cancelled:       shift.is_cancelled      ?? false,
        start_at:           shift.start_at          ?? null,
        end_at:             shift.end_at            ?? null,
        actual_start:       shift.actual_start      ?? null,
    }), [shift.lifecycle_status, shift.is_cancelled, shift.assignment_status, shift.assignment_outcome, shift.trading_status, shift.start_at, shift.end_at, shift.actual_start]);

    const fsmLock = getLockState(ctx.state);
    const isFullyLocked = isLocked || fsmLock.fullyLocked || isPast;

    const statusStr = getNormalizedStatus(shift);
    const isPublished = statusStr === 'published';

    const groupIndex = useShiftGroupIndex();
    const toneStyle = useMemo(
        () => groupToneStyle(resolveGroupColor(groupColor, (shift as any).rawShift || shift, groupIndex)),
        [groupColor, shift, groupIndex],
    );


    const raw = (shift as any).rawShift || shift;
    const subDept = raw.sub_departments?.name || raw.sub_group_name || raw.subGroupName || raw.department_name;
    const roleDisplay = useMemo(() => {
        if (roleName.includes('·')) return roleName;
        if (roleName.startsWith('Event Setup ') && roleName.length > 'Event Setup '.length) {
            return `Event Setup · ${roleName.substring('Event Setup '.length)}`;
        }
        if (subDept && !roleName.toLowerCase().includes(subDept.toLowerCase())) {
            return `${subDept} · ${roleName}`;
        }
        return roleName;
    }, [roleName, subDept]);

    const tone = isPast ? PAST_ROW_TONE : GROUP_ROW_TONE;

    return (
        <CardShell
            style={toneStyle}
            className={cn(
                'relative group/card cursor-pointer w-full select-none transition-colors duration-150 border-b last:border-b-0',
                tone.row,
                onClick && (!isFullyLocked || isSelected) && 'cursor-pointer',
                isSelected && 'ring-2 ring-primary ring-offset-1 ring-offset-background bg-primary/20',
                isDragging && 'opacity-50 scale-95',
                isDragOver && 'ring-2 ring-blue-400 ring-offset-1 bg-blue-500/20',
                className
            )}
            onClick={isFullyLocked || isPast ? undefined : onClick}
        >
            {/* Advisory editing-presence overlay */}
            {editors && editors.length > 0 && (
                <div className="absolute top-1 right-1 z-30 pointer-events-none">
                    <EditingPresenceBadge editors={editors} />
                </div>
            )}

            {/* Shift Bucket Row: <Badge> <Role> | <Timings> | <Assignment> <Three dots> */}
            <div
                className="grid items-center gap-x-2 px-2.5 py-2 min-h-[36px] w-full text-[11px]"
                style={{
                    gridTemplateColumns: 'minmax(0, 1.25fr) 1px 96px 1px minmax(0, 1fr) 24px',
                }}
            >
                {/* 1. Badge + Role */}
                <div className="flex items-center gap-2 min-w-0">
                    <ShiftStateCircleBadge
                        stateId={ctx.state}
                        detail={ctx.state === 'S10' ? describeKickoffCancel(shift.kickoff_cancel_code, shift.last_modified_reason) : null}
                    />
                    <span
                        className={cn('font-medium truncate min-w-0 text-[11px] sm:text-[13px]', tone.primary)}
                        title={roleDisplay}
                    >
                        {roleDisplay}
                    </span>
                </div>

                {/* Divider */}
                <div className={cn('h-4 w-px select-none justify-self-center', tone.divider)} aria-hidden="true" />

                {/* 2. Timings */}
                <span
                    className={cn('font-medium text-[11px] sm:text-[13px] tabular-nums text-center truncate', tone.secondary)}
                    title={`${formatTime(shift.start_time)} – ${formatWindowEnd(formatTime(shift.end_time))}`}
                >
                    {formatTime(shift.start_time)} – {formatWindowEnd(formatTime(shift.end_time))}
                </span>

                {/* Divider */}
                <div className={cn('h-4 w-px select-none justify-self-center', tone.divider)} aria-hidden="true" />

                {/* 3. Assignment */}
                <div className="flex items-center min-w-0">
                    {employeeName ? (
                        <span className={cn('truncate font-normal text-[11px] sm:text-[13px]', tone.primary)} title={employeeName}>
                            {employeeName}
                        </span>
                    ) : (
                        <span className={cn('text-[11px] sm:text-[13px] font-medium tracking-tight truncate', isPast ? 'text-amber-800/80 dark:text-amber-300/70' : 'text-amber-700 dark:text-amber-300')}>
                            Unassigned
                        </span>
                    )}
                </div>

                {/* 4. Action Area: Three Dots Menu */}
                <div
                    onClick={(e) => e.stopPropagation()}
                    className="relative z-30 shrink-0 w-6 flex items-center justify-end"
                >
                    {headerAction || (!isFullyLocked ? (
                        <button
                            className="h-6 w-6 flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 rounded transition-colors text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                            aria-label="Shift actions"
                        >
                            <MoreVertical className="h-3.5 w-3.5" />
                        </button>
                    ) : (
                        <div className="w-6 h-6" aria-hidden="true" />
                    ))}
                </div>
            </div>

            {/* DnD Blocking Overlay */}
            {isDnDActive && isLocked && isPublished && (
                <div
                    className="absolute inset-0 bg-stripe-red pointer-events-none rounded-inherit z-[100] border-2 border-red-500/50"
                    aria-hidden="true"
                />
            )}
        </CardShell>
    );
};

// ============================================================================
// COMFORTABLE VARIANT — job-listing aesthetic
// ============================================================================

const ComfortableCard: React.FC<SmartShiftCardProps> = ({
    shift,
    isSelected,
    isPast,
    headerAction,
    groupName,
    identityFields,
    selectionSlot,
    className,
}) => {
    const employeeName = shift.assigned_employee_id ? (shift as any).assigned_profiles ? `${(shift as any).assigned_profiles.first_name} ${(shift as any).assigned_profiles.last_name}` : 'Assigned' : null;
    const roleName = shift.roles?.name || 'No Role';




    // Billable-window resolution — same three-tier rule (manager edit → snapped
    // actual → missing) the Timesheets/My Attendance cards use, via the
    // canonical resolver, so Payroll Rules reads the same "billable" truth
    // here as everywhere else instead of the raw tier-1-only adjusted_start/end.
    const billableFinished = isShiftFinishedForBillable(shift.shift_date, shift.start_time, shift.end_time, shift.actual_end ?? null);
    const resolvedStart = useMemo(
        () => resolveBillableSide(shift.adjusted_start ?? null, shift.actual_start ?? null, billableFinished),
        [shift.adjusted_start, shift.actual_start, billableFinished],
    );
    const resolvedEnd = useMemo(
        () => resolveBillableSide(shift.adjusted_end ?? null, shift.actual_end ?? null, billableFinished),
        [shift.adjusted_end, shift.actual_end, billableFinished],
    );

    // The minimum-engagement floor below depends on the basis THIS shift is
    // worked on — `shifts.target_employment_type` — not the person's profile:
    // someone can hold several contracts at once. The profile is a fallback
    // for synthetic/preview rows only.
    const isSecurityRole = isSecurityRoleName(shift.roles?.name);
    const employmentType = shift.target_employment_type
      ?? (shift as any).assigned_profiles?.employment_type
      ?? null;

    /**
     * The EBA minimum-engagement floor.
     *
     * The whole result is kept, not just `.netMinutes`. Discarding
     * `wasToppedUp` / `requiredMins` meant the "Topped Up to Min" badge — the
     * only on-screen sign that a shift is being PAID more hours than it was
     * worked — never rendered on the roster planner or its drill-down, while
     * Timesheets and My Roster both showed it for the same shift.
     */
    const shiftJurisdiction = useJurisdiction({
        jurisdiction: shift.organizations?.jurisdiction,
        organizationId: shift.organization_id,
    });

    const billableFloor = useMemo(() => {
        const rawNet = calculateNetMinutes(resolvedStart, resolvedEnd, shift.unpaid_break_minutes || 0);
        if (rawNet === null) return null;
        const { isSunday, isPublicHoliday } = getShiftDayType(shift.shift_date, shiftJurisdiction);
        return applyMinEngagementFloor(rawNet, {
            isTraining: shift.is_training === true,
            isSunday,
            isPublicHoliday,
            employmentType,
            isSecurityRole,
        });
    }, [resolvedStart, resolvedEnd, shift.unpaid_break_minutes, shift.shift_date, shift.is_training, employmentType, isSecurityRole, shiftJurisdiction]);

    const billableNetMinutes = billableFloor?.netMinutes ?? null;

    const shiftDataForCard = useMemo(() => ({
        ...shift,
        adjusted_start: resolvedStart.hhmm,
        adjusted_end: resolvedEnd.hhmm,
    }), [shift, resolvedStart, resolvedEnd]);

    const topContent = (
        <div onClick={(e) => e.stopPropagation()} className="flex items-center gap-1.5 shrink-0">
            {selectionSlot}
        </div>
    );

    return (
        <SharedShiftCard
            variant="timecard"
            identityGrid
            identityFields={identityFields}
            organization={shift.organizations?.name || ''}
            department={shift.departments?.name || ''}
            subDepartment={shift.sub_departments?.name || undefined}
            group={groupName || undefined}
            subGroup={shift.sub_group_name || undefined}
            role={roleName}
            shiftDate={shift.shift_date}
            startTime={shift.start_time}
            endTime={shift.end_time}
            netLength={billableNetMinutes ?? shift.net_length_minutes ?? 0}
            paidBreak={shift.paid_break_minutes || 0}
            unpaidBreak={shift.unpaid_break_minutes || 0}
            lifecycleStatus={shift.lifecycle_status}
            isPast={isPast}
            employeeName={employeeName || undefined}
            clockIn={shift.actual_start ? formatTime(shift.actual_start) : null}
            clockOut={shift.actual_end ? formatTime(shift.actual_end) : null}
            adjustedStart={formatTime(resolvedStart.hhmm)}
            adjustedEnd={formatTime(resolvedEnd.hhmm)}
            wasToppedUpToMinEngagement={billableFloor?.wasToppedUp}
            requiredEngagementMinutes={billableFloor?.requiredMins || null}
            adjustedStartSource={resolvedStart.source === 'missing' ? null : resolvedStart.source}
            adjustedEndSource={resolvedEnd.source === 'missing' ? null : resolvedEnd.source}
            showPayrollRules
            hideBreadcrumbs
            hideSegmentedBox
            moveTopContentToBottom
            shiftData={shiftDataForCard}
            isFlat={false}
            isExpired={isPast}
            className={cn(isSelected && 'ring-2 ring-primary/60', className)}
            topContent={topContent}
            footerActions={headerAction}
        />
    );
};

const SmartShiftCardImpl: React.FC<SmartShiftCardProps> = (props) => {
    const { variant = 'compact', shift, onClick } = props;

    // Advisory editing presence (Google-Docs-style). Registers this shift's
    // (department, date) scope and surfaces OTHER managers editing it. Never gates
    // writes — the server version CAS in sm_apply_shift_op is the real guarantee.
    const { editors, setEditing } = useShiftPresence(
        shift?.department_id,
        shift?.shift_date,
        shift?.id,
    );

    // Broadcast "engaging with this shift" when the manager clicks the card, then
    // defer to the original handler. Cleared automatically when the card unmounts.
    const handleClick = useCallback(
        (e: React.MouseEvent) => {
            setEditing('editing');
            onClick?.(e);
        },
        [setEditing, onClick],
    );

    return variant === 'comfortable' ? <ComfortableCard {...props} onClick={handleClick} />
         : <CompactCard {...props} onClick={handleClick} editors={editors} />;
};

export const SmartShiftCard = React.memo(SmartShiftCardImpl);

