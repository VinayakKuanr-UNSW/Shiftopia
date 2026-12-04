-- Scale bench, stage 0: the bench schema, people, contracts, rosters, leave.
-- Run by scripts/bench/run.sh against the LOCAL bench only (never production).
--   psql -1 -v workers=2800 -v weeks_back=104 -v weeks_fwd=8 -v seed=42 -f 00_setup.sql
-- Everything here goes through the normal triggers: it is small (thousands of
-- rows) and must look exactly like what the app writes.
\set ON_ERROR_STOP on

DROP SCHEMA IF EXISTS bench CASCADE;
CREATE SCHEMA bench;

CREATE TABLE bench.params AS
SELECT :seed::int                                      AS seed,
       :workers::int                                   AS workers,
       :weeks_back::int                                AS weeks_back,
       :weeks_fwd::int                                 AS weeks_fwd,
       '00000000-0000-0000-0000-000000000001'::uuid    AS org_id,
       -- Monday on or before (today - weeks_back weeks), Sydney calendar.
       (date_trunc('week', (now() AT TIME ZONE 'Australia/Sydney')::date
                           - (:weeks_back * 7))::date) AS d0,
       ((now() AT TIME ZONE 'Australia/Sydney')::date + :weeks_fwd * 7) AS d1,
       -- History/real-path split: shifts starting before this are bulk-loaded
       -- as history; later ones are created through the triggers. Reset by
       -- 10_history.sql when the history is actually written.
       now() + interval '30 minutes'                   AS cutoff;

-- Deterministic ids: the same seed gives the same people and planned shifts on
-- every run, so hash-based choices keyed on ids (lanes, stories) repeat too.
CREATE FUNCTION bench.uid(k text) RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT md5((SELECT seed FROM bench.params)::text || ':' || k)::uuid $$;

-- One row per timed call made by a workload (see bench.call).
CREATE TABLE bench.results (
    id      bigserial PRIMARY KEY,
    stage   text NOT NULL,
    op      text NOT NULL,
    ok      boolean NOT NULL,
    code    text,
    err     text,
    ms      numeric NOT NULL,
    at      timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Work items for the concurrent workloads, claimed with SKIP LOCKED.
--   due_at  not claimable before this (the soak's punches); '-infinity' = now
--   st      the shift's FSM state when queued: an item whose shift has since
--           moved on is purged by the top-up (50_mixed_topup.sql)
-- At most one queued item per (op, shift); bids and withdrawals are per
-- employee, so theirs is (op, shift, actor).
CREATE TABLE bench.queue (
    id       bigserial PRIMARY KEY,
    op       text NOT NULL,
    shift_id uuid,
    actor    uuid NOT NULL,
    arg      jsonb NOT NULL DEFAULT '{}',
    due_at   timestamptz NOT NULL DEFAULT '-infinity',
    st       text
);
CREATE INDEX queue_claim ON bench.queue (op, due_at, id);
CREATE UNIQUE INDEX queue_one_per_shift ON bench.queue (op, shift_id)
 WHERE shift_id IS NOT NULL AND op NOT IN ('place_bid', 'withdraw_bid');
CREATE UNIQUE INDEX queue_one_per_shift_actor ON bench.queue (op, shift_id, actor)
 WHERE op IN ('place_bid', 'withdraw_bid');

-- ── People ──────────────────────────────────────────────────────────────────
-- Workers: 10% FT, 25% PT, 65% casual, spread evenly over the 75 sub-departments.
-- Each has a fixed weekly pattern (days + start slot) so no two of their shifts
-- overlap and every rest gap is ≥ 18h: the generated roster is EBA-clean.
CREATE TABLE bench.emp AS
WITH sd AS (
    SELECT row_number() OVER (ORDER BY id) - 1 AS n, id, department_id
      FROM public.sub_departments
), w AS (
    SELECT i,
           CASE WHEN i % 20 < 2 THEN 'FT' WHEN i % 20 < 7 THEN 'PT' ELSE 'Casual' END AS emp_type
      FROM generate_series(0, (SELECT workers FROM bench.params) - 1) i
)
SELECT w.i,
       bench.uid('w' || w.i)                                 AS id,
       format('bench.w%s@bench.local', w.i)                  AS email,
       sd.id                                                 AS sub_department_id,
       sd.department_id,
       w.emp_type,
       false                                                 AS is_manager,
       -- ISO days worked: FT 4, PT 4, casual 3, starting on a rotating weekday.
       ARRAY(SELECT ((w.i + k) % 7 + 1)::smallint
               FROM generate_series(0, CASE w.emp_type WHEN 'Casual' THEN 2 ELSE 3 END) k) AS days,
       CASE w.emp_type
           WHEN 'FT' THEN time '07:00'
           WHEN 'PT' THEN (ARRAY[time '07:00', '09:00', '12:00', '15:00'])[w.i % 4 + 1]
           ELSE           (ARRAY[time '06:00', '08:00', '11:00', '14:00', '17:00'])[w.i % 5 + 1]
       END                                                   AS start_slot,
       -- Span in minutes. Over 5h needs a 30-60 min meal break (EBA cl 36.1,
       -- shifts_shape_break_window): FT 10h - 30 = 9.5h net, casual 6.5h - 30
       -- = 6h net, PT 5h with none. Paid rest pause per shifts_shape_rest_pause
       -- (≥15 from 4h net, ≥30 from 8h).
       CASE w.emp_type WHEN 'FT' THEN 600 WHEN 'PT' THEN 300 ELSE 390 END AS len_min,
       CASE w.emp_type WHEN 'PT' THEN 0 ELSE 30 END          AS unpaid_break,
       CASE w.emp_type WHEN 'FT' THEN 30 ELSE 15 END         AS paid_break,
       CASE w.emp_type WHEN 'FT' THEN 38 WHEN 'PT' THEN 20 ELSE 0 END AS weekly_hours,
       w.i % 3                                               AS subgroup_pick
  FROM w JOIN sd ON sd.n = w.i % 75;

-- Two managers (gamma) per sub-department; they roster, they don't work shifts.
INSERT INTO bench.emp
SELECT 100000 + row_number() OVER w, bench.uid('m' || row_number() OVER w),
       format('bench.m%s@bench.local', row_number() OVER w),
       sd.id, sd.department_id, 'FT', true, '{}', NULL, 0, 0, 0, 38, 0
  FROM public.sub_departments sd, generate_series(1, 2) g
WINDOW w AS (ORDER BY sd.id, g);

-- One administrator (zeta) for org-wide reads.
INSERT INTO bench.emp
SELECT 200000, bench.uid('admin'), 'bench.admin@bench.local',
       sd.id, sd.department_id, 'FT', true, '{}', NULL, 0, 0, 0, 38, 0
  FROM public.sub_departments sd ORDER BY sd.id LIMIT 1;

-- A role per person, from their sub-department, matching their employment type.
ALTER TABLE bench.emp ADD COLUMN role_id uuid, ADD COLUMN level smallint;
UPDATE bench.emp e SET (role_id, level) = (
      SELECT r.id, COALESCE(r.remuneration_level, 2) FROM hr.roles r
       WHERE r.subdepartment_id = e.sub_department_id AND r.is_active
       ORDER BY (r.employment_type IS NOT DISTINCT FROM
                 CASE e.emp_type WHEN 'FT' THEN 'Full-Time' ELSE 'Casual' END) DESC,
                (r.employment_type IS NULL) DESC,
                abs(hashtext(e.id::text || r.id::text))
       LIMIT 1);
CREATE UNIQUE INDEX ON bench.emp (id);
CREATE INDEX ON bench.emp (sub_department_id) WHERE NOT is_manager;

-- auth.users → profiles (handle_new_user trigger). Password: bench-pass, so the
-- read load signs in through GoTrue for real sessions. The token columns are ''
-- as GoTrue writes them: it cannot read a NULL there.
INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password,
                        email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                        confirmation_token, recovery_token, email_change_token_new,
                        email_change, email_change_token_current, phone_change,
                        phone_change_token, reauthentication_token,
                        created_at, updated_at)
SELECT '00000000-0000-0000-0000-000000000000', e.id, 'authenticated', 'authenticated',
       e.email, extensions.crypt('bench-pass', extensions.gen_salt('bf', 4)), now(),
       '{"provider":"email","providers":["email"]}',
       jsonb_build_object('first_name', CASE WHEN e.is_manager THEN 'Manager' ELSE 'Worker' END,
                          'last_name',  e.i::text),
       '', '', '', '', '', '', '', '',
       now(), now()
  FROM bench.emp e;

UPDATE public.profiles p
   SET employment_type = (CASE e.emp_type WHEN 'FT' THEN 'Full-Time' WHEN 'PT' THEN 'Part-Time'
                          ELSE 'Casual' END)::public.employment_type,
       hire_date = (SELECT d0 - 365 FROM bench.params),
       continuous_service_start = (SELECT d0 - 365 FROM bench.params),
       is_active = true
  FROM bench.emp e WHERE e.id = p.id;

INSERT INTO hr.user_contracts (user_id, organization_id, department_id, sub_department_id, role_id,
                               status, start_date, access_level, employment_status,
                               contracted_weekly_hours, remuneration_level, pay_basis,
                               ordinary_hours_cycle_weeks, ordinary_hours_cycle_anchor)
SELECT e.id, p.org_id, e.department_id, e.sub_department_id, e.role_id,
       'Active', p.d0 - 365,
       (CASE WHEN e.i = 200000 THEN 'zeta' WHEN e.is_manager THEN 'gamma' ELSE 'alpha' END)::access_level,
       (CASE e.emp_type WHEN 'FT' THEN 'Full-Time' WHEN 'PT' THEN 'Part-Time' ELSE 'Casual' END)::employment_status,
       e.weekly_hours, e.level, 'eba_level',
       1, date_trunc('week', p.d0 - 365)::date
  FROM bench.emp e CROSS JOIN bench.params p;

-- Clock-in/out are geofenced; ICC Sydney, 500 m.
INSERT INTO public.allowed_locations (org_id, name, lat, lng, radius_m, is_active)
SELECT org_id, 'ICC Sydney (bench)', -33.8742, 151.1990, 500, true FROM bench.params;

-- ── Rosters ─────────────────────────────────────────────────────────────────
-- One roster per sub-department per day (as the app does); the trigger seeds the
-- five fixed groups and Office/Administration. Add three venue subgroups.
INSERT INTO public.rosters (organization_id, department_id, sub_department_id, start_date, end_date, status)
SELECT p.org_id, sd.department_id, sd.id, d::date, d::date, 'published'
  FROM bench.params p, public.sub_departments sd,
       generate_series(p.d0, p.d1, interval '1 day') d;

INSERT INTO public.roster_subgroups (roster_group_id, name, sort_order)
SELECT g.id, v.name, v.ord
  FROM public.roster_groups g
  JOIN (VALUES ('convention_centre', 'Floor', 0),
               ('exhibition_centre', 'Service', 0),
               ('theatre', 'Ushers', 0)) v(ext, name, ord) ON v.ext = g.external_id;

-- Where each (sub-department, day, pick) lands. pick 0-2 = venue subgroups, 3 = Office.
CREATE TABLE bench.slot AS
SELECT r.sub_department_id, r.start_date AS shift_date, r.id AS roster_id,
       CASE g.external_id WHEN 'convention_centre' THEN 0 WHEN 'exhibition_centre' THEN 1
                          WHEN 'theatre' THEN 2 ELSE 3 END AS pick,
       s.id AS roster_subgroup_id
  FROM public.rosters r
  JOIN public.roster_groups g ON g.roster_id = r.id
  JOIN public.roster_subgroups s ON s.roster_group_id = g.id
 WHERE r.organization_id = (SELECT org_id FROM bench.params)
   AND g.external_id IN ('convention_centre', 'exhibition_centre', 'theatre', 'office');
CREATE UNIQUE INDEX ON bench.slot (sub_department_id, shift_date, pick);

-- ── Leave ───────────────────────────────────────────────────────────────────
-- One approved week of annual leave every 26 weeks per FT/PT worker, staggered
-- (casuals have no annual leave, EBA cl 12.5(b)). Shifts are never generated
-- on these days (trg_shift_not_on_approved_leave).
INSERT INTO public.leave_requests (employee_id, leave_type, start_date, end_date, status, reason)
SELECT e.id, 'annual',
       (p.d0 + (e.i % 26) * 7 + k * 182)::timestamp AT TIME ZONE 'Australia/Sydney',
       (p.d0 + (e.i % 26) * 7 + k * 182 + 6)::timestamp AT TIME ZONE 'Australia/Sydney' + interval '23 hours 59 minutes',
       'approved', 'bench'
  FROM bench.emp e CROSS JOIN bench.params p
  CROSS JOIN generate_series(0, ((p.d1 - p.d0) / 182)) k
 WHERE NOT e.is_manager AND e.emp_type <> 'Casual'
   AND p.d0 + (e.i % 26) * 7 + k * 182 + 6 <= p.d1;

ANALYZE bench.emp; ANALYZE bench.slot;
SELECT (SELECT count(*) FROM bench.emp WHERE NOT is_manager) AS workers,
       (SELECT count(*) FROM bench.emp WHERE is_manager)     AS managers,
       (SELECT count(*) FROM public.rosters)                 AS rosters,
       (SELECT count(*) FROM bench.slot)                     AS slots,
       (SELECT count(*) FROM public.leave_requests)          AS leave;
