import React from 'react';
import { cn } from '@/modules/core/lib/utils';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { clockText, GroupAccent, RoleHeading, TimeRange, TradeLabel } from '@/modules/core/ui/shift-card/parts';
import type { ShiftSummaryFacts } from './summary';

/** A tile reaching this height shows its group and sub-group under the role. */
const DETAIL_HEIGHT = 70;
/** Up to this height a time-grid tile lays out as one row, like the month chip. */
const ROW_HEIGHT = 30;

export interface ShiftTileProps {
    /**
     * `fill`: a time grid, where the tile's height follows the shift's length
     * (pass `height`). `fixed`: one row, in a month cell or a planner bucket.
     */
    layout: 'fill' | 'fixed';
    role: string | null | undefined;
    start: string | null;
    end: string | null;
    tradingStatus?: ShiftSummaryFacts['tradingStatus'];
    /** The shift's Settings group colour, resolved by the caller; neutral when null. */
    groupColor?: string | null;
    /** `fill` only: the tile's height in px. */
    height?: number;
    /** `fill` only: shown once the tile is tall enough. */
    groupName?: string;
    subGroupName?: string;
    /** `fixed` only: the range instead of the start alone (the planner). */
    showEndTime?: boolean;
    /** A past shift: the neutral tone instead of its group's hue. */
    muted?: boolean;
    /** Manager extras, opt-in. `fixed` only: before the time (the lifecycle badge). */
    leading?: React.ReactNode;
    /** `fixed` only: after the role (assignee, overflow menu). Clicks stay inside. */
    trailing?: React.ReactNode;
    /** Laid over the tile (editing presence, a drag block). */
    overlay?: React.ReactNode;
    onClick?: (e: React.MouseEvent) => void;
    className?: string;
}

const TONE = {
    bg: 'bg-[rgb(var(--gc)/0.10)] hover:bg-[rgb(var(--gc)/0.20)]',
    border: 'border-[rgb(var(--gc)/0.4)]',
    text: GROUP_TONE.text,
} as const;

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * THE tile: a shift on a grid (consolidation plan, Phase 5), in My Roster's pill
 * look. My Roster's day, 3-day and week grids use `fill`; its month grid and the
 * roster planner use `fixed`, and the planner adds its extras through the slots.
 *
 * A tile with an action and nothing else to press is a button; one with
 * `trailing` controls is a plain element, so no button sits inside a button.
 */
const ShiftTileImpl: React.FC<ShiftTileProps> = ({
    layout,
    role,
    start,
    end,
    tradingStatus,
    groupColor,
    height,
    groupName,
    subGroupName,
    showEndTime = false,
    muted = false,
    leading,
    trailing,
    overlay,
    onClick,
    className,
}) => {
    const vertical = layout === 'fill' && (height ?? 0) > ROW_HEIGHT;
    const roomy = Boolean(leading || trailing);
    const isButton = Boolean(onClick) && !trailing;
    const Root = isButton ? 'button' : 'div';

    return (
        <Root
            onClick={onClick ? (e: React.MouseEvent) => {
                if (isButton) e.stopPropagation();
                onClick(e);
            } : undefined}
            style={{ ...groupToneStyle(muted ? null : groupColor), ...(height == null ? {} : { height }) }}
            className={cn(
                'group relative w-full flex rounded-md border text-left transition-all duration-300 active:scale-[0.98] overflow-hidden',
                vertical ? 'flex-col p-2.5 h-full' : roomy ? 'items-center gap-2 pl-2.5 pr-1 min-h-8 py-1' : 'items-center gap-2 px-2 h-6 py-0',
                TONE.bg,
                TONE.border,
                onClick && !isButton && 'cursor-pointer',
                className,
            )}
        >
            {/* Accent Bar */}
            <GroupAccent className="absolute left-0 top-0 bottom-0 w-1" />

            {vertical ? (
                <div className="flex flex-col h-full min-w-0 w-full">
                    <div className="flex items-center justify-between gap-1 mb-1">
                        <span className={cn('text-[11px] font-bold font-mono tabular-nums shrink-0', TONE.text)}>
                            <TimeRange start={start} end={end} separator=" - " />
                        </span>
                        <TradeLabel tradingStatus={tradingStatus} variant="icon" className={TONE.text} />
                    </div>
                    <RoleHeading
                        role={role}
                        className={cn('text-[13px] font-bold leading-tight break-words uppercase tracking-tight', TONE.text)}
                    />
                    {(height ?? 0) > DETAIL_HEIGHT && (
                        <div className="mt-auto pt-3 flex flex-col gap-1">
                            <div className="flex items-center gap-1.5 opacity-80">
                                <span className="w-1.5 h-1.5 rounded-full bg-current" />
                                <span className="text-[11px] font-bold uppercase tracking-[0.12em] truncate">{groupName}</span>
                            </div>
                            {subGroupName && (
                                <span className="pl-3 text-[11px] font-medium text-muted-foreground truncate uppercase tracking-wide">
                                    {subGroupName}
                                </span>
                            )}
                        </div>
                    )}
                </div>
            ) : (
                <div className="flex items-center gap-1.5 min-w-0 overflow-hidden w-full h-full">
                    {leading}
                    <span className={cn('text-[11px] font-bold font-mono tabular-nums shrink-0', TONE.text)}>
                        {showEndTime ? <TimeRange start={start} end={end} separator=" - " /> : clockText(start)}
                    </span>
                    <RoleHeading
                        role={role}
                        className={cn('text-[11px] font-bold truncate uppercase tracking-tight flex-1', TONE.text)}
                        // A row with extras is narrow enough to cut the role off: name it on hover.
                        title={roomy || undefined}
                    />
                    <TradeLabel tradingStatus={tradingStatus} variant="icon" className={TONE.text} />
                    {trailing && (
                        <div className="flex items-center gap-1.5 min-w-0 max-w-[45%] shrink-0" onClick={stop}>
                            {trailing}
                        </div>
                    )}
                </div>
            )}

            {overlay}
        </Root>
    );
};

export const ShiftTile = React.memo(ShiftTileImpl);
ShiftTile.displayName = 'ShiftTile';
