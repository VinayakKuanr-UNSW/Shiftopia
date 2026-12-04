import { describe, it, expect } from 'vitest';
import { assignmentEvaluator } from '../assignment-evaluator';
import { ICC_V8_CONFIG } from '@/modules/compliance/testing';
import type { RosterShift } from '../types';

/**
 * Regression test for a latent hole: the V8SwapEngine used to HARDCODE every
 * party's contract_type to 'CASUAL' (comment "bridge will hydrate if needed" —
 * nothing ever did). Because V8_ORD_HOURS_AVG early-returns for CASUAL, the
 * ordinary-hours 4-week averaging cap was structurally unreachable in the
 * assignment / bulk-assignment / auto-scheduler / bid paths. An FT employee
 * rostered 280h in a 28-day window would falsely PASS.
 *
 * These tests prove the rule now fires for FT and stays exempt for CASUAL.
 */

// N consecutive 10h days (net) starting at startDate. 28 × 10h = 280h ≫ 152h cap.
//
// 2026-05-18 is deliberate: it OPENS a four-week cycle (anchor 2024-01-01), so
// all 28 days fall inside one cycle. cl 35.x(a) caps the cycle rather than every
// 28 consecutive days, and a block that straddles the boundary would split
// 140h/140h and lawfully pass.
function consecutive(nDays: number, startDate = '2026-05-18'): RosterShift[] {
    const out: RosterShift[] = [];
    const base = new Date(`${startDate}T00:00:00Z`);
    for (let i = 0; i < nDays; i++) {
        const d = new Date(base);
        d.setUTCDate(d.getUTCDate() + i);
        const date = d.toISOString().slice(0, 10);
        out.push({
            id: `s-${i}`,
            date,
            start_time: '08:00',
            end_time: '18:00',
            unpaid_break_minutes: 0,
        });
    }
    return out;
}

const all = consecutive(28);
const current_shifts = all.slice(0, 27);
const candidate_shift = all[27];

const hasOrdHours = (
    ctx?: { contract_type?: 'FT' | 'PT' | 'CASUAL' | null },
): boolean => {
    const res = assignmentEvaluator.evaluate({
        employee_id: 'e1',
        name: 'Test',
        current_shifts,
        candidate_shift,
        action_type: 'assign',
        config: { v8Config: ICC_V8_CONFIG },
        employee_context: ctx,
    });
    return res.violations.some(v => v.constraint_id === 'V8_ORD_HOURS_AVG');
};

describe('assignmentEvaluator — V8_ORD_HOURS_AVG reachability', () => {
    it('FIRES for a FULL-TIME employee over the 152h/28-day cap', () => {
        expect(hasOrdHours({ contract_type: 'FT' })).toBe(true);
    });

    it('FIRES for a PART-TIME employee over the cap', () => {
        expect(hasOrdHours({ contract_type: 'PT' })).toBe(true);
    });

    it('FIRES for a CASUAL employee too — cl 35.4(a) caps them in the same words', () => {
        expect(hasOrdHours({ contract_type: 'CASUAL' })).toBe(true);
    });

    /**
     * A missing context used to default to CASUAL and therefore to no check at
     * all. With cl 35.4(a) in scope that default now means "evaluated against
     * the general four-week ceiling", which is the fail-CLOSED direction: an
     * employee whose contract could not be read is checked rather than waved
     * through.
     */
    it('checks an employee with no context rather than waving them through', () => {
        expect(hasOrdHours(undefined)).toBe(true);
    });
});
