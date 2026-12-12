/**
 * The facts the summary card (`ShiftSummary`) shows, from each source shape.
 *
 * Phase 4 of the consolidation plan: My Roster's list card, the template
 * editor's row and the unfilled panel's card each read their own row. They are
 * one card now, so each source has one mapper here and the card only lays the
 * facts out. Times go through `shiftTimes`, like every other card.
 */
import type { TemplateShift } from '@/modules/templates/model/templates.types';
import type { tradeChipLabel } from '@/modules/rosters/domain/shift-action-lock';
import { shiftTimes, type ShiftRowLike } from './model';

type TradingStatus = Parameters<typeof tradeChipLabel>[0];

export interface ShiftSummaryFacts {
    role: string | null;
    remunerationLabel: string | null;
    /** A second line under the role (the shift's own name, or its sub-group). */
    subtitle: string | null;
    /** Venue calendar date, yyyy-MM-dd; null for a template shift. */
    date: string | null;
    start: string | null;
    end: string | null;
    /** Start to end, less the unpaid break. */
    netMinutes: number;
    paidBreakMinutes: number;
    unpaidBreakMinutes: number;
    employmentType: string | null;
    requiresFlexible: boolean;
    tradingStatus: TradingStatus | null;
}

const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value : null;

const count = (...values: unknown[]): number => {
    const n = values.find((v) => typeof v === 'number' && Number.isFinite(v));
    return typeof n === 'number' ? n : 0;
};

/** "Level 3" from a level number, a "Level 3" string, or a named level. */
function levelLabel(row: ShiftRowLike): string | null {
    const level = row.remuneration_level;
    const fromLevel = level === null || level === undefined || level === ''
        ? null
        : String(level).startsWith('Level') ? String(level) : `Level ${level}`;
    return text(row.remunerationLevelName)
        ?? text(row.remuneration_level_name)
        ?? fromLevel
        ?? text(row.remunerationLevel)
        ?? text(row.remuneration_levels?.name)
        ?? text(row.roles?.level_name);
}

export interface SummaryFromShiftOptions {
    /** Replaces the default second line (the shift's name when it differs from its role). */
    subtitle?: string | null;
    /** The basis to show when the shift names none (My Roster: the viewer's own). */
    employmentFallback?: string | null;
}

/** A shift row: My Roster's shifts, the unfilled list. */
export function summaryFromShift(row: ShiftRowLike, options: SummaryFromShiftOptions = {}): ShiftSummaryFacts {
    const times = shiftTimes({
        ...row,
        start_time: row.start_time || row.startTime,
        end_time: row.end_time || row.endTime,
    });
    const unpaid = count(row.unpaidBreakDuration, row.unpaid_break_minutes);
    const ownName = text(row.roleName) && text(row.name) !== text(row.roleName) ? text(row.name) : null;
    return {
        role: text(row.roleName) ?? text(row.roles?.name) ?? text(row.role) ?? text(row.name),
        remunerationLabel: levelLabel(row),
        subtitle: options.subtitle !== undefined ? text(options.subtitle) : ownName,
        date: text(row.shift_date),
        start: times.start,
        end: times.end,
        netMinutes: Math.max(0, times.lengthMinutes - unpaid),
        paidBreakMinutes: count(row.paidBreakDuration, row.paid_break_minutes),
        unpaidBreakMinutes: unpaid,
        employmentType: text(row.targetEmploymentType) ?? text(row.target_employment_type) ?? text(options.employmentFallback),
        requiresFlexible: Boolean(row.targetRequiresFlexible ?? row.target_requires_flexible),
        tradingStatus: text(row.trading_status) as TradingStatus | null,
    };
}

/** A template shift: no date, no trade. */
export function summaryFromTemplateShift(shift: TemplateShift): ShiftSummaryFacts {
    const times = shiftTimes({ start_time: shift.startTime, end_time: shift.endTime });
    const unpaid = shift.unpaidBreakDuration || 0;
    return {
        role: text(shift.roleName) ?? text(shift.name),
        remunerationLabel: text(shift.remunerationLevelName)
            ?? (shift.remunerationLevel ? `Level ${shift.remunerationLevel}` : null),
        subtitle: null,
        date: null,
        start: times.start,
        end: times.end,
        netMinutes: Math.max(0, times.lengthMinutes - unpaid),
        paidBreakMinutes: shift.paidBreakDuration || 0,
        unpaidBreakMinutes: unpaid,
        employmentType: text(shift.targetEmploymentType),
        requiresFlexible: Boolean(shift.targetRequiresFlexible),
        tradingStatus: null,
    };
}
