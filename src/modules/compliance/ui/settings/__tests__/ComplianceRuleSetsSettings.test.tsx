/**
 * Settings → Compliance: the rule-set list parses the RPC's jsonb, a draft
 * Policy rule is checked against its schema before the round trip, a rule a
 * draft adds starts from the Agreement in force (never a literal), and only an
 * Administrator sees the draft editor.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseOrgRuleSets, policyParamsError, type OrgRuleSets } from '../../../api/ruleSets.api';
import { addableRules, paramFields, paramsFromFields } from '../policyDraft';

const rule = (rule_id: string, params: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    rule_id, enabled: true, tier: 'BLOCKING', params, citation: 'cl 1', citation_variants: null, ...extra,
});
const set = (over: Record<string, unknown>) => ({
    id: 'set', code: 'code', name: 'Set', instrument: null, jurisdiction: 'AU-NSW', layer: 'agreement',
    status: 'published', version: 1, supersedes: null, published_at: '2026-12-01T00:00:00Z',
    valid_from: '2026-01-01', valid_to: null, in_force: true, scope: 'organization', rules: [], ...over,
});

const RAW = {
    organization_id: 'org', organization_name: 'Venue', jurisdiction: 'AU-NSW', as_of_date: '2026-12-05',
    is_admin: true,
    policy_editable_rule_ids: ['SHAPE_SPREAD_GUARDRAIL', 'V8_AVAILABILITY_CONFLICT'],
    platform_invariant_rule_ids: ['V8_NO_OVERLAP'],
    statute_sets: [set({ id: 'st', layer: 'statute', scope: 'jurisdiction', rules: [rule('V8_MIN_REST_GAP', { min_minutes: 600, agreement_min_minutes: 480, multi_hire_min_minutes: 480 })] })],
    agreement_sets: [set({ id: 'ag', rules: [
        rule('V8_STREAK_LIMIT', { max_consecutive_days: 6 }),
        rule('V8_NO_OVERLAP', {}),
        rule('V8_SPLIT_SHIFT', { max_gap_minutes: 120 }, { enabled: false }),
    ] })],
    policy_sets: [set({ id: 'draft', layer: 'policy', status: 'draft', version: 3, valid_from: null, in_force: false, rules: [
        rule('SHAPE_SPREAD_GUARDRAIL', { max_spread_minutes: 720 }, { tier: 'WARNING' }),
    ] })],
};

describe('parseOrgRuleSets', () => {
    it('reads every layer and the editable / invariant lists', () => {
        const d = parseOrgRuleSets(RAW);
        expect(d.isAdmin).toBe(true);
        expect(d.statute[0].scope).toBe('jurisdiction');
        expect(d.agreement[0].rules.map((r) => r.ruleId)).toEqual(['V8_STREAK_LIMIT', 'V8_NO_OVERLAP', 'V8_SPLIT_SHIFT']);
        expect(d.policy[0]).toMatchObject({ status: 'draft', version: 3, inForce: false });
        expect(d.policyEditableRuleIds).toContain('SHAPE_SPREAD_GUARDRAIL');
    });

    it('refuses an empty response rather than showing no rules', () => {
        expect(() => parseOrgRuleSets(null)).toThrow();
    });
});

describe('policy params', () => {
    it('accepts params that fit the schema and names what does not', () => {
        expect(policyParamsError('SHAPE_SPREAD_GUARDRAIL', { max_spread_minutes: 600 })).toBeNull();
        expect(policyParamsError('SHAPE_SPREAD_GUARDRAIL', { max_spread_minutes: -1 })).not.toBeNull();
        expect(policyParamsError('SHAPE_SPREAD_GUARDRAIL', { max_spread: 600 })).not.toBeNull();
        expect(policyParamsError('NOT_A_RULE', {})).toMatch(/Unknown rule/);
    });

    it('round-trips number, boolean and list fields', () => {
        const params = { enforce: true, peak_window_days: [7, 14], max_minutes: 600 };
        expect(paramsFromFields(paramFields(params))).toEqual(params);
        const blank = paramFields({ max_minutes: 600 }).map((f) => ({ ...f, text: '' }));
        expect(Number.isNaN(paramsFromFields(blank).max_minutes)).toBe(true);
    });
});

describe('addableRules', () => {
    it('offers in-force agreement rules first, then statute, never an invariant or a held or disabled rule', () => {
        const d = parseOrgRuleSets(RAW);
        const offered = addableRules(d, d.policy[0]);
        expect(offered.map((c) => c.ruleId)).toEqual(['V8_MIN_REST_GAP', 'V8_STREAK_LIMIT']);
        expect(offered.find((c) => c.ruleId === 'V8_STREAK_LIMIT')?.from.params).toEqual({ max_consecutive_days: 6 });
        expect(offered.find((c) => c.ruleId === 'V8_MIN_REST_GAP')?.fromSet.layer).toBe('statute');
    });
});

const h = vi.hoisted(() => ({ data: null as OrgRuleSets | null, upsert: vi.fn(), hookSpy: vi.fn() }));
const mutation = (fn = vi.fn()) => ({ mutate: fn, isPending: false });

vi.mock('../useComplianceRuleSets', () => ({
    useComplianceRuleSets: (orgId?: string | null) => {
        h.hookSpy(orgId);
        return {
            data: h.data, isLoading: false, error: null, organizationId: orgId ?? 'org',
            createDraft: mutation(), upsertRule: mutation(h.upsert), removeRule: mutation(),
            discardDraft: mutation(), publishDraft: mutation(),
        };
    },
}));

import { ComplianceRuleSetsSettings } from '../ComplianceRuleSetsSettings';

describe('ComplianceRuleSetsSettings', () => {
    beforeEach(() => { h.upsert.mockReset(); h.hookSpy.mockReset(); });

    it('forwards an explicit organizationId override to useComplianceRuleSets', () => {
        h.data = parseOrgRuleSets(RAW);
        render(<ComplianceRuleSetsSettings organizationId="org-bcec" />);
        expect(h.hookSpy).toHaveBeenCalledWith('org-bcec');
    });

    it('shows an Administrator the draft editor', () => {
        h.data = parseOrgRuleSets(RAW);
        render(<ComplianceRuleSetsSettings />);
        expect(screen.getByRole('button', { name: 'Publish' })).toBeInTheDocument();
        expect(screen.getByText('Statute')).toBeInTheDocument();
    });

    it('shows a member the layers without controls', () => {
        h.data = parseOrgRuleSets({ ...RAW, is_admin: false, policy_sets: [] });
        render(<ComplianceRuleSetsSettings />);
        expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
        expect(screen.queryByRole('button', { name: /New draft/ })).toBeNull();
        expect(screen.getByText(/Only your organisation's Administrator/)).toBeInTheDocument();
    });

    it('does not send a parameter the schema refuses', async () => {
        h.data = parseOrgRuleSets(RAW);
        render(<ComplianceRuleSetsSettings />);
        const input = screen.getByDisplayValue('720');
        await userEvent.clear(input);
        await userEvent.type(input, '0');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it('sends a valid tightened parameter', async () => {
        h.data = parseOrgRuleSets(RAW);
        render(<ComplianceRuleSetsSettings />);
        const input = screen.getByDisplayValue('720');
        await userEvent.clear(input);
        await userEvent.type(input, '600');
        await userEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(h.upsert).toHaveBeenCalledWith(
            expect.objectContaining({ ruleSetId: 'draft', ruleId: 'SHAPE_SPREAD_GUARDRAIL', params: { max_spread_minutes: 600 } }),
            expect.anything(),
        );
    });

    it('pulls platform invariants out of Agreement into a collapsible Platform Guardrails section', async () => {
        h.data = parseOrgRuleSets(RAW);
        render(<ComplianceRuleSetsSettings />);

        // V8_NO_OVERLAP is a platform invariant — hidden from Agreement table while Guardrails is collapsed
        expect(screen.queryByText('V8_NO_OVERLAP')).toBeNull();
        expect(screen.getByText('V8_STREAK_LIMIT')).toBeInTheDocument();

        const toggle = screen.getByRole('button', { name: /Platform Guardrails/i });
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await userEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('V8_NO_OVERLAP')).toBeInTheDocument();
        expect(screen.getByText('Always Blocking')).toBeInTheDocument();
    });

    it('collapses inactive agreement rules behind a toggle and groups active rules by domain', async () => {
        h.data = parseOrgRuleSets({
            ...RAW,
            agreement_sets: [set({
                id: 'ag',
                rules: [
                    rule('SHAPE_MEAL_BREAK', { threshold_minutes: 300, min_minutes: 30 }),
                    rule('V8_STREAK_LIMIT', { max_consecutive_days: 10 }),
                    rule('V8_SPLIT_SHIFT', { max_gap_minutes: 180 }, { enabled: false }),
                ],
            })],
        });
        render(<ComplianceRuleSetsSettings />);

        // Two distinct domains render group headings
        expect(screen.getByText(/Meal Breaks & Rest Pauses \(1\)/)).toBeInTheDocument();
        expect(screen.getByText(/Rest Gaps, Fatigue & Roster Notice \(1\)/)).toBeInTheDocument();

        // Inactive rule hidden by default
        expect(screen.queryByText('V8_SPLIT_SHIFT')).toBeNull();
        const showBtn = screen.getByRole('button', { name: /Show 1 inactive rule/i });
        await userEvent.click(showBtn);
        expect(screen.getByText('V8_SPLIT_SHIFT')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Hide 1 inactive rule/i })).toBeInTheDocument();
    });
});
