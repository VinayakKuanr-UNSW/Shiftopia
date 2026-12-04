/**
 * Auto-Assign on the server: sm_auto_assign_shift awards an open shift to its
 * earliest pending bidder who passes compliance (first come, first served),
 * one shift per call (supabase/migrations/20261201132700_sm_auto_assign_shift.sql).
 *
 * Shift 1 (sub-department S1) is turned into an open bidding shift (S5) that
 * carries the fixture's pending bid from X; B (also contracted to S1) bids
 * after X. G manages S1; D is a view-only delta over S1's department.
 *
 * To make X fail compliance, X is put on shift 2 (same day, same 09:00-12:00)
 * with triggers off — the state X would be in had they taken another shift
 * after bidding.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { personaClient, personaId, stack, type Persona } from '../support/clients';
import { psql, resetFixtures } from '../support/stack';

const S1 = 'b1000000-0000-4000-8000-000000000001';
const S2 = 'b1000000-0000-4000-8000-000000000002';
const X_BID = 'b0b00000-0000-4000-8000-000000000001';

function db(sql: string): string[][] {
    return psql(stack().dbContainer, sql);
}

function shiftRow(): { version: number; assignment: string; assignee: string; state: string } {
    const [[version, assignment, assignee, state]] = db(
        `SELECT version, assignment_status, coalesce(assigned_employee_id::text, ''), public.get_shift_state_id(id)
           FROM public.shifts WHERE id = '${S1}'`,
    );
    return { version: Number(version), assignment, assignee, state };
}

function bidStatus(p: Persona): string {
    return db(`SELECT status FROM public.shift_bids WHERE shift_id = '${S1}' AND employee_id = '${personaId(p)}'`)[0][0];
}

async function gateway(op: string) {
    return personaClient('G').rpc('sm_apply_shift_op', {
        p_shift_id: S1, p_expected_version: shiftRow().version, p_op: op, p_payload: {},
    });
}

function autoAssign(p: Persona) {
    return personaClient(p).rpc('sm_auto_assign_shift', { p_shift_id: S1 });
}

/** X bid first; B bids ten minutes later. */
function addLaterBidFromB(): void {
    db(`UPDATE public.shift_bids SET created_at = now() - interval '20 minutes' WHERE id = '${X_BID}';
        INSERT INTO public.shift_bids (shift_id, employee_id, status, created_at)
        VALUES ('${S1}', '${personaId('B')}', 'pending', now() - interval '10 minutes');`);
}

/** X already works shift 2, at the same time as shift 1. */
function giveXAnOverlappingShift(): void {
    db(`SET session_replication_role = replica;
        UPDATE public.shifts SET assigned_employee_id = '${personaId('X')}', assignment_status = 'assigned'
         WHERE id = '${S2}';
        SET session_replication_role = origin;`);
}

beforeEach(async () => {
    resetFixtures(stack().dbContainer);
    // Shift 1 starts as a draft assigned to X (S2) with X's pending bid on it.
    expect((await gateway('unassign')).data).toMatchObject({ ok: true });
    expect((await gateway('publish')).data).toMatchObject({ ok: true, state: 'S5' });
    expect(bidStatus('X')).toBe('pending');
});

describe('sm_auto_assign_shift', () => {
    it('awards the earliest pending bidder: S5 -> S4, the others rejected', async () => {
        addLaterBidFromB();

        const r = await autoAssign('G');

        expect(r.error).toBeNull();
        expect(r.data).toMatchObject({ success: true, winner_id: personaId('X'), tried: 1 });
        expect(shiftRow()).toMatchObject({ state: 'S4', assignee: personaId('X') });
        expect(bidStatus('X')).toBe('accepted');
        expect(bidStatus('B')).toBe('rejected');
    });

    it('skips an earlier bidder who fails compliance and awards the next', async () => {
        addLaterBidFromB();
        giveXAnOverlappingShift();

        const r = await autoAssign('G');

        expect(r.data).toMatchObject({ success: true, winner_id: personaId('B'), tried: 2 });
        expect(shiftRow()).toMatchObject({ state: 'S4', assignee: personaId('B') });
        expect(bidStatus('B')).toBe('accepted');
        expect(bidStatus('X')).toBe('rejected');
    });

    it('reports NO_COMPLIANT_BIDDER and leaves the shift open when nobody passes', async () => {
        giveXAnOverlappingShift();

        const r = await autoAssign('G');

        expect(r.data).toMatchObject({ success: false, error: 'NO_COMPLIANT_BIDDER', tried: 1 });
        expect(shiftRow()).toMatchObject({ state: 'S5', assignee: '' });
        expect(bidStatus('X')).toBe('pending');
    });

    it('leaves a filled shift alone when called again', async () => {
        expect((await autoAssign('G')).data).toMatchObject({ success: true });
        const version = shiftRow().version;

        const again = await autoAssign('G');

        expect(again.data).toMatchObject({ success: false, error: 'ILLEGAL_STATE' });
        expect(shiftRow()).toMatchObject({ version, assignee: personaId('X') });
    });

    it.each<Persona>(['X', 'D'])('refuses %s (no bid.assign here) before reading any bid', async (p) => {
        const r = await autoAssign(p);

        expect(r.data).toMatchObject({ success: false, error: 'FORBIDDEN', tried: 0 });
        expect(shiftRow()).toMatchObject({ state: 'S5', assignee: '' });
        expect(bidStatus('X')).toBe('pending');
    });
});
