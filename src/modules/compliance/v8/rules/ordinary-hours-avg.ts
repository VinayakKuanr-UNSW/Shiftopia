import { V8Hit, V8RuleEvaluator } from '../types';
import { shiftDurationMinutes } from '../utils/time';
import {
    cycleBoundsFor,
    cycleIndexFor,
    normaliseCycleAnchor,
} from '../../ordinary-hours-cycle';
import { resolveRuleCitation } from '../../registry/config-builders';

/**
 * V8 Rule: Ordinary Hours Averaging (ICC EBA cl. 35)
 *
 * Policy (locked 2026-07-05, aligned with the CP-SAT scheduler):
 *   • HARD CAP (BLOCKING): the declared work cycle — default 4 weeks / 152h
 *     (38h/week averaged). This is the only blocking limit, matching the EBA's
 *     "average of 38 ordinary hours per week … over a work cycle of up to four
 *     (4) weeks" and the solver's single 28-day constraint.
 *   • PEAK (WARNING): a 7/14/21-day window whose average exceeds 38h/week. This
 *     is lawful when it averages out over the full cycle (cl. 35.1(a)), so it is
 *     surfaced as a warning, never a block.
 *   • CONTRACTED (WARNING): rostering a PT/flexi above their contracted weekly
 *     hours is permitted by written agreement at ordinary rates (cl. 12.3(d)),
 *     so it is a warning — NOT a block on the contracted figure.
 *
 * Casuals are IN SCOPE: cl 35.4(a) caps their ordinary hours in the same words
 * as full-timers'. They default to the four-week rung, having no clause that
 * declares a cycle length of their own.
 *
 * Full-Time SECURITY (EBA Schedule 3 §3) is a discriminated exception: they
 * run a 42h/week average (38 ordinary + 4 "reasonable additional") over an
 * 8-week rotating cycle, not the general 38h/4-week structure — audit H-5.
 * Part-time/casual event security (Sch 3 §5) are unaffected; they use the
 * general structure like any other PT/casual employee.
 */
export const ordinaryHoursAvgRule: V8RuleEvaluator = (ctx) => {
    const { employee, shifts, config } = ctx;

    // NO CASUAL EXEMPTION. cl 35.4(a) states the ordinary-hours ladder for
    // casuals in the same words 35.1(a) uses for full-timers — "will not exceed
    // an average of 38 ordinary hours per week within work cycles based on the
    // following: 38 / 76 / 114 / 152". The 2026-07-05 exemption was a fix for
    // the WRONG divergence: the wall of false badges it removed came from
    // applying every rung of the ladder as a rolling window, not from casuals
    // being in scope. Now that the cap is one declared, anchored cycle, they
    // belong in it.
    //
    // Casuals have no clause declaring a cycle LENGTH (there is no 12.5
    // counterpart to 12.2(b)), so they default to the four-week rung — the most
    // permissive the Agreement enumerates, and consistent with "up to four (4)
    // weeks" everywhere else.

    const isFtSecurity = !!employee.is_security_role && employee.contract_type === 'FULL_TIME';

    // 1. Daily net rostered hours, attributed to the shift's start date.
    //
    // EVERY rostered shift counts, and there is deliberately no per-shift
    // "is this ordinary?" flag to skip on. There used to be one. It could
    // never be false: it lived on no table and in no generated row type, so
    // all twelve producers wrote a literal `true` into a required field and
    // the guard's false branch was unreachable.
    //
    // It is also the wrong shape. Under cl 42 the 38th and 39th hour of a
    // week can fall inside the SAME shift, so "ordinary" is a property of
    // hours within a period, not of a shift. The pay engine already models it
    // that way -- gross-pay.types.ts splits each shift into ordinaryHours and
    // overtimeHours "post weekly-OT reclass".
    //
    // The two layers answer different questions and must not share a flag.
    // Compliance runs at ROSTERING time over planned hours: does this roster
    // plan to exceed the ordinary-hours ceiling? Counting everything is the
    // correct answer to that. Payroll runs POST-HOC over worked hours and
    // reclassifies the excess at cl 42 rates. Re-introducing a boolean here
    // would make this the fourth rival definition of overtime in the codebase.
    // Integer minutes throughout to guarantee exact bit-for-bit parity with the
    // CP-SAT solver (e.g. 10 × 456m = 4560m = 76.0h exact; summing 456/60 in
    // IEEE-754 floats yields 76.00000000000001 > 76 and triggers false warnings).
    const securityPaidBreak =
        employee.is_security_role === true
        && config.enabledRules?.['SHAPE_SECURITY_PAID_BREAK'] !== false;
    const dailyMinutes = new Map<string, number>();
    for (const s of shifts) {
        const dateStr = s.date || s.shift_date || '';
        if (!dateStr || !s.start_time || !s.end_time) continue; // skip malformed

        const breakMins = securityPaidBreak ? 0 : (s.unpaid_break_minutes || 0);
        const netMins = Math.max(0, shiftDurationMinutes(s.start_time, s.end_time) - breakMins);
        dailyMinutes.set(dateStr, (dailyMinutes.get(dateStr) || 0) + netMins);
    }

    const sortedDates = Array.from(dailyMinutes.keys()).sort();
    if (sortedDates.length === 0) return [];

    // 2. Prefix sums in integer minutes for O(1) window totals.
    const prefix = new Array<number>(sortedDates.length + 1).fill(0);
    for (let i = 0; i < sortedDates.length; i++) {
        prefix[i + 1] = prefix[i] + dailyMinutes.get(sortedDates[i])!;
    }

    // Worst (max) total over any rolling window of `winSize` calendar days.
    const worstWindow = (winSize: number): { mins: number; hours: number; start: string; end: string } => {
        let worst = { mins: 0, hours: 0, start: '', end: '' };
        for (let endIdx = 0; endIdx < sortedDates.length; endIdx++) {
            const endDateStr = sortedDates[endIdx];
            const d = new Date(endDateStr);
            d.setUTCDate(d.getUTCDate() - (winSize - 1));
            const winStart = d.toISOString().split('T')[0];

            let ptr = 0;
            while (ptr <= endIdx && sortedDates[ptr] < winStart) ptr++;

            const windowMins = prefix[endIdx + 1] - prefix[ptr];
            if (windowMins > worst.mins) {
                worst = { mins: windowMins, hours: windowMins / 60, start: winStart, end: endDateStr };
            }
        }
        return worst;
    };

    const shiftsInRange = (start: string, end: string) =>
        shifts.filter(s => {
            const d = s.date || s.shift_date || '';
            return d >= start && d <= end;
        }).map(s => s.id);

    // Sch 3 §3 — Full-Time Security: 42h/week over an 8-week cycle instead
    // of the general 38h/week over a 4-week cycle.
    const weeklyLimit = isFtSecurity ? config.security_ord_avg_weekly_limit : config.ord_avg_weekly_limit;
    // The general population's cycle is DECLARED per engagement — cl 35.x(a) is a
    // disjunction over "a work cycle of up to four (4) weeks" (cl 12.2(b)), not
    // four caps at once. Full-time security instead run Schedule 3 §3.1's fixed
    // eight-week even-time cycle, which §1.1 makes prevail. The config value
    // survives only as the fallback for a context built without a contract read.
    const cycleWeeks = isFtSecurity
        ? config.security_ord_avg_cycle_weeks
        : (employee.ordinary_hours_cycle_weeks ?? config.ord_avg_cycle_weeks);
    const cycleAnchor = normaliseCycleAnchor(employee.ordinary_hours_cycle_anchor);
    const cycleDays = cycleWeeks * 7;                  // 28 general / 56 security
    const cycleLimit = cycleWeeks * weeklyLimit;       // 152h general / 336h security

    // 3. HARD CAP — the declared work cycle, ANCHORED rather than rolling.
    //
    // cl 35.x(a) caps the CYCLE. A rolling window instead caps every N
    // consecutive days, which is strictly stricter: it sums across a cycle
    // boundary and reports a breach on a roster that satisfies both cycles it
    // straddles. cl 42.6 ("during the work cycle") and cl 35.1(e) ("during each
    // work cycle") both presuppose a period with edges, so the hours are bucketed
    // by which cycle each date falls in and each bucket tested on its own.
    //
    // A bucket at the edge of the loaded window is PARTIAL, and therefore only
    // ever under-counts. That is the safe direction: a partial cycle can miss a
    // breach that the next evaluation catches, where a rolling window invents one
    // that never existed.
    if (config.enabledRules?.['V8_ORD_HOURS_AVG'] !== false && cycleWeeks > 0) {
        const byCycle = new Map<number, { mins: number; anyDate: string }>();
        for (const [dateStr, mins] of dailyMinutes) {
            const idx = cycleIndexFor(dateStr, cycleAnchor, cycleWeeks);
            const bucket = byCycle.get(idx);
            if (bucket) bucket.mins += mins;
            else byCycle.set(idx, { mins, anyDate: dateStr });
        }

        let worstCycle: { mins: number; anyDate: string } | null = null;
        for (const bucket of byCycle.values()) {
            if (!worstCycle || bucket.mins > worstCycle.mins) worstCycle = bucket;
        }

        const cycleLimitMins = Math.round(cycleLimit * 60);
        if (worstCycle && worstCycle.mins > cycleLimitMins) {
            const bounds = cycleBoundsFor(worstCycle.anyDate, cycleAnchor, cycleWeeks);
            const cycle = {
                hours: worstCycle.mins / 60,
                start: bounds.start,
                end: bounds.endInclusive,
            };
            const avg = cycle.hours / cycleWeeks;
            const avgCite = resolveRuleCitation(config, 'V8_ORD_HOURS_AVG', isFtSecurity ? 'security' : null);
            return [{
                rule_id: 'V8_ORD_HOURS_AVG',
                rule_name: 'Ordinary Hours Averaging',
                status: 'BLOCKING',
                summary: `Exceeds ${cycleLimit.toFixed(0)}h over the ${cycleWeeks}-week cycle`,
                details:
                    `Employee worked ${cycle.hours.toFixed(1)}h in the ${cycleDays}-day window from ` +
                    `${cycle.start} to ${cycle.end} — an average of ${avg.toFixed(1)}h/week, over the ` +
                    `${weeklyLimit}h/week ordinary-hours ceiling${avgCite ? ` (${avgCite})` : ''}.`,
                affected_shifts: shiftsInRange(cycle.start, cycle.end),
                blocking: true,
                ...(avgCite ? { citation: avgCite } : {}),
                calculation: {
                    total_hours: cycle.hours,
                    limit: cycleLimit,
                    average: avg,
                    window_days: cycleDays,
                    window_start: cycle.start,
                    window_end: cycle.end,
                },
            }];
        }
    }

    const hits: V8Hit[] = [];

    // 4. PEAK (WARNING) — the worst short-window rate above 38h/week.
    let worstPeak: { winSize: number; hours: number; rate: number; start: string; end: string } | null = null;
    if (config.enabledRules?.['V8_ORD_HOURS_PEAK'] !== false && weeklyLimit > 0) {
        for (const winSize of config.ord_peak_window_days) {
            const w = worstWindow(winSize);
            const limitMins = Math.round((winSize / 7) * weeklyLimit * 60);
            if (w.mins > limitMins) {
                const rate = w.hours / (winSize / 7);
                if (!worstPeak || rate > worstPeak.rate) {
                    worstPeak = { winSize, hours: w.hours, rate, start: w.start, end: w.end };
                }
            }
        }
    }
    if (worstPeak) {
        const peakCite = resolveRuleCitation(config, 'V8_ORD_HOURS_PEAK');
        hits.push({
            rule_id: 'V8_ORD_HOURS_PEAK',
            rule_name: 'Ordinary Hours Peak',
            status: 'WARNING',
            summary: `Sustained ${worstPeak.rate.toFixed(1)}h/week over ${worstPeak.winSize} days`,
            details:
                `Employee averaged ${worstPeak.rate.toFixed(1)}h/week over the ${worstPeak.winSize}-day window ` +
                `${worstPeak.start}–${worstPeak.end}, above the ${weeklyLimit}h/week ordinary-hours rate. ` +
                `Permitted if it averages out across the ${cycleWeeks}-week cycle${peakCite ? ` (${peakCite})` : ''}.`,
            affected_shifts: shiftsInRange(worstPeak.start, worstPeak.end),
            blocking: false,
            ...(peakCite ? { citation: peakCite } : {}),
            calculation: {
                total_hours: worstPeak.hours,
                average: worstPeak.rate,
                window_days: worstPeak.winSize,
                window_start: worstPeak.start,
                window_end: worstPeak.end,
                limit: (worstPeak.winSize / 7) * weeklyLimit,
            },
        });
    }

    // 5. CONTRACTED (WARNING) — above the employee's contracted weekly hours.
    const contracted = employee.contracted_weekly_hours;
    const windowDays = config.ord_contracted_window_days;
    if (
        config.enabledRules?.['V8_ORD_HOURS_CONTRACTED'] !== false
        && windowDays > 0
        && contracted && contracted > 0 && contracted < weeklyLimit
    ) {
        const w7 = worstWindow(windowDays);
        if (w7.mins > Math.round(contracted * 60 * (windowDays / 7))) {
            const contractedCite = resolveRuleCitation(config, 'V8_ORD_HOURS_CONTRACTED');
            hits.push({
                rule_id: 'V8_ORD_HOURS_CONTRACTED',
                rule_name: 'Above Contracted Hours',
                status: 'WARNING',
                summary: `Above contracted ${contracted}h/week (${w7.hours.toFixed(1)}h peak)`,
                details:
                    `Employee is rostered ${w7.hours.toFixed(1)}h in the ${windowDays}-day window ${w7.start}–${w7.end}, ` +
                    `above their contracted ${contracted}h/week. Additional hours are permitted by written ` +
                    `agreement at ordinary rates${contractedCite ? ` (${contractedCite})` : ''}.`,
                affected_shifts: shiftsInRange(w7.start, w7.end),
                blocking: false,
                ...(contractedCite ? { citation: contractedCite } : {}),
                calculation: {
                    total_hours: w7.hours,
                    contracted_weekly_hours: contracted,
                    window_days: windowDays,
                    window_start: w7.start,
                    window_end: w7.end,
                },
            });
        }
    }

    return hits;
};
