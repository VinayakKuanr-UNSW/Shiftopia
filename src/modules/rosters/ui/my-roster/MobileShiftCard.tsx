import { cardTokens } from '@/modules/core/ui/primitives/card';
import React from 'react';
import { Clock, User, Coffee, Briefcase } from 'lucide-react';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { cn } from '@/modules/core/lib/utils';
import { Shift } from '@/modules/rosters';
import { shiftTimes } from '@/modules/core/ui/shift-card/model';
import {
  BreaksLine,
  EmploymentBadge,
  NetHours,
  RoleHeading,
  TimeRange,
  TradeLabel,
} from '@/modules/core/ui/shift-card/parts';
import { useAuth } from '@/platform/auth/useAuth';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { findShiftGroup, resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';

interface MobileShiftCardProps {
  shiftData: {
    shift: Shift;
    groupName: string;
    groupColor?: string;
    subGroupName?: string;
  };
  selectedDay?: Date;
  onClick?: () => void;
}

/** The card's accents, in the shift's group colour (variables set on the card root). */
const TONE = {
  bg: 'bg-[rgb(var(--gc)/0.05)] dark:bg-[rgb(var(--gc)/0.10)]',
  bgHover: 'hover:bg-[rgb(var(--gc)/0.10)] dark:hover:bg-[rgb(var(--gc)/0.20)]',
  border: 'border-[rgb(var(--gc)/0.2)] dark:border-[rgb(var(--gc)/0.3)]',
  text: GROUP_TONE.text,
} as const;

export const MobileShiftCard: React.FC<MobileShiftCardProps> = ({ shiftData, onClick }) => {
  const { shift, groupName, groupColor } = shiftData;
  const { user } = useAuth();

  const groupIndex = useShiftGroupIndex();
  // The group decides: the colour the row carries, else its group, else its group's name. Neutral when none.
  const toneStyle = groupToneStyle(
    resolveGroupColor(groupColor, shift, groupIndex) ?? findShiftGroup(groupName, groupIndex)?.color,
  );
  const colors = TONE;

  const roleLabel =
    (shift as any).roleName ||
    shift.roles?.name ||
    (shift as any).role ||
    (shift as any).name;

  const remunerationLabel =
    (shift as any).remunerationLevelName ||
    (shift as any).remuneration_level_name ||
    (shift.remuneration_level
      ? typeof shift.remuneration_level === 'number'
        ? `Level ${shift.remuneration_level}`
        : String(shift.remuneration_level).startsWith('Level')
          ? String(shift.remuneration_level)
          : `Level ${shift.remuneration_level}`
      : null) ||
    (shift as any).remunerationLevel ||
    (shift.remuneration_levels as any)?.name ||
    (shift.roles as any)?.level_name ||
    null;

  const times = shiftTimes({
    ...shift,
    start_time: shift.start_time || (shift as any).startTime,
    end_time: shift.end_time || (shift as any).endTime,
  });
  const paidBreak =
    (shift as any).paidBreakDuration ?? (shift as any).paid_break_minutes ?? 0;
  const unpaidBreak =
    (shift as any).unpaidBreakDuration ??
    (shift as any).unpaid_break_minutes ??
    0;
  const totalBreak = paidBreak + unpaidBreak;

  // The shift's target type, else the viewer's own; a shift naming neither reads Full-Time.
  const rawTargetType =
    (shift as any).targetEmploymentType ||
    (shift as any).target_employment_type ||
    user?.employmentType;
  const targetRequiresFlexible = Boolean(
    (shift as any).targetRequiresFlexible ??
      (shift as any).target_requires_flexible,
  );

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick?.();
        }
      }}
      style={toneStyle}
      className={cn(
        cardTokens.shell,
        cardTokens.interactive,
        cardTokens.pad,
        'group relative',
        colors.bg,
        colors.bgHover,
        colors.border,
      )}
    >
      {/* Row 1: <Role> <Remuneration Level> */}
      <div className="flex items-start gap-2 mb-2">
        <div
          className={cn(
            'w-6 h-6 rounded flex items-center justify-center shrink-0 mt-0.5',
            colors.bg,
          )}
        >
          <User className={cn('h-3.5 w-3.5', colors.text)} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5 flex-wrap">
            <RoleHeading
              as="h4"
              role={roleLabel}
              fallback="Unnamed Shift"
              className={cn(cardTokens.title, 'truncate')}
            />
            {remunerationLabel && (
              <span className={cn(cardTokens.meta, 'shrink-0')}>
                {remunerationLabel}
              </span>
            )}
            <TradeLabel tradingStatus={shift.trading_status} variant="badge" />
          </div>
          {(shift as any).name && (shift as any).roleName && (shift as any).name !== (shift as any).roleName && (
            <p className={cn(cardTokens.meta, 'truncate')}>{(shift as any).name}</p>
          )}
        </div>
      </div>

      {/* Row 2: Timings Net */}
      <div className="flex items-center gap-2 mb-2">
        <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span className="text-[13px] tabular-nums text-foreground/80">
          <TimeRange start={times.start} end={times.end} separator=" - " />
        </span>
        <Badge
          variant="outline"
          className="text-[11px] px-1.5 py-0 text-muted-foreground border-border"
        >
          <NetHours minutes={times.lengthMinutes - unpaidBreak} /> net
        </Badge>
      </div>

      {/* Row 3: Breaks */}
      {totalBreak > 0 && (
        <div className="flex items-center gap-2 mb-2">
          <Coffee className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className={cardTokens.meta}>
            <BreaksLine variant="split" paid={paidBreak} unpaid={unpaidBreak} />
          </span>
        </div>
      )}

      {/* Row 4: <target employment type> */}
      <div className="flex items-center gap-2">
        <Briefcase className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <EmploymentBadge
          type={rawTargetType}
          requiresFlexible={targetRequiresFlexible}
          className={cardTokens.meta}
          missing={<span className={cardTokens.meta}>Full-Time</span>}
        />
      </div>
    </div>
  );
};
