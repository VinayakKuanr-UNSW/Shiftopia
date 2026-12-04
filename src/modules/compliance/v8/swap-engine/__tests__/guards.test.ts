/**
 * Swap pre-flight guards.
 *
 * The 4-hour pre-start lockout ("emergent lane") was removed on 2026-11-04
 * (20261104034958): a trade stays open until the shift STARTS, and the server
 * RPCs (sm_accept_trade, sm_approve_peer_swap) enforce exactly that. The
 * client guard must not refuse a trade the server would allow.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
    const reads: string[] = [];
    const rows: Record<string, unknown[]> = {};
    const chain = (table: string): any => {
        const c: any = {
            select: () => c, in: () => c, neq: () => c, or: () => c,
            then: (res: any, rej: any) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(res, rej),
        };
        return c;
    };
    return {
        reads,
        rows,
        supabase: { from: (table: string) => { reads.push(table); return chain(table); } },
    };
});

vi.mock('@/platform/supabase/client', () => ({ supabase: h.supabase }));

import { runSwapGuards } from '../guards';

const SHIFT_A = '11111111-1111-4111-8111-111111111111';
const SHIFT_B = '22222222-2222-4222-8222-222222222222';
const EMP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EMP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const inHours = (h: number) => new Date(Date.now() + h * 36e5).toISOString();

beforeEach(() => {
    h.reads.length = 0;
    for (const k of Object.keys(h.rows)) delete h.rows[k];
    h.rows.profiles = [{ id: EMP_A, is_active: true }, { id: EMP_B, is_active: true }];
    h.rows.shift_swaps = [];
});

describe('runSwapGuards', () => {
    it('allows a trade on a shift starting in 2 hours (no 4-hour lockout)', async () => {
        h.rows.shifts = [
            { id: SHIFT_A, is_cancelled: false, start_at: inHours(2) },
            { id: SHIFT_B, is_cancelled: false, start_at: inHours(30) },
        ];

        const result = await runSwapGuards({ shiftIds: [SHIFT_A, SHIFT_B], employeeIds: [EMP_A, EMP_B] });

        expect(result.violations).toEqual([]);
        expect(result.passed).toBe(true);
    });

    it('reads the shifts table once per run', async () => {
        h.rows.shifts = [
            { id: SHIFT_A, is_cancelled: false },
            { id: SHIFT_B, is_cancelled: false },
        ];

        await runSwapGuards({ shiftIds: [SHIFT_A, SHIFT_B], employeeIds: [EMP_A, EMP_B] });

        expect(h.reads.filter(t => t === 'shifts')).toHaveLength(1);
    });

    it('still refuses a cancelled or missing shift', async () => {
        h.rows.shifts = [{ id: SHIFT_A, is_cancelled: true }];

        const result = await runSwapGuards({ shiftIds: [SHIFT_A, SHIFT_B], employeeIds: [EMP_A, EMP_B] });

        expect(result.passed).toBe(false);
        expect(result.violations.map(v => v.code).sort()).toEqual(['SHIFT_CANCELLED', 'SHIFT_NOT_FOUND']);
    });
});
