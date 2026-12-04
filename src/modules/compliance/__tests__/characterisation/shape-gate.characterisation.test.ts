/**
 * Characterisation suite — Shape gate, Hard Validation & Demand Synthesiser.
 *
 * Pins today's verdicts (status, blocking rule ids, warning rule ids) across:
 *   - rosters/api/shift-shape-gate.ts (evaluateShapeForRow, assertShapeForRow, assertShapeForShiftId)
 *   - prevalidation.ts (runHardValidation)
 *   - rosters/services/shiftSynthesizer.orchestrator.ts (skeleton shape + V8 check)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IDS } from './_helpers';

const h = vi.hoisted(() => ({
    roles: [
        { id: '44444444-4444-4444-8444-444444444444', name: 'Event Attendant' },
        { id: '44444444-4444-4444-8444-444444444445', name: 'Security Officer' },
    ],
    storedShift: null as Record<string, unknown> | null,
    orgJurisdiction: 'AU-NSW',
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        auth: {
            getUser: async () => ({ data: { user: null }, error: null }),
        },
        from: (table: string) => ({
            select: () => {
                if (table === 'roles') {
                    return Promise.resolve({ data: h.roles, error: null });
                }
                if (table === 'organizations') {
                    return {
                        eq: () => ({
                            maybeSingle: () =>
                                Promise.resolve({ data: { jurisdiction: h.orgJurisdiction }, error: null }),
                        }),
                    };
                }
                if (table === 'shifts') {
                    return {
                        eq: () => ({
                            maybeSingle: () =>
                                Promise.resolve({ data: h.storedShift, error: null }),
                        }),
                    };
                }
                return Promise.resolve({ data: [], error: null });
            },
        }),
    },
}));

import {
    evaluateShapeForRow as evaluateShapeForRowOf,
    assertShapeForRow as assertShapeForRowOf,
    assertShapeForShiftId,
    resetSecurityRoleCache,
} from '@/modules/rosters/api/shift-shape-gate';
import { runHardValidation } from '../../prevalidation';
import { evaluateShiftShape as evaluateShiftShapeWith } from '@/modules/compliance/shape';
import { runV8Orchestrator } from '@/modules/compliance/v8';
import { buildSkeletonInput } from '../../context/input-builder';
import { ICC_SHAPE_CONFIG, ICC_V8_CONFIG, seedIccRuleSet } from '@/modules/compliance/testing';

// The engines take the organization's rule set; these scenarios are ICC's.
const evaluateShiftShape = (input: Parameters<typeof evaluateShiftShapeWith>[0]) =>
    evaluateShiftShapeWith(input, ICC_SHAPE_CONFIG);
// Shift rows belong to an organization; the gate judges them by its rule set.
const evaluateShapeForRow = (row: Parameters<typeof evaluateShapeForRowOf>[0]) =>
    evaluateShapeForRowOf({ organization_id: IDS.ORG, ...row });
const assertShapeForRow = (row: Parameters<typeof assertShapeForRowOf>[0]) =>
    assertShapeForRowOf({ organization_id: IDS.ORG, ...row });
import { ComplianceError } from '@/platform/supabase/rpc/errors';

function ruleSummary(hits: Array<{ rule_id: string; blocking: boolean; status: string }>) {
    return {
        blocking: [...new Set(hits.filter(hit => hit.blocking).map(hit => hit.rule_id))].sort(),
        warning: [...new Set(hits.filter(hit => !hit.blocking && hit.status === 'WARNING').map(hit => hit.rule_id))].sort(),
    };
}

describe('characterisation: shape gate', () => {
    beforeEach(() => {
        resetSecurityRoleCache();
        seedIccRuleSet([IDS.ORG]);
        h.storedShift = null;
        h.orgJurisdiction = 'AU-NSW';
    });

    it('passes a lawful 8h casual weekday shift with meal break and rest pauses', async () => {
        const res = await evaluateShapeForRow({
            shift_date: '2026-11-04', // Wednesday
            start_time: '09:00',
            end_time: '17:30',
            unpaid_break_minutes: 30,
            paid_break_minutes: 30,
            break_start: '13:00',
            break_end: '13:30',
            target_employment_type: 'Casual',
            role_id: IDS.ROLE_GENERAL,
            jurisdiction: 'AU-NSW',
        });
        expect(res.status).toBe('PASS');
        expect(ruleSummary(res.hits)).toEqual({ blocking: [], warning: [] });
    });

    it('blocks a casual shift under 3h on a weekday', async () => {
        const res = await evaluateShapeForRow({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '11:30',
            target_employment_type: 'Casual',
            role_id: IDS.ROLE_GENERAL,
            jurisdiction: 'AU-NSW',
        });
        expect(res.status).toBe('BLOCKING');
        expect(ruleSummary(res.hits)).toEqual({
            blocking: ['SHAPE_MIN_ENGAGEMENT'],
            warning: [],
        });
    });

    it('blocks a 3h casual shift on a NSW public holiday (cl 56.2)', async () => {
        const res = await evaluateShapeForRow({
            shift_date: '2026-12-25', // Christmas Day
            start_time: '09:00',
            end_time: '12:00',
            target_employment_type: 'Casual',
            role_id: IDS.ROLE_GENERAL,
            jurisdiction: 'AU-NSW',
        });
        expect(res.status).toBe('BLOCKING');
        expect(ruleSummary(res.hits)).toEqual({
            blocking: ['SHAPE_MIN_ENGAGEMENT', 'SHAPE_MIN_ENGAGEMENT_PH'],
            warning: [],
        });
    });

    it('applies Schedule 3 paid meal break for a Security role resolved via role_id', async () => {
        const compliant = await evaluateShapeForRow({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '17:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 30,
            break_start: '13:00',
            break_end: '13:30',
            target_employment_type: 'Casual',
            role_id: IDS.ROLE_SECURITY,
            jurisdiction: 'AU-NSW',
        });
        expect(compliant.status).toBe('PASS');
        expect(ruleSummary(compliant.hits)).toEqual({ blocking: [], warning: [] });

        const unpaidBreach = await evaluateShapeForRow({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '17:00',
            unpaid_break_minutes: 30,
            paid_break_minutes: 30,
            break_start: '13:00',
            break_end: '13:30',
            target_employment_type: 'Casual',
            role_id: IDS.ROLE_SECURITY,
            jurisdiction: 'AU-NSW',
        });
        expect(unpaidBreach.status).toBe('BLOCKING');
        expect(ruleSummary(unpaidBreach.hits).blocking).toContain('SHAPE_SECURITY_PAID_BREAK');
    });

    it('blocks FT shift under 7.6h, and downgrades to WARNING for salaried FT', () => {
        const ebaFt = evaluateShiftShape({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '16:30',
            unpaid_break_minutes: 30,
            paid_break_minutes: 15,
            break_start: '13:00',
            break_end: '13:30',
            target_employment_type: 'FT',
            jurisdiction: 'AU-NSW',
        });
        expect(ebaFt.status).toBe('BLOCKING');
        expect(ruleSummary(ebaFt.hits)).toEqual({
            blocking: ['SHAPE_FT_MIN_DAY'],
            warning: [],
        });

        const salariedFt = evaluateShiftShape({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '16:30',
            unpaid_break_minutes: 30,
            paid_break_minutes: 15,
            break_start: '13:00',
            break_end: '13:30',
            target_employment_type: 'FT',
            jurisdiction: 'AU-NSW',
            is_salaried: true,
        });
        expect(salariedFt.status).toBe('WARNING');
        expect(ruleSummary(salariedFt.hits)).toEqual({
            blocking: [],
            warning: ['SHAPE_FT_MIN_DAY'],
        });
    });

    it('assertShapeForRow throws ComplianceError on missing meal break (>5h)', async () => {
        await expect(
            assertShapeForRow({
                shift_date: '2026-11-04',
                start_time: '09:00',
                end_time: '15:00',
                unpaid_break_minutes: 0,
                paid_break_minutes: 15,
                target_employment_type: 'Casual',
                jurisdiction: 'AU-NSW',
            }),
        ).rejects.toBeInstanceOf(ComplianceError);
    });

    it('assertShapeForShiftId rejects re-dating a 3h weekday shift onto Christmas Day', async () => {
        h.storedShift = {
            id: IDS.SHIFT_1,
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '12:00',
            unpaid_break_minutes: 0,
            paid_break_minutes: 0,
            break_start: null,
            break_end: null,
            unpaid_breaks: null,
            is_training: false,
            target_employment_type: 'Casual',
            target_requires_flexible: false,
            role_id: IDS.ROLE_GENERAL,
            roles: { name: 'Event Attendant' },
            organization_id: IDS.ORG,
            organizations: { jurisdiction: 'AU-NSW' },
        };

        await expect(
            assertShapeForShiftId(IDS.SHIFT_1, { shift_date: '2026-12-25' }),
        ).rejects.toBeInstanceOf(ComplianceError);
    });
});

describe('characterisation: hard validation (shift form)', () => {
    const now = new Date(2026, 10, 4, 10, 0, 0); // 2026-11-04 10:00

    it('flags PAST_DATE, VALID_RANGE, NO_OVERLAP, and FT_ONE_SHIFT_PER_DAY', () => {
        const past = runHardValidation({
            shift_date: '2026-11-03',
            start_time: '09:00',
            end_time: '17:00',
            current_time: now,
        });
        expect(past.passed).toBe(false);
        expect(past.errors.map(e => e.rule)).toEqual(['PAST_DATE']);

        const zero = runHardValidation({
            shift_date: '2026-11-05',
            start_time: '09:00',
            end_time: '09:00',
            current_time: now,
        });
        expect(zero.passed).toBe(false);
        expect(zero.errors.map(e => e.rule)).toEqual(['VALID_RANGE']);

        const overlap = runHardValidation({
            shift_date: '2026-11-05',
            start_time: '10:00',
            end_time: '14:00',
            employee_id: IDS.EMP_A,
            existing_shifts: [
                { shift_date: '2026-11-05', start_time: '09:00', end_time: '12:00' },
            ],
            current_time: now,
        });
        expect(overlap.passed).toBe(false);
        expect(overlap.errors.map(e => e.rule)).toEqual(['NO_OVERLAP']);

        const ftDouble = runHardValidation({
            shift_date: '2026-11-05',
            start_time: '14:00',
            end_time: '22:00',
            employee_id: IDS.EMP_A,
            target_employment_type: 'FT',
            existing_shifts: [
                { shift_date: '2026-11-05', start_time: '06:00', end_time: '13:30' },
            ],
            current_time: now,
        });
        expect(ftDouble.passed).toBe(false);
        expect(ftDouble.errors.map(e => e.rule)).toEqual(['FT_ONE_SHIFT_PER_DAY']);
    });
});

describe('characterisation: synthesiser skeleton check (shape + V8 skeleton)', () => {
    it('passes a lawful synthesized 8h shift with mid-shift break', () => {
        const shape = evaluateShiftShape({
            shift_date: '2026-11-04',
            start_time: '09:00',
            end_time: '17:30',
            break_start: '13:00',
            break_end: '13:30',
            unpaid_break_minutes: 30,
            paid_break_minutes: 30,
            is_training: false,
            target_employment_type: 'Casual',
            jurisdiction: 'AU-NSW',
        });
        const v8 = runV8Orchestrator(
            buildSkeletonInput({
                config: ICC_V8_CONFIG,
                candidateShift: {
                    id: 'synth-1',
                    date: '2026-11-04',
                    start_time: '09:00',
                    end_time: '17:30',
                    organization_id: IDS.ORG,
                    jurisdiction: 'AU-NSW',
                    role_id: IDS.ROLE_GENERAL,
                    required_qualifications: [],
                    break_minutes: 30,
                    unpaid_break_minutes: 30,
                },
            }),
        );
        expect(shape.status).toBe('PASS');
        expect(v8.overall_status).toBe('PASS');
        expect(v8.hits).toEqual([]);
    });

    it('blocks a synthesized 14h shift in both shape and V8 skeleton', () => {
        const shape = evaluateShiftShape({
            shift_date: '2026-11-04',
            start_time: '06:00',
            end_time: '20:30',
            break_start: '13:00',
            break_end: '13:30',
            unpaid_break_minutes: 30,
            paid_break_minutes: 30,
            is_training: false,
            target_employment_type: 'Casual',
            jurisdiction: 'AU-NSW',
        });
        const v8 = runV8Orchestrator(
            buildSkeletonInput({
                config: ICC_V8_CONFIG,
                candidateShift: {
                    id: 'synth-2',
                    date: '2026-11-04',
                    start_time: '06:00',
                    end_time: '20:30',
                    organization_id: IDS.ORG,
                    jurisdiction: 'AU-NSW',
                    role_id: IDS.ROLE_GENERAL,
                    required_qualifications: [],
                    break_minutes: 30,
                    unpaid_break_minutes: 30,
                },
            }),
        );
        expect(shape.status).toBe('BLOCKING');
        expect(ruleSummary(shape.hits).blocking).toContain('SHAPE_MAX_DURATION');
        expect(v8.overall_status).toBe('BLOCKING');
        expect(ruleSummary(v8.hits).blocking).toContain('V8_MAX_DAILY_HOURS');
    });
});
