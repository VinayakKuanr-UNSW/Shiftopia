#!/usr/bin/env node
/**
 * gen-country-parity-sql.mjs — country-rule parity (database half)
 * ────────────────────────────────────────────────────────────────────────────
 * The Phase 4 kinds live in V8 (src/modules/compliance/v8/rules) and in
 * internal.compliance_evaluate_extended. One answer key holds them together:
 *
 *   src/modules/compliance/__tests__/country-parity/scenarios.json
 *   src/modules/compliance/__tests__/country-parity/liveness.json
 *
 * country-parity.test.ts runs the key through V8 in CI. This script turns the
 * same key into ONE query against internal.compliance_evaluate_extended, a
 * pure function of its arguments: no tables are seeded or touched.
 *
 * Usage:
 *   node scripts/gen-country-parity-sql.mjs > country-parity.sql
 *   then run it against the database (Supabase MCP execute_sql, or psql).
 *
 * The query returns one row per scenario the database DISAGREES with, then a
 * final "TOTAL" row. Only the total row means the engines agree.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIccSeed } from './gen-compliance-seed.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(here, '../src/modules/compliance/__tests__/country-parity');

const literal = (text) => `'${String(text).replace(/'/g, "''")}'`;
const textArray = (ids) => (ids.length === 0 ? `ARRAY[]::text[]` : `ARRAY[${ids.map(literal).join(', ')}]::text[]`);
const jsonb = (value) => `${literal(JSON.stringify(value))}::jsonb`;

const key = JSON.parse(readFileSync(resolve(FIXTURES, 'scenarios.json'), 'utf8'));
const liveness = JSON.parse(readFileSync(resolve(FIXTURES, 'liveness.json'), 'utf8')).scenarios;
const byName = new Map(key.scenarios.map((sc) => [sc.name, sc]));

/** Tiers come from the registry, as the seeded sets' do. */
const { ICC_SEED } = await loadIccSeed();

/** The same position-based ids country-parity.test.ts gives the shifts. */
const shiftId = (i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;

function addDays(date, days) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

const expand = (shifts) =>
    shifts.flatMap((s) => Array.from({ length: s.repeat ?? 1 }, (_, k) => ({ ...s, date: addDays(s.date, k * (s.step ?? 1)) })));

function rulesOf(sc, extra) {
    const params = key.rule_sets[sc.rule_set];
    if (!params) throw new Error(`scenarios.json: no rule set "${sc.rule_set}"`);
    const rules = {};
    for (const [id, p] of Object.entries(params)) {
        rules[id] = { enabled: true, tier: ICC_SEED.rules[id].tier, params: { ...p } };
    }
    for (const [id, ov] of Object.entries(extra)) {
        const base = rules[id] ?? { enabled: false, tier: ICC_SEED.rules[id].tier, params: {} };
        rules[id] = {
            enabled: ov.enabled ?? base.enabled,
            tier: ov.tier ?? base.tier,
            params: { ...base.params, ...(ov.params ?? {}) },
        };
    }
    return rules;
}

function row(name, sc, extra, blocking, warning) {
    const shifts = expand(sc.shifts).map((s, i) => ({
        id: shiftId(i),
        shift_date: s.date,
        start_time: s.start,
        end_time: s.end,
        unpaid_break_minutes: s.unpaid ?? 0,
        is_candidate: s.candidate ?? false,
    }));
    const candidateIds = shifts.filter((s) => s.is_candidate).map((s) => s.id);
    const facts = {
        contract_type: sc.employee.contract_type,
        consents: (sc.consents ?? []).map((c) => ({
            kind: c.kind,
            from: c.from ?? null,
            to: c.to ?? null,
            withdrawn_at: c.withdrawn_at ?? null,
            shift_ids: c.candidates ? candidateIds : null,
        })),
        ...(sc.context?.proposed_at ? { proposed_at: sc.context.proposed_at } : {}),
        ...(sc.context?.timezone ? { timezone: sc.context.timezone } : {}),
        ...(sc.context?.emergency ? { emergency: true } : {}),
    };
    return `  (${[literal(name), jsonb(facts), jsonb(shifts), jsonb(rulesOf(sc, extra)), textArray(blocking), textArray(warning)].join(', ')})`;
}

const rows = [
    ...key.scenarios.map((sc) => row(sc.name, sc, {}, sc.blocking, sc.warning)),
    ...liveness.map((lv) => {
        const base = byName.get(lv.from);
        if (!base) throw new Error(`liveness.json: no scenario named "${lv.from}"`);
        return row(`liveness: ${lv.name}`, base, lv.rule_set, lv.blocking, lv.warning);
    }),
];

process.stdout.write(`WITH sc(name, facts, shifts, rules, exp_block, exp_warn) AS (VALUES
${rows.join(',\n')}
)
SELECT sc.name, g.got_block, sc.exp_block, g.got_warn, sc.exp_warn
  FROM sc
 CROSS JOIN LATERAL (
     WITH r AS (SELECT DISTINCT e.rule_id, e.tier FROM internal.compliance_evaluate_extended(sc.facts, sc.shifts, sc.rules) e)
     SELECT COALESCE((SELECT array_agg(r.rule_id ORDER BY r.rule_id COLLATE "C") FROM r WHERE r.tier = 'BLOCKING'), '{}') AS got_block,
            COALESCE((SELECT array_agg(r.rule_id ORDER BY r.rule_id COLLATE "C") FROM r WHERE r.tier = 'WARNING'), '{}') AS got_warn
 ) g
 WHERE g.got_block IS DISTINCT FROM sc.exp_block OR g.got_warn IS DISTINCT FROM sc.exp_warn
UNION ALL
SELECT 'TOTAL scenarios: ' || count(*) FILTER (WHERE sc.name NOT LIKE 'liveness: %')
       || ' + liveness: ' || count(*) FILTER (WHERE sc.name LIKE 'liveness: %'), NULL, NULL, NULL, NULL FROM sc;
`);
