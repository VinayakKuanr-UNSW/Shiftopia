import { describe, it, expect } from 'vitest';
import { readMigrationFile } from '@/test/migrations';

/**
 * The RPCs an organization Administrator uses to author a Policy rule set
 * (Phase 3 step 7). The dry run on the dev database proves the behaviour; this
 * pins the guards so an edit to the file cannot quietly drop one.
 *
 * Two defects this guards against, both in the first draft of the migration:
 *  - the list of rules a policy may edit was a literal array, so it drifted
 *    from internal.compliance_policy_editable_rule (the gate the writes use);
 *  - upsert accepted any params object, so a typo'd key or a string where a
 *    number belongs was stored in a draft and published as a dead parameter.
 */

const MIGRATION = '20261205150000_compliance_policy_authoring_rpcs.sql';
const sql = readMigrationFile(MIGRATION).replace(/--.*$/gm, '');

const FUNCTIONS = [
    'list_org_compliance_rule_sets(uuid, date)',
    'create_policy_rule_set_draft(uuid, text, uuid)',
    'upsert_policy_rule_set_rule(uuid, text, boolean, text, jsonb, text)',
    'remove_policy_rule_set_rule(uuid, text)',
    'discard_policy_rule_set_draft(uuid)',
];

/** The body of one function, from its CREATE to the next CREATE. */
function bodyOf(name: string): string {
    const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
    const next = sql.indexOf('CREATE OR REPLACE FUNCTION', start + 1);
    return sql.slice(start, next === -1 ? undefined : next);
}

describe('policy authoring RPCs', () => {
    it.each(FUNCTIONS)('%s is closed to anon and open to authenticated', (signature) => {
        expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${signature} FROM PUBLIC, anon;`);
        expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${signature} TO authenticated, service_role;`);
    });

    it('lists the editable rules from the same gate the writes use, not a literal', () => {
        const list = bodyOf('list_org_compliance_rule_sets');
        expect(list).toMatch(/WHERE internal\.compliance_policy_editable_rule\(k\)/);
        expect(list).not.toMatch(/'policy_editable_rule_ids',\s*jsonb_build_array\(/);
    });

    it('shows policy drafts to Administrators only', () => {
        expect(bodyOf('list_org_compliance_rule_sets')).toMatch(/rs\.status = 'published' OR v_is_admin/);
    });

    it('upsert rejects an unknown parameter key and a value of the wrong JSON type', () => {
        const upsert = bodyOf('upsert_policy_rule_set_rule');
        expect(upsert).toMatch(/PERFORM internal\.compliance_param_strictness\(p_rule_id, v_key\)/);
        expect(upsert).toMatch(/EXCEPTION WHEN SQLSTATE 'P0002' THEN/);
        expect(upsert).toMatch(/jsonb_typeof\(v_val\) <> v_expected/);
    });

    it.each(['upsert_policy_rule_set_rule', 'remove_policy_rule_set_rule', 'discard_policy_rule_set_draft'])(
        '%s edits only an Administrator\'s draft policy set',
        (name) => {
            const body = bodyOf(name);
            expect(body).toMatch(/NOT public\.is_org_admin\(v_rs\.organization_id\)/);
            expect(body).toMatch(/v_rs\.status <> 'draft'/);
            expect(body).toMatch(/Only Policy rule sets may be/);
        },
    );

    it('upsert refuses platform invariants and non-policy rules', () => {
        const upsert = bodyOf('upsert_policy_rule_set_rule');
        expect(upsert).toMatch(/internal\.compliance_platform_invariant_rules\(\)/);
        expect(upsert).toMatch(/internal\.compliance_policy_editable_rule\(p_rule_id\)/);
    });

    it('creating a draft needs an Administrator', () => {
        expect(bodyOf('create_policy_rule_set_draft')).toMatch(/NOT public\.is_org_admin\(p_organization_id\)/);
    });
});
