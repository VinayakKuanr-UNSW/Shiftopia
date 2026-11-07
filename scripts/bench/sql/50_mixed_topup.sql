-- Scale bench, stage 5: keep the write workload supplied (pgbench, bench.call).
--   psql -v rate=50 -v window=300 -v phase=write_r050 -f 50_mixed_topup.sql
-- Run before each write phase and every few minutes during one (run.sh). Each
-- run, from the CURRENT state of the future roster:
--   1. purges queued items whose shift has moved on since it was queued (its
--      FSM state is no longer the one recorded in queue.st) or is gone;
--   2. sizes each op's need for the next window: its expected calls e = rate x
--      window x its share of bench.op_weight (plus the shares of the ops that
--      fall back to it), and e + 4 sqrt(e), since pgbench picks ops at random;
--   3. adds candidates until that many are due, never a second item for the
--      same (op, shift) - or (op, shift, employee) for bids and withdrawals;
--   4. logs need / queued / added / purged per op in bench.topups.
-- Each shift gets one lane (one op per state) by hash, so a refusal means the
-- app refused a valid-looking action, not that another op already moved the
-- shift. A 5% race slice also gets a competing cancel, so real collisions (a
-- cancel racing an accept or a drop...) still show up in bench.failures.
--   S1 edit<40 delete<60 publish   S2 edit<40 publish   S3 answer<70 unpublish<85 cancel
--   S4 drop<30 swap<60 unpublish<80 cancel   S5 bid<80 (withdraw<20, winner 20-79) unpublish<90 cancel
\set ON_ERROR_STOP on

-- 1. Purge items whose shift has moved on.
CREATE TEMP TABLE purged AS
WITH gone AS (
    DELETE FROM bench.queue q
     WHERE q.st IS NOT NULL
       AND NOT EXISTS (
           SELECT 1 FROM public.shifts s
            WHERE s.id = q.shift_id
              AND public.get_shift_fsm_state(s.lifecycle_status, s.assignment_status, s.assignment_outcome,
                                             s.trading_status, s.is_cancelled, s.bidding_status) = q.st)
    RETURNING q.op
)
SELECT op, count(*)::int AS n FROM gone GROUP BY op;

-- 2. The future roster as it is now.
CREATE TEMP TABLE fut AS
SELECT s.id, s.sub_department_id, s.shift_date, s.target_employment_type, s.assigned_employee_id,
       m.manager_id,
       public.get_shift_fsm_state(s.lifecycle_status, s.assignment_status, s.assignment_outcome,
                                  s.trading_status, s.is_cancelled, s.bidding_status) AS st,
       abs(hashtext('lane' || s.id::text)) % 100 AS lane,
       abs(hashtext('race' || s.id::text)) % 100 < 5 AS race
  FROM public.shifts s JOIN bench.mgr m USING (sub_department_id)
 WHERE s.start_at > now() + interval '3 hours';

-- 3. Every candidate, per op, in a stable order.
CREATE TEMP TABLE cand (op text, shift_id uuid, actor uuid, arg jsonb, st text, ord bigint);

-- Managers: edit / delete / publish drafts, unpublish, cancel, pick winners.
INSERT INTO cand
SELECT 'edit', id, manager_id, jsonb_build_object('notes', 'edited by bench ' || md5(id::text)), st, hashtext(id::text)
  FROM fut WHERE st IN ('S1', 'S2') AND lane < 40
UNION ALL
SELECT 'delete', id, manager_id, '{}', st, hashtext(id::text) FROM fut WHERE st = 'S1' AND lane BETWEEN 40 AND 59
UNION ALL
SELECT 'publish', id, manager_id, '{}', st, hashtext('p' || id::text)
  FROM fut WHERE (st = 'S1' AND lane >= 60) OR (st = 'S2' AND lane >= 40)
UNION ALL
SELECT 'unpublish', id, manager_id, '{}', st, hashtext('u' || id::text)
  FROM fut
 WHERE target_employment_type <> 'FT'
   AND ((st = 'S3' AND lane BETWEEN 70 AND 84) OR (st = 'S4' AND lane BETWEEN 60 AND 79)
        OR (st = 'S5' AND lane BETWEEN 80 AND 89))
UNION ALL
SELECT 'cancel', id, manager_id, '{}', st, hashtext('c' || id::text)
  FROM fut
 WHERE target_employment_type <> 'FT' AND st IN ('S3', 'S4', 'S5')
   AND (race OR (st = 'S3' AND lane >= 85) OR (st = 'S4' AND lane >= 80) OR (st = 'S5' AND lane >= 90))
UNION ALL
SELECT 'select_winner', f.id, f.manager_id, jsonb_build_object('winner', b.employee_id), f.st, hashtext('sw' || f.id::text)
  FROM fut f JOIN LATERAL (SELECT employee_id FROM public.shift_bids
                            WHERE shift_id = f.id AND status = 'pending' ORDER BY created_at LIMIT 1) b ON true
 WHERE f.st = 'S5' AND f.lane BETWEEN 20 AND 79;

-- Employees: answer offers, bid / withdraw, drop, ask to swap.
INSERT INTO cand
SELECT CASE WHEN bench.u('m' || id) < 0.85 THEN 'accept_offer' ELSE 'reject_offer' END,
       id, assigned_employee_id, '{}'::jsonb, st, hashtext('a' || id::text)
  FROM fut WHERE st = 'S3' AND lane < 70
UNION ALL
SELECT 'place_bid', f.id, e.id, '{}', f.st, hashtext('b' || e.id::text || f.id::text)
  FROM fut f
 CROSS JOIN LATERAL (SELECT e.id FROM bench.emp e
                      WHERE e.sub_department_id = f.sub_department_id AND NOT e.is_manager
                        AND e.emp_type = f.target_employment_type
                        AND NOT (extract(isodow FROM f.shift_date)::smallint = ANY (e.days))
                        AND NOT EXISTS (SELECT 1 FROM public.shift_bids b WHERE b.shift_id = f.id AND b.employee_id = e.id)
                      ORDER BY hashtext(e.id::text || f.id::text) LIMIT 4) e
 WHERE f.st = 'S5' AND f.lane < 80
UNION ALL
SELECT 'withdraw_bid', b.shift_id, b.employee_id, jsonb_build_object('bid_id', b.id), f.st, hashtext('w' || b.id::text)
  FROM public.shift_bids b JOIN fut f ON f.id = b.shift_id
 WHERE b.status = 'pending' AND f.st = 'S5' AND f.lane < 20
UNION ALL
SELECT 'drop', id, assigned_employee_id, '{}', st, hashtext('d' || id::text)
  FROM fut WHERE st = 'S4' AND target_employment_type <> 'FT' AND lane < 30
UNION ALL
SELECT 'swap_request', id, assigned_employee_id, '{}', st, hashtext('s' || id::text)
  FROM fut WHERE st = 'S4' AND target_employment_type <> 'FT' AND lane BETWEEN 30 AND 59;

-- New drafts (no shift yet, so no state): a 10:00-14:00 casual shift in a slot
-- from two days out, rotating through the slots from one top-up to the next.
INSERT INTO cand
SELECT 'create', NULL, m.manager_id, jsonb_build_object(
         'roster_id', sl.roster_id, 'department_id', e.department_id, 'shift_date', sl.shift_date,
         'start_time', '10:00', 'end_time', '14:00', 'organization_id', (SELECT org_id FROM bench.params),
         'sub_department_id', sl.sub_department_id, 'shift_subgroup_id', sl.roster_subgroup_id,
         'roster_subgroup_id', sl.roster_subgroup_id, 'role_id', e.role_id, 'paid_break_minutes', 15,
         'unpaid_break_minutes', 0, 'unpaid_breaks', '[]'::jsonb, 'timezone', 'Australia/Sydney',
         'lifecycle_status', 'Draft', 'is_draft', true, 'creation_source', 'manual',
         'target_employment_type', 'Casual', 'target_requires_flexible', false),
       NULL, hashtext(sl.roster_subgroup_id::text || sl.shift_date || (SELECT count(*) FROM bench.topups))
  FROM bench.slot sl
  JOIN bench.mgr m USING (sub_department_id)
  JOIN LATERAL (SELECT department_id, role_id FROM bench.emp
                 WHERE sub_department_id = sl.sub_department_id AND emp_type = 'Casual' LIMIT 1) e ON true
 WHERE sl.pick < 3 AND sl.shift_date BETWEEN (now() AT TIME ZONE 'Australia/Sydney')::date + 2
                                         AND (SELECT d1 FROM bench.params);

-- 4. Need per op, what is already due, and the shortfall to add.
CREATE TEMP TABLE plan AS
SELECT op, ceil(e + 4 * sqrt(e))::int AS need,
       (SELECT count(*) FROM bench.queue q WHERE q.op = x.op AND q.due_at <= now())::int AS queued
  FROM (SELECT w.op,
               :rate::numeric * :window::numeric
               * (w.weight + coalesce((SELECT sum(f.weight) FROM bench.op_weight f WHERE f.fallback = w.op), 0))
               / sum(w.weight) OVER () AS e
          FROM bench.op_weight w WHERE w.weight > 0) x;

CREATE TEMP TABLE added (op text);
WITH pick AS (
    SELECT c.*, row_number() OVER (PARTITION BY c.op ORDER BY c.ord, c.shift_id, c.actor) AS k
      FROM cand c
     WHERE NOT EXISTS (SELECT 1 FROM bench.queue q
                        WHERE q.op = c.op AND q.shift_id = c.shift_id
                          AND (c.op NOT IN ('place_bid', 'withdraw_bid') OR q.actor = c.actor))
), ins AS (
    INSERT INTO bench.queue (op, shift_id, actor, arg, st)
    SELECT p.op, p.shift_id, p.actor, p.arg, p.st
      FROM pick p JOIN plan USING (op)
     WHERE p.k <= greatest(plan.need - plan.queued, 0)
    ON CONFLICT DO NOTHING
    RETURNING op
)
INSERT INTO added SELECT op FROM ins;

CREATE TEMP TABLE result AS
SELECT p.op, p.need, p.queued,
       (SELECT count(*) FROM added a WHERE a.op = p.op)::int AS added,
       coalesce((SELECT n FROM purged g WHERE g.op = p.op), 0) AS purged
  FROM plan p;
INSERT INTO bench.topups (phase, op, need, queued, added, purged)
SELECT :'phase', op, need, queued, added, purged FROM result;

SELECT op, need, queued, added, purged,
       CASE WHEN queued + added < need THEN 'SHORT by ' || (need - queued - added) END AS supply
  FROM result ORDER BY op;
