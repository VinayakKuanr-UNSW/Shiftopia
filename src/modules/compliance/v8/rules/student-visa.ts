import { V8RuleEvaluator } from '../types';
import { shiftDurationMinutes } from '../utils/time';

/**
 * V8 Rule: Student Visa 48h Fortnightly Limit
 * 
 * Enforces the Australian visa requirement that student visa holders
 * must not work more than 48 hours per rolling 14-day period.
 */
export const studentVisaRule: V8RuleEvaluator = (ctx) => {
    const { employee, shifts, config } = ctx;
    
    // Only applies to student visa holders.
    //
    // Reads the dedicated axis, not `contract_type`. The guard used to be
    // `contract_type !== 'STUDENT_VISA'`, which required an employment type to
    // be overwritten with a visa condition before this rule could fire — so it
    // fired only on the one path that did the overwrite, and only by erasing
    // the employee's real FT/PT/Casual type on the way. See V8ContractType.
    if (config.enabledRules?.['V8_STUDENT_VISA_LIMIT'] === false) return [];
    if (employee.is_student_visa !== true) return [];
    
    const limitHours = config.student_visa_fortnightly_limit;
    const windowDays = config.student_visa_window_days;
    if (windowDays <= 0) return [];
    
    const securityPaidBreak =
        employee.is_security_role === true
        && config.enabledRules?.['SHAPE_SECURITY_PAID_BREAK'] !== false;
    // 1. Build Daily Minutes Map (integer minutes avoid IEEE-754 float drift vs CP-SAT)
    const dailyMinutes = new Map<string, number>();
    for (const s of shifts) {
        const date = s.date || s.shift_date || '';
        // CRITICAL: Skip shifts with missing scheduling info to prevent crashes
        if (!date || !s.start_time || !s.end_time) continue;

        const breakMins = securityPaidBreak ? 0 : (s.unpaid_break_minutes || 0);
        const netMins = Math.max(0, shiftDurationMinutes(s.start_time, s.end_time) - breakMins);
        dailyMinutes.set(date, (dailyMinutes.get(date) || 0) + netMins);
    }
    
    const sortedDates = Array.from(dailyMinutes.keys()).sort();
    if (sortedDates.length === 0) return [];
    
    // 2. Scan 14-Day Rolling Windows
    const prefix = new Array<number>(sortedDates.length + 1).fill(0);
    for (let i = 0; i < sortedDates.length; i++) {
        prefix[i + 1] = prefix[i] + dailyMinutes.get(sortedDates[i])!;
    }
    
    let worstMinutes = 0;
    let worstStartDate = '';
    let worstEndDate = '';
    
    let startPtr = 0;
    for (let endIdx = 0; endIdx < sortedDates.length; endIdx++) {
        const endDateStr = sortedDates[endIdx];
        
        const d = new Date(endDateStr);
        d.setUTCDate(d.getUTCDate() - (windowDays - 1));
        const winStartDate = d.toISOString().split('T')[0];
        
        while (startPtr <= endIdx && sortedDates[startPtr] < winStartDate) {
            startPtr++;
        }
        
        const windowMinutes = prefix[endIdx + 1] - prefix[startPtr];
        if (windowMinutes > worstMinutes) {
            worstMinutes = windowMinutes;
            worstStartDate = winStartDate;
            worstEndDate = endDateStr;
        }
    }
    
    const limitMinutes = Math.round(limitHours * 60);
    if (worstMinutes <= limitMinutes) return [];
    const worstHours = worstMinutes / 60;
    
    return [{
        rule_id: 'V8_STUDENT_VISA_LIMIT',
        rule_name: 'Student Visa 48h Limit',
        status: 'BLOCKING',
        summary: `Exceeds ${limitHours}h visa limit (${worstHours.toFixed(1)}h)`,
        details: `Employee has worked ${worstHours.toFixed(1)}h in the ${windowDays}-day window from ${worstStartDate} to ${worstEndDate}, exceeding the ${limitHours}-hour student visa limit.`,
        affected_shifts: shifts.filter(s => {
            const d = s.date || s.shift_date || '';
            return d >= worstStartDate && d <= worstEndDate;
        }).map(s => s.id),
        blocking: true,
        calculation: {
            total_hours: worstHours,
            limit: limitHours,
            window_start: worstStartDate,
            window_end: worstEndDate
        }
    }];
};
