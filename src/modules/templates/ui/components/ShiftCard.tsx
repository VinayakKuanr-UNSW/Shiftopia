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
  breakSplitText,
  EmploymentBadge,
  formatHours,
  LifecycleBadge,
  NetHours,
  RoleHeading,
  roleDisplayName,
  TimeRange,
  timeRangeText,
} from '@/modules/core/ui/shift-card/parts';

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
  const paidBreak = shift.paidBreakDuration || 0;
  const unpaidBreak = shift.unpaidBreakDuration || 0;
  const netMinutes = times.lengthMinutes - unpaidBreak;
  const roleTitle = `${roleDisplayName(roleLabel)}${remunerationLabel ? ` (${remunerationLabel})` : ''}`;

  return (
    <div
      className={cn(
        'group relative flex items-center justify-between gap-2.5 px-3 py-2.5 min-h-[40px] w-full text-[11px] transition-colors duration-150 select-none hover:bg-white/[0.04] cursor-pointer'
      )}
      onClick={onEdit}
    >
      {/* 1. Badge + Role */}
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <LifecycleBadge stateId="S1" />
        <RoleHeading
          role={roleLabel}
          joinScope
          className="font-medium text-slate-900 dark:text-slate-100 truncate text-[11px] sm:text-[13px]"
          title={roleTitle}
        />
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
        className="flex items-center gap-1.5 shrink-0 font-medium text-slate-600 dark:text-slate-300 text-[11px] sm:text-[13px] tabular-nums"
        title={`${timeRangeText(times.start, times.end)} (${formatHours(netMinutes)} net)`}
      >
        <span>
          <TimeRange start={times.start} end={times.end} separator=" - " />
        </span>
        <span className="sr-only">
          <NetHours minutes={netMinutes} /> net
        </span>
      </div>

      {/* Accessible break duration text for screen readers & tests */}
      {paidBreak + unpaidBreak > 0 && (
        <span className="sr-only">
          {breakSplitText(paidBreak, unpaidBreak)}
        </span>
      )}

      {/* Divider */}
      <div className="h-4 w-px bg-slate-300/40 dark:bg-white/10 shrink-0 mx-2 select-none" aria-hidden="true" />

      {/* 3. Assignment */}
      <div className="flex items-center min-w-0 max-w-[180px] flex-1">
        <EmploymentBadge
          type={shift.targetEmploymentType}
          requiresFlexible={shift.targetRequiresFlexible}
          className="text-slate-600 dark:text-slate-300 truncate font-medium text-[11px] sm:text-[13px]"
          missing={
            <span className="text-amber-400 font-medium text-[11px] sm:text-[13px] truncate">
              Employment type not set
            </span>
          }
        />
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
