import { V8Config, V8Shift } from '../types';
import { mealBreakWindow, breakSpanMinutes } from '../../shape/evaluate';
import { shiftDurationMinutes } from './time';

/**
 * How long a shift's meal break is.
 *
 * Sums all scheduled break windows in `unpaid_breaks` when present, falling
 * back to `break_start`–`break_end`, then `unpaid_break_minutes` off Security,
 * and finally the Schedule 3 floor (the cl 36.1 minimum, once the cl 36.1
 * threshold is passed) on unhydrated Security shifts.
 *
 * Mirrors meal_break_minutes in internal.eba_check_assignment.
 */
export function mealBreakMinutes(
    shift: V8Shift,
    isSecurity: boolean,
    config: Pick<V8Config, 'daily_meal_break_threshold_minutes' | 'daily_meal_break_min_minutes' | 'enabledRules'>,
): number {
    if (Array.isArray(shift.unpaid_breaks) && shift.unpaid_breaks.length > 0) {
        let total = 0;
        let anyValid = false;
        for (const b of shift.unpaid_breaks) {
            const span = breakSpanMinutes(b.start, b.end);
            if (span !== null && span > 0) {
                total += span;
                anyValid = true;
            }
        }
        if (anyValid) return total;
    }
    const window = mealBreakWindow(shift.start_time, shift.break_start, shift.break_end);
    if (window) return Math.max(0, window.minutes);
    const securityPaidBreak = isSecurity && config.enabledRules?.['SHAPE_SECURITY_PAID_BREAK'] !== false;
    if (!securityPaidBreak) return shift.unpaid_break_minutes || 0;
    return shiftDurationMinutes(shift.start_time, shift.end_time) > config.daily_meal_break_threshold_minutes
        ? config.daily_meal_break_min_minutes
        : 0;
}
