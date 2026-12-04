import { describe, it, expect } from 'vitest';
import { readMigrationFile } from '@/test/migrations';
import { RULE_REGISTRY } from '../rules';
import { ICC_SEED } from '@/modules/compliance/testing';

/**
 * Rules the database enforces and no app engine evaluates.
 *
 * FT_ONE_SHIFT_PER_DAY (cl 39.1) is registry rule 38. It stays in
 * trg_shift_ft_one_per_day only — showing it in the labour layer earlier would
 * be a behaviour change (Phase 3) — so no TS liveness case can reach it. This
 * pins the trigger to READ its number and citation from the organization's
 * rule set. The migration's dry run proves the read is live: under a set
 * allowing 2, a second same-day full-time shift ICC refuses is accepted and a
 * third is refused.
 */

const MIGRATION = '20261204180000_ft_one_shift_per_day_reads_rule_set.sql';
const sql = readMigrationFile(MIGRATION).replace(/--.*$/gm, '');

describe('FT_ONE_SHIFT_PER_DAY', () => {
    it('is registered and seeded for ICC at one shift a day', () => {
        expect(RULE_REGISTRY).toHaveProperty('FT_ONE_SHIFT_PER_DAY');
        expect(ICC_SEED.rules.FT_ONE_SHIFT_PER_DAY.params).toEqual({ max_shifts: 1 });
    });

    it('the trigger reads max_shifts and the citation from the set for the shift', () => {
        expect(sql).toContain('internal.compliance_rule_set_for(NEW.organization_id, NEW.shift_date)');
        expect(sql).toMatch(/v_max := internal\.compliance_rule_param_int\(v_rules, 'FT_ONE_SHIFT_PER_DAY', 'max_shifts'\)/);
        expect(sql).toMatch(/IF v_count >= v_max THEN/);
        expect(sql).toContain("internal.compliance_rule_citation(v_rules, 'FT_ONE_SHIFT_PER_DAY')");
    });

    it('carries no ICC literal and keeps the error callers read', () => {
        expect(sql).not.toMatch(/ICC EBA|cl 39\.1/);
        expect(sql).toContain("USING ERRCODE = 'check_violation', HINT = 'FT_ONE_SHIFT_PER_DAY'");
    });

    it('resolves the set only when the person already holds a shift that day', () => {
        expect(sql.indexOf('IF v_count = 0 THEN')).toBeLessThan(sql.indexOf('internal.compliance_rule_set_for('));
    });
});
