import { V8Hit, V8RuleEvaluator } from '../types';
import { resolveRuleCitation } from '../../registry/config-builders';
import { shiftDurationMinutes } from '../utils/time';

/**
 * V8 Rule: Maximum Daily Hours
 *
 * Prevents employees from working more than 12 hours in a single calendar day.
 *
 * Measured on NET minutes — gross span minus the unpaid meal break (locked
 * 2026-08-15). This rule previously counted gross, so an employee could be
 * blocked at 12h of which 30 minutes were an unpaid break they were not being
 * paid for and not working through. Net is now the universal measure across the
 * shape layer and this engine; the two must agree or a shift can pass one and
 * breach the other.
 */
export const maxDailyHoursRule: V8RuleEvaluator = (ctx) => {
    const { employee, shifts, config } = ctx;
    if (config.enabledRules?.['V8_MAX_DAILY_HOURS'] === false) return [];

    const securityPaidBreak =
        employee.is_security_role === true
        && config.enabledRules?.['SHAPE_SECURITY_PAID_BREAK'] !== false;

    const dailyMinutes = new Map<string, number>();

    for (const s of shifts) {
        const date = s.date || s.shift_date || '';
        const breakMins = securityPaidBreak ? 0 : (s.unpaid_break_minutes || 0);
        const totalMins = Math.max(
            0,
            shiftDurationMinutes(s.start_time, s.end_time) - breakMins,
        );
        dailyMinutes.set(date, (dailyMinutes.get(date) || 0) + totalMins);
    }
    
    const violations: V8Hit[] = [];
    const limitHours = employee.is_security_role
        ? config.security_max_daily_hours
        : config.max_daily_hours;
    const limitMins = limitHours * 60;
    
    const dailyCite = resolveRuleCitation(
        config,
        'V8_MAX_DAILY_HOURS',
        employee.is_security_role ? 'security' : null,
    );
    for (const [date, mins] of dailyMinutes.entries()) {
        if (mins > limitMins) {
            violations.push({
                rule_id: 'V8_MAX_DAILY_HOURS',
                rule_name: 'Maximum Daily Hours',
                status: 'BLOCKING',
                summary: `Exceeds ${limitHours}h daily limit`,
                details: `Employee worked ${(mins / 60).toFixed(1)}h on ${date}, exceeding the ${limitHours}h cap${dailyCite ? ` (${dailyCite})` : ''}.`,
                affected_shifts: shifts.filter(s => (s.date || s.shift_date) === date).map(s => s.id),
                blocking: true,
                ...(dailyCite ? { citation: dailyCite } : {}),
                calculation: {
                    total_minutes: mins,
                    limit_minutes: limitMins,
                    date
                }
            });
        }
    }
    
    return violations;
};
