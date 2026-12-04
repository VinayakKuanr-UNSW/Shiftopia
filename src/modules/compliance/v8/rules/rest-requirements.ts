import { V8Hit, V8RuleEvaluator } from '../types';
import { resolveRuleCitation } from '../../registry/config-builders';
import {
    consecutivePairs,
    pairInvolvesMultiHire,
    shiftStartDate,
} from '../utils/rest-gap';
import { isSalariedShift } from '../utils/governing-contract';

/**
 * V8 Rule: Minimum Rest Gap (ICC EBA clause 40 — Breaks Between Shifts)
 *
 * Enforces the minimum rest period between "the completion of work on the one
 * day and the commencement of work on the next day". This is a CROSS-DAY
 * provision: two shifts that START on the same calendar day are NOT a rest-gap
 * concern — they are governed by the split-shift rule (clause 39) and the
 * spread-of-hours cap (clause 39.2). Same-day pairs are therefore skipped here.
 *
 * Configuration (from the organization's rule set, V8_MIN_REST_GAP):
 *   - `standard_rest_gap_minutes` is the set's minimum (ICC: 600, cl 40.1).
 *   - A caller may relax `min_rest_gap_minutes` below it (ICC cl 40.2: 8h by
 *     written mutual agreement); the hit then reports the 'relaxed' mode.
 *   - Multi-hire engagements need only `multi_hire_min_rest_minutes`
 *     regardless of the configured minimum (ICC cl 40.3 / 13.1(f)).
 */
export const minRestGapRule: V8RuleEvaluator = (ctx) => {
    const { shifts, config, employee } = ctx;

    const pairs = consecutivePairs(shifts);
    if (pairs.length === 0) return [];

    const violations: V8Hit[] = [];
    const mode = config.min_rest_gap_minutes < config.standard_rest_gap_minutes ? 'relaxed' : 'standard';

    for (const { a, b, gapMinutes, sameStartDay } of pairs) {
        // Clause 40 applies only BETWEEN days. Same-start-day pairs are a
        // split-shift / spread concern, not a rest-gap one.
        if (sameStartDay) continue;
        // Overlaps are owned by NO_OVERLAP; a negative gap is not "rest".
        if (gapMinutes < 0) continue;

        // Multi-hire engagements only require an 8h break (clause 40.3).
        const isMultiHire = pairInvolvesMultiHire(a, b);
        const requiredMinutes = isMultiHire
            ? Math.min(config.min_rest_gap_minutes, config.multi_hire_min_rest_minutes)
            : config.min_rest_gap_minutes;

        if (gapMinutes < requiredMinutes) {
            const gapHours = Math.round((gapMinutes / 60) * 10) / 10;
            // Advisory only when BOTH sides are worked outside the EBA: a
            // salaried manager resuming work on their casual engagement is
            // still owed the cl 40 break.
            const isSalaried = !!employee
                && isSalariedShift(employee, a) && isSalariedShift(employee, b);
            const restCite = resolveRuleCitation(
                config,
                'V8_MIN_REST_GAP',
                isMultiHire ? 'multi_hire' : mode === 'relaxed' ? 'agreement' : null,
            );
            const hit: V8Hit = {
                rule_id: 'V8_MIN_REST_GAP',
                rule_name: 'Minimum Rest Gap',
                status: 'BLOCKING',
                summary: `Insufficient rest between days (${gapHours}h)`,
                details:
                    `Only ${gapHours}h rest between the shift on ${shiftStartDate(a)} and the shift on ` +
                    `${shiftStartDate(b)}. Minimum required is ${requiredMinutes / 60}h` +
                    `${isMultiHire ? ' (multi-hire engagement)' : ''}.`,
                affected_shifts: [a.id, b.id],
                blocking: true,
                ...(restCite ? { citation: restCite } : {}),
                calculation: {
                    gap_minutes: gapMinutes,
                    gap_hours: gapHours,
                    required_minutes: requiredMinutes,
                    limit: requiredMinutes / 60,
                    rest_gap_mode: mode,
                    // Viz shape (MinRestGapViz): the violating gap sits AFTER
                    // shift a and BEFORE shift b.
                    prev_day_gap_hours: gapHours,
                    next_day_gap_hours: null,
                    shift_a: a.id,
                    shift_b: b.id,
                },
            };
            if (isSalaried) {
                hit.status = 'WARNING';
                hit.blocking = false;
                hit.summary = `Advisory: ${hit.summary}`;
                hit.details += ' Salaried staff are outside the agreement; rest gap is advisory.';
            }
            violations.push(hit);
        }
    }

    return violations;
};
