-- Scale bench, stage 1: the shift plan, and every shift that starts before
-- bench.params.cutoff loaded as history with triggers OFF.
--   psql -1 -f 10_history.sql
--
-- Why triggers off: trg_shift_not_started refuses any shift that has started,
-- with no bypass, so a past can only be loaded around the triggers. Every row is
-- therefore built to look exactly like what the app's own paths leave behind
-- (sm_bulk_publish_shifts, sm_accept_offer, sm_select_bid_winner, check_in_shift,
-- sm_clock_out_shift, sm_cancel_shift, process_shift_timers), and 30_check.sql
-- proves it with the database's own rules afterwards.
\set ON_ERROR_STOP on

-- The history/real-path split is taken now, when the history is written.
UPDATE bench.params SET cutoff = now() + interval '30 minutes';

-- Uniform [0,1) from a key, deterministic across runs.
CREATE FUNCTION bench.u(k text) RETURNS double precision
LANGUAGE sql IMMUTABLE AS $$ SELECT (abs(hashtextextended(k, 42)) % 1000000) / 1e6 $$;

ALTER TABLE bench.emp ADD COLUMN contract_id uuid;
UPDATE bench.emp e SET contract_id = uc.id FROM hr.user_contracts uc WHERE uc.user_id = e.id;

-- A manager per sub-department acts for the history (publish, cancel, approve).
CREATE TABLE bench.mgr AS
SELECT DISTINCT ON (sub_department_id) sub_department_id, id AS manager_id
  FROM bench.emp WHERE is_manager AND i < 200000 ORDER BY sub_department_id, i;

-- ── The plan: every shift of the whole window ───────────────────────────────
-- (a) each worker's pattern shifts, skipping their leave;
-- (b) 35% of sub-department-days get one extra unassigned casual shift (10:00, 4h).
CREATE TABLE bench.plan AS
WITH pat AS (
    SELECT e.id AS emp, e.i, e.emp_type, e.sub_department_id, e.department_id, e.role_id,
           e.contract_id, d::date AS shift_date, e.start_slot AS st, e.len_min, e.paid_break,
           e.unpaid_break AS ub,
           CASE WHEN e.emp_type = 'FT' THEN 3 ELSE e.subgroup_pick END AS pick
      FROM bench.emp e CROSS JOIN bench.params p
     CROSS JOIN generate_series(p.d0, p.d1, interval '1 day') d
     WHERE NOT e.is_manager
       AND extract(isodow FROM d)::smallint = ANY (e.days)
       AND NOT EXISTS (
           SELECT 1 FROM public.leave_requests lr
            WHERE lr.employee_id = e.id AND lr.status = 'approved'
              AND d::date BETWEEN lr.start_date::date AND lr.end_date::date)
), extra AS (
    SELECT NULL::uuid AS emp, NULL::int AS i, 'Casual' AS emp_type, sd.id AS sub_department_id,
           sd.department_id,
           (SELECT r.id FROM hr.roles r WHERE r.subdepartment_id = sd.id AND r.is_active
             ORDER BY (r.employment_type IS NOT DISTINCT FROM 'Casual') DESC, r.id LIMIT 1) AS role_id,
           NULL::uuid AS contract_id, d::date, time '10:00', 240, 15, 0,
           (abs(hashtext(sd.id::text || d::text)) % 3)
      FROM public.sub_departments sd CROSS JOIN bench.params p
     CROSS JOIN generate_series(p.d0, p.d1, interval '1 day') d
     WHERE bench.u('x' || sd.id || d::date) < 0.35
)
SELECT bench.uid('p' || coalesce(x.emp::text, 'x') || x.shift_date || x.sub_department_id) AS id, x.*,
       s.roster_id, s.roster_subgroup_id, rs.roster_group_id AS shift_group_id,
       ((x.shift_date + x.st) AT TIME ZONE 'Australia/Sydney')                     AS start_at,
       ((x.shift_date + x.st) AT TIME ZONE 'Australia/Sydney') + make_interval(mins => x.len_min) AS end_at,
       (x.st + make_interval(mins => x.len_min))::time                            AS et,
       -- The meal break sits 4h in (as the app's own shapes do).
       CASE WHEN x.ub > 0 THEN (x.st + interval '4 hours')::time END             AS bs,
       CASE WHEN x.ub > 0 THEN (x.st + interval '4 hours' + make_interval(mins => x.ub))::time END AS be,
       bench.u('r' || coalesce(x.emp::text, 'x') || x.shift_date || x.sub_department_id) AS r1,
       bench.u('s' || coalesce(x.emp::text, 'x') || x.shift_date || x.sub_department_id) AS r2
  FROM (SELECT * FROM pat UNION ALL SELECT * FROM extra) x
  JOIN bench.slot s ON s.sub_department_id = x.sub_department_id
                   AND s.shift_date = x.shift_date AND s.pick = x.pick
  JOIN public.roster_subgroups rs ON rs.id = s.roster_subgroup_id;

ALTER TABLE bench.plan ADD COLUMN hist boolean, ADD COLUMN phase text,
                       ADD COLUMN outcome text, ADD COLUMN via text;
UPDATE bench.plan SET hist = start_at < (SELECT cutoff FROM bench.params);
-- phase: ended | running | upcoming (history only)
UPDATE bench.plan SET phase = CASE WHEN end_at <= now() THEN 'ended'
                                   WHEN start_at <= now() THEN 'running' ELSE 'upcoming' END
 WHERE hist;
-- outcome of a history shift
UPDATE bench.plan SET outcome = CASE
    WHEN emp IS NULL THEN CASE WHEN phase = 'upcoming' THEN 'bidding'
                               WHEN r1 < 0.05 THEN 'cancel_C' ELSE 'cancel_B' END
    WHEN r1 < 0.015 AND phase = 'ended' THEN 'no_show'
    WHEN emp_type <> 'FT' AND r1 < 0.045 THEN 'cancel_E'
    WHEN phase = 'ended' THEN 'worked'
    WHEN phase = 'running' THEN CASE WHEN r2 < 0.08 THEN 'missing_in' ELSE 'clocked_in' END
    ELSE 'confirmed' END
 WHERE hist;
-- how an assigned shift got its person: offer accepted (S3→S4), bid won (S5→S4),
-- or published straight to S4 (FT).
UPDATE bench.plan SET via = CASE
    WHEN emp IS NULL THEN NULL
    WHEN emp_type = 'FT' THEN 'direct'
    WHEN r2 < 0.60 THEN 'offer'
    WHEN emp_type = 'Casual' AND r2 < 0.85 THEN 'bid'
    ELSE 'offer' END;
CREATE INDEX ON bench.plan (hist, outcome);
CREATE UNIQUE INDEX ON bench.plan (id);
ANALYZE bench.plan;

-- ── Load the history around the triggers ────────────────────────────────────
SET LOCAL session_replication_role = replica;

CREATE TEMP TABLE h ON COMMIT DROP AS
SELECT p.*, m.manager_id,
       p.start_at - interval '14 days'                                   AS published_at,
       p.start_at - interval '21 days'                                   AS created_at,
       p.start_at - interval '14 days' + make_interval(hours => 2 + (p.r2 * 40)::int) AS assigned_at,
       p.start_at - make_interval(days => 1 + (p.r1 * 100)::int % 5)     AS cancelled_at,
       p.start_at + make_interval(mins => (p.r2 * 31)::int - 15)         AS clock_in,
       p.end_at   + make_interval(mins => (p.r1 * 1000)::int % 31 - 15)  AS clock_out
  FROM bench.plan p JOIN bench.mgr m USING (sub_department_id)
 WHERE p.hist;
CREATE UNIQUE INDEX ON h (id);
ANALYZE h;

INSERT INTO public.shifts (
    id, roster_id, department_id, sub_department_id, role_id, shift_date, start_time, end_time,
    organization_id, shift_group_id, version, created_by_user_id, last_modified_by,
    last_modified_reason, paid_break_minutes, unpaid_break_minutes, break_start, break_end,
    unpaid_breaks, timezone,
    assigned_employee_id, assigned_at, is_cancelled, cancelled_at, published_at, user_contract_id,
    assignment_status, fulfillment_status, assignment_outcome, bidding_status, trading_status,
    lifecycle_status, roster_subgroup_id, start_at, end_at, creation_source,
    target_employment_type, kickoff_cancel_code, created_at, updated_at)
SELECT h.id, h.roster_id, h.department_id, h.sub_department_id, h.role_id, h.shift_date, h.st, h.et,
       (SELECT org_id FROM bench.params), h.shift_group_id, 4, h.manager_id, h.manager_id,
       CASE h.outcome
           WHEN 'cancel_E' THEN 'Cancelled by manager'
           WHEN 'cancel_B' THEN 'Bidding found no winner by kickoff (TTS=0) - cancelled (B)'
           WHEN 'cancel_C' THEN 'Draft+Unassigned never published'
           WHEN 'no_show'  THEN 'No-show: scheduled end time reached with no punch' END,
       h.paid_break, h.ub, h.bs, h.be,
       CASE WHEN h.ub > 0 THEN jsonb_build_array(jsonb_build_object(
           'sno', 1, 'start', to_char(h.bs, 'HH24:MI'), 'end', to_char(h.be, 'HH24:MI'),
           'duration', h.ub)) ELSE '[]'::jsonb END,
       'Australia/Sydney',
       h.emp, CASE WHEN h.emp IS NOT NULL THEN h.assigned_at END,
       h.outcome LIKE 'cancel_%',
       CASE WHEN h.outcome = 'cancel_E' THEN h.cancelled_at
            WHEN h.outcome IN ('cancel_B', 'cancel_C') THEN h.start_at END,
       CASE WHEN h.outcome <> 'cancel_C' THEN h.published_at END,
       h.contract_id,
       (CASE WHEN h.emp IS NULL THEN 'unassigned' ELSE 'assigned' END)::shift_assignment_status,
       (CASE WHEN h.outcome LIKE 'cancel_%' THEN 'none'
             WHEN h.outcome = 'bidding' THEN 'bidding' ELSE 'scheduled' END)::shift_fulfillment_status,
       (CASE WHEN h.emp IS NULL THEN NULL WHEN h.outcome = 'no_show' THEN 'no_show'
             ELSE 'confirmed' END)::shift_assignment_outcome,
       (CASE WHEN h.outcome = 'bidding' THEN 'on_bidding' ELSE 'not_on_bidding' END)::shift_bidding_status,
       'NoTrade',
       (CASE WHEN h.outcome LIKE 'cancel_%' THEN 'Cancelled'
             WHEN h.outcome IN ('worked', 'no_show') THEN 'Completed'
             WHEN h.outcome IN ('clocked_in', 'missing_in') THEN 'InProgress'
             ELSE 'Published' END)::shift_lifecycle,
       h.roster_subgroup_id, h.start_at, h.end_at, 'manual',
       CASE h.emp_type WHEN 'FT' THEN 'FT' WHEN 'PT' THEN 'PT' ELSE 'Casual' END,
       CASE h.outcome WHEN 'cancel_E' THEN 'E' WHEN 'cancel_B' THEN 'B' WHEN 'cancel_C' THEN 'C' END,
       h.created_at, greatest(h.published_at, least(h.clock_out, now()))
  FROM h;

-- The pair every live, assigned shift has (fn_sync_timesheets_on_shift_change),
-- with the punches check_in_shift / sm_clock_out_shift / the sweep would leave.
INSERT INTO public.timesheets (id, shift_id, employee_id, organization_id, clock_in, clock_out,
                               arrival_track, departure_track, source, created_at, updated_at)
SELECT bench.uid('t' || h.id), h.id, h.emp, (SELECT org_id FROM bench.params),
       CASE WHEN h.outcome IN ('worked', 'clocked_in') THEN h.clock_in END,
       CASE WHEN h.outcome = 'worked' THEN h.clock_out END,
       (CASE WHEN h.outcome IN ('no_show', 'missing_in') THEN 'missing'
             WHEN h.outcome IN ('worked', 'clocked_in') THEN
                  CASE WHEN h.clock_in < h.start_at - interval '7 minutes 30 seconds' THEN 'early_in'
                       WHEN h.clock_in <= h.start_at + interval '7 minutes 30 seconds' THEN 'on_time'
                       ELSE 'late_in' END END)::attendance_arrival_track,
       (CASE WHEN h.outcome = 'no_show' THEN 'missing'
             WHEN h.outcome = 'worked' THEN
                  CASE WHEN h.clock_out < h.end_at - interval '7 minutes 30 seconds' THEN 'early_out'
                       WHEN h.clock_out <= h.end_at + interval '7 minutes 30 seconds' THEN 'on_time'
                       ELSE 'late_out' END END)::attendance_departure_track,
       CASE WHEN h.outcome IN ('no_show', 'missing_in') THEN 'system_timer' ELSE 'roster' END,
       h.published_at, greatest(h.published_at, least(h.clock_out, now()))
  FROM h
 WHERE h.emp IS NOT NULL AND h.outcome NOT LIKE 'cancel_%';

-- The meal break as punched (start_break_shift / end_break_shift), 4h after clock-in.
INSERT INTO public.timesheet_breaks (timesheet_id, shift_id, break_seq, break_start, break_end, created_at)
SELECT t.id, h.id, 1, t.clock_in + interval '4 hours',
       t.clock_in + interval '4 hours' + make_interval(mins => h.ub + (h.r2 * 4)::int), t.clock_in
  FROM h JOIN public.timesheets t ON t.shift_id = h.id
 WHERE h.ub > 0 AND h.outcome = 'worked';

-- Billables: approved if older than 14 days, submitted if older than 2, else
-- draft; exported to payroll after 28. Lengths from the app's own function,
-- less the punched break (fn_billable_defaults_and_lengths).
INSERT INTO public.billables (shift_id, timesheet_id, employee_id, organization_id, paid_break_minutes,
                              unpaid_break_minutes, gross_length_minutes, net_length_minutes,
                              hours_source, status, submitted_at, approved_by, approved_at,
                              payroll_exported, payroll_exported_at, created_at, updated_at)
SELECT h.id, t.id, h.emp, t.organization_id, h.paid_break,
       tb.minutes,
       CASE WHEN h.outcome = 'no_show' THEN 0 WHEN h.outcome = 'worked' THEN
            internal.toil_billable_net_minutes(NULL, NULL, t.clock_in, t.clock_out,
                                               h.shift_date, h.st, h.et, 0, 0) END,
       CASE WHEN h.outcome = 'no_show' THEN 0 WHEN h.outcome = 'worked' THEN
            internal.toil_billable_net_minutes(NULL, NULL, t.clock_in, t.clock_out,
                                               h.shift_date, h.st, h.et, coalesce(tb.minutes, 0), 0) END,
       CASE h.outcome WHEN 'no_show' THEN 'no_show' WHEN 'worked' THEN 'actual' END,
       (CASE WHEN h.outcome = 'no_show' THEN 'no_show'
             WHEN h.outcome <> 'worked' THEN 'draft'
             WHEN h.end_at < now() - interval '14 days' THEN 'approved'
             WHEN h.end_at < now() - interval '2 days' THEN 'submitted'
             ELSE 'draft' END)::timesheet_status,
       CASE WHEN h.outcome = 'worked' AND h.end_at < now() - interval '2 days' THEN h.end_at + interval '1 day' END,
       CASE WHEN h.outcome = 'worked' AND h.end_at < now() - interval '14 days' THEN h.manager_id END,
       CASE WHEN h.outcome = 'worked' AND h.end_at < now() - interval '14 days' THEN h.end_at + interval '5 days' END,
       h.outcome = 'worked' AND h.end_at < now() - interval '28 days',
       CASE WHEN h.outcome = 'worked' AND h.end_at < now() - interval '28 days' THEN h.end_at + interval '10 days' END,
       h.published_at, greatest(h.published_at, least(h.clock_out, now()))
  FROM h JOIN public.timesheets t ON t.shift_id = h.id
  LEFT JOIN LATERAL (SELECT sum(b.duration_minutes)::int AS minutes FROM public.timesheet_breaks b
                      WHERE b.timesheet_id = t.id AND b.break_end IS NOT NULL) tb ON true;

-- Offers (S3 → S4 accepted) and bids (S5: one winner, two losers; or no winner).
INSERT INTO public.shift_offers (shift_id, employee_id, status, offered_at, responded_at,
                                 offer_expires_at, created_at, updated_at)
SELECT h.id, h.emp, 'Accepted', h.published_at, h.assigned_at,
       public.fn_calculate_offer_deadline(h.start_at, h.published_at), h.published_at, h.assigned_at
  FROM h WHERE h.via = 'offer';

INSERT INTO public.shift_bids (shift_id, employee_id, status, created_at, updated_at, reviewed_at, reviewed_by)
SELECT h.id, b.emp, b.status, h.published_at + make_interval(hours => b.n::int), h.assigned_at,
       CASE WHEN b.status IN ('accepted', 'rejected') THEN h.assigned_at END,
       CASE WHEN b.status IN ('accepted', 'rejected') THEN h.manager_id END
  FROM h
 CROSS JOIN LATERAL (
     SELECT h.emp AS emp, 'accepted' AS status, 1 AS n WHERE h.via = 'bid'
     UNION ALL
     -- the next two casuals of the same sub-department
     SELECT o.id, CASE WHEN h.via = 'bid' THEN 'rejected' ELSE 'expired' END,
            1 + row_number() OVER ()
       FROM (SELECT q.id FROM bench.emp q
              WHERE q.sub_department_id = h.sub_department_id AND NOT q.is_manager
                AND q.emp_type = 'Casual' AND q.id IS DISTINCT FROM h.emp
              ORDER BY (q.i - coalesce(h.i, 0) + 100000) % 100000
              LIMIT 2) o
      WHERE h.via = 'bid' OR (h.emp IS NULL AND h.outcome IN ('cancel_B', 'bidding'))
 ) b
 WHERE h.via = 'bid' OR (h.emp IS NULL AND h.outcome IN ('cancel_B', 'bidding'));
-- Still-open bidding shifts keep their bids pending.
UPDATE public.shift_bids b SET status = 'pending', reviewed_at = NULL, reviewed_by = NULL
  FROM h WHERE h.id = b.shift_id AND h.outcome = 'bidding';

-- The audit trail: the events each path writes, at the times it wrote them.
INSERT INTO public.shift_events (shift_id, employee_id, event_type, event_time, metadata,
                                 actor_id, actor_role, domain, created_at)
SELECT e.shift_id, e.emp, e.t::shift_event_type, e.at,
       jsonb_build_object('op', e.op, 'from_state', e.f, 'to_state', e.s, 'source', 'bench_history'),
       e.actor, e.role, e.dom, e.at
  FROM h
 CROSS JOIN LATERAL (VALUES
     -- publish
     (h.outcome <> 'cancel_C', h.id, h.emp, 'OP_APPLIED', 'publish',
      CASE WHEN h.emp IS NULL THEN 'S1' ELSE 'S2' END,
      CASE WHEN h.emp IS NULL THEN 'S5' WHEN h.via = 'direct' THEN 'S4' ELSE 'S3' END,
      h.published_at, h.manager_id, 'manager', 'lifecycle'),
     (h.via = 'offer', h.id, h.emp, 'OFFERED', 'offer', 'S2', 'S3', h.published_at + interval '1 second', h.manager_id, 'manager', 'offer'),
     (h.via = 'offer', h.id, h.emp, 'ACCEPTED', 'accept_offer', 'S3', 'S4', h.assigned_at, h.emp, 'employee', 'offer'),
     (h.via = 'bid', h.id, h.emp, 'ASSIGNED', 'select_winner', 'S5', 'S4', h.assigned_at, h.manager_id, 'manager', 'bidding'),
     (h.outcome IN ('worked', 'clocked_in'), h.id, h.emp,
      CASE WHEN h.clock_in > h.start_at + interval '7 minutes 30 seconds' THEN 'LATE_IN' ELSE 'CHECKED_IN' END,
      'clock_in', 'S4', 'S8', h.clock_in, h.emp, 'employee', 'attendance'),
     (h.outcome = 'worked', h.id, h.emp,
      CASE WHEN h.clock_out < h.end_at - interval '7 minutes 30 seconds' THEN 'EARLY_OUT' ELSE 'OP_APPLIED' END,
      'clock_out', 'S8', 'S9', h.clock_out, h.emp, 'employee', 'attendance'),
     (h.outcome = 'no_show', h.id, h.emp, 'NO_SHOW', 'no_show', 'S8', 'S9', h.end_at, NULL, 'system', 'attendance'),
     (h.outcome = 'cancel_E', h.id, h.emp, 'OP_APPLIED', 'cancel', 'S4', 'S10', h.cancelled_at, h.manager_id, 'manager', 'lifecycle'),
     (h.outcome IN ('cancel_B', 'cancel_C'), h.id, NULL, 'OP_APPLIED', 'kickoff_cancel',
      CASE WHEN h.outcome = 'cancel_B' THEN 'S5' ELSE 'S1' END, 'S10', h.start_at, NULL, 'system', 'lifecycle')
 ) e(keep, shift_id, emp, t, op, f, s, at, actor, role, dom)
 WHERE e.keep;

RESET session_replication_role;

ANALYZE public.shifts; ANALYZE public.timesheets; ANALYZE public.billables;
ANALYZE public.shift_events; ANALYZE public.shift_offers; ANALYZE public.shift_bids;

SELECT outcome, count(*) FROM bench.plan WHERE hist GROUP BY ROLLUP (outcome) ORDER BY 1;
SELECT (SELECT count(*) FROM bench.plan WHERE NOT hist) AS future_planned,
       (SELECT count(*) FROM public.shift_events)       AS events,
       (SELECT count(*) FROM public.shift_offers)       AS offers,
       (SELECT count(*) FROM public.shift_bids)         AS bids;
