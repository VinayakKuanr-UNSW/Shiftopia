/**
 * EBA engine parity — the V8 half.
 *
 * Two engines answer the same EBA question: V8 here, for the screens, and
 * internal.eba_evaluate in the database, which every shift write answers to.
 * scenarios.json is the answer key for both. This test holds V8 to it; the
 * database is held to the same file by scripts/gen-eba-parity-sql.mjs, whose
 * query must return only its TOTAL row.
 *
 * Change a rule in one engine and this file in the same commit, then run the
 * database half — a key that moves for one engine only is the drift this
 * exists to catch.
 *
 * liveness.json re-runs some of those scenarios under synthetic rule sets that
 * change one parameter each. Both engines must move with the parameter: a
 * threshold left as a literal in either passes every ICC scenario silently.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { V8Engine } from '../../v8/engine';
import { ICC_SEED, makeSyntheticRuleSet } from '../../registry/icc-seed';
import { v8ConfigFromRuleSet } from '../../registry/config-builders';
import type { ComplianceRuleSet } from '../../registry/param-schemas';
import type { ContractRecordV2, V8ContractType, V8Employee, V8Shift } from '../../v8/types';

interface ScenarioShift {
    date: string;
    start: string;
    end: string;
    unpaid?: number;
    paid?: number;
    /** The meal-break window's length; defaults to `unpaid`. */
    meal?: number;
    training?: boolean;
    multi_hire?: boolean;
    salaried?: boolean;
    candidate?: boolean;
}

interface Scenario {
    name: string;
    employee: {
        contract_type: V8ContractType;
        security?: boolean;
        rest_gap_8h?: boolean;
        student_visa?: boolean;
        salaried?: boolean;
    };
    shifts: ScenarioShift[];
    blocking: string[];
    warning: string[];
}

type RuleSetOverrides = Parameters<typeof makeSyntheticRuleSet>[0];

interface LivenessScenario {
    name: string;
    /** The scenarios.json entry whose employee and shifts are re-run. */
    from: string;
    rule_set: RuleSetOverrides;
    blocking: string[];
    warning: string[];
}

// From a string, not `new URL(…)`: the jsdom environment replaces the global URL.
const HERE = dirname(fileURLToPath(import.meta.url));
const { scenarios } = JSON.parse(readFileSync(resolve(HERE, 'scenarios.json'), 'utf8')) as { scenarios: Scenario[] };
const liveness = (JSON.parse(readFileSync(resolve(HERE, 'liveness.json'), 'utf8')) as { scenarios: LivenessScenario[] }).scenarios;

/**
 * Every parameter internal.eba_evaluate reads
 * (supabase/migrations/20261204150000_eba_evaluate_reads_rule_set.sql).
 * Each needs a liveness scenario.
 */
const DB_PARAMS = [
    'V8_MIN_REST_GAP.min_minutes', 'V8_MIN_REST_GAP.agreement_min_minutes', 'V8_MIN_REST_GAP.multi_hire_min_minutes',
    'V8_MAX_DAILY_HOURS.max_minutes', 'V8_MAX_DAILY_HOURS.security_max_minutes',
    'V8_MAX_DAILY_ENGAGEMENTS.max_engagements',
    'V8_SPLIT_SHIFT_SPREAD.max_spread_minutes', 'V8_SPLIT_SHIFT.max_gap_minutes',
    'V8_CASUAL_SECURITY_SPREAD.max_spread_minutes', 'V8_CASUAL_SECURITY_ENGAGEMENT.min_minutes',
    'V8_DAILY_MEAL_BREAK.threshold_minutes', 'V8_DAILY_MEAL_BREAK.min_minutes',
    'V8_20_IN_28.max_workdays', 'V8_20_IN_28.window_days',
    'V8_STREAK_LIMIT.max_consecutive_days',
    'V8_STUDENT_VISA_LIMIT.max_hours', 'V8_STUDENT_VISA_LIMIT.window_days',
    'V8_ORD_HOURS_AVG.cycle_weeks', 'V8_ORD_HOURS_AVG.weekly_limit_hours',
    'V8_ORD_HOURS_AVG.security_cycle_weeks', 'V8_ORD_HOURS_AVG.security_weekly_limit_hours',
];

const changedParams = (overrides: RuleSetOverrides): string[] =>
    Object.entries(overrides).flatMap(([ruleId, ov]) => Object.keys(ov?.params ?? {}).map(key => `${ruleId}.${key}`));

/**
 * Warnings both engines raise. V8 also warns on things the database engine
 * does not evaluate (ordinary-hours peaks, contracted hours, multi-hire
 * eligibility); they never block, so they stay out of the comparison.
 */
const SHARED_WARNINGS = new Set(['V8_MIN_REST_GAP', 'V8_SPLIT_SHIFT_SPREAD', 'V8_SPLIT_SHIFT', 'V8_DAILY_MEAL_BREAK']);

const EBA_CONTRACT = 'contract-eba';
const SALARY_CONTRACT = 'contract-salary';

function contract(id: string, status: V8ContractType, payBasis: 'eba_level' | 'salary'): ContractRecordV2 {
    return {
        id,
        organization_id:   'org',
        department_id:     'dept',
        sub_department_id: null,
        role_id:           'role',
        employment_status: status,
        pay_basis:         payBasis,
        engagement_kind:   'primary',
    };
}

function addMinutes(hhmm: string, minutes: number): string {
    const [h, m] = hhmm.split(':').map(Number);
    const total = (h * 60 + m + minutes) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function toV8Shift(s: ScenarioShift, i: number, sc: Scenario): V8Shift {
    const meal = s.meal ?? s.unpaid ?? 0;
    const breakStart = meal > 0 ? addMinutes(s.start, 120) : undefined;
    return {
        id:                   `shift-${i}`,
        date:                 s.date,
        start_time:           s.start,
        end_time:             s.end,
        unpaid_break_minutes: s.unpaid ?? 0,
        paid_break_minutes:   s.paid ?? 0,
        break_start:          breakStart,
        break_end:            breakStart ? addMinutes(breakStart, meal) : undefined,
        is_training:          s.training ?? false,
        shift_type:           s.multi_hire ? 'MULTI_HIRE' : 'NORMAL',
        user_contract_id:     (s.salaried ?? sc.employee.salaried) ? SALARY_CONTRACT : EBA_CONTRACT,
        is_candidate:         s.candidate ?? false,
    };
}

function evaluate(sc: Scenario, ruleSet: ComplianceRuleSet = ICC_SEED): { blocking: string[]; warning: string[] } {
    const employee: V8Employee = {
        id:                      'employee',
        name:                    sc.name,
        contract_type:           sc.employee.contract_type,
        contracted_weekly_hours: 0,
        is_security_role:        sc.employee.security ?? false,
        is_student_visa:         sc.employee.student_visa ?? false,
        is_salaried:             sc.employee.salaried ?? false,
        contracts: [
            contract(EBA_CONTRACT, sc.employee.contract_type, 'eba_level'),
            contract(SALARY_CONTRACT, sc.employee.contract_type, 'salary'),
        ],
    };
    const config = v8ConfigFromRuleSet(ruleSet);
    const engine = new V8Engine(sc.employee.rest_gap_8h
        ? { ...config, min_rest_gap_minutes: config.agreement_rest_gap_minutes }
        : config);
    const { hits } = engine.evaluate(employee, sc.shifts.map((s, i) => toV8Shift(s, i, sc)));

    const ids = (keep: (h: (typeof hits)[number]) => boolean) =>
        [...new Set(hits.filter(keep).map(h => h.rule_id))].sort();
    return {
        blocking: ids(h => h.blocking),
        warning:  ids(h => !h.blocking && h.status === 'WARNING' && SHARED_WARNINGS.has(h.rule_id)),
    };
}

describe('EBA engine parity: V8 agrees with the shared answer key', () => {
    it('has scenarios to check', () => {
        expect(scenarios.length).toBeGreaterThan(40);
    });

    it.each(scenarios.map(sc => [sc.name, sc] as const))('%s', (_name, sc) => {
        expect(evaluate(sc)).toEqual({ blocking: sc.blocking, warning: sc.warning });
    });
});

describe('EBA parameter liveness: V8 moves with the rule set', () => {
    const byName = new Map(scenarios.map(sc => [sc.name, sc]));

    it('covers every parameter the database engine reads plus disable and retier toggles', () => {
        const paramRows = liveness.filter(lv => changedParams(lv.rule_set).length > 0);
        for (const lv of paramRows) expect(changedParams(lv.rule_set), lv.name).toHaveLength(1);
        expect(paramRows.flatMap(lv => changedParams(lv.rule_set)).sort()).toEqual([...DB_PARAMS].sort());

        const disableRows = liveness.filter(lv =>
            Object.values(lv.rule_set).some(ov => ov?.enabled === false),
        );
        const retierRows = liveness.filter(lv =>
            Object.values(lv.rule_set).some(ov => ov?.tier !== undefined),
        );
        expect(disableRows.length).toBeGreaterThanOrEqual(1);
        expect(retierRows.length).toBeGreaterThanOrEqual(2);
    });

    it.each(liveness.map(lv => [lv.name, lv] as const))('%s', (_name, lv) => {
        const base = byName.get(lv.from);
        if (!base) throw new Error(`liveness.json: no scenario named "${lv.from}"`);
        const expected = { blocking: lv.blocking, warning: lv.warning };

        expect(evaluate(base, makeSyntheticRuleSet(lv.rule_set))).toEqual(expected);
        // The change must move the verdict, or it proves nothing.
        expect(expected).not.toEqual({ blocking: base.blocking, warning: base.warning });
    });
});
