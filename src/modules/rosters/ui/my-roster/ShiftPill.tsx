import { formatWindowEnd } from '@/modules/core/lib/time-window';
import React from 'react';
import { cn } from '@/modules/core/lib/utils';
import { Shift } from '@/modules/rosters';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { findShiftGroup, resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';
import { tradeChipLabel } from '@/modules/rosters/domain/shift-action-lock';
import { ArrowLeftRight } from 'lucide-react';

interface ShiftPillProps {
  shift: Shift;
  groupName: string;
  groupColor: string;
  subGroupName: string;
  onClick?: (e?: React.MouseEvent) => void;
  className?: string;
  style?: React.CSSProperties;
}

const ShiftPillImpl: React.FC<ShiftPillProps> = ({
  shift,
  groupName,
  groupColor,
  subGroupName,
  onClick,
  className,
  style,
}) => {
  const groupIndex = useShiftGroupIndex();
  // The group decides: the colour the pill carries, else its group, else its group's name. Neutral when none.
  const toneStyle = groupToneStyle(
    resolveGroupColor(groupColor, shift, groupIndex) ?? findShiftGroup(groupName, groupIndex)?.color,
  );
  const theme = {
    bg: 'bg-[rgb(var(--gc)/0.10)] hover:bg-[rgb(var(--gc)/0.20)]',
    border: 'border-[rgb(var(--gc)/0.4)]',
    accent: GROUP_TONE.dot,
    text: GROUP_TONE.text,
    time: GROUP_TONE.text,
  };

  // Optional chaining is defence in depth, not decoration. `start_time` and
  // `end_time` are NOT NULL in the database, so a normal fetch cannot produce a
  // null here — but this object is also built from optimistic cache writes and
  // realtime payloads, and the nearest error boundary is at the ROUTE. An
  // unguarded `.slice` on one bad chip therefore unmounts the entire roster
  // rather than degrading that one card.
  const tradeLabel = tradeChipLabel(shift.trading_status);
  const startTime = shift.start_time?.slice(0, 5) ?? '--:--';
  const endTime = shift.end_time?.slice(0, 5) ?? '--:--';

  // Check if we are in a tall container (Day/Week view) or short (Month view)
  // Day/Week views pass a style object with a numeric or string height.
  // Month view passes undefined style or no height.
  const isVertical = style?.height && parseInt(style.height as string) > 30;

  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
      }}
      style={{ ...toneStyle, ...style }}
      className={cn(
        "group relative w-full flex rounded-md border text-left transition-all duration-300 active:scale-[0.98] overflow-hidden",
        isVertical ? "flex-col p-2.5 h-full" : "items-center gap-2 px-2 h-6 py-0",
        theme.bg,
        theme.border,
        className
      )}
    >
      {/* Accent Bar */}
      <div className={cn(
        "absolute left-0 top-0 bottom-0 w-1",
        theme.accent
      )} />
      
      {isVertical ? (
        <div className="flex flex-col h-full min-w-0 w-full">
          <div className="flex items-center justify-between gap-1 mb-1">
            <span className={cn("text-[11px] font-bold font-mono tabular-nums shrink-0", theme.time)}>
              {startTime} - {formatWindowEnd(endTime)}
            </span>
            {tradeLabel && (
              <ArrowLeftRight className={cn("h-3 w-3 shrink-0", theme.text)} aria-label={tradeLabel} role="img" />
            )}
          </div>
          <span className={cn("text-[13px] font-bold leading-tight break-words uppercase tracking-tight", theme.text)}>
            {shift.roles?.name || 'Shift'}
          </span>

          {/* Only show more info if there is enough height */}
          {parseInt(style?.height as string) > 70 && (
            <div className="mt-auto pt-3 flex flex-col gap-1">
              <div className="flex items-center gap-1.5 opacity-80">
                <span className="w-1.5 h-1.5 rounded-full bg-current" />
                <span className="text-[11px] font-bold uppercase tracking-[0.12em] truncate">
                  {groupName}
                </span>
              </div>
              {subGroupName && (
                // Was 9px at 30% opacity — nominally present, effectively
                // invisible, and nowhere near 4.5:1 in either theme.
                <span className="pl-3 text-[11px] font-medium text-muted-foreground truncate uppercase tracking-wide">
                  {subGroupName}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden w-full h-full">
          <span className={cn("text-[11px] font-bold font-mono tabular-nums shrink-0", theme.time)}>
            {startTime}
          </span>
          <span className={cn("text-[11px] font-bold truncate uppercase tracking-tight flex-1", theme.text)}>
            {shift.roles?.name || 'Shift'}
          </span>
          {tradeLabel && (
            <ArrowLeftRight className={cn("h-3 w-3 shrink-0", theme.text)} aria-label={tradeLabel} role="img" />
          )}
        </div>
      )}


      
    </button>
  );
};

/**
 * Memoised: this is the leaf the month grid renders up to 126 of, and its parent
 * `MyRosterShift` now passes a stable `onClick` and `style`.
 */
const ShiftPill = React.memo(ShiftPillImpl);
ShiftPill.displayName = 'ShiftPill';

export default ShiftPill;
