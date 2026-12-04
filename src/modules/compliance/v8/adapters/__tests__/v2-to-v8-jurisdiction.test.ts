import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    clearOrganizationJurisdictions,
    registerOrganizationJurisdiction,
} from '@/modules/core/lib/jurisdiction-registry';
import { runV8ComplexBridge } from '../v2-to-v8';
import { V8Engine } from '../../engine';
import { ICC_V8_CONFIG } from '@/modules/compliance/testing';

const EKKA_2026 = '2026-08-12';
const ORG_ICC = '11111111-1111-4111-8111-111111111111';
const ORG_BCEC = '22222222-2222-4222-8222-222222222222';

afterEach(() => {
    clearOrganizationJurisdictions();
});

describe('runV8ComplexBridge jurisdiction & public holiday derivation', () => {
    it('derives is_public_holiday from shift jurisdiction / registered org', () => {
        registerOrganizationJurisdiction(ORG_BCEC, 'AU-QLD-BNE');
        registerOrganizationJurisdiction(ORG_ICC, 'AU-NSW');

        const evalSpy = vi.spyOn(V8Engine.prototype, 'evaluate');
        try {
            const baseInput = {
                employee_id: 'emp-1',
                employee_context: {
                    employee_id: 'emp-1',
                    contract_type: 'CASUAL' as const,
                    contracted_weekly_hours: 0,
                    ordinary_hours_cycle_weeks: 4 as const,
                    ordinary_hours_cycle_anchor: '2026-01-05',
                },
                existing_shifts: [],
                mode: 'SIMULATED' as const,
                operation_type: 'ASSIGN' as const,
                config: ICC_V8_CONFIG,
            };

            const makeShift = (organization_id: string) => ({
                id: 'cand-1',
                date: EKKA_2026,
                start_time: '09:00',
                end_time: '12:00',
                organization_id,
                required_qualifications: [],
                break_minutes: 0,
                unpaid_break_minutes: 0,
            });

            const nswShift = makeShift(ORG_ICC);
            const bneShift = makeShift(ORG_BCEC);

            runV8ComplexBridge(
                { ...baseInput, candidate_changes: { add_shifts: [nswShift], remove_shifts: [] } },
                [nswShift],
            );
            const nswArg = evalSpy.mock.calls[0][1][0];
            expect(nswArg.is_public_holiday).toBe(false);
            expect(nswArg.jurisdiction).toBe('AU-NSW');

            runV8ComplexBridge(
                { ...baseInput, candidate_changes: { add_shifts: [bneShift], remove_shifts: [] } },
                [bneShift],
            );
            const bneArg = evalSpy.mock.calls[1][1][0];
            expect(bneArg.is_public_holiday).toBe(true);
            expect(bneArg.jurisdiction).toBe('AU-QLD-BNE');
        } finally {
            evalSpy.mockRestore();
        }
    });
});
