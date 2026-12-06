/**
 * The Phase 4 seed (supabase/migrations/20261205170000_compliance_phase4_rule_sets.sql)
 * holds the numbers both engines were proven on.
 *
 *   1. Every enabled row's params pass the rule's strict schema, and every row
 *      cites something.
 *   2. The Phase 4 kinds in Vietnam's, Hong Kong's and BCEC v2's sets equal the
 *      country-parity answer key's rule sets, so the parity runs test the
 *      seeded law and not a copy of it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { RULE_PARAM_SCHEMAS, type RegisteredRuleId } from '..';

const MIGRATION = 'supabase/migrations/20261205170000_compliance_phase4_rule_sets.sql';
const KEY = 'src/modules/compliance/__tests__/country-parity/scenarios.json';

const SET_IDS: Record<string, string> = {
    VN: '10000000-0000-4000-8000-000000000011',
    HK: '10000000-0000-4000-8000-000000000012',
    BCEC: '10000000-0000-4000-8000-000000000003',
};

interface SeedRow {
    setId: string;
    ruleId: string;
    enabled: boolean;
    params: Record<string, unknown>;
    citation: string;
}

/** Rows written as ('<set>'::uuid, '<RULE>', <enabled>, '<TIER>', '<json>'::jsonb, '<citation>'). */
function seedRows(): SeedRow[] {
    const sql = readFileSync(MIGRATION, 'utf8');
    const row = /\('([0-9a-f-]{36})'::uuid,\s*'([A-Z0-9_]+)',\s*(true|false),\s*'(?:BLOCKING|WARNING)',\s*'(\{[^']*\})'::jsonb,\s*'((?:[^']|'')*)'\)/g;
    return [...sql.matchAll(row)].map(m => ({
        setId: m[1],
        ruleId: m[2],
        enabled: m[3] === 'true',
        params: JSON.parse(m[4]) as Record<string, unknown>,
        citation: m[5],
    }));
}

const rows = seedRows();
const key = JSON.parse(readFileSync(KEY, 'utf8')) as { rule_sets: Record<string, Record<string, Record<string, unknown>>> };

describe('Phase 4 seed', () => {
    it('reads the seeded rows', () => {
        expect(rows.length).toBeGreaterThanOrEqual(15);
    });

    it.each(rows.filter(r => r.enabled).map(r => [`${r.setId} ${r.ruleId}`, r] as const))(
        '%s: params pass the strict schema',
        (_label, r) => {
            const schema = RULE_PARAM_SCHEMAS[r.ruleId as RegisteredRuleId];
            expect(schema, r.ruleId).toBeDefined();
            expect(() => schema.parse(r.params)).not.toThrow();
        },
    );

    it('cites something on every row', () => {
        for (const r of rows) expect(r.citation.trim(), `${r.setId} ${r.ruleId}`).not.toBe('');
    });

    it.each(Object.entries(SET_IDS))('%s: the Phase 4 kinds equal the country-parity key', (name, setId) => {
        const expected = key.rule_sets[name];
        const seeded = Object.fromEntries(
            rows.filter(r => r.setId === setId && r.enabled && r.ruleId in expected).map(r => [r.ruleId, r.params]),
        );
        expect(seeded).toEqual(expected);
    });
});
