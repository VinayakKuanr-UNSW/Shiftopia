/**
 * Country-rule parity — the V8 half.
 *
 * The Phase 4 kinds (overtime caps, weekly rest, continuous-contract status,
 * the night meal break, weekend days, roster-change notice, consecutive days)
 * live in V8 for the screens and in internal.compliance_evaluate_extended for
 * every shift write. scenarios.json is the answer key for both: this test holds
 * V8 to it, and scripts/gen-country-parity-sql.mjs holds the database to the
 * same file (its query must return only its TOTAL row).
 *
 * liveness.json re-runs scenarios with one change each to the rule set; both
 * engines must move with every parameter the database reads.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { V8Engine } from '../../v8/engine';
import { makeSyntheticRuleSet } from '../../registry/icc-seed';
import { v8ConfigFromRuleSet } from '../../registry/config-builders';
import type { ConsentKind, V8Consent, V8ContractType, V8Employee, V8Shift } from '../../v8/types';

const EXTENDED = new Set([
    'V8_OVERTIME_CAP', 'V8_WEEKLY_REST', 'V8_CONTINUOUS_CONTRACT', 'V8_NIGHT_MEAL_BREAK',
    'V8_WEEKEND_DAYS_CAP', 'V8_ROSTER_CHANGE_NOTICE', 'V8_CONSECUTIVE_DAYS',
]);

type Overrides = Parameters<typeof makeSyntheticRuleSet>[0];

interface ScenarioShift {
    date: string;
    start: string;
    end: string;
    unpaid?: number;
    candidate?: boolean;
    repeat?: number;
    step?: number;
}

interface ScenarioConsent {
    kind: ConsentKind;
    from?: string;
    to?: string;
    withdrawn_at?: string;
    candidates?: boolean;
}

interface Scenario {
    name: string;
    rule_set: string;
    employee: { contract_type: V8ContractType };
    shifts: ScenarioShift[];
    consents?: ScenarioConsent[];
    context?: { proposed_at?: string; emergency?: boolean; timezone?: string };
    blocking: string[];
    warning: string[];
}

interface LivenessRow {
    name: string;
    from: string;
    rule_set: Overrides;
    blocking: string[];
    warning: string[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
const key = JSON.parse(readFileSync(resolve(HERE, 'scenarios.json'), 'utf8')) as {
    rule_sets: Record<string, Record<string, Record<string, unknown>>>;
    scenarios: Scenario[];
};
const liveness = (JSON.parse(readFileSync(resolve(HERE, 'liveness.json'), 'utf8')) as { scenarios: LivenessRow[] }).scenarios;

/**
 * Every parameter internal.compliance_evaluate_extended reads
 * (supabase/migrations/20261205160100_compliance_phase4_kinds.sql). Each needs a liveness row.
 */
const DB_PARAMS = [
    'V8_OVERTIME_CAP.normal_daily_minutes', 'V8_OVERTIME_CAP.normal_weekly_minutes',
    'V8_OVERTIME_CAP.max_daily_overtime_minutes', 'V8_OVERTIME_CAP.max_daily_total_minutes',
    'V8_OVERTIME_CAP.max_monthly_overtime_minutes', 'V8_OVERTIME_CAP.max_annual_overtime_minutes',
    'V8_OVERTIME_CAP.week_start_dow', 'V8_OVERTIME_CAP.requires_consent',
    'V8_NIGHT_MEAL_BREAK.threshold_minutes', 'V8_NIGHT_MEAL_BREAK.min_minutes',
    'V8_NIGHT_MEAL_BREAK.night_start_minute', 'V8_NIGHT_MEAL_BREAK.night_end_minute', 'V8_NIGHT_MEAL_BREAK.night_share_percent',
    'V8_WEEKLY_REST.min_rest_minutes', 'V8_WEEKLY_REST.rolling_window', 'V8_WEEKLY_REST.week_start_dow',
    'V8_WEEKLY_REST.continuous_contract_only', 'V8_WEEKLY_REST.consent_waivable',
    'V8_CONTINUOUS_CONTRACT.weekly_minutes', 'V8_CONTINUOUS_CONTRACT.four_week_minutes', 'V8_CONTINUOUS_CONTRACT.week_start_dow',
    'V8_WEEKEND_DAYS_CAP.max_days', 'V8_WEEKEND_DAYS_CAP.period_start_month', 'V8_WEEKEND_DAYS_CAP.period_start_day',
    'V8_WEEKEND_DAYS_CAP.consent_waivable',
    'V8_ROSTER_CHANGE_NOTICE.permanent_minutes', 'V8_ROSTER_CHANGE_NOTICE.flexible_minutes',
    'V8_ROSTER_CHANGE_NOTICE.casual_minutes', 'V8_ROSTER_CHANGE_NOTICE.emergency_minutes',
    'V8_CONSECUTIVE_DAYS.week_start_dow', 'V8_CONSECUTIVE_DAYS.ft_week_max_days', 'V8_CONSECUTIVE_DAYS.ft_agreed_max_days',
    'V8_CONSECUTIVE_DAYS.flexible_max_days', 'V8_CONSECUTIVE_DAYS.casual_max_days',
    'V8_CONSECUTIVE_DAYS.extension_max_prior_minutes', 'V8_CONSECUTIVE_DAYS.extension_absolute_max_days',
    'V8_CONSECUTIVE_DAYS.extension_max_per_year',
];

/** The same position-based ids the SQL half gives the shifts. */
const shiftId = (i: number) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;

function addDays(date: string, days: number): string {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function expand(shifts: readonly ScenarioShift[]): ScenarioShift[] {
    return shifts.flatMap(s => Array.from({ length: s.repeat ?? 1 }, (_, k) => ({ ...s, date: addDays(s.date, k * (s.step ?? 1)) })));
}

function toV8Shift(s: ScenarioShift, i: number): V8Shift {
    return {
        id:                   shiftId(i),
        date:                 s.date,
        start_time:           s.start,
        end_time:             s.end,
        unpaid_break_minutes: s.unpaid ?? 0,
        paid_break_minutes:   0,
        is_training:          false,
        shift_type:           'NORMAL',
        is_candidate:         s.candidate ?? false,
    };
}

function ruleSetOf(sc: Scenario, extra: Overrides = {}) {
    const params = key.rule_sets[sc.rule_set];
    if (!params) throw new Error(`scenarios.json: no rule set "${sc.rule_set}"`);
    const overrides: Record<string, NonNullable<Overrides[keyof Overrides]>> = {};
    for (const [id, p] of Object.entries(params)) overrides[id] = { enabled: true, params: p };
    for (const [id, ov] of Object.entries(extra)) {
        const base = overrides[id] ?? {};
        overrides[id] = { ...base, ...ov, params: { ...(base.params ?? {}), ...(ov?.params ?? {}) } };
    }
    return makeSyntheticRuleSet(overrides as Overrides);
}

function evaluate(sc: Scenario, extra: Overrides = {}): { blocking: string[]; warning: string[] } {
    const shifts = expand(sc.shifts).map(toV8Shift);
    const candidateIds = shifts.filter(s => s.is_candidate).map(s => s.id);
    const consents: V8Consent[] = (sc.consents ?? []).map((c, i) => ({
        id: `consent-${i}`,
        kind: c.kind,
        from: c.from,
        to: c.to,
        withdrawn_at: c.withdrawn_at,
        shift_ids: c.candidates ? candidateIds : undefined,
    }));
    const employee: V8Employee = {
        id: 'employee',
        name: sc.name,
        contract_type: sc.employee.contract_type,
        contracted_weekly_hours: 0,
        is_security_role: false,
        is_student_visa: false,
        is_salaried: false,
        contracts: [],
    };
    const config = {
        ...v8ConfigFromRuleSet(ruleSetOf(sc, extra)),
        context: {
            proposedAt: sc.context?.proposed_at,
            emergency: sc.context?.emergency,
            timezone: sc.context?.timezone,
            consentsByEmployee: { employee: consents },
        },
    };
    const { hits } = new V8Engine(config).evaluate(employee, shifts);
    const ids = (keep: (h: (typeof hits)[number]) => boolean) =>
        [...new Set(hits.filter(h => EXTENDED.has(h.rule_id)).filter(keep).map(h => h.rule_id))].sort();
    return {
        blocking: ids(h => h.blocking),
        warning:  ids(h => !h.blocking && h.status === 'WARNING'),
    };
}

const changedParams = (overrides: Overrides): string[] =>
    Object.entries(overrides).flatMap(([ruleId, ov]) => Object.keys(ov?.params ?? {}).map(k => `${ruleId}.${k}`));

describe('country-rule parity: V8 agrees with the shared answer key', () => {
    it.each(key.scenarios.map(sc => [sc.name, sc] as const))('%s', (_name, sc) => {
        expect(evaluate(sc)).toEqual({ blocking: sc.blocking, warning: sc.warning });
    });

    it('covers every rule set with a passing and a failing scenario', () => {
        for (const set of Object.keys(key.rule_sets)) {
            const mine = key.scenarios.filter(sc => sc.rule_set === set);
            expect(mine.some(sc => sc.blocking.length > 0), set).toBe(true);
            expect(mine.some(sc => sc.blocking.length === 0 && sc.warning.length === 0), set).toBe(true);
        }
    });
});

describe('country-rule liveness: V8 moves with the rule set', () => {
    const byName = new Map(key.scenarios.map(sc => [sc.name, sc]));

    it('covers every parameter the database engine reads, plus disable and retier rows', () => {
        const paramRows = liveness.filter(lv => changedParams(lv.rule_set).length > 0);
        for (const lv of paramRows) expect(changedParams(lv.rule_set), lv.name).toHaveLength(1);
        expect(paramRows.flatMap(lv => changedParams(lv.rule_set)).sort()).toEqual([...DB_PARAMS].sort());
        expect(liveness.some(lv => Object.values(lv.rule_set).some(ov => ov?.enabled === false))).toBe(true);
        expect(liveness.filter(lv => Object.values(lv.rule_set).some(ov => ov?.tier !== undefined)).length).toBeGreaterThanOrEqual(2);
    });

    it.each(liveness.map(lv => [lv.name, lv] as const))('%s', (_name, lv) => {
        const base = byName.get(lv.from);
        if (!base) throw new Error(`liveness.json: no scenario named "${lv.from}"`);
        const expected = { blocking: lv.blocking, warning: lv.warning };
        expect(evaluate(base, lv.rule_set)).toEqual(expected);
        // The change must move the verdict, or it proves nothing.
        expect(expected).not.toEqual({ blocking: base.blocking, warning: base.warning });
    });
});
