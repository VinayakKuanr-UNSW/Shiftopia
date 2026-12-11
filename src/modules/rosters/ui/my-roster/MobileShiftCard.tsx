import { cardTokens } from '@/modules/core/ui/primitives/card';
import React from 'react';
import { Clock, User, Coffee, Briefcase, ArrowLeftRight } from 'lucide-react';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { cn } from '@/modules/core/lib/utils';
import { Shift } from '@/modules/rosters';
import {
  formatTimeDisplay,
  calculateNetHours,
} from '@/modules/templates/model/templates.types';
import {
  TARGET_EMPLOYMENT_TYPE_LABELS,
  toTargetEmploymentType,
} from '@/modules/core/model/employment.types';
import { useAuth } from '@/platform/auth/useAuth';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { findShiftGroup, resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';
import { tradeChipLabel } from '@/modules/rosters/domain/shift-action-lock';
import { formatWindowEnd } from '@/modules/core/lib/time-window';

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

  const tradeLabel = tradeChipLabel(shift.trading_status);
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
    (shift as any).name ||
    'Unnamed Shift';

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

  const startTime = shift.start_time || (shift as any).startTime || '00:00';
  const endTime = shift.end_time || (shift as any).endTime || '00:00';
  const paidBreak =
    (shift as any).paidBreakDuration ?? (shift as any).paid_break_minutes ?? 0;
  const unpaidBreak =
    (shift as any).unpaidBreakDuration ??
    (shift as any).unpaid_break_minutes ??
    shift.break_minutes ??
    0;
  const totalBreak = paidBreak + unpaidBreak;

  const netHours = calculateNetHours(
    startTime.slice(0, 5),
    endTime.slice(0, 5),
    unpaidBreak,
  );

  const rawTargetType =
    (shift as any).targetEmploymentType ||
    (shift as any).target_employment_type ||
    user?.employmentType;
  const targetType = rawTargetType ? toTargetEmploymentType(rawTargetType) : null;
  const targetRequiresFlexible = Boolean(
    (shift as any).targetRequiresFlexible ??
      (shift as any).target_requires_flexible,
  );

  const employmentTypeLabel = targetType
    ? targetType === 'PT' && targetRequiresFlexible
      ? 'Flexible Part-Time'
      : TARGET_EMPLOYMENT_TYPE_LABELS[targetType] || targetType
    : user?.employmentType
      ? TARGET_EMPLOYMENT_TYPE_LABELS[
          toTargetEmploymentType(user.employmentType) || 'FT'
        ] || user.employmentType
      : 'Full-Time';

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
            <h4 className={cn(cardTokens.title, 'truncate')}>
              {roleLabel}
            </h4>
            {remunerationLabel && (
              <span className={cn(cardTokens.meta, 'shrink-0')}>
                {remunerationLabel}
              </span>
            )}
            {tradeLabel && (
              <Badge
                variant="outline"
                className="text-[11px] px-1.5 py-0 shrink-0 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
              >
                <ArrowLeftRight className="h-3 w-3 mr-1" aria-hidden="true" />
                {tradeLabel}
              </Badge>
            )}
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
          {formatTimeDisplay(startTime.slice(0, 5))} -{' '}
          {formatWindowEnd(formatTimeDisplay(endTime.slice(0, 5)))}
        </span>
        <Badge
          variant="outline"
          className="text-[11px] px-1.5 py-0 text-muted-foreground border-border"
        >
          {netHours}h net
        </Badge>
      </div>

      {/* Row 3: Breaks */}
      {totalBreak > 0 && (
        <div className="flex items-center gap-2 mb-2">
          <Coffee className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span className={cardTokens.meta}>
            {paidBreak > 0 && (
              <span className="text-emerald-600 dark:text-emerald-400">
                {paidBreak}m paid
              </span>
            )}
            {paidBreak > 0 && unpaidBreak > 0 && ' + '}
            {unpaidBreak > 0 && (
              <span>{unpaidBreak}m unpaid</span>
            )}
          </span>
        </div>
      )}

      {/* Row 4: <target employment type> */}
      <div className="flex items-center gap-2">
        <Briefcase className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span className={cardTokens.meta}>
          {employmentTypeLabel}
        </span>
      </div>
    </div>
  );
};
