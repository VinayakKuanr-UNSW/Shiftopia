import { V8Hit, V8RuleEvaluator, V8Shift } from '../types';
import { resolveRuleCitation } from '../../registry/config-builders';
import { shiftStartDate } from '../utils/rest-gap';

/**
 * V8 Labour Rule: Full-Time One Shift Per Day (`FT_ONE_SHIFT_PER_DAY`)
 *
 * Mirrors `public.fn_shift_ft_one_per_day` (DB trigger) and the Add Shift
 * pre-check (`prevalidation.ts`): a shift targeted at full-time staff
 * (`target_employment_type === 'FT'`) may not share a calendar day with more
 * shifts than `config.ft_max_shifts_per_day` allows (1 under ICC & BCEC).
 *
 * Scoped to shifts carrying `target_employment_type === 'FT'` so it matches
 * the trigger's exact trigger condition (`NEW.target_employment_type = 'FT'`).
 */
export const ftOneShiftPerDayRule: V8RuleEvaluator = (ctx) => {
    const { shifts, config } = ctx;
    if (config.enabledRules?.['FT_ONE_SHIFT_PER_DAY'] === false) return [];

    const maxShifts = config.ft_max_shifts_per_day;
    if (maxShifts == null || maxShifts <= 0) return [];

    const byDay = new Map<string, V8Shift[]>();
    for (const s of shifts) {
        const day = shiftStartDate(s);
        if (!day) continue;
        const list = byDay.get(day) ?? [];
        list.push(s);
        byDay.set(day, list);
    }

    const hits: V8Hit[] = [];
    const cite = resolveRuleCitation(config, 'FT_ONE_SHIFT_PER_DAY');

    for (const [day, dayShifts] of byDay.entries()) {
        if (dayShifts.length <= maxShifts) continue;
        const hasFtCandidate = dayShifts.some(
            s => s.is_candidate !== false && s.target_employment_type === 'FT',
        );
        if (!hasFtCandidate) continue;

        hits.push({
            rule_id: 'FT_ONE_SHIFT_PER_DAY',
            rule_name: 'Full-Time One Shift Per Day',
            status: 'BLOCKING',
            summary: `Full-time employee exceeds ${maxShifts} shift(s) on ${day} (${dayShifts.length})`,
            details:
                `A full-time employee works at most ${maxShifts} shift(s) a day; a split shift is not permitted` +
                `${cite ? ` (${cite})` : ''}. This roster places ${dayShifts.length} shifts on ${day}.`,
            affected_shifts: dayShifts.map(s => s.id),
            blocking: true,
            ...(cite ? { citation: cite } : {}),
            calculation: {
                shift_count: dayShifts.length,
                max_shifts: maxShifts,
                date: day,
            },
        });
    }

    return hits;
};
