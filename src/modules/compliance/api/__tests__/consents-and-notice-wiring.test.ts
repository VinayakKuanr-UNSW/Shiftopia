/**
 * checkCompliance carries a request's consents and notice facts to the V8
 * rules (CheckRequest.consents / proposedAt / emergency / timezone →
 * V8Config.context). Fails against the Phase 3 code, where `consents` was an
 * unused Record<string, true> and nothing reached the rules.
 */
import { describe, expect, it } from 'vitest';

import { checkCompliance } from '../checkCompliance';
import { makeSyntheticRuleSet } from '../../registry/icc-seed';
import type { CheckRequest } from '../types';
import type { V8Consent } from '../../v8/types';

const EMPLOYEE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHIFT = '55555555-5555-4555-8555-555555555551';

const OVERTIME_SET = makeSyntheticRuleSet({
    V8_OVERTIME_CAP: {
        enabled: true,
        params: {
            normal_daily_minutes: 480, normal_weekly_minutes: 2880,
            max_daily_overtime_minutes: 240, max_daily_total_minutes: 720,
            max_monthly_overtime_minutes: 2400, max_annual_overtime_minutes: 12000,
            week_start_dow: 1, requires_consent: true,
        },
    },
});

const NOTICE_SET = makeSyntheticRuleSet({
    V8_ROSTER_CHANGE_NOTICE: {
        enabled: true,
        params: { permanent_minutes: 8640, flexible_minutes: 2880, casual_minutes: 120, emergency_minutes: 1440 },
    },
});

function request(ruleSet: CheckRequest['ruleSet'], extra: Partial<CheckRequest>, end = '18:30'): CheckRequest {
    return {
        stage: 'assign',
        ruleSet,
        changes: [{
            employeeId: EMPLOYEE,
            gains: [{ id: SHIFT, shiftDate: '2027-01-04', startTime: '08:00', endTime: end, unpaidBreakMinutes: 30 }],
            loses: [],
            prefetched: { existingShifts: [] },
        }],
        ...extra,
    };
}

const ruleIds = (req: CheckRequest) => checkCompliance.sync(req).hits.map(h => h.ruleId);

describe('consents reach the rules through checkCompliance', () => {
    const consent: V8Consent = { id: 'c1', kind: 'overtime', from: '2027-01-01', to: '2027-01-31' };

    it('blocks a 10h day without an overtime consent', () => {
        expect(ruleIds(request(OVERTIME_SET, {}))).toContain('V8_OVERTIME_CAP');
    });

    it('passes it with one', () => {
        expect(ruleIds(request(OVERTIME_SET, { consents: { [EMPLOYEE]: [consent] } }))).not.toContain('V8_OVERTIME_CAP');
    });

    it('blocks it again once the consent is withdrawn before the date', () => {
        const withdrawn = { ...consent, withdrawn_at: '2027-01-02T09:00:00Z' };
        expect(ruleIds(request(OVERTIME_SET, { consents: { [EMPLOYEE]: [withdrawn] } }))).toContain('V8_OVERTIME_CAP');
    });

    it('does not lend one employee\'s consent to another', () => {
        expect(ruleIds(request(OVERTIME_SET, { consents: { someone_else: [consent] } }))).toContain('V8_OVERTIME_CAP');
    });
});

describe('notice facts reach the rules through checkCompliance', () => {
    // 08:00 on 4 Jan 2027 in Brisbane is 22:00 UTC on 3 Jan; the default casual needs 2 hours.
    const shortNotice = { proposedAt: '2027-01-03T21:00:00Z', timezone: 'Australia/Brisbane' };

    it('checks notice for a manager change', () => {
        expect(ruleIds(request(NOTICE_SET, shortNotice, '12:00'))).toContain('V8_ROSTER_CHANGE_NOTICE');
    });

    it('stays silent without a proposed time (an employee\'s own bid or trade)', () => {
        expect(ruleIds(request(NOTICE_SET, { timezone: 'Australia/Brisbane' }, '12:00'))).not.toContain('V8_ROSTER_CHANGE_NOTICE');
    });
});
