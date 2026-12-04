import { V8Hit, V8RuleEvaluator } from '../types';
import { resolveRuleCitation } from '../../registry/config-builders';
import { consecutivePairs, shiftStartDate } from '../utils/rest-gap';
import { isSalariedShift } from '../utils/governing-contract';

/**
 * V8 Rule: Split Shift (ICC EBA clause 39)
 *
 * A split shift is where a Team Member works their ordinary hours in one day
 * in two parts (definition 7.14) with "no more than a three (3) hour gap
 * between each engagement" (clause 39.4).
 *
 * Applicability:
 *   - Part-time & flexible part-time ONLY (clause 39.1).
 *   - Excludes casuals (clause 28.4 — no split-shift allowance for casuals).
 *     Their two-engagements case is governed by cl 35.4(f), which caps them at
 *     two per day, and by the 12h daily WORKED ceiling — NOT by the cl 39.2
 *     spread cap, which reaches only the split-shift structure they are
 *     excluded from.
 *   - Excludes multi-hire engagements (clause 39.4).
 *
 * This rule enforces the 3h maximum gap as a WARNING (not blocking): a larger
 * intraday gap means the pairing is not a compliant split-shift structure, but
 * the EBA does not expressly prohibit it — the hard 12h spread cap
 * (V8_SPLIT_SHIFT_SPREAD, clause 39.2) remains the blocking limit. That rule
 * gates on the same PT/FPT scope as this one; the two are limbs of a single
 * provision and must not diverge on who they reach. A compliant
 * (≤3h) split shift produces no hit; the Split Shift Allowance ($11.13/shift,
 * Schedule 2) that attaches to it is a payroll concern handled downstream.
 */

export const splitShiftRule: V8RuleEvaluator = (ctx) => {
    const { shifts, employee, config } = ctx;

    // Split shifts apply only to part-time & flexible part-time (clause 39.1).
    const eligible =
        employee.contract_type === 'PART_TIME' ||
        employee.contract_type === 'FLEXI_PART_TIME';
    if (!eligible) return [];

    const hits: V8Hit[] = [];

    for (const { a, b, gapMinutes, sameStartDay } of consecutivePairs(shifts)) {
        if (!sameStartDay) continue;                                    // cross-day → rest-gap rule owns it
        if (gapMinutes < 0) continue;                                   // overlap → NO_OVERLAP owns it
        if (a.shift_type === 'MULTI_HIRE' || b.shift_type === 'MULTI_HIRE') continue; // clause 39.4
        // Never re-flag pure committed history — only when the current
        // operation touches at least one side of the pair.
        if (a.is_candidate === false && b.is_candidate === false) continue;
        // Salaried engagements are outside the EBA (cl 2.2) — but only a pair
        // worked entirely under salary is; one EBA side keeps the rule.
        if (isSalariedShift(employee, a) && isSalariedShift(employee, b)) continue;
        if (gapMinutes <= config.split_shift_max_gap_minutes) continue;        // compliant split shift → allowance (payroll)

        const gapHours = Math.round((gapMinutes / 60) * 10) / 10;
        const splitCite = resolveRuleCitation(config, 'V8_SPLIT_SHIFT');
        const spreadCite = resolveRuleCitation(config, 'V8_SPLIT_SHIFT_SPREAD');
        hits.push({
            rule_id: 'V8_SPLIT_SHIFT',
            rule_name: 'Split Shift',
            status: 'WARNING',
            summary: `Split-shift gap exceeds ${config.split_shift_max_gap_minutes / 60}h (${gapHours}h)`,
            details:
                `The ${gapHours}h gap between the two engagements on ${shiftStartDate(a)} exceeds the ` +
                `${config.split_shift_max_gap_minutes / 60}h maximum for a compliant split shift${splitCite ? ` (${splitCite})` : ''}. The ${config.split_shift_spread_limit_minutes / 60}h spread cap` +
                `${spreadCite ? ` (${spreadCite})` : ''} still applies as the hard limit.`,
            affected_shifts: [a.id, b.id],
            blocking: false,
            ...(splitCite ? { citation: splitCite } : {}),
            calculation: {
                gap_minutes: gapMinutes,
                gap_hours: gapHours,
                max_gap_minutes: config.split_shift_max_gap_minutes,
                is_split_shift: false,
            },
        });
    }

    return hits;
};
