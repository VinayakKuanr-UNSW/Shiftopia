/**
 * leave.api mutation contract, without a live Supabase:
 *   - H5 overlap: the pre-check short-circuits before insert, and a 23P01
 *     exclusion_violation from the DB constraint maps to the same friendly error.
 *   - approve: the request id goes to `sm_approve_leave` and its answer is
 *     mapped; the guards and the shift decisions are the database's now, pinned
 *     against real Postgres in `supabase/tests/approve_leave_atomic.sql`.
 *
 * Network-free: the supabase client is mocked with a queue-driven chain proxy
 * (each awaited chain / .single() / .rpc() dequeues the next canned result).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type MockResult = { data?: unknown; error?: { message?: string; code?: string } | null };

const h = vi.hoisted(() => {
  const queue: MockResult[] = [];
  const ops: Array<{ table: string; method: string; args: unknown[] }> = [];
  const dequeue = (): MockResult => queue.shift() ?? { data: null, error: null };

  function makeChain(table: string): any {
    const chain: any = new Proxy({}, {
      get(_t, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'then') {
          return (res: any, rej: any) => Promise.resolve(dequeue()).then(res, rej);
        }
        if (prop === 'single' || prop === 'maybeSingle') {
          return () => { ops.push({ table, method: prop, args: [] }); return Promise.resolve(dequeue()); };
        }
        return (...args: unknown[]) => { ops.push({ table, method: prop, args }); return chain; };
      },
    });
    return chain;
  }

  const supabase = {
    from: (t: string) => makeChain(t),
    rpc: (name: string, args: unknown) => {
      ops.push({ table: 'rpc', method: name, args: [args] });
      return Promise.resolve(dequeue());
    },
  };
  return {
    queue, ops, supabase,
    enqueue: (...items: MockResult[]) => queue.push(...items),
    reset: () => { queue.length = 0; ops.length = 0; },
  };
});

vi.mock('@/platform/supabase/client', () => ({ supabase: h.supabase }));

import { createLeaveRequest, approveLeaveRequest, rejectLeaveRequest, revokeLeaveRequest } from '../api/leave.api';

const opsFor = (table: string, method: string) =>
  h.ops.filter((o) => o.table === table && o.method === method);

const annualInput = {
  leaveType: 'annual' as const,
  startDate: '2026-08-01',
  endDate: '2026-08-05',
  requestedHours: 10,
};

beforeEach(() => {
  h.reset();
  vi.clearAllMocks();
});

describe('createLeaveRequest — overlap guard (H5)', () => {
  it('rejects when the overlap pre-check finds a pending/approved request — no insert', async () => {
    h.enqueue({ data: [{ id: 'existing' }], error: null }); // overlap pre-check hit

    const res = await createLeaveRequest('e1', annualInput);

    expect(res.error).toMatch(/overlaps these dates/i);
    expect(res.data).toBeUndefined();
    expect(opsFor('leave_requests', 'insert')).toHaveLength(0); // never inserted
  });

  it('maps a 23P01 exclusion_violation from the DB constraint to the friendly error', async () => {
    h.enqueue(
      { data: [], error: null },                           // pre-check clear (race)
      { data: null, error: { code: '23P01', message: 'conflicting key value violates exclusion constraint' } }, // insert
    );

    const res = await createLeaveRequest('e1', annualInput);

    expect(res.error).toMatch(/overlaps these dates/i);
    expect(opsFor('leave_requests', 'insert')).toHaveLength(1); // insert attempted
  });

  it('submits a request larger than the balance — leave in advance is the manager\'s call', async () => {
    // Decision 2026-09-30: no floor, the employee may submit, both are warned.
    h.enqueue(
      { data: [], error: null },                                       // overlap clear
      { data: { id: 'r9', employee_id: 'e1', status: 'pending' }, error: null }, // insert
    );

    const res = await createLeaveRequest('e1', { ...annualInput, requestedHours: 500 });

    expect(res.error).toBeUndefined();
    expect(opsFor('leave_requests', 'insert')).toHaveLength(1);
    // …and it never even reads the balance to refuse on.
    expect(opsFor('leave_balances', 'select')).toHaveLength(0);
  });
});

/**
 * Approval is ONE call to `sm_approve_leave`, which approves the request and
 * clears the roster in the same transaction.
 *
 * What it decides — who may approve, which shifts go, which are kept — is the
 * database's, and is pinned against real Postgres in
 * `supabase/tests/approve_leave_atomic.sql`. These tests cover only this layer's
 * job: send the request id, and turn the answer into something the dialog can
 * show. Nothing here re-mocks the shift decisions; a mock of them would pin the
 * mock, not the rule.
 */
describe('approveLeaveRequest', () => {
  it('sends only the request id — the approver comes from the JWT, not from here', async () => {
    h.enqueue({ data: { success: true }, error: null });

    await approveLeaveRequest('r1');

    expect(opsFor('rpc', 'sm_approve_leave')).toHaveLength(1);
    expect(opsFor('rpc', 'sm_approve_leave')[0].args).toEqual([{ p_request_id: 'r1' }]);
    // The leave row is never written from the browser any more.
    expect(opsFor('leave_requests', 'update')).toHaveLength(0);
  });

  it('surfaces the database refusal rather than reporting success', async () => {
    h.enqueue({
      data: { success: false, code: 'NOT_PENDING', error: 'This request is approved, so it can no longer be approved. Refresh to see its status.' },
      error: null,
    });

    const res = await approveLeaveRequest('r1');

    expect(res.error).toMatch(/no longer be approved/i);
    expect(res.data).toBeUndefined();
  });

  it('surfaces a transport error', async () => {
    h.enqueue({ data: null, error: { message: 'network unreachable' } });

    const res = await approveLeaveRequest('r1');

    expect(res.error).toBe('network unreachable');
  });

  it('counts a cancelled published shift and a deleted draft together as removed', async () => {
    // Deleting a draft and cancelling a published shift both mean "off the
    // roster" to the manager reading the toast; only the DB cares which it was.
    h.enqueue({
      data: { success: true, deleted: 1, cancelled: 2, unassigned: 3, kept: 1, kept_partial_toil: false },
      error: null,
    });

    const res = await approveLeaveRequest('r1');

    expect(res.data).toEqual({ removed: 3, unassigned: 3, kept: 1, keptPartialToil: false });
  });

  it('reports part-day time in lieu, where nothing came off the roster', async () => {
    h.enqueue({
      data: { success: true, deleted: 0, cancelled: 0, unassigned: 0, kept: 0, kept_partial_toil: true },
      error: null,
    });

    const res = await approveLeaveRequest('r1');

    expect(res.data?.keptPartialToil).toBe(true);
    expect(res.data?.removed).toBe(0);
  });
});

describe('approveLeaveRequest — leave in advance', () => {
  it('approves past the balance, with no balance read to refuse on', async () => {
    // The trigger records the deficit (no GREATEST(0, …) floor, no CHECK), and
    // this layer never reads a balance to refuse on.
    h.enqueue({ data: { success: true, deleted: 0, cancelled: 0, unassigned: 0, kept: 0 }, error: null });

    const res = await approveLeaveRequest('r1');

    expect(res.error).toBeUndefined();
    expect(opsFor('leave_balances', 'select')).toHaveLength(0);
  });
});

describe('rejectLeaveRequest', () => {
  it('requires a reason, and writes nothing without one', async () => {
    const res = await rejectLeaveRequest('r1', 'mgr', '   ');
    expect(res.error).toMatch(/reason/i);
    expect(opsFor('leave_requests', 'update')).toHaveLength(0);
  });

  it('stores the reason it was given, not a canned one', async () => {
    h.enqueue({ data: [{ id: 'r1' }], error: null });
    await rejectLeaveRequest('r1', 'mgr', 'Peak event week');
    const payload = opsFor('leave_requests', 'update')[0].args[0] as Record<string, unknown>;
    expect(payload.rejection_reason).toBe('Peak event week');
  });

  it('reports a request that was actioned in the meantime', async () => {
    h.enqueue({ data: [], error: null });
    expect((await rejectLeaveRequest('r1', 'mgr', 'x')).error).toMatch(/no longer pending/i);
  });
});

describe('revokeLeaveRequest', () => {
  it('moves only APPROVED, not-yet-ended leave to cancelled, keeping the reason', async () => {
    h.enqueue({ data: [{ id: 'r1' }], error: null });

    const res = await revokeLeaveRequest('r1', 'Event moved', '2026-10-01');

    expect(res.error).toBeUndefined();
    const payload = opsFor('leave_requests', 'update')[0].args[0] as Record<string, unknown>;
    expect(payload).toEqual({ status: 'cancelled', rejection_reason: 'Event moved' });
    // approved_by is NOT cleared — it is what marks this as a revocation.
    expect(payload).not.toHaveProperty('approved_by');
    expect(opsFor('leave_requests', 'eq').map(o => o.args)).toContainEqual(['status', 'approved']);
    expect(opsFor('leave_requests', 'gte').map(o => o.args)).toContainEqual(['end_date', '2026-10-01']);
  });

  it('says so when nothing matched (already ended, or not approved)', async () => {
    h.enqueue({ data: [], error: null });
    expect((await revokeLeaveRequest('r1', 'x', '2026-10-01')).error).toMatch(/not yet ended/);
  });

  it('requires a reason', async () => {
    expect((await revokeLeaveRequest('r1', '', '2026-10-01')).error).toMatch(/reason/i);
  });
});

