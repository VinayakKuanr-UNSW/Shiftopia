/**
 * Phase 4 Step 7 — Compliance Consents UI tests.
 *
 * Verifies:
 *   1. Rule & citation resolution reads from the organisation's active rule sets
 *      (Vietnam statute, BCEC agreement, or inactive fallback), never hardcoded.
 *   2. Employee flow: sees governing rule & citation, can decline without writing,
 *      can accept & give consent, sees own consents, and can withdraw active ones.
 *   3. Manager flow: sees consents in scope with employee names & signed evidence
 *      link, cannot record a paper consent without attaching a file, and submits
 *      with employee + scope + signed File when attached.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parseOrgRuleSets, type OrgRuleSets } from '../../../api/ruleSets.api';
import type { ComplianceConsent, ConsentEmployeeOption, ConsentWithEmployee } from '../../../api/consents.api';

const h = vi.hoisted(() => ({
    evidenceUrl: vi.fn(),
    toast: vi.fn(),
}));

vi.mock('../../../api/consents.api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api/consents.api')>();
    return {
        ...actual,
        evidenceUrl: h.evidenceUrl,
    };
});

vi.mock('@/modules/core/ui/primitives/use-toast', () => ({
    toast: h.toast,
}));

import { resolveConsentRuleInfo } from '../consentRules';
import { EmployeeConsentsPanel } from '../EmployeeConsentsPanel';
import { ManagerConsentsPanel } from '../ManagerConsentsPanel';

function makeRuleSets(over: Partial<{
    jurisdiction: string;
    statute: Array<Record<string, unknown>>;
    agreement: Array<Record<string, unknown>>;
}> = {}): OrgRuleSets {
    return parseOrgRuleSets({
        organization_id: 'org-1',
        organization_name: 'Hanoi Venue',
        jurisdiction: over.jurisdiction ?? 'VN',
        as_of_date: '2026-12-05',
        is_admin: false,
        policy_editable_rule_ids: [],
        platform_invariant_rule_ids: ['V8_NO_OVERLAP'],
        statute_sets: over.statute ?? [
            {
                id: 'vn-statute',
                code: 'vn_labour_code_2019',
                name: 'Vietnam Labour Code 2019',
                instrument: 'Labour Code No. 45/2019/QH14',
                jurisdiction: 'VN',
                layer: 'statute',
                status: 'published',
                version: 1,
                supersedes: null,
                published_at: '2026-12-05T00:00:00Z',
                valid_from: '2021-01-01',
                valid_to: null,
                in_force: true,
                scope: 'jurisdiction',
                rules: [
                    {
                        rule_id: 'V8_OVERTIME_CAP',
                        enabled: true,
                        tier: 'BLOCKING',
                        params: {
                            normal_daily_minutes: 480,
                            normal_weekly_minutes: 2880,
                            max_daily_overtime_minutes: 240,
                            max_daily_total_minutes: 720,
                            max_monthly_overtime_minutes: 2400,
                            max_annual_overtime_minutes: 12000,
                            consent_required: true,
                        },
                        citation: 'Vietnam Labour Code 2019 Art 105, Art 107',
                        citation_variants: null,
                    },
                ],
            },
        ],
        agreement_sets: over.agreement ?? [],
        policy_sets: [],
    });
}

const SAMPLE_CONSENT: ComplianceConsent = {
    id: 'consent-1',
    employeeId: 'emp-1',
    organizationId: 'org-1',
    kind: 'overtime',
    from: '2026-12-05',
    to: '2026-12-31',
    method: 'in_app',
    givenAt: '2026-12-05T01:00:00Z',
    evidencePath: null,
    note: 'December peak',
};

const SAMPLE_WITHDRAWN: ComplianceConsent = {
    id: 'consent-2',
    employeeId: 'emp-1',
    organizationId: 'org-1',
    kind: 'extra_consecutive_day',
    from: '2026-11-01',
    to: '2026-11-30',
    method: 'recorded_by_manager',
    givenAt: '2026-11-01T01:00:00Z',
    evidencePath: 'org-1/emp-1/signed.pdf',
    note: null,
    withdrawn_at: '2026-11-15T00:00:00Z',
};

const TEAM_CONSENTS: ConsentWithEmployee[] = [
    {
        ...SAMPLE_CONSENT,
        employeeName: 'Linh Nguyen',
    },
    {
        ...SAMPLE_WITHDRAWN,
        id: 'consent-paper',
        employeeId: 'emp-2',
        employeeName: 'Minh Tran',
        withdrawn_at: undefined,
        evidencePath: 'org-1/emp-2/paper-consent.pdf',
    },
];

const EMPLOYEES: ConsentEmployeeOption[] = [
    { id: 'emp-1', name: 'Linh Nguyen', email: 'linh@example.com' },
    { id: 'emp-2', name: 'Minh Tran', email: 'minh@example.com' },
];

describe('resolveConsentRuleInfo', () => {
    it('reads the live rule citation and instrument from the organisation rule set', () => {
        const vnSets = makeRuleSets();
        const ot = resolveConsentRuleInfo('overtime', vnSets);
        expect(ot.activeInOrg).toBe(true);
        expect(ot.ruleId).toBe('V8_OVERTIME_CAP');
        expect(ot.ruleName).toBe('Overtime Cap');
        expect(ot.citation).toBe('Vietnam Labour Code 2019 Art 105, Art 107');
        expect(ot.ruleSetName).toBe('Labour Code No. 45/2019/QH14');

        const inactive = resolveConsentRuleInfo('weekend_over_cap', vnSets);
        expect(inactive.activeInOrg).toBe(false);
        expect(inactive.citation).toBeNull();
    });

    it('reads agreement citations when an agreement rule set is in force', () => {
        const bcecSets = makeRuleSets({
            jurisdiction: 'AU-QLD',
            statute: [],
            agreement: [
                {
                    id: 'bcec-v2',
                    code: 'bcec_uca_2009',
                    name: 'BCEC Union Collective Agreement 2009',
                    instrument: 'AC327781',
                    jurisdiction: 'AU-QLD',
                    layer: 'agreement',
                    status: 'published',
                    version: 2,
                    supersedes: 'bcec-v1',
                    published_at: '2026-12-05T00:00:00Z',
                    valid_from: '2026-12-07',
                    valid_to: null,
                    in_force: true,
                    scope: 'organization',
                    rules: [
                        {
                            rule_id: 'V8_WEEKEND_DAYS_CAP',
                            enabled: true,
                            tier: 'BLOCKING',
                            params: { max_weekend_days: 52, period_start_month: 7, period_start_day: 1, consent_waivable: true },
                            citation: 'BCEC UCA 2009 cl 4.13',
                            citation_variants: null,
                        },
                    ],
                },
            ],
        });
        const wk = resolveConsentRuleInfo('weekend_over_cap', bcecSets);
        expect(wk.activeInOrg).toBe(true);
        expect(wk.citation).toBe('BCEC UCA 2009 cl 4.13');
    });
});

describe('EmployeeConsentsPanel', () => {
    beforeEach(() => {
        h.evidenceUrl.mockReset();
        h.toast.mockReset();
    });

    it('shows the governing rule and citation, lets the employee decline without writing, and accept to record', async () => {
        const onGive = vi.fn((_scope, cb) => cb.onSuccess());
        const onWithdraw = vi.fn();

        render(
            <EmployeeConsentsPanel
                consents={[SAMPLE_CONSENT, SAMPLE_WITHDRAWN]}
                isLoading={false}
                error={null}
                ruleSets={makeRuleSets()}
                isGiving={false}
                isWithdrawing={false}
                onGiveConsent={onGive}
                onWithdrawConsent={onWithdraw}
            />,
        );

        // Existing consents rendered (active + withdrawn)
        expect(screen.getByText('December peak')).toBeInTheDocument();
        expect(screen.getByText('Active')).toBeInTheDocument();
        expect(screen.getByText('Withdrawn')).toBeInTheDocument();

        // Open dialog and verify governing rule + citation are shown before confirming
        await userEvent.click(screen.getByRole('button', { name: /Give or respond to consent/i }));
        const notice = screen.getByTestId('consent-rule-notice');
        expect(notice).toHaveTextContent('Overtime Cap');
        expect(notice).toHaveTextContent('Vietnam Labour Code 2019 Art 105, Art 107');

        // Declining closes without writing anything
        await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
        expect(onGive).not.toHaveBeenCalled();

        // Re-open and accept
        await userEvent.click(screen.getByRole('button', { name: /Give or respond to consent/i }));
        const fromInput = screen.getByLabelText('Valid from');
        await userEvent.clear(fromInput);
        await userEvent.type(fromInput, '2026-12-10');
        await userEvent.type(screen.getByLabelText('Note (optional)'), 'Agreed to Saturday overtime');
        await userEvent.click(screen.getByRole('button', { name: /Accept & consent/i }));

        expect(onGive).toHaveBeenCalledWith(
            expect.objectContaining({
                kind: 'overtime',
                validFrom: '2026-12-10',
                validTo: null,
                note: 'Agreed to Saturday overtime',
            }),
            expect.any(Object),
        );
    });

    it('lets the employee withdraw an active consent', async () => {
        const onWithdraw = vi.fn((_id, cb) => cb.onSuccess());
        render(
            <EmployeeConsentsPanel
                consents={[SAMPLE_CONSENT, SAMPLE_WITHDRAWN]}
                isLoading={false}
                error={null}
                ruleSets={makeRuleSets()}
                isGiving={false}
                isWithdrawing={false}
                onGiveConsent={vi.fn()}
                onWithdrawConsent={onWithdraw}
            />,
        );

        const withdrawButtons = screen.getAllByRole('button', { name: /Withdraw/i });
        expect(withdrawButtons).toHaveLength(1); // Only active consent has Withdraw
        await userEvent.click(withdrawButtons[0]);
        expect(onWithdraw).toHaveBeenCalledWith('consent-1', expect.any(Object));
    });
});

describe('ManagerConsentsPanel', () => {
    beforeEach(() => {
        h.evidenceUrl.mockReset();
        h.toast.mockReset();
    });

    it('lists scoped consents, opens signed copy, and requires a file attachment for paper consent', async () => {
        const onRecord = vi.fn((_args, cb) => cb.onSuccess());
        const onWithdraw = vi.fn();
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        h.evidenceUrl.mockResolvedValue('https://signed.example.test/paper-consent.pdf');

        render(
            <ManagerConsentsPanel
                consents={TEAM_CONSENTS}
                employees={EMPLOYEES}
                isLoading={false}
                error={null}
                ruleSets={makeRuleSets()}
                canRecordPaper={true}
                isRecording={false}
                isWithdrawing={false}
                onRecordConsent={onRecord}
                onWithdrawConsent={onWithdraw}
            />,
        );

        expect(screen.getByText('Linh Nguyen')).toBeInTheDocument();
        expect(screen.getByText('Minh Tran')).toBeInTheDocument();

        // Open signed copy link
        await userEvent.click(screen.getByRole('button', { name: /Signed copy/i }));
        await waitFor(() => {
            expect(h.evidenceUrl).toHaveBeenCalledWith('org-1/emp-2/paper-consent.pdf');
            expect(openSpy).toHaveBeenCalledWith(
                'https://signed.example.test/paper-consent.pdf',
                '_blank',
                'noopener,noreferrer',
            );
        });
        openSpy.mockRestore();

        // Open Record paper consent dialog
        await userEvent.click(screen.getByRole('button', { name: /Record paper consent/i }));
        expect(screen.getByTestId('consent-rule-notice')).toHaveTextContent('Vietnam Labour Code 2019 Art 105, Art 107');

        // Submit without file -> blocked with alert
        const dialogSubmit = screen.getAllByRole('button', { name: /Record paper consent/i }).at(-1)!;
        await userEvent.click(dialogSubmit);
        expect(screen.getByRole('alert')).toHaveTextContent(/Attach a signed copy/i);
        expect(onRecord).not.toHaveBeenCalled();

        // Attach signed PDF and submit -> calls onRecordConsent with file
        const pdf = new File(['signed-bytes'], 'overtime-signed.pdf', { type: 'application/pdf' });
        const fileInput = screen.getByLabelText(/Signed consent copy/i) as HTMLInputElement;
        await userEvent.upload(fileInput, pdf);

        const fromInput = screen.getByLabelText('Valid from');
        await userEvent.clear(fromInput);
        await userEvent.type(fromInput, '2026-12-12');

        await userEvent.click(dialogSubmit);
        expect(onRecord).toHaveBeenCalledWith(
            expect.objectContaining({
                targetEmployeeId: 'emp-1',
                scope: expect.objectContaining({ kind: 'overtime', validFrom: '2026-12-12' }),
                evidence: pdf,
            }),
            expect.any(Object),
        );
    });

    it('hides write controls for view-only managers', () => {
        render(
            <ManagerConsentsPanel
                consents={TEAM_CONSENTS}
                employees={EMPLOYEES}
                isLoading={false}
                error={null}
                ruleSets={makeRuleSets()}
                canRecordPaper={false}
                isRecording={false}
                isWithdrawing={false}
                onRecordConsent={vi.fn()}
                onWithdrawConsent={vi.fn()}
            />,
        );

        expect(screen.getByText('Linh Nguyen')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Record paper consent/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /Withdraw/i })).toBeNull();
        expect(screen.getByRole('button', { name: /Signed copy/i })).toBeInTheDocument();
    });
});
