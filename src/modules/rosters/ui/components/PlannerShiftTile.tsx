/**
 * The roster planner's tile: the shared `ShiftTile` (one row, `fixed`) plus the
 * planner's manager extras: lifecycle badge, assignee, overflow menu, advisory
 * editing presence, lock and drag states. Group, People, Roles and Events modes
 * render it; drag stays in their `Draggable*ShiftCard` wrappers.
 *
 * Presence is mounted here, so only the planner subscribes to it: My Roster's
 * tiles render `ShiftTile` without it.
 */

import React, { useMemo, useCallback } from 'react';
import { cn } from '@/modules/core/lib/utils';
import type { Shift } from '../../domain/shift.entity';
import { getShiftUIContext, getLockState } from '../../domain/shift-ui';
import { describeKickoffCancel } from '../../domain/shift-fsm';
import { EditingPresenceBadge } from './EditingPresenceBadge';
import { useShiftPresence } from '../presence/ShiftEditingPresenceProvider';
import { ShiftTile } from '@/modules/core/ui/shift-card/ShiftTile';
import { shiftTimes } from '@/modules/core/ui/shift-card/model';
import { LifecycleBadge } from '@/modules/core/ui/shift-card/parts';
import { resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';

interface PlannerShiftTileProps {
    shift: Shift;
    onClick?: (e: React.MouseEvent) => void;
    isSelected?: boolean;
    isDragging?: boolean;
    isDragOver?: boolean;
    /** The tile's overflow menu. */
    headerAction?: React.ReactNode;
    /** A palette colour, or the shift's group (id, name or legacy key). Defaults to the shift's own group. */
    groupColor?: string;
    isLocked?: boolean;
    isPast?: boolean;
    isDnDActive?: boolean;
    className?: string;
}

/** Who holds the shift: a name, "Assigned" when the profile did not embed, null when nobody does. */
function assigneeName(shift: Shift): string | null {
    const s = shift as Shift & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- embeds vary by source
    if (s.employeeName || s.employee_name) return s.employeeName || s.employee_name;
    if (!shift.assigned_employee_id) return null;
    const p = s.assigned_profiles ?? s.profiles;
    return p ? `${p.first_name} ${p.last_name}`.trim() : 'Assigned';
}

const PlannerShiftTileImpl: React.FC<PlannerShiftTileProps> = ({
    shift,
    onClick,
    isSelected,
    isDragging,
    isDragOver,
    headerAction,
    groupColor,
    isLocked,
    isPast,
    isDnDActive,
    className,
}) => {
    // Advisory editing presence (Google-Docs-style): registers this shift's
    // (department, date) scope and surfaces OTHER managers editing it. Never gates
    // writes; the server version CAS in sm_apply_shift_op is the real guarantee.
    const { editors, setEditing } = useShiftPresence(shift?.department_id, shift?.shift_date, shift?.id);

    // Broadcast "engaging with this shift" on click, then defer to the caller.
    const handleClick = useCallback(
        (e: React.MouseEvent) => {
            setEditing('editing');
            onClick?.(e);
        },
        [setEditing, onClick],
    );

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

    const isFullyLocked = isLocked || getLockState(ctx.state).fullyLocked || isPast;
    const isPublished = (shift.lifecycle_status || 'draft').toLowerCase() === 'published';

    const groupIndex = useShiftGroupIndex();
    const raw = (shift as Shift & { rawShift?: Shift }).rawShift || shift;
    const color = resolveGroupColor(groupColor, raw, groupIndex);
    const times = shiftTimes(shift);
    const employee = assigneeName(shift);

    const trailing = (
        <>
            {employee ? (
                <span className="truncate text-[11px] text-foreground/80" title={employee}>{employee}</span>
            ) : (
                <span className={cn('truncate text-[11px] font-medium', isPast ? 'text-amber-800/80 dark:text-amber-300/70' : 'text-amber-700 dark:text-amber-300')}>
                    Unassigned
                </span>
            )}
            {/* The menu, else a spacer so every row's assignee lines up. */}
            <div className="relative z-30 shrink-0 w-6 flex items-center justify-end">
                {headerAction ?? <div className="w-6 h-6" aria-hidden="true" />}
            </div>
        </>
    );

    const overlay = (
        <>
            {editors.length > 0 && (
                <div className="absolute top-1 right-1 z-30 pointer-events-none">
                    <EditingPresenceBadge editors={editors} />
                </div>
            )}
            {isDnDActive && isLocked && isPublished && (
                <div className="absolute inset-0 bg-stripe-red pointer-events-none rounded-inherit z-[100] border-2 border-red-500/50" aria-hidden="true" />
            )}
        </>
    );

    return (
        <ShiftTile
            layout="fixed"
            showEndTime
            role={shift.roles?.name || (shift as Shift & { role_name?: string }).role_name}
            start={times.start}
            end={times.end}
            tradingStatus={shift.trading_status}
            groupColor={color}
            muted={isPast}
            leading={
                <LifecycleBadge
                    stateId={ctx.state}
                    detail={ctx.state === 'S10' ? describeKickoffCancel(shift.kickoff_cancel_code, shift.last_modified_reason) : null}
                />
            }
            trailing={trailing}
            overlay={overlay}
            onClick={isFullyLocked ? undefined : handleClick}
            className={cn(
                'select-none',
                isSelected && 'ring-2 ring-primary ring-offset-1 ring-offset-background',
                isDragging && 'opacity-50 scale-95',
                isDragOver && 'ring-2 ring-blue-400 ring-offset-1',
                className,
            )}
        />
    );
};

export const PlannerShiftTile = React.memo(PlannerShiftTileImpl);
PlannerShiftTile.displayName = 'PlannerShiftTile';
