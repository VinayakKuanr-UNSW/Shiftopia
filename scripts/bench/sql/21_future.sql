-- Scale bench, stage 2: the future window through the REAL paths, timed.
--   psql -f 21_future.sql      (not -1: the procedures commit as they go)
-- Every write here fires all the triggers, the deferred EBA/overlap checks and
-- the authorisation guards, as the acting manager or employee.
\set ON_ERROR_STOP on

-- ── A. Create ───────────────────────────────────────────────────────────────
-- (1) The first two future days one shift at a time through sm_create_shift,
--     exactly the client's payload, as the sub-department's manager.
ALTER TABLE bench.plan ADD COLUMN IF NOT EXISTS created_via text;
-- Anything about to start can no longer be created (trg_shift_not_started).
UPDATE bench.plan SET created_via = 'skipped'
 WHERE NOT hist AND created_via IS NULL AND start_at < now() + interval '20 minutes';
UPDATE bench.plan SET created_via = 'rpc'
 WHERE NOT hist AND created_via IS NULL
   AND shift_date < (SELECT min(shift_date) + 2 FROM bench.plan WHERE NOT hist AND created_via IS NULL);

INSERT INTO bench.queue (op, actor, arg)
SELECT 'create', m.manager_id, jsonb_build_object(
         'roster_id', p.roster_id, 'department_id', p.department_id, 'shift_date', p.shift_date,
         'start_time', p.st, 'end_time', p.et, 'organization_id', (SELECT org_id FROM bench.params),
         'sub_department_id', p.sub_department_id, 'shift_group_id', p.shift_group_id,
         'shift_subgroup_id', p.roster_subgroup_id, 'roster_subgroup_id', p.roster_subgroup_id,
         'role_id', p.role_id, 'paid_break_minutes', p.paid_break, 'unpaid_break_minutes', p.ub,
         'break_start', p.bs, 'break_end', p.be,
         'unpaid_breaks', CASE WHEN p.ub > 0 THEN jsonb_build_array(jsonb_build_object(
             'sno', 1, 'start', to_char(p.bs, 'HH24:MI'), 'end', to_char(p.be, 'HH24:MI'), 'duration', p.ub))
             ELSE '[]'::jsonb END,
         'timezone', 'Australia/Sydney', 'assigned_employee_id', p.emp,
         'lifecycle_status', 'Draft', 'is_draft', true, 'creation_source', 'manual',
         'target_employment_type', CASE p.emp_type WHEN 'FT' THEN 'FT' WHEN 'PT' THEN 'PT' ELSE 'Casual' END,
         'target_requires_flexible', false)
  FROM bench.plan p JOIN bench.mgr m USING (sub_department_id)
 WHERE p.created_via = 'rpc'
 ORDER BY p.shift_date, p.sub_department_id;
CALL bench.drain('create', 'create');

-- (2) Every other future day as one set-based insert per day, as template apply
--     writes a roster: all BEFORE/AFTER triggers, deferred checks fired per day.
CREATE OR REPLACE PROCEDURE bench.bulk_create()
LANGUAGE plpgsql AS $$
DECLARE
    v_day date;
    v_t0  timestamptz;
    v_n   int;
    v_err text;
BEGIN
    FOR v_day IN SELECT DISTINCT shift_date FROM bench.plan
                  WHERE NOT hist AND created_via IS NULL ORDER BY 1 LOOP
        v_t0 := clock_timestamp(); v_err := NULL;
        BEGIN
            SET CONSTRAINTS ALL IMMEDIATE;
            INSERT INTO public.shifts (
                id, roster_id, department_id, sub_department_id, role_id, shift_date, start_time,
                end_time, organization_id, roster_subgroup_id, paid_break_minutes, unpaid_break_minutes,
                break_start, break_end, unpaid_breaks, assigned_employee_id, target_employment_type,
                created_by_user_id, creation_source)
            SELECT p.id, p.roster_id, p.department_id, p.sub_department_id, p.role_id, p.shift_date, p.st,
                   p.et, (SELECT org_id FROM bench.params), p.roster_subgroup_id, p.paid_break, p.ub,
                   p.bs, p.be,
                   CASE WHEN p.ub > 0 THEN jsonb_build_array(jsonb_build_object(
                       'sno', 1, 'start', to_char(p.bs, 'HH24:MI'), 'end', to_char(p.be, 'HH24:MI'),
                       'duration', p.ub)) ELSE '[]'::jsonb END,
                   p.emp, CASE p.emp_type WHEN 'FT' THEN 'FT' WHEN 'PT' THEN 'PT' ELSE 'Casual' END,
                   m.manager_id, 'template'
              FROM bench.plan p JOIN bench.mgr m USING (sub_department_id)
             WHERE p.shift_date = v_day AND NOT p.hist AND p.created_via IS NULL;
            GET DIAGNOSTICS v_n = ROW_COUNT;
            SET CONSTRAINTS ALL DEFERRED;
        EXCEPTION WHEN OTHERS THEN
            v_err := left(SQLERRM, 300); v_n := 0;
        END;
        UPDATE bench.plan SET created_via = 'bulk' WHERE shift_date = v_day AND NOT hist AND created_via IS NULL;
        INSERT INTO bench.results (stage, op, ok, code, err, ms)
        VALUES ('create', 'bulk_insert_day', v_err IS NULL, v_n || ' rows', v_err,
                extract(epoch FROM clock_timestamp() - v_t0) * 1000);
        COMMIT;
    END LOOP;
END $$;
CALL bench.bulk_create();

-- ── B. Publish (S1→S5, S2→S3, FT S2→S4) ─────────────────────────────────────
-- Three batch sizes, as managers publish: a sub-department-day (days 0-13),
-- a sub-department-week (days 14-20), and one whole org-day by the admin (day 21).
INSERT INTO bench.queue (op, actor, arg)
SELECT 'bulk_publish', m.manager_id,
       jsonb_build_object('ids', jsonb_agg(s.id), 'size', 'subdept_day')
  FROM public.shifts s JOIN bench.mgr m USING (sub_department_id)
 WHERE s.lifecycle_status = 'Draft' AND NOT s.is_cancelled
   AND s.shift_date < (now() AT TIME ZONE 'Australia/Sydney')::date + 14
 GROUP BY m.manager_id, s.sub_department_id, s.shift_date;
CALL bench.drain('publish_subdept_day', 'bulk_publish');

INSERT INTO bench.queue (op, actor, arg)
SELECT 'bulk_publish', m.manager_id,
       jsonb_build_object('ids', jsonb_agg(s.id), 'size', 'subdept_week')
  FROM public.shifts s JOIN bench.mgr m USING (sub_department_id)
 WHERE s.lifecycle_status = 'Draft' AND NOT s.is_cancelled
   AND s.shift_date BETWEEN (now() AT TIME ZONE 'Australia/Sydney')::date + 14
                        AND (now() AT TIME ZONE 'Australia/Sydney')::date + 20
 GROUP BY m.manager_id, s.sub_department_id;
CALL bench.drain('publish_subdept_week', 'bulk_publish');

INSERT INTO bench.queue (op, actor, arg)
SELECT 'bulk_publish', (SELECT id FROM bench.emp WHERE i = 200000),
       jsonb_build_object('ids', jsonb_agg(s.id), 'size', 'org_day')
  FROM public.shifts s
 WHERE s.lifecycle_status = 'Draft' AND NOT s.is_cancelled
   AND s.shift_date = (now() AT TIME ZONE 'Australia/Sydney')::date + 21;
CALL bench.drain('publish_org_day', 'bulk_publish');

-- ── C. Answer what publishing produced ──────────────────────────────────────
-- Offers (S3 = published, assigned, outcome not yet set) for the next two
-- weeks: 85% accepted, 5% rejected, 10% left to the sweep's expiry. Offers
-- further out stay pending, as on a real roster; they are the employees' work
-- in the concurrent write phases (50_mixed_topup.sql). Taken from the shift,
-- not from shift_offers: nothing ever moves an offer row off 'Pending'.
INSERT INTO bench.queue (op, shift_id, actor)
SELECT CASE WHEN bench.u('o' || s.id) < 0.85 THEN 'accept_offer' ELSE 'reject_offer' END,
       s.id, s.assigned_employee_id
  FROM public.shifts s
 WHERE s.lifecycle_status = 'Published' AND s.assignment_status = 'assigned'
   AND s.assignment_outcome IS NULL AND NOT s.is_cancelled
   AND s.shift_date < (now() AT TIME ZONE 'Australia/Sydney')::date + 14
   AND bench.u('o' || s.id) < 0.90;
CALL bench.drain('offers', 'accept_offer');
CALL bench.drain('offers', 'reject_offer');

-- Bidding (S5): three workers of the sub-department, of the shift's employment
-- target (a rejected PT offer comes back as a PT bidding shift), off that day.
INSERT INTO bench.queue (op, shift_id, actor)
SELECT 'place_bid', s.id, b.id
  FROM public.shifts s
 CROSS JOIN LATERAL (
     SELECT e.id FROM bench.emp e
      WHERE e.sub_department_id = s.sub_department_id AND NOT e.is_manager
        AND e.emp_type = s.target_employment_type
        AND NOT (extract(isodow FROM s.shift_date)::smallint = ANY (e.days))
      ORDER BY hashtext(e.id::text || s.id::text) LIMIT 3) b
 WHERE s.lifecycle_status = 'Published' AND s.bidding_status = 'on_bidding'
   AND s.start_at > now() + interval '2 hours';
CALL bench.drain('bidding', 'place_bid');

-- Managers pick a winner (the earliest bid) on half of the next two weeks'
-- bidding shifts; later ones keep their bids open for the write phases.
INSERT INTO bench.queue (op, shift_id, actor, arg)
SELECT 'select_winner', s.id, m.manager_id,
       jsonb_build_object('winner', (SELECT b.employee_id FROM public.shift_bids b
                                      WHERE b.shift_id = s.id AND b.status = 'pending'
                                      ORDER BY b.created_at LIMIT 1))
  FROM public.shifts s JOIN bench.mgr m USING (sub_department_id)
 WHERE s.lifecycle_status = 'Published' AND s.bidding_status = 'on_bidding'
   AND EXISTS (SELECT 1 FROM public.shift_bids b WHERE b.shift_id = s.id AND b.status = 'pending')
   AND s.shift_date < (now() AT TIME ZONE 'Australia/Sydney')::date + 14
   AND bench.u('w' || s.id) < 0.5;
CALL bench.drain('bidding', 'select_winner');

SELECT * FROM bench.summary ORDER BY stage, op;
SELECT * FROM bench.failures LIMIT 15;
