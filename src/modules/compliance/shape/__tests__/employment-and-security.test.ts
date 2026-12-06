import { describe, it, expect } from 'vitest';
import { evaluateShiftShape as evaluateShiftShapeWith, requiredMinEngagementMinutes as requiredMinEngagementWith } from '../evaluate';
import type { ShapeConfig, ShapeInput, ShapeResult } from '../types';
import { ICC_SHAPE_CONFIG, iccShapeConfig } from '@/modules/compliance/testing';

// The engines take the organization's rule set; these tests are about ICC's.
const evaluateShiftShape = (input: ShapeInput, overrides: Partial<ShapeConfig> = {}) =>
    evaluateShiftShapeWith(input, iccShapeConfig(overrides));
const requiredMinEngagementMinutes = (input: Parameters<typeof requiredMinEngagementWith>[0]) =>
    requiredMinEngagementWith(input, ICC_SHAPE_CONFIG);

/**
 * Phase 4: the shape layer learns the second employment axis, and Schedule 3.
 *
 * Two corrections, both of the same kind — the layer was applying one rule to
 * populations the agreement treats differently.
 *
 *   1. cl 12.3(e) gives PLAIN part-time a flat three hours with no exceptions.
 *      The 2h training and 4h Sunday concessions are cl 12.4(c) (flexible
 *      part-time) and cl 12.5(c) (casual) only. Because `ShapeEmploymentTarget`
 *      is three-valued, the layer could not tell PT from FPT and granted PT
 *      concessions it is not owed.
 *
 *   2. Security meal breaks are PAID (Sch 3 §3.2(a), §5.3(a),(c)), and Sch 3
 *      §1.1 makes the schedule prevail. Subtracting a paid break from working
 *      time understates the shift.
 *
 * FPT is expressed as `'PT'` + `target_requires_flexible`, matching the column,
 * the DB CHECK and the solver's collapse table — not a fourth enum member.
 */

const PH = '2026-12-25';   // Christmas Day
const SUN = '2026-08-16';  // a Sunday
const MON = '2026-08-17';

function shift(over: Partial<ShapeInput> = {}): ShapeInput {
    return {
        shift_date: MON,
        start_time: '09:00',
        end_time: '12:00',
        unpaid_break_minutes: 0,
        paid_break_minutes: 0,
        target_employment_type: 'Casual',
        ...over,
    };
}

const has = (r: ShapeResult, id: string) => r.hits.some(h => h.rule_id === id);

/** A 30-minute meal break at noon. */
const window = { break_start: '12:00', break_end: '12:30' };

describe('minimum engagement is scoped to the employment type', () => {
    it('gives plain part-time a flat 3h with no training concession', () => {
        // cl 12.3(e) has no exceptions of any kind.
        expect(requiredMinEngagementMinutes({ target: 'PT', isTraining: true }).requiredMins).toBe(180);
        expect(requiredMinEngagementMinutes({ target: 'PT', isSunday: true }).requiredMins).toBe(180);
    });

    it('gives flexible part-time the cl 12.4(c) concessions', () => {
        const flex = { target: 'PT' as const, isFlexible: true };
        expect(requiredMinEngagementMinutes({ ...flex, isTraining: true }).requiredMins).toBe(120);
        expect(requiredMinEngagementMinutes({ ...flex, isSunday: true }).requiredMins).toBe(240);
        expect(requiredMinEngagementMinutes(flex).requiredMins).toBe(180);
    });

    it('gives casual the cl 12.5(c) concessions', () => {
        expect(requiredMinEngagementMinutes({ target: 'Casual', isTraining: true }).requiredMins).toBe(120);
        expect(requiredMinEngagementMinutes({ target: 'Casual', isSunday: true }).requiredMins).toBe(240);
    });

    it('blocks a 2h part-time training shift that used to be accepted', () => {
        const pt = evaluateShiftShape(shift({
            target_employment_type: 'PT', is_training: true, end_time: '11:00',
        }));
        expect(has(pt, 'SHAPE_MIN_ENGAGEMENT')).toBe(true);

        // The same shift for a flexible part-timer is lawful at 2h.
        const fpt = evaluateShiftShape(shift({
            target_employment_type: 'PT', target_requires_flexible: true,
            is_training: true, end_time: '11:00',
        }));
        expect(has(fpt, 'SHAPE_MIN_ENGAGEMENT')).toBe(false);
    });

    it('accepts a 3h part-time Sunday shift that used to be blocked', () => {
        // cl 12.3(e) grants PT no Sunday uplift, so 3h is lawful. The old table
        // applied the casual 4h tier to everyone and refused this.
        const r = evaluateShiftShape(shift({ shift_date: SUN, target_employment_type: 'PT' }));
        expect(has(r, 'SHAPE_MIN_ENGAGEMENT')).toBe(false);
        expect(r.passed).toBe(true);
    });
});

describe('the public holiday floor is universal (cl 56.2)', () => {
    it('requires 4h of every non-full-time type', () => {
        for (const target of ['PT', 'Casual'] as const) {
            const r = evaluateShiftShape(shift({ shift_date: PH, target_employment_type: target }));
            const hit = r.hits.find(h => h.rule_id === 'SHAPE_MIN_ENGAGEMENT');
            expect(hit, `${target} on a public holiday`).toBeDefined();
            expect(hit!.citation).toBe('ICC EBA cl 56.2');
            expect(hit!.calculation?.is_public_holiday).toBe(true);
        }
    });

    it('overrides the training concession', () => {
        // The old tier table let training win over the public-holiday uplift and
        // accepted 2h. cl 56.2 is unqualified — four hours, training or not.
        const r = evaluateShiftShape(shift({
            shift_date: PH, target_employment_type: 'Casual',
            is_training: true, end_time: '11:00',
        }));
        const hit = r.hits.find(h => h.rule_id === 'SHAPE_MIN_ENGAGEMENT');
        expect(hit).toBeDefined();
        expect(hit!.calculation?.required_minutes).toBe(240);
        expect(hit!.citation).toBe('ICC EBA cl 56.2');
        expect(r.passed).toBe(false);
    });

    it('passes a 4h public holiday shift', () => {
        const r = evaluateShiftShape(shift({ shift_date: PH, end_time: '13:00' }));
        expect(has(r, 'SHAPE_MIN_ENGAGEMENT')).toBe(false);
    });

    it('stays silent for full-time, whose 7.6h floor is already higher', () => {
        const r = evaluateShiftShape(shift({
            shift_date: PH, target_employment_type: 'FT',
            start_time: '09:00', end_time: '17:00', unpaid_break_minutes: 24,
        }));
        expect(has(r, 'SHAPE_MIN_ENGAGEMENT')).toBe(false);
    });
});

describe('security meal breaks are paid (EBA Schedule 3)', () => {
    it('does not deduct a paid break from working time', () => {
        // 09:00–17:00 with a 30m break. For non-security that is 7.5h net; for
        // security the break is paid, so the shift is 8h of working time.
        const civilian = evaluateShiftShape(shift({
            end_time: '17:00', ...window, unpaid_break_minutes: 30,
        }));
        expect(civilian.net_minutes).toBe(450);

        const security = evaluateShiftShape(shift({
            end_time: '17:00', ...window, is_security: true,
        }));
        expect(security.net_minutes).toBe(480);
    });

    it('satisfies the meal-break requirement from the window, deducting nothing', () => {
        const r = evaluateShiftShape(shift({
            end_time: '17:00', ...window, paid_break_minutes: 30, is_security: true,
        }));
        expect(has(r, 'SHAPE_MEAL_BREAK')).toBe(false);
        expect(has(r, 'SHAPE_BREAK_WINDOW')).toBe(false);
        expect(r.passed).toBe(true);
    });

    it('still requires a window when none is set', () => {
        const r = evaluateShiftShape(shift({ end_time: '17:00', is_security: true }));
        const hit = r.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')!;
        expect(hit.field).toBe('break_start');
        expect(hit.details).toContain('paid meal break');
    });

    it('rejects an unpaid break on a security shift', () => {
        // Schedule 3 makes the break paid, so an unpaid one is both a breach and
        // a silent mis-measurement — net ignores it.
        const r = evaluateShiftShape(shift({
            end_time: '17:00', ...window, unpaid_break_minutes: 30, paid_break_minutes: 30,
            is_security: true,
        }));
        expect(has(r, 'SHAPE_SECURITY_PAID_BREAK')).toBe(true);
        expect(r.passed).toBe(false);
    });

    it('keeps the rest pauses in the paid field and the meal break in the window', () => {
        // The paid field used to be a POOL — meal break plus pauses — that the
        // evaluator had to split. A 9h security shift now owes 30m of pauses in
        // the paid field (cl 37.1 + 37.2) and its meal break in the window.
        const short = evaluateShiftShape(shift({
            start_time: '08:00', end_time: '17:00', ...window, paid_break_minutes: 15, is_security: true,
        }));
        expect(has(short, 'SHAPE_REST_PAUSES')).toBe(true);
        expect(short.hits.find(h => h.rule_id === 'SHAPE_REST_PAUSES')?.calculation?.reason).toBe('tier2');

        const full = evaluateShiftShape(shift({
            start_time: '08:00', end_time: '17:00', ...window, paid_break_minutes: 30, is_security: true,
        }));
        expect(has(full, 'SHAPE_REST_PAUSES')).toBe(false);
        expect(has(full, 'SHAPE_MEAL_BREAK')).toBe(false);
    });

    it('needs no meal break on a shift too short to owe one', () => {
        const r = evaluateShiftShape(shift({
            start_time: '08:00', end_time: '12:00', paid_break_minutes: 15, is_security: true,
        }));
        expect(has(r, 'SHAPE_MEAL_BREAK')).toBe(false);
        expect(has(r, 'SHAPE_REST_PAUSES')).toBe(false);
        expect(r.passed).toBe(true);
    });
});

describe('Schedule 3 sets two meal-break entitlements, not one', () => {
    it('gives full-time security a flat 30 minutes (§3.2(a))', () => {
        // "shall be entitled to a paid meal break of 30 minutes" — one number,
        // not a range. The 12-hour continuous roster of §3.1(a) is built on it.
        const ok = evaluateShiftShape(shift({
            target_employment_type: 'FT', is_security: true,
            start_time: '06:00', end_time: '18:00', break_start: '11:00', break_end: '11:30', paid_break_minutes: 30,
        }));
        expect(ok.hits.filter(h => h.blocking)).toEqual([]);
        expect(ok.net_minutes).toBe(720);   // a lawful 12h security shift

        const long = evaluateShiftShape(shift({
            target_employment_type: 'FT', is_security: true,
            start_time: '06:00', end_time: '18:00', break_start: '11:00', break_end: '11:45', paid_break_minutes: 30,
        }));
        expect(long.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK_CEILING')?.summary).toContain('30m maximum');
    });

    it('names §3.2(a) for full-time security and §5.3(a) for event security', () => {
        const ft = evaluateShiftShape(shift({
            target_employment_type: 'FT', is_security: true,
            start_time: '06:00', end_time: '18:00', paid_break_minutes: 0,
        }));
        expect(ft.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')!.details)
            .toContain('Sch 3 §3.2(a)');
        expect(ft.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')!.details)
            .toContain('30 minutes');

        const casual = evaluateShiftShape(shift({
            target_employment_type: 'Casual', is_security: true,
            end_time: '17:00', paid_break_minutes: 0,
        }));
        expect(casual.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')!.details)
            .toContain('Sch 3 §5.3(a)');
        expect(casual.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')!.details)
            .toContain('not less than 30 and not more than 60');
    });

    it('never mistakes generous rest pauses for an over-long meal break', () => {
        // While the paid field pooled meal and pauses, 75m on a 12h shift (30m
        // meal + 45m of pauses) read as an over-long meal break. The window is
        // the meal break alone, so the pauses cannot be counted against it.
        const r = evaluateShiftShape(shift({
            target_employment_type: 'FT', is_security: true,
            start_time: '06:00', end_time: '18:00', break_start: '11:00', break_end: '11:30', paid_break_minutes: 75,
        }));
        expect(r.hits.map(h => h.rule_id)).not.toContain('SHAPE_MEAL_BREAK_CEILING');
        expect(r.passed).toBe(true);
    });

    it('caps an unpaid meal break at 60 minutes (cl 36.1)', () => {
        const r = evaluateShiftShape(shift({
            end_time: '18:00', break_start: '12:00', break_end: '13:30', unpaid_break_minutes: 90, paid_break_minutes: 30,
        }));
        expect(r.hits.map(h => h.rule_id)).toContain('SHAPE_MEAL_BREAK_CEILING');
    });

    it('accepts the Schedule 3 §3.1(a) twelve-hour continuous shift', () => {
        // §3.1(a) mandates a "12 hour continuous eight (8) week shift roster",
        // so the 12h ceiling must be inclusive or the schedule's own roster
        // pattern would be unbuildable.
        const r = evaluateShiftShape(shift({
            target_employment_type: 'FT', is_security: true,
            start_time: '18:00', end_time: '06:00', break_start: '23:00', break_end: '23:30', paid_break_minutes: 30,
        }));
        expect(r.net_minutes).toBe(720);
        expect(r.hits.map(h => h.rule_id)).not.toContain('SHAPE_MAX_DURATION');
    });
});
