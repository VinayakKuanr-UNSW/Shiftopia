import { describe, it, expect } from 'vitest';
import { readMigrationFile } from '@/test/migrations';
import { DATABASE_STAGE_POLICY, STAGE_POLICY, type DatabaseStage } from '../stage-policy';
import { RULE_REGISTRY } from '../../registry';
import { ICC_SEED } from '../../registry/icc-seed';

/**
 * The database's stage policy and the app's must say the same thing.
 *
 * `internal.compliance_stage_policy` decides which rules and tiers each stage
 * the database runs reports; `DATABASE_STAGE_POLICY` is its TS mirror. A shared
 * constants file cannot cross the TS/SQL boundary, so this reads the migration
 * and compares the two entry by entry.
 */

const MIGRATION = '20261204170000_compliance_front_door.sql';
const COMPLETION_MIGRATION = '20261205180000_compliance_completion_stage.sql';
const CONSOLIDATION_MIGRATION = '20261206100000_compliance_rule_consolidation.sql';
const sql = readMigrationFile(MIGRATION).replace(/--.*$/gm, '');
const completionSql = readMigrationFile(COMPLETION_MIGRATION).replace(/--.*$/gm, '');
const consolidationSql = readMigrationFile(CONSOLIDATION_MIGRATION).replace(/--.*$/gm, '');

function functionBody(signature: string, source = sql): string {
    const start = source.indexOf(`FUNCTION ${signature}(`);
    expect(start, `${signature} is not defined`).toBeGreaterThanOrEqual(0);
    const end = source.indexOf('$function$;', start);
    return source.slice(start, end);
}

/** `WHEN '<stage>' THEN '<json>'::jsonb` lines of internal.compliance_stage_policy. */
function sqlPolicy(): Record<string, unknown> {
    const body = functionBody('internal.compliance_stage_policy', consolidationSql);
    const entries = [...body.matchAll(/WHEN '(\w+)' THEN '(\{.*\})'::jsonb/g)];
    return Object.fromEntries(entries.map(([, stage, json]) => [stage, JSON.parse(json)]));
}

describe('the database stage policy', () => {
    it('equals the TS mirror, stage by stage', () => {
        const fromTs = Object.fromEntries(
            Object.entries(DATABASE_STAGE_POLICY).map(([stage, e]) => [
                stage,
                {
                    rules: e.rules,
                    tiers: [...e.tiers],
                    ...(e.downgrade_to ? { downgrade_to: e.downgrade_to } : {}),
                },
            ]),
        );
        expect(sqlPolicy()).toEqual(fromTs);
    });

    it('covers every app stage the server engine answers', () => {
        const serverStages = Object.entries(STAGE_POLICY)
            .filter(([, e]) => e.engine === 'server')
            .map(([stage]) => stage);
        expect(serverStages.length).toBeGreaterThan(0);
        for (const stage of serverStages) {
            expect(Object.keys(DATABASE_STAGE_POLICY)).toContain(stage);
        }
    });

    it('names only registered rules, each of a tier the stage reports', () => {
        for (const [stage, entry] of Object.entries(DATABASE_STAGE_POLICY) as [DatabaseStage, typeof DATABASE_STAGE_POLICY[DatabaseStage]][]) {
            if (entry.rules === 'all') continue;
            for (const ruleId of entry.rules) {
                expect(RULE_REGISTRY, `${stage}: ${ruleId} is not registered`).toHaveProperty(ruleId);
                const seeded = ICC_SEED.rules[ruleId as keyof typeof ICC_SEED.rules];
                expect(entry.tiers, `${stage}: ${ruleId} is ${seeded.tier} in ICC's set`).toContain(seeded.tier);
            }
        }
    });

    it('refuses a stage it does not know rather than running everything', () => {
        expect(functionBody('internal.compliance_stage_policy', consolidationSql)).toMatch(/IF v_policy IS NULL THEN\s*RAISE EXCEPTION/);
    });

    it('completion stage covers all rules and downgrades every hit to WARNING (D3)', () => {
        expect(DATABASE_STAGE_POLICY.completion).toEqual({
            rules: 'all',
            tiers: ['BLOCKING', 'WARNING'],
            downgrade_to: 'WARNING',
        });
        expect(STAGE_POLICY.completion.downgradeTo).toBe('WARNING');
        const checkBody = functionBody('internal.compliance_check', completionSql);
        expect(checkBody).toContain("v_policy ->> 'downgrade_to'");
        expect(checkBody).toContain("'use_actuals', (p_stage = 'completion')");
    });
});

describe('the callers ask the stage, not a rule list', () => {
    it('sm_place_bid names no rule ids', () => {
        const bid = functionBody('public.sm_place_bid');
        expect(bid).toContain("internal.compliance_check('bid_place'");
        expect(bid).not.toMatch(/'V8_[A-Z_0-9]+'/);
        expect(bid).not.toContain('eba_check_assignment');
    });

    it('the commit trigger asks stage commit and takes the first hit', () => {
        const trigger = functionBody('internal.trg_shift_eba_compliance');
        expect(trigger).toContain("internal.compliance_check('commit'");
        expect(trigger).toMatch(/WHERE r\.rule_id IS NOT NULL\s+ORDER BY r\.ordinality\s+LIMIT 1/);
        expect(trigger).not.toContain('eba_check_assignment');
    });

    it('the public door is guarded and the internal one is not granted to clients', () => {
        const door = functionBody('public.compliance_check');
        expect(door).toContain('public.sm_request_is_system()');
        expect(door).toContain('public.can_view_employee_schedule(');
        expect(door).toContain("ERRCODE = '42501'");
        expect(sql).toContain('REVOKE ALL ON FUNCTION internal.compliance_check(text, jsonb) FROM PUBLIC, anon, authenticated;');
        expect(sql).toContain('REVOKE ALL ON FUNCTION public.compliance_check(text, jsonb) FROM PUBLIC, anon;');
    });

    it('resolves layer and citation from the rule set, never a literal', () => {
        const core = functionBody('internal.compliance_check');
        expect(core).toContain('internal.compliance_rule_set_for(v_org, v_date)');
        expect(core).toContain('internal.compliance_rule_citation(v_set, v_hit.rule_id)');
        expect(core).not.toMatch(/'icc_|ICC EBA/);
    });
});
