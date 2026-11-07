-- Scale bench, stage 4 (setup): a cohort of shifts that live their WHOLE life in
-- real time while the shift clock (process_shift_timers, every minute) runs on
-- top of the million-row history. See 41_soak_verify.sql for the expected ends.
--   psql -f 40_soak_setup.sql
--
-- Cohort, all starting 20-30 minutes from now:
--   * every casual (2h) and PT (3h) worker with no shift within 14h either side
--     (so no rest-gap rule is touched) gets one shift; it is created,
--     published, offered, and then:
--        accepted + clocked in + clocked out      -> S9 Completed
--        accepted + clocked in, never out          -> S8, departure 'missing'
--        accepted, never clocked in                -> S9 no-show
--        offer never answered                      -> S10 code A at kickoff
--   * 4 unassigned shifts per sub-department      -> S5 bidding -> S10 code B
--   * 2 unassigned drafts per sub-department      -> S1 -> S10 code C
\set ON_ERROR_STOP on

DROP TABLE IF EXISTS bench.soak;
CREATE TABLE bench.soak AS
WITH t AS (
    SELECT date_trunc('minute', now()) + interval '20 minutes' AS t0,
           ((now() + interval '20 minutes') AT TIME ZONE 'Australia/Sydney')::date AS day
), pool AS (
    SELECT e.*, row_number() OVER (ORDER BY e.i) AS k
      FROM bench.emp e, t
     WHERE NOT e.is_manager AND e.emp_type IN ('Casual', 'PT')
       -- Free for 14h either side of the cohort (they may have won bids on
       -- "off" days, so check real shifts, not the weekly pattern).
       AND NOT EXISTS (SELECT 1 FROM public.shifts s
                        WHERE s.assigned_employee_id = e.id AND NOT s.is_cancelled
                          AND s.start_at < t.t0 + interval '17 hours'
                          AND s.end_at   > t.t0 - interval '14 hours')
       AND NOT EXISTS (SELECT 1 FROM public.leave_requests lr
                        WHERE lr.employee_id = e.id AND lr.status = 'approved'
                          AND t.day BETWEEN lr.start_date::date AND lr.end_date::date)
)
SELECT bench.uid('soak' || t.t0 || p.id) AS id, p.id AS emp, p.emp_type, p.sub_department_id, p.department_id,
       p.role_id, t.t0 + make_interval(mins => (p.k % 10)::int) AS start_at,
       CASE p.emp_type WHEN 'PT' THEN 180 ELSE 120 END AS len_min,
       p.subgroup_pick AS pick,
       CASE WHEN bench.u('soak' || p.id) < 0.08 THEN 'unanswered'
            WHEN bench.u('soak' || p.id) < 0.19 THEN 'no_clock_in'
            WHEN bench.u('soak' || p.id) < 0.24 THEN 'no_clock_out'
            ELSE 'full' END AS story
  FROM pool p, t
UNION ALL
SELECT bench.uid('soak' || t.t0 || sd.id || n), NULL, 'Casual', sd.id, sd.department_id,
       (SELECT r.id FROM hr.roles r WHERE r.subdepartment_id = sd.id AND r.is_active
         ORDER BY (r.employment_type IS NOT DISTINCT FROM 'Casual') DESC, r.id LIMIT 1),
       t.t0 + make_interval(mins => (n * 3)::int), 120, n % 3,
       CASE WHEN n <= 4 THEN 'bidding' ELSE 'draft' END
  FROM public.sub_departments sd, t, generate_series(1, 6) n;

ALTER TABLE bench.soak ADD COLUMN shift_date date, ADD COLUMN st time, ADD COLUMN et time,
                       ADD COLUMN roster_id uuid, ADD COLUMN roster_subgroup_id uuid;
UPDATE bench.soak k SET shift_date = (k.start_at AT TIME ZONE 'Australia/Sydney')::date,
                        st = (k.start_at AT TIME ZONE 'Australia/Sydney')::time,
                        et = (k.start_at AT TIME ZONE 'Australia/Sydney')::time + make_interval(mins => k.len_min);
UPDATE bench.soak k SET roster_id = s.roster_id, roster_subgroup_id = s.roster_subgroup_id
  FROM bench.slot s
 WHERE s.sub_department_id = k.sub_department_id AND s.shift_date = k.shift_date AND s.pick = k.pick;
-- A late cohort may run past midnight: that is a valid overnight shift on its
-- start day's roster. Only a day with no roster is dropped.
DELETE FROM bench.soak WHERE roster_id IS NULL;

-- Create one shift at a time through every trigger, as a manager adds them.
-- The EBA engine may refuse some (e.g. cl 35's 20 days in 28 for a worker who
-- won extra bids earlier in the run): each refusal is logged and that shift
-- leaves the cohort, rather than this file re-implementing the rules.
DO $$
DECLARE
    k   record;
    v_t0 timestamptz;
    v_err text;
BEGIN
    FOR k IN SELECT s.*, m.manager_id FROM bench.soak s JOIN bench.mgr m USING (sub_department_id) LOOP
        v_t0 := clock_timestamp(); v_err := NULL;
        BEGIN
            SET CONSTRAINTS ALL IMMEDIATE;
            INSERT INTO public.shifts (id, roster_id, department_id, sub_department_id, role_id, shift_date,
                                       start_time, end_time, organization_id, roster_subgroup_id,
                                       assigned_employee_id, target_employment_type, created_by_user_id, creation_source)
            VALUES (k.id, k.roster_id, k.department_id, k.sub_department_id, k.role_id, k.shift_date, k.st, k.et,
                    (SELECT org_id FROM bench.params), k.roster_subgroup_id, k.emp,
                    CASE k.emp_type WHEN 'PT' THEN 'PT' ELSE 'Casual' END, k.manager_id, 'manual');
            SET CONSTRAINTS ALL DEFERRED;
        EXCEPTION WHEN OTHERS THEN
            v_err := left(SQLERRM, 300);
        END;
        INSERT INTO bench.results (stage, op, ok, code, err, ms)
        VALUES ('soak', 'create_cohort_shift', v_err IS NULL,
                CASE WHEN v_err IS NOT NULL THEN coalesce(substring(v_err FROM '\(ICC EBA cl\. ?[0-9.]+\)'), 'REFUSED') END,
                v_err, extract(epoch FROM clock_timestamp() - v_t0) * 1000);
    END LOOP;
END $$;
DELETE FROM bench.soak k WHERE NOT EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = k.id);

-- Publish per sub-department (drafts stay drafts).
INSERT INTO bench.queue (op, actor, arg)
SELECT 'bulk_publish', m.manager_id, jsonb_build_object('ids', jsonb_agg(k.id))
  FROM bench.soak k JOIN bench.mgr m USING (sub_department_id)
 WHERE k.story <> 'draft'
 GROUP BY m.manager_id;
CALL bench.drain('soak', 'bulk_publish');

-- Answer the offers (all but 'unanswered').
INSERT INTO bench.queue (op, shift_id, actor)
SELECT 'accept_offer', k.id, k.emp FROM bench.soak k WHERE k.emp IS NOT NULL AND k.story <> 'unanswered';
CALL bench.drain('soak', 'accept_offer');

-- Punches, due at their real times (due_at): in at start -8..+10 min, out at end -10..+8.
INSERT INTO bench.queue (op, shift_id, actor, due_at)
SELECT 'clock_in', k.id, k.emp,
       k.start_at + make_interval(mins => (bench.u('in' || k.id) * 18)::int - 8)
  FROM bench.soak k WHERE k.story IN ('full', 'no_clock_out');
INSERT INTO bench.queue (op, shift_id, actor, due_at)
SELECT 'clock_out', k.id, k.emp,
       k.start_at + make_interval(mins => k.len_min)
       + make_interval(mins => (bench.u('out' || k.id) * 18)::int - 10)
  FROM bench.soak k WHERE k.story = 'full';

-- The punch driver: runs each punch when it is due until p_until.
CREATE OR REPLACE PROCEDURE bench.punch_driver(p_until timestamptz)
LANGUAGE plpgsql AS $$
BEGIN
    WHILE now() < p_until LOOP
        WHILE bench.call('soak', 'clock_in', false) LOOP COMMIT; END LOOP;
        WHILE bench.call('soak', 'clock_out', false) LOOP COMMIT; END LOOP;
        COMMIT;
        PERFORM pg_sleep(2);
    END LOOP;
END $$;

-- The shift clock, as production schedules it.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'shift-timer-sweep';
SELECT cron.schedule('shift-timer-sweep', '* * * * *', 'SELECT public.process_shift_timers()');

SELECT story, count(*), min(start_at) AS first_start, max(start_at + make_interval(mins => len_min)) AS last_end
  FROM bench.soak GROUP BY story ORDER BY 1;
SELECT * FROM bench.summary WHERE stage = 'soak';
SELECT * FROM bench.failures WHERE stage = 'soak';
