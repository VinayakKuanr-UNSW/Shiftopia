import React from 'react';
import { Edit2, Trash2, Copy, MoreVertical } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/modules/core/ui/primitives/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/modules/core/ui/primitives/tooltip';
import { cn } from '@/modules/core/lib/utils';
import type { TemplateShift } from '@/modules/templates/model/templates.types';
import { shiftTimes } from '@/modules/core/ui/shift-card/model';
import {
  TARGET_EMPLOYMENT_TYPE_LABELS,
  toTargetEmploymentType,
} from '@/modules/core/model/employment.types';
import { ShiftStateCircleBadge } from '@/modules/rosters/ui/components/ShiftStateCircleBadge';

interface ShiftCardProps {
  shift: TemplateShift;
  isReadOnly: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onClone?: () => void;
}

const ShiftCard: React.FC<ShiftCardProps> = React.memo(({
  shift,
  isReadOnly,
  onEdit,
  onDelete,
  onClone,
}) => {
  const roleLabel = shift.roleName || shift.name || 'Unnamed Shift';
  const remunerationLabel =
    shift.remunerationLevelName ||
    (shift.remunerationLevel ? `Level ${shift.remunerationLevel}` : null);

  // A template shift has no date: its times only, through the same helper every card uses.
  const times = shiftTimes({ start_time: shift.startTime, end_time: shift.endTime });
  const timeLabel = `${times.start ?? '--:--'} - ${times.endLabel ?? '--:--'}`;
  const netHours =
    Math.round(((times.lengthMinutes - (shift.unpaidBreakDuration || 0)) / 60) * 100) / 100;
  const totalBreak =
    (shift.paidBreakDuration || 0) + (shift.unpaidBreakDuration || 0);

  const targetType = shift.targetEmploymentType
    ? toTargetEmploymentType(shift.targetEmploymentType)
    : null;

  const employmentTypeLabel = targetType
    ? (targetType === 'PT' && shift.targetRequiresFlexible
        ? 'Flexible Part-Time'
        : TARGET_EMPLOYMENT_TYPE_LABELS[targetType] || targetType)
    : null;

  const baseRole = shift.roleName || shift.name || 'Unnamed Shift';
  const roleDisplay = React.useMemo(() => {
    if (baseRole.includes('·')) return baseRole;
    if (baseRole.startsWith('Event Setup ') && baseRole.length > 'Event Setup '.length) {
      return `Event Setup · ${baseRole.substring('Event Setup '.length)}`;
    }
    return baseRole;
  }, [baseRole]);

  return (
    <div
      className={cn(
        'group relative flex items-center justify-between gap-2.5 px-3 py-2.5 min-h-[40px] w-full text-[11px] transition-colors duration-150 select-none hover:bg-white/[0.04] cursor-pointer'
      )}
      onClick={onEdit}
    >
      {/* 1. Badge + Role */}
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <ShiftStateCircleBadge stateId="S1" />
        <span
          className="font-medium text-slate-100 dark:text-slate-100 truncate text-[11px] sm:text-[13px]"
          title={`${roleDisplay}${remunerationLabel ? ` (${remunerationLabel})` : ''}`}
        >
          {roleDisplay}
        </span>
        {remunerationLabel && (
          <span className="sr-only">
            {remunerationLabel}
          </span>
        )}
      </div>

      {/* Divider */}
      <div className="h-4 w-px bg-slate-300/40 dark:bg-white/10 shrink-0 mx-2 select-none" aria-hidden="true" />

      {/* 2. Timings */}
      <div
        className="flex items-center gap-1.5 shrink-0 font-medium text-slate-300 dark:text-slate-300 text-[11px] sm:text-[13px] tabular-nums"
        title={`${times.start ?? '--:--'} – ${times.endLabel ?? '--:--'} (${netHours}h net)`}
      >
        <span>
          {timeLabel}
        </span>
        <span className="sr-only">
          {netHours}h net
        </span>
      </div>

      {/* Accessible break duration text for screen readers & tests */}
      {totalBreak > 0 && (
        <span className="sr-only">
          {shift.paidBreakDuration > 0 && `${shift.paidBreakDuration}m paid`}
          {shift.paidBreakDuration > 0 && shift.unpaidBreakDuration > 0 && ' + '}
          {shift.unpaidBreakDuration > 0 && `${shift.unpaidBreakDuration}m unpaid`}
        </span>
      )}

      {/* Divider */}
      <div className="h-4 w-px bg-slate-300/40 dark:bg-white/10 shrink-0 mx-2 select-none" aria-hidden="true" />

      {/* 3. Assignment */}
      <div className="flex items-center min-w-0 max-w-[180px] flex-1">
        {employmentTypeLabel ? (
          <span className="text-slate-300 dark:text-slate-300 truncate font-medium text-[11px] sm:text-[13px]">
            {employmentTypeLabel}
          </span>
        ) : (
          <span className="text-amber-400 font-medium text-[11px] sm:text-[13px] truncate">
            Employment type not set
          </span>
        )}
      </div>

      {/* 4. Three Dots Menu */}
      {!isReadOnly && (
        <div
          className="relative z-30 shrink-0 flex items-center"
          onClick={(e) => e.stopPropagation()}
        >
          <TooltipProvider>
            <Tooltip>
              <DropdownMenu>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Actions for ${roleLabel}`}
                      className="h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-white/10 rounded-full"
                    >
                      <MoreVertical className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem
                    onClick={(e) => {
                      e.stopPropagation();
                      onEdit();
                    }}
                    className="cursor-pointer"
                  >
                    <Edit2 className="h-4 w-4 mr-2" aria-hidden="true" />
                    Edit Shift
                  </DropdownMenuItem>

                  {onClone && (
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        onClone();
                      }}
                      className="cursor-pointer"
                    >
                      <Copy className="h-4 w-4 mr-2" aria-hidden="true" />
                      Clone Shift
                    </DropdownMenuItem>
                  )}

                  <DropdownMenuSeparator />

                  <DropdownMenuItem
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete();
                    }}
                    className="text-destructive focus:text-destructive cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4 mr-2" aria-hidden="true" />
                    Delete Shift
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <TooltipContent>More actions</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      )}
    </div>
  );
});

export default ShiftCard;
