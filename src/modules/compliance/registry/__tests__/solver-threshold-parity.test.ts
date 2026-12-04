import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ICC_SEED, ICC_SHAPE_CONFIG, ICC_V8_CONFIG, makeSyntheticRuleSet } from '@/modules/compliance/testing';
import { RULE_REGISTRY } from '../rules';
import { solverCompliancePolicy } from '@/modules/scheduling/auto-scheduler.controller';

/**
 * The CP-SAT model and the labour layer must agree on every number.
 *
 * These are two independent implementations of one agreement, in two languages,
 * and where they disagree the failure is silent in the worst way: the solver
 * proposes a roster, the labour layer rejects it, and nobody can see why without
 * reading a solved roster beside a compliance panel. The Phase-5 audit found
 * exactly that — the solver had no security discriminator at all, so it sized
 * every full-time Security roster against the general 38h/4-week envelope while
 * `ordinaryHoursAvgRule` measured them against Schedule 3's 42h/8-week cycle.
 *
 * Since compliance Phase 2 the solver reads its numbers from the organization's
 * rule set, sent as `compliance_policy` (`solverCompliancePolicy`). Its own
 * defaults — `CompliancePolicy` and `CompliancePolicyReq` — are the one ICC
 * default left outside the seed, used only when a caller sends no policy. This
 * pins those defaults to the seed field by field, and pins the model to READ the
 * policy rather than a literal of its own: a default nothing reads is worse than
 * none, because every ICC test passes while the model keeps its own number.
 *
 * `test_schema_contract.py` and `schema-contract.test.ts` pin the field NAMES;
 * `test_compliance_policy.py` proves every field changes a decision. This pins
 * the VALUES.
 */

const MODEL_BUILDER = 'optimizer-service/model_builder.py';
const RUNNER = 'optimizer-service/ortools_runner.py';

/** The body of a top-level Python class: from its header to the next top-level statement. */
function classBody(src: string, name: string): string {
    const start = src.search(new RegExp(`^class ${name}\\b`, 'm'));
    expect(start, `class ${name} is not defined`).toBeGreaterThanOrEqual(0);
    const rest = src.slice(start).replace(/^.*\n/, '');
    const end = rest.search(/^\S/m);
    return end < 0 ? rest : rest.slice(0, end);
}

function parsePyVal(raw: string): number | boolean {
    if (raw === 'True') return true;
    if (raw === 'False') return false;
    return Number(raw);
}

/** `field: int|float|bool = <v>` defaults of the CompliancePolicy dataclass. */
function dataclassDefaults(): Record<string, number | boolean> {
    const body = classBody(readFileSync(MODEL_BUILDER, 'utf8'), 'CompliancePolicy');
    return Object.fromEntries(
        [...body.matchAll(/^ {4}(\w+): (?:int|float|bool) = ([\d.]+|True|False)\s*$/gm)].map(([, f, v]) => [f, parsePyVal(v)]),
    );
}

/** `field: int|float|bool = Field(<v>, …)` defaults of CompliancePolicyReq. */
function wireDefaults(): Record<string, number | boolean> {
    const body = classBody(readFileSync(RUNNER, 'utf8'), 'CompliancePolicyReq');
    return Object.fromEntries(
        [...body.matchAll(/^ {4}(\w+): (?:int|float|bool) = Field\(([\d.]+|True|False)/gm)].map(([, f, v]) => [f, parsePyVal(v)]),
    );
}

/** Solver-only: no rule carries Sch 3 §5.3(e), so no rule set can (things-we-flag). */
const SOLVER_ONLY = ['casual_event_security_min_engagement_minutes'];

const FROM_SEED: Record<string, number | boolean> = { ...solverCompliancePolicy(ICC_SEED) } as unknown as Record<string, number | boolean>;

describe('the solver\'s defaults are ICC\'s rule set', () => {
    it('the dataclass and the wire model declare the same fields with the same defaults', () => {
        expect(Object.keys(dataclassDefaults()).length).toBeGreaterThan(20);
        expect(wireDefaults()).toEqual(dataclassDefaults());
    });

    it('every field the AutoScheduler sends has a solver default, and nothing else does', () => {
        expect(Object.keys(dataclassDefaults()).sort())
            .toEqual([...Object.keys(FROM_SEED), ...SOLVER_ONLY].sort());
    });

    it.each(Object.keys(FROM_SEED))('%s: the solver default equals the ICC seed', (field) => {
        expect(dataclassDefaults()[field]).toBe(FROM_SEED[field]);
    });

    it('keeps the security cycle strictly more generous than the general one', () => {
        // Sch 3 §1.1 makes the schedule prevail; §3.1 is an uplift, not a
        // restriction. If this ever inverts, one of the four numbers is wrong.
        expect(ICC_V8_CONFIG.security_ord_avg_weekly_limit).toBeGreaterThan(ICC_V8_CONFIG.ord_avg_weekly_limit);
    });

    it('keeps the shape layer and the labour layer on one cl 36.1 threshold', () => {
        // SHAPE_MEAL_BREAK and V8_DAILY_MEAL_BREAK are the per-shift and
        // per-day limbs of ONE sentence. Two thresholds would mean a shift
        // lawful alone and a day lawful in parts disagreeing about the same
        // five hours.
        expect(ICC_V8_CONFIG.daily_meal_break_threshold_minutes).toBe(ICC_SHAPE_CONFIG.meal_break_threshold_minutes);
    });
});

describe('the card prices; it binds no compliance number', () => {
    it('the solver\'s pricing policy declares no threshold the rule set owns', () => {
        const body = classBody(readFileSync(RUNNER, 'utf8'), 'PricingPolicyReq');
        const pricing = [...body.matchAll(/^ {4}(\w+):/gm)].map(([, f]) => f);
        expect(pricing).toContain('casual_loading');
        for (const field of Object.keys(FROM_SEED)) {
            expect(pricing).not.toContain(field);
        }
        for (const old of ['ordinary_daily_cap_hours', 'security_ordinary_cap_hours']) {
            expect(pricing).not.toContain(old);
        }
    });
});

describe('the solver reads the policy, not a number of its own', () => {
    /**
     * Comment-stripped, because a source-reading test that matches a COMMENT
     * proves nothing about the code. One of these once passed against the very
     * comment describing the bug it existed to catch.
     */
    const code = readFileSync(MODEL_BUILDER, 'utf8').replace(/#.*$/gm, '');
    const runner = readFileSync(RUNNER, 'utf8').replace(/#.*$/gm, '');

    it('declares no module-level compliance constant', () => {
        for (const prefix of [
            'ORD_AVG', 'MAX_DAILY', 'SPLIT_SHIFT_SPREAD', 'CASUAL_SECURITY', 'MAX_WORKDAYS', 'MAX_CONSECUTIVE',
            'MAX_CASUAL_DAILY', 'MAX_SPLIT_SHIFT_GAP', 'DAILY_MEAL_BREAK', 'FT_MIN_ORDINARY', 'PUBLIC_HOLIDAY_MIN',
            'PT_MIN_ENGAGEMENT', 'FPT_', 'CASUAL_MIN', 'CASUAL_TRAINING', 'CASUAL_SUNDAY', 'CASUAL_EVENT',
        ]) {
            expect(code, `${prefix}* is a module-level constant again`).not.toMatch(new RegExp(`^${prefix}\\w*\\s*=\\s*\\d`, 'm'));
        }
    });

    it('carries none of the old inline literals', () => {
        expect(code).not.toMatch(/limit_mins\s*=\s*9120/);
        expect(code).not.toMatch(/max_streak\s*=\s*\d/);
        expect(code).not.toMatch(/-\s*wd_over\s*<=\s*\d/);
        expect(code).not.toMatch(/start_idx = max\(0, i - \d+\)/);
        expect(code).not.toMatch(/visa_limit:\s*int\s*=\s*\d/);
        expect(runner).not.toMatch(/visa_limit:\s*int\s*=\s*\d/);
    });

    it('reads each rule of the set it is sent', () => {
        for (const read of [
            /compliance_policy\.ord_avg_cycle\(/,
            /compliance_policy\.daily_cap_minutes\(/,
            /compliance_policy\.multi_hire_min_rest_minutes/,
            /compliance_policy\.split_shift_spread_minutes/,
            /compliance_policy\.casual_security_spread_minutes/,
            /policy\.casual_security_min_engagement_minutes/,
            /policy\.daily_meal_break_threshold_minutes/,
            /policy\.daily_meal_break_min_minutes/,
            /cp\.split_shift_max_gap_minutes/,
            /policy\.max_consecutive_days_flexi_pt/,
            /policy\.max_workdays_in_window, policy\.workdays_window_days/,
            /policy\.student_visa_window_days/,
            /policy\.student_visa_max_minutes/,
            /policy\.min_engagement_for\(/,
            /policy\.casual_max_daily_engagements/,
            /policy\.enforce_casual_max_daily_engagements/,
            /policy\.enforce_20_in_28/,
            /policy\.security_meal_break_paid/,
            /cp\.enforce_split_shift_gap/,
            /policy\.split_shift_gap_blocking/,
            /policy\.overtime_cap/,
            /policy\.weekly_rest/,
            /emp\.overtime_consent_dates/,
            /emp\.rest_day_consent_dates/,
        ]) {
            expect(code).toMatch(read);
        }
        expect(runner).toMatch(/policy\.shift_ceiling_minutes\(/);
        expect(runner).toMatch(/policy\.min_engagement_for\(/);
        expect(runner).toMatch(/policy\.ft_min_day_minutes/);
    });

    it('derives the general ceiling from the DECLARED cycle, not a fixed four weeks', () => {
        // cl 35.x(a) is a disjunction over the cycle cl 12.2(b) declares. A
        // solver that reads its own default here instead of the employee's
        // field is back to enforcing one rung of the ladder for everybody.
        expect(code).toMatch(/emp\.ordinary_hours_cycle_weeks/);
        expect(code).toMatch(/emp\.ordinary_hours_cycle_anchor/);
    });

    it('caps every employment type, because cl 35.4(a) covers casuals too', () => {
        expect(code).toMatch(/employment_type in \('FT', 'PT', 'Casual'\)/);
    });

    it('branches the cycle on full-time security, matching isFtSecurity', () => {
        expect(code).toMatch(/is_ft_security\s*=\s*emp\.is_security_role and emp\.employment_type == 'FT'/);
    });

    it('scopes the cl 39.2 spread to part-time and casual security to Sch 3', () => {
        expect(code).toMatch(/is_split_shift_population = emp\.employment_type == 'PT'/);
        expect(code).toMatch(/emp\.employment_type == 'Casual' and emp\.is_security_role/);
    });

    it('reads the PAID allotment for security in HC-13 when security_meal_break_paid is enabled', () => {
        // Sch 3 §3.2(a)/§5.3(a) make the security meal break paid under ICC;
        // BCEC MOA (d) sets security_meal_break_paid=False so unpaid breaks apply.
        expect(code).toMatch(/if emp\.is_security_role and policy\.security_meal_break_paid:\s*\n\s*return min\(/);
    });

    it('measures the gap BETWEEN engagements as a meal break, as cl 39 requires', () => {
        expect(code).toMatch(/gap = max\(0, b_start - a_end\)/);
        expect(code).toMatch(/longest_break = max\(/);
    });

    it('deducts BOTH break fields for cl 39.2 and neither for Sch 3 §5.3(g)', () => {
        // "excluding meal AND rest breaks" — reading only the unpaid half
        // measured a longer spread than the agreement allows.
        expect(code).toMatch(/unpaid_break_minutes', 0\) or 0\)\s*\n\s*\+ \(getattr\(s, 'paid_break_minutes'/);
        expect(code).toMatch(/break_expr = 0\s*\n\s*limit = self\.data\.constraints\.compliance_policy\.casual_security_spread_minutes/);
    });

    it('never lets the split-shift allowance amount be defined solver-side', () => {
        // It is effective-dated ($11.13 under EA 2025, $11.70 from 6 Jul 2026,
        // CPI-indexed after). A constant in the Python module would be the
        // stale copy that disagrees with the grid the following July.
        expect(code).not.toMatch(/^SPLIT_SHIFT_ALLOWANCE\w*\s*=\s*\d/m);
        expect(code).toMatch(/self\.data\.constraints\.split_shift_allowance_cents/);
    });

    it('forwards Phase 4 overtime_cap and weekly_rest policies only when enabled as BLOCKING', () => {
        expect(solverCompliancePolicy(ICC_SEED).overtime_cap).toBeUndefined();
        expect(solverCompliancePolicy(ICC_SEED).weekly_rest).toBeUndefined();

        const vnSet = makeSyntheticRuleSet({
            V8_OVERTIME_CAP: {
                enabled: true,
                tier: 'BLOCKING',
                params: {
                    normal_daily_minutes: 480,
                    normal_weekly_minutes: 2880,
                    max_daily_overtime_minutes: 240,
                    max_daily_total_minutes: 720,
                    max_monthly_overtime_minutes: 2400,
                    max_annual_overtime_minutes: 12000,
                    week_start_dow: 1,
                    requires_consent: true,
                },
            },
            V8_WEEKLY_REST: {
                enabled: true,
                tier: 'BLOCKING',
                params: {
                    min_rest_minutes: 1440,
                    rolling_window: false,
                    week_start_dow: 1,
                    continuous_contract_only: false,
                    consent_waivable: false,
                },
            },
        });
        const pol = solverCompliancePolicy(vnSet);
        expect(pol.overtime_cap).toEqual(vnSet.rules.V8_OVERTIME_CAP.params);
        expect(pol.weekly_rest).toEqual(vnSet.rules.V8_WEEKLY_REST.params);

        // Retiered to WARNING: solver does not enforce as hard legal cap; front-door re-check warns.
        const warnOnly = makeSyntheticRuleSet({
            V8_OVERTIME_CAP: { enabled: true, tier: 'WARNING', params: vnSet.rules.V8_OVERTIME_CAP.params },
            V8_WEEKLY_REST: { enabled: true, tier: 'WARNING', params: vnSet.rules.V8_WEEKLY_REST.params },
        });
        expect(solverCompliancePolicy(warnOnly).overtime_cap).toBeUndefined();
        expect(solverCompliancePolicy(warnOnly).weekly_rest).toBeUndefined();
    });

    it('pins the exact list of LABOUR rules the solver does not model (re-checked by the front door)', () => {
        // Phase 4 step 4: every LABOUR rule without a solver constraint must be
        // named here explicitly so the unmodeled list cannot grow silently.
        // AutoScheduler re-checks every solver proposal through checkCompliance.
        const UNMODELED_LABOUR_RULES: Record<string, string> = {
            V8_SPLIT_SHIFT: 'advisory gap warning (allowance & optional blocking gap live on CompliancePolicy)',
            V8_MULTI_HIRE_ELIGIBILITY: 'advisory secondary-contract eligibility warning; re-checked by front door',
            V8_ORD_HOURS_CONTRACTED: 'advisory contracted-hours warning; re-checked by front door',
            V8_ORD_HOURS_PEAK: 'advisory peak-window warning; re-checked by front door',
            V8_CONTINUOUS_CONTRACT: 'Phase 4 status_threshold (WARNING only, not a constraint); re-checked by front door',
            V8_NIGHT_MEAL_BREAK: 'Phase 4 per-shift night meal break; re-checked by front door',
            V8_WEEKEND_DAYS_CAP: 'Phase 4 annual 52-weekend-day cap; re-checked by front door',
            V8_ROSTER_CHANGE_NOTICE: 'Phase 4 roster publication notice (solver plans drafts); re-checked by front door',
            V8_CONSECUTIVE_DAYS: 'Phase 4 basis-specific consecutive days + annual extension; re-checked by front door',
        };
        const actualUnmodeled = Object.values(RULE_REGISTRY)
            .filter(r => r.layer === 'LABOUR' && r.engines.solver === null)
            .map(r => r.id)
            .sort();
        expect(actualUnmodeled).toEqual(Object.keys(UNMODELED_LABOUR_RULES).sort());
    });
});
