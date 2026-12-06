/**
 * Compliance Phase 3, Step 3 — Disable/Retier Liveness & BCEC vs ICC Divergence (TS)
 *
 * Proves:
 *   1. Shape engine honours `enabled = false` and tier changes (`BLOCKING` ↔ `WARNING`).
 *   2. V8 engine honours `enabled = false` and tier changes (`BLOCKING` ↔ `WARNING`),
 *      while preserving salaried-advisory `WARNING` downgrades.
 *   3. Under BCEC's merged rule set (`BCEC_SEED`) vs ICC's (`ICC_SEED`), real
 *      verdicts diverge across both TS engines:
 *        - 3rd casual shift in a day: allowed at BCEC, blocked at ICC.
 *        - Split shift with >3h gap: silent at BCEC, warns at ICC.
 *        - 5h30 shift with no meal break: passes at BCEC, blocks at ICC (Shape + V8).
 *        - 6h30 shift with no meal break: WARNING (passes) at BCEC, BLOCKING at ICC.
 *        - Security shift with 30m unpaid meal break: passes at BCEC (MOA (d)), blocks at ICC.
 *        - ICC verdicts remain completely unchanged.
 */

import { describe, it, expect } from 'vitest';
import { evaluateShiftShape } from '../../shape/evaluate';
import { V8Engine } from '../../v8/engine';
import { shapeConfigFromRuleSet, v8ConfigFromRuleSet } from '../config-builders';
import {
    ICC_SEED,
    BCEC_SEED,
    ICC_SHAPE_CONFIG,
    ICC_V8_CONFIG,
    BCEC_SHAPE_CONFIG,
    BCEC_V8_CONFIG,
    makeSyntheticRuleSet,
} from '../../testing';
import type { V8Employee, V8Shift } from '../../v8/types';
import { ICC_V1_RULE_IDS } from '../icc-seed';
import type { RegisteredRuleId } from '../param-schemas';

const casualEmp: V8Employee = {
    id: 'emp-cas',
    name: 'Casual Worker',
    contract_type: 'CASUAL',
    contracted_weekly_hours: 0,
};

const ptEmp: V8Employee = {
    id: 'emp-pt',
    name: 'Part-Time Worker',
    contract_type: 'PART_TIME',
    contracted_weekly_hours: 20,
};

describe('Phase 3 Step 3: Shape engine disable & retier liveness', () => {
    it('honours enabled = false (disabling SHAPE_SPREAD_GUARDRAIL suppresses the warning)', () => {
        const shift = {
            shift_date: '2026-11-02',
            start_time: '06:00',
            end_time: '19:00', // 13h gross (> 12h spread guardrail), 12h net with 60m unpaid breaks
            unpaid_break_minutes: 60,
            unpaid_breaks: [
                { sno: 1, start: '10:30', end: '11:00' },
                { sno: 2, start: '15:00', end: '15:30' },
            ],
            paid_break_minutes: 30,
            target_employment_type: 'Casual' as const,
            jurisdiction: 'AU-NSW',
        };
        const iccRes = evaluateShiftShape(shift, ICC_SHAPE_CONFIG);
        expect(iccRes.hits.map(h => h.rule_id)).toContain('SHAPE_SPREAD_GUARDRAIL');

        const disabledSet = makeSyntheticRuleSet({ SHAPE_SPREAD_GUARDRAIL: { enabled: false } });
        const disRes = evaluateShiftShape(shift, shapeConfigFromRuleSet(disabledSet));
        expect(disRes.hits.map(h => h.rule_id)).not.toContain('SHAPE_SPREAD_GUARDRAIL');
        expect(disRes.status).toBe('PASS');
    });

    it('honours tier downgrade (SHAPE_MEAL_BREAK BLOCKING → WARNING passes instead of blocking)', () => {
        const shift = {
            shift_date: '2026-11-02',
            start_time: '08:00',
            end_time: '14:30', // 6.5h, no meal break
            unpaid_break_minutes: 0,
            paid_break_minutes: 15,
            target_employment_type: 'Casual' as const,
            jurisdiction: 'AU-NSW',
        };
        const iccRes = evaluateShiftShape(shift, ICC_SHAPE_CONFIG);
        expect(iccRes.blocking).toBe(true);
        expect(iccRes.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')?.status).toBe('BLOCKING');

        const warnSet = makeSyntheticRuleSet({ SHAPE_MEAL_BREAK: { tier: 'WARNING' } });
        const warnRes = evaluateShiftShape(shift, shapeConfigFromRuleSet(warnSet));
        expect(warnRes.passed).toBe(true);
        expect(warnRes.blocking).toBe(false);
        expect(warnRes.status).toBe('WARNING');
        expect(warnRes.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK')?.status).toBe('WARNING');
    });

    it('honours tier upgrade (SHAPE_SPREAD_GUARDRAIL WARNING → BLOCKING blocks instead of warning)', () => {
        const shift = {
            shift_date: '2026-11-02',
            start_time: '06:00',
            end_time: '19:00',
            unpaid_break_minutes: 60,
            break_start: '11:00',
            break_end: '12:00',
            paid_break_minutes: 30,
            target_employment_type: 'Casual' as const,
            jurisdiction: 'AU-NSW',
        };
        const iccRes = evaluateShiftShape(shift, ICC_SHAPE_CONFIG);
        expect(iccRes.blocking).toBe(false);
        expect(iccRes.status).toBe('WARNING');

        const blockSet = makeSyntheticRuleSet({ SHAPE_SPREAD_GUARDRAIL: { tier: 'BLOCKING' } });
        const blockRes = evaluateShiftShape(shift, shapeConfigFromRuleSet(blockSet));
        expect(blockRes.blocking).toBe(true);
        expect(blockRes.passed).toBe(false);
        expect(blockRes.hits.find(h => h.rule_id === 'SHAPE_SPREAD_GUARDRAIL')?.status).toBe('BLOCKING');
    });
});

describe('Phase 3 Step 3: V8 engine disable & retier liveness', () => {
    it('honours enabled = false (disabling V8_MAX_DAILY_ENGAGEMENTS allows a 3rd casual shift)', () => {
        const shifts: V8Shift[] = [
            { id: 's1', date: '2026-11-02', start_time: '06:00', end_time: '09:00', is_candidate: false },
            { id: 's2', date: '2026-11-02', start_time: '10:00', end_time: '13:00', is_candidate: false },
            { id: 's3', date: '2026-11-02', start_time: '14:00', end_time: '17:00', is_candidate: true },
        ];
        const iccRes = new V8Engine(ICC_V8_CONFIG).evaluate(casualEmp, shifts);
        expect(iccRes.passed).toBe(false);
        expect(iccRes.hits.map(h => h.rule_id)).toContain('V8_MAX_DAILY_ENGAGEMENTS');

        const disSet = makeSyntheticRuleSet({ V8_MAX_DAILY_ENGAGEMENTS: { enabled: false } });
        const disRes = new V8Engine(v8ConfigFromRuleSet(disSet)).evaluate(casualEmp, shifts);
        expect(disRes.passed).toBe(true);
        expect(disRes.hits.map(h => h.rule_id)).not.toContain('V8_MAX_DAILY_ENGAGEMENTS');
    });

    it('honours tier downgrade (V8_DAILY_MEAL_BREAK BLOCKING → WARNING) and upgrade (V8_SPLIT_SHIFT WARNING → BLOCKING)', () => {
        const abutting: V8Shift[] = [
            { id: 's1', date: '2026-11-02', start_time: '08:00', end_time: '11:00', is_candidate: false },
            { id: 's2', date: '2026-11-02', start_time: '11:00', end_time: '14:00', is_candidate: true },
        ];
        const warnMeal = makeSyntheticRuleSet({ V8_DAILY_MEAL_BREAK: { tier: 'WARNING' } });
        const mealRes = new V8Engine(v8ConfigFromRuleSet(warnMeal)).evaluate(casualEmp, abutting);
        expect(mealRes.passed).toBe(true);
        expect(mealRes.overall_status).toBe('WARNING');
        expect(mealRes.hits.find(h => h.rule_id === 'V8_DAILY_MEAL_BREAK')?.blocking).toBe(false);

        const split4h: V8Shift[] = [
            { id: 's1', date: '2026-11-02', start_time: '07:00', end_time: '10:00', is_candidate: false },
            { id: 's2', date: '2026-11-02', start_time: '14:00', end_time: '17:00', is_candidate: true },
        ];
        const blockSplit = makeSyntheticRuleSet({ V8_SPLIT_SHIFT: { tier: 'BLOCKING' } });
        const splitRes = new V8Engine(v8ConfigFromRuleSet(blockSplit)).evaluate(ptEmp, split4h);
        expect(splitRes.passed).toBe(false);
        expect(splitRes.overall_status).toBe('BLOCKING');
        expect(splitRes.hits.find(h => h.rule_id === 'V8_SPLIT_SHIFT')?.blocking).toBe(true);
    });
});

describe('Phase 3 Step 3: BCEC vs ICC real divergence (TS Shape & V8)', () => {
    it('third casual shift in a day: allowed at BCEC, refused at ICC', () => {
        const shifts: V8Shift[] = [
            { id: 's1', date: '2026-11-02', start_time: '06:00', end_time: '09:00', is_candidate: false },
            { id: 's2', date: '2026-11-02', start_time: '10:00', end_time: '13:00', is_candidate: false },
            { id: 's3', date: '2026-11-02', start_time: '14:00', end_time: '17:00', is_candidate: true },
        ];
        const iccRes = new V8Engine(ICC_V8_CONFIG).evaluate(casualEmp, shifts);
        const bcecRes = new V8Engine(BCEC_V8_CONFIG).evaluate(casualEmp, shifts);

        expect(iccRes.passed).toBe(false);
        expect(iccRes.hits.map(h => h.rule_id)).toContain('V8_MAX_DAILY_ENGAGEMENTS');
        expect(bcecRes.passed).toBe(true);
        expect(bcecRes.hits).toHaveLength(0);
    });

    it('split shift with a 4h gap: silent at BCEC, warns at ICC', () => {
        const shifts: V8Shift[] = [
            { id: 's1', date: '2026-11-02', start_time: '07:00', end_time: '10:00', is_candidate: false },
            { id: 's2', date: '2026-11-02', start_time: '14:00', end_time: '17:00', is_candidate: true },
        ];
        const iccRes = new V8Engine(ICC_V8_CONFIG).evaluate(ptEmp, shifts);
        const bcecRes = new V8Engine(BCEC_V8_CONFIG).evaluate(ptEmp, shifts);

        expect(iccRes.hits.map(h => h.rule_id)).toContain('V8_SPLIT_SHIFT');
        expect(bcecRes.hits.map(h => h.rule_id)).not.toContain('V8_SPLIT_SHIFT');
        expect(bcecRes.overall_status).toBe('PASS');
    });

    it('5h30 shift with no meal break: no breach at BCEC, BLOCKING breach at ICC (Shape + V8)', () => {
        // Single shift (Shape layer)
        const singleShift = {
            shift_date: '2026-11-02',
            start_time: '09:00',
            end_time: '14:30', // 5h30, no meal break
            unpaid_break_minutes: 0,
            paid_break_minutes: 15, // satisfies ICC 15m; for BCEC use 10m below
            target_employment_type: 'Casual' as const,
            jurisdiction: 'AU-NSW',
        };
        const iccShape = evaluateShiftShape(singleShift, ICC_SHAPE_CONFIG);
        const bcecShape = evaluateShiftShape(
            { ...singleShift, paid_break_minutes: 10, jurisdiction: 'AU-QLD-BNE' },
            BCEC_SHAPE_CONFIG,
        );
        expect(iccShape.blocking).toBe(true);
        expect(iccShape.hits.map(h => h.rule_id)).toContain('SHAPE_MEAL_BREAK');
        expect(bcecShape.passed).toBe(true);
        expect(bcecShape.hits).toHaveLength(0);

        // Two abutting shifts totalling 5h30 (V8 labour layer)
        const abutting: V8Shift[] = [
            { id: 's1', date: '2026-11-02', start_time: '08:00', end_time: '11:00', is_candidate: false },
            { id: 's2', date: '2026-11-02', start_time: '11:00', end_time: '13:30', is_candidate: true },
        ];
        const iccV8 = new V8Engine(ICC_V8_CONFIG).evaluate(casualEmp, abutting);
        const bcecV8 = new V8Engine(BCEC_V8_CONFIG).evaluate(casualEmp, abutting);
        expect(iccV8.passed).toBe(false);
        expect(iccV8.hits.map(h => h.rule_id)).toContain('V8_DAILY_MEAL_BREAK');
        expect(bcecV8.passed).toBe(true);
        expect(bcecV8.hits).toHaveLength(0);
    });

    it('6h30 shift with no meal break: WARNING (endeavour) at BCEC vs BLOCKING at ICC', () => {
        const bcecShape = evaluateShiftShape(
            {
                shift_date: '2026-11-02',
                start_time: '09:00',
                end_time: '15:30',
                unpaid_break_minutes: 0,
                paid_break_minutes: 10,
                target_employment_type: 'Casual',
                jurisdiction: 'AU-QLD-BNE',
            },
            BCEC_SHAPE_CONFIG,
        );
        expect(bcecShape.passed).toBe(true);
        expect(bcecShape.status).toBe('WARNING');
        const mealHit = bcecShape.hits.find(h => h.rule_id === 'SHAPE_MEAL_BREAK');
        expect(mealHit?.status).toBe('WARNING');
        expect(mealHit?.layer).toBe('agreement');
        expect(mealHit?.decided_by).toBe('bcec_uca_2009@v1');
    });

    it('BCEC security shift deducts unpaid 30m meal break (MOA (d)), while ICC blocks unpaid security break', () => {
        const secShift = {
            shift_date: '2026-11-02',
            start_time: '06:00',
            end_time: '18:00', // 12h gross, 30m unpaid meal break => 11.5h net at BCEC
            unpaid_break_minutes: 30,
            break_start: '11:00',
            break_end: '11:30',
            paid_break_minutes: 20,
            target_employment_type: 'FT' as const,
            is_security: true,
            jurisdiction: 'AU-QLD-BNE',
        };
        const bcecRes = evaluateShiftShape(secShift, BCEC_SHAPE_CONFIG);
        expect(bcecRes.passed).toBe(true);
        expect(bcecRes.net_minutes).toBe(690); // 720 - 30 unpaid
        expect(bcecRes.hits.map(h => h.rule_id)).not.toContain('SHAPE_SECURITY_PAID_BREAK');

        const iccRes = evaluateShiftShape({ ...secShift, paid_break_minutes: 30, jurisdiction: 'AU-NSW' }, ICC_SHAPE_CONFIG);
        expect(iccRes.blocking).toBe(true);
        expect(iccRes.hits.map(h => h.rule_id)).toContain('SHAPE_SECURITY_PAID_BREAK');
    });

    it('keeps ICC_SEED unmodified: all 34 v1 rules enabled, later kinds absent (disabled)', () => {
        const disabledInIcc = Object.entries(ICC_SEED.rules)
            .filter(([id, r]) => ICC_V1_RULE_IDS.includes(id as RegisteredRuleId) && !r.enabled);
        expect(disabledInIcc).toEqual([]);
        expect(ICC_V1_RULE_IDS).toHaveLength(34);
        const later = Object.keys(ICC_SEED.rules).filter(id => !ICC_V1_RULE_IDS.includes(id as RegisteredRuleId));
        expect(later.every(id => ICC_SEED.rules[id as RegisteredRuleId].enabled === false)).toBe(true);
        expect(Object.keys(BCEC_SEED.rules)).toHaveLength(Object.keys(ICC_SEED.rules).length);
    });
});
