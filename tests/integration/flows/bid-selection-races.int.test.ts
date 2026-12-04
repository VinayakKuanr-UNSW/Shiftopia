/**
 * Picking a bid winner while something else holds the shift
 * (docs/design/shift-trading/03-bidding-fsm.md §5).
 *
 * Shift 1 (sub-department S1) is turned into an open bidding shift (S5) that
 * carries the fixture's pending bid from X; G manages S1.
 *
 * Each race holds one transaction open in a psql session, fires the competing
 * RPC over HTTP, waits until that request is blocked on a lock, and only then
 * lets the held transaction finish, so the interleaving is the same every run.
 *
 *   1. X withdraws while G picks X. Before 20261201120000 the withdraw locked
 *      nothing and the gateway accepted X's bid without checking it was still
 *      pending: X withdrew, was told it worked, and got the shift anyway.
 *   2. Two picks at once. sm_select_bid_winner took FOR SHARE on the shift and
 *      the gateway then upgraded to FOR UPDATE, so two pickers each held a
 *      share and waited for the other: a deadlock, which the losing pick
 *      swallowed into { success: false, error: 'deadlock detected' }.
 *   3. The gateway's own select_winner (callable directly) awarded a bid that
 *      was no longer pending.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { beforeEach, describe, expect, it } from 'vitest';
import { personaClient, personaId, stack } from '../support/clients';
import { psql, resetFixtures } from '../support/stack';

const S1 = 'b1000000-0000-4000-8000-000000000001';
const X_BID = 'b0b00000-0000-4000-8000-000000000001';
const LOCK_WAIT_TIMEOUT_MS = 10_000;
const POLL_MS = 100;

function db(sql: string): string[][] {
    return psql(stack().dbContainer, sql);
}

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

function shiftRow(): { version: number; lifecycle: string; assignment: string; assignee: string } {
    const [[version, lifecycle, assignment, assignee]] = db(
        `SELECT version, lifecycle_status, assignment_status, coalesce(assigned_employee_id::text, '')
           FROM public.shifts WHERE id = '${S1}'`,
    );
    return { version: Number(version), lifecycle, assignment, assignee };
}

function bidStatus(): string {
    return db(`SELECT status FROM public.shift_bids WHERE id = '${X_BID}'`)[0][0];
}

async function gateway(op: string, payload: Record<string, unknown> = {}) {
    return personaClient('G').rpc('sm_apply_shift_op', {
        p_shift_id: S1, p_expected_version: shiftRow().version, p_op: op, p_payload: payload,
    });
}

/** A psql session whose transaction stays open between steps. */
class HeldSession {
    private readonly proc: ChildProcessWithoutNullStreams;
    private out = '';
    private err = '';
    private readonly closed: Promise<void>;

    constructor() {
        this.proc = spawn('docker', ['exec', '-i', stack().dbContainer,
            'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At']);
        this.proc.stdout.on('data', (d) => { this.out += String(d); });
        this.proc.stderr.on('data', (d) => { this.err += String(d); });
        this.closed = new Promise((r) => this.proc.on('close', () => r()));
    }

    /** Run SQL and wait until psql has finished it. */
    async step(sql: string, marker: string): Promise<void> {
        this.proc.stdin.write(`${sql}\n\\echo ${marker}\n`);
        const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
        while (!this.out.includes(marker)) {
            if (Date.now() > deadline) throw new Error(`psql never reached ${marker}: ${this.err}`);
            await sleep(POLL_MS / 2);
        }
    }

    async finish(): Promise<string> {
        this.proc.stdin.end('COMMIT;\n');
        await this.closed;
        return this.err;
    }
}

/** Wait until a backend running `fn` is blocked on a lock. */
async function waitUntilBlocked(fn: string): Promise<void> {
    const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
        const [[n]] = db(`SELECT count(*) FROM pg_stat_activity
                           WHERE wait_event_type = 'Lock' AND query LIKE '%${fn}%'
                             AND pid <> pg_backend_pid()`);
        if (n !== '0') return;
        await sleep(POLL_MS);
    }
    throw new Error(`${fn} never blocked on a lock`);
}

function pickX() {
    // Promise.resolve starts the request now; the builder is lazy until then'd.
    return Promise.resolve(personaClient('G').rpc('sm_select_bid_winner', {
        p_shift_id: S1, p_winner_id: personaId('X'),
    }));
}

beforeEach(async () => {
    resetFixtures(stack().dbContainer);
    // Shift 1 starts as a draft assigned to X (S2) with X's pending bid on it.
    expect((await gateway('unassign')).data).toMatchObject({ ok: true });
    expect((await gateway('publish')).data).toMatchObject({ ok: true, state: 'S5' });
    expect(bidStatus()).toBe('pending');
});

describe('bid winner selection (sm_select_bid_winner)', () => {
    it('awards the shift to a pending bidder: S5 -> S4, the bid accepted', async () => {
        const r = await pickX();
        expect(r.error).toBeNull();
        expect(r.data).toMatchObject({ success: true });
        expect(shiftRow()).toMatchObject({ lifecycle: 'Published', assignment: 'assigned', assignee: personaId('X') });
        expect(bidStatus()).toBe('accepted');
    });

    it('a withdraw that commits while the pick waits wins: the bidder does not get the shift', async () => {
        const x = new HeldSession();
        await x.step(
            `BEGIN;
             SELECT set_config('request.jwt.claims', '{"sub":"${personaId('X')}","role":"authenticated"}', true);
             SELECT public.withdraw_bid_rpc('${X_BID}', '${personaId('X')}');`,
            'WITHDRAWN',
        );

        const pick = pickX();
        await waitUntilBlocked('sm_select_bid_winner');
        const withdrawErr = await x.finish();
        const r = await pick;

        expect(withdrawErr).toBe('');
        expect(r.data).toMatchObject({ success: false, error: 'WINNER_NOT_PENDING' });
        expect(shiftRow()).toMatchObject({ assignment: 'unassigned', assignee: '' });
        expect(bidStatus()).toBe('withdrawn');
    });

    it('two picks at once do not deadlock: the second waits for the first', async () => {
        // The held session takes the old function's locks in its order — a
        // share on the shift, then (once the HTTP pick is waiting) an upgrade —
        // so it stands in for a second sm_select_bid_winner caught mid-flight.
        const other = new HeldSession();
        await other.step(`BEGIN; SELECT 1 FROM public.shifts WHERE id = '${S1}' FOR SHARE;`, 'SHARED');

        const pick = pickX();
        await waitUntilBlocked('sm_select_bid_winner');
        await other.step(`SELECT 1 FROM public.shifts WHERE id = '${S1}' FOR UPDATE;`, 'UPGRADED');
        const otherErr = await other.finish();
        const r = await pick;

        expect(otherErr).not.toMatch(/deadlock/i);
        expect(r.data).toMatchObject({ success: true });
        expect(shiftRow()).toMatchObject({ assignment: 'assigned', assignee: personaId('X') });
    });
});

describe('gateway select_winner (sm_apply_shift_op)', () => {
    it('refuses a winner whose bid is no longer pending, and changes nothing', async () => {
        const w = await personaClient('X').rpc('withdraw_bid_rpc', { p_bid_id: X_BID, p_employee_id: personaId('X') });
        expect(w.error).toBeNull();

        const r = await gateway('select_winner', { winner_id: personaId('X') });

        expect(r.data).toMatchObject({ ok: false, code: 'WRITE_REJECTED', note: 'WINNER_NOT_PENDING' });
        expect(shiftRow()).toMatchObject({ assignment: 'unassigned', assignee: '' });
        expect(bidStatus()).toBe('withdrawn');
    });
});
