import { describe, it, expect } from 'vitest';
import { readMigrationFile } from '@/test/migrations';
import { requiredMinEngagementMinutes as requiredMinEngagementWith } from '../evaluate';
import { ICC_SHAPE_CONFIG } from '@/modules/compliance/testing';

// The engines take the organization's rule set; these tests are about ICC's.
const requiredMinEngagementMinutes = (input: Parameters<typeof requiredMinEngagementWith>[0]) =>
    requiredMinEngagementWith(input, ICC_SHAPE_CONFIG);

/**
 * The database backstop must never be STRICTER than the shape layer.
 *
 * `shifts` and `template_shifts` carry a row-level guard mirroring the shape
 * rules, so a write that bypasses the client gates — psql, a SECURITY DEFINER
 * RPC, a future code path that forgets to call them — still cannot mint a
 * flagrantly unlawful shift. It began as CHECK constraints; compliance Phase 2
 * moved them into `fn_shift_shape_guard` so the numbers come from the
 * organization's rule set, which a CHECK cannot read.
 *
 * The direction of the inequality is the entire design. The guard sees one row:
 * it does not resolve a role (so it cannot tell whether Schedule 3 makes the
 * meal break PAID) and it does not read the calendar. Where it cannot see, it
 * must ACCEPT — a backstop that rejects a shift the application considers lawful
 * is not a safety net, it is an outage.
 *
 * This reads the migration and pins its formulas to the config the application
 * uses. A shared constants file cannot cross the TS/SQL boundary; reading the
 * other side's source can. The migration's dry run proves the same against the
 * database: one probe per parameter flips under a synthetic set.
 */

const MIGRATION = '20261204160000_shift_shape_guard_reads_rule_set.sql';
const GUARD_MIGRATION = '20261206100000_compliance_rule_consolidation.sql';
const raw = readMigrationFile(MIGRATION);
const guardRaw = readMigrationFile(GUARD_MIGRATION);

/**
 * The migration with `--` comments stripped, so an assertion about what the
 * SQL does cannot be satisfied by prose ABOUT what it does.
 */
const sql = raw.replace(/--.*$/gm, '');
const guardSql = guardRaw.replace(/--.*$/gm, '');

function functionBody(name: string, source = sql, filename = MIGRATION): string {
    const m = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(([\\s\\S]*?)\\n\\$function\\$;`).exec(source);
    expect(m, `${name} is not defined in ${filename}`).not.toBeNull();
    return m![1];
}

const guard = functionBody('fn_shift_shape_guard', guardSql, GUARD_MIGRATION);
const breakWindow = functionBody('shift_break_window_breach');

/** `internal.compliance_rule_param_int(<set>, 'RULE', 'key')` appears in `body`. */
const reads = (body: string, ruleId: string, key: string) =>
    new RegExp(`compliance_rule_param_int\\(\\w+, '${ruleId}', '${key}'\\)`).test(body);

describe('the shape backstop reads the rule set', () => {
    it('drops every ICC-valued CHECK and keeps the two platform invariants', () => {
        for (const name of [
            'shifts_shape_ft_min_day', 'shifts_shape_max_duration', 'shifts_shape_min_engagement_floor',
            'shifts_shape_pt_min_engagement', 'shifts_shape_rest_pause', 'shifts_shape_rest_pause_increment',
            'shifts_shape_break_window', 'template_shifts_break_window', 'template_shifts_rest_pause_increment',
        ]) {
            expect(sql).toContain(`DROP CONSTRAINT ${name}`);
        }
        expect(sql).not.toContain('DROP CONSTRAINT shifts_shape_valid_range');
        expect(sql).not.toContain('DROP CONSTRAINT shifts_shape_break_within_shift');
    });

    it('resolves the set for the row, never a default', () => {
        expect(guard).toContain('internal.compliance_rules_for_shift(v_org, v_contract_id, v_date)');
        expect(guard).toMatch(/v_org\s*:= NEW\.organization_id/);
        expect(guard).toMatch(/v_date\s*:= NEW\.shift_date/);
    });

    it('carries no ICC number', () => {
        // `/ 60.0` converts minutes to hours for a message; it is not a limit.
        const limits = (body: string) => body.replace(/\/ 60\.0\b/g, '');
        for (const literal of [720, 456, 240, 480, 180, 120, 300, 60, 30]) {
            expect(limits(guard), `fn_shift_shape_guard still says ${literal}`).not.toMatch(new RegExp(`\\b${literal}\\b`));
            expect(limits(breakWindow), `shift_break_window_breach still says ${literal}`).not.toMatch(new RegExp(`\\b${literal}\\b`));
        }
    });

    it('reads the full-time floor, the rest pauses and their increment', () => {
        expect(reads(guard, 'SHAPE_FT_MIN_DAY', 'min_minutes')).toBe(true);
        expect(reads(guard, 'SHAPE_REST_PAUSES', 'tier1_threshold_minutes')).toBe(true);
        expect(reads(guard, 'SHAPE_REST_PAUSES', 'tier1_duration_minutes')).toBe(true);
        expect(reads(guard, 'SHAPE_REST_PAUSES', 'tier2_threshold_minutes')).toBe(true);
        expect(reads(guard, 'SHAPE_REST_PAUSES', 'tier2_total_minutes')).toBe(true);
        expect(reads(guard, 'SHAPE_REST_PAUSES', 'increment_minutes')).toBe(true);
    });

    it('reads the meal-break threshold, length and increment', () => {
        expect(reads(breakWindow, 'SHAPE_MEAL_BREAK', 'threshold_minutes')).toBe(true);
        expect(reads(breakWindow, 'SHAPE_MEAL_BREAK', 'min_minutes')).toBe(true);
        expect(reads(breakWindow, 'SHAPE_BREAK_WINDOW', 'increment_minutes')).toBe(true);
    });

    it('carries plain part-time exactly, from the standard minimum', () => {
        // The one engagement tier that needs neither the calendar nor the
        // training flag, so it can be carried exactly rather than loosely.
        const { requiredMins } = requiredMinEngagementMinutes({ target: 'PT', isFlexible: false });
        expect(requiredMins).toBe(ICC_SHAPE_CONFIG.min_engagement_minutes);
        expect(guard).toMatch(/v_limit := internal\.compliance_rule_param_int\(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'standard_minutes'\);\s*IF NEW\.target_employment_type = 'PT'/);
    });
});

describe('the backstop stays loose exactly where it cannot see', () => {
    it('caps duration at the longer of the two maxima, being role-blind', () => {
        expect(guard).toMatch(/GREATEST\(internal\.compliance_rule_param_int\(v_rules, 'SHAPE_MAX_DURATION', 'max_minutes'\),\s*internal\.compliance_rule_param_int\(v_rules, 'SHAPE_MAX_DURATION', 'security_max_minutes'\)\)/);
    });

    it('floors every non-full-time shift at the shortest minimum the set allows', () => {
        // The floor must equal the SMALLEST value the tier function can return,
        // or the guard is stricter than the agreement on the one case the
        // concession exists for.
        for (const [rule, key] of [
            ['SHAPE_MIN_ENGAGEMENT', 'standard_minutes'], ['SHAPE_MIN_ENGAGEMENT', 'sunday_minutes'],
            ['SHAPE_MIN_ENGAGEMENT', 'training_minutes'], ['SHAPE_MIN_ENGAGEMENT', 'public_holiday_minutes'],
        ]) {
            expect(guard).toMatch(new RegExp(`LEAST\\([\\s\\S]*?'${rule}', '${key}'[\\s\\S]*?\\);`));
        }
        const tiers = [
            requiredMinEngagementMinutes({ target: 'Casual' }).requiredMins,
            requiredMinEngagementMinutes({ target: 'Casual', isTraining: true }).requiredMins,
            requiredMinEngagementMinutes({ target: 'Casual', isSunday: true }).requiredMins,
            requiredMinEngagementMinutes({ target: 'Casual', isPublicHoliday: true }).requiredMins,
            requiredMinEngagementMinutes({ target: 'PT', isFlexible: true, isTraining: true }).requiredMins,
        ];
        expect(Math.min(
            ICC_SHAPE_CONFIG.min_engagement_minutes, ICC_SHAPE_CONFIG.min_engagement_sunday_minutes,
            ICC_SHAPE_CONFIG.min_engagement_training_minutes, ICC_SHAPE_CONFIG.public_holiday_min_engagement_minutes,
        )).toBe(Math.min(...tiers));
    });

    it('allows the longer of the two meal-break ceilings', () => {
        expect(breakWindow).toMatch(/GREATEST\(internal\.compliance_rule_param_int\(p_rules, 'SHAPE_MEAL_BREAK_CEILING', 'max_minutes'\),\s*internal\.compliance_rule_param_int\(p_rules, 'SHAPE_MEAL_BREAK_CEILING', 'ft_security_max_minutes'\)\)/);
    });

    it('accepts an unpaid total of 0 against any meal-break window', () => {
        // The app deducts the window, or nothing for Security, whose meal break
        // is paid. The guard does not resolve the role, so requiring the
        // deduction would reject every lawful Security shift.
        expect(breakWindow).toMatch(/NOT IN \(\s*0,/);
    });

    it('leaves the public-holiday and Sunday minimums to the day-typed trigger', () => {
        expect(guard).not.toContain('public_holidays');
        expect(guard).not.toContain('shift_day_typed_shortfall');
    });

    it('never claims to replace the application layer', () => {
        // Reads `raw`, not `sql` — this one is deliberately ABOUT the prose.
        expect(raw).toContain('DELIBERATELY WEAKER THAN THE APPLICATION LAYER');
        expect(raw).toContain('WHAT IT DOES NOT CARRY, AND WHY');
    });
});

describe('the guard sees the row the CHECKs saw', () => {
    it('fires after the BEFORE triggers that fill in shape columns', () => {
        // Row-level BEFORE triggers fire in name order; CHECKs saw the final row.
        expect(sql).toMatch(/CREATE TRIGGER trg_zz_shift_shape_guard\s+BEFORE INSERT OR UPDATE ON public\.shifts/);
        expect(sql).toMatch(/CREATE TRIGGER trg_zz_template_shift_shape_guard\s+BEFORE INSERT OR UPDATE ON public\.template_shifts/);
        for (const earlier of ['trg_00_sync_unpaid_breaks', 'trg_shift_employment_target_1_resolve', 'trg_validate_shift_state_invariants']) {
            expect('trg_zz_shift_shape_guard' > earlier).toBe(true);
        }
    });

    it('keeps the old constraint names on the errors it raises', () => {
        for (const name of [
            'shifts_shape_ft_min_day', 'shifts_shape_max_duration', 'shifts_shape_min_engagement_floor',
            'shifts_shape_pt_min_engagement', 'shifts_shape_rest_pause', 'shifts_shape_rest_pause_increment',
            'shifts_shape_break_window', 'template_shifts_break_window', 'template_shifts_rest_pause_increment',
        ]) {
            expect(guard).toContain(`'${name}'`);
        }
        expect(guard).toContain("ERRCODE = '23514'");
    });
});
