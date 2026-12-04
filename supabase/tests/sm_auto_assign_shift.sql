-- sm_auto_assign_shift — Auto-Assign on the server, first come, first served
-- (supabase/migrations/20261201132700_sm_auto_assign_shift.sql).
--
-- Fixture: a non-FT team with three free contract holders e1..e3 and open
-- bidding shifts ~30 days out (a Monday, so weekday minimums apply). Bids are
-- written with staggered created_at (now() is one value per transaction, so
-- the order would otherwise be a tie). e1 bids first but already works an
-- overlapping draft, so the gateway's compliance check refuses e1.
--
--   fcfs      f1: e1 (overlap), e2, e3 bid in that order -> e2 wins, tried 2;
--             e1 and e3 rejected, e2 accepted, shift S4
--   none      f2: only e1 bids                            -> NO_COMPLIANT_BIDDER, tried 1
--   empty     f3: no bids                                 -> NO_COMPLIANT_BIDDER, tried 0
--   forbidden f3 called by a signed-in user without bid.assign -> FORBIDDEN, tried 0
--   repeat    f1 again once filled                        -> ILLEGAL_STATE, nothing changes
--
-- Runs as the system (no JWT) except the forbidden case. Ends by raising, so
-- every fixture row is rolled back.
--
-- Expected output (as the error text):
--   PASSED (rolled back): fcfs e2 tried=2 rejected/accepted/rejected S4; none NO_COMPLIANT_BIDDER 1;
--   empty NO_COMPLIANT_BIDDER 0; forbidden FORBIDDEN 0; repeat ILLEGAL_STATE
-- Before the migration: function public.sm_auto_assign_shift(uuid) does not exist.

CREATE FUNCTION pg_temp.aa_shift(t record, d date, st time, en time, emp uuid) RETURNS uuid
LANGUAGE plpgsql AS $f$
DECLARE v_sub uuid; v_id uuid;
BEGIN
  SELECT x.id INTO v_sub FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
   WHERE x.sub_department_id = t.sub_department_id AND g.system_key IS NULL
     AND x.archived_at IS NULL AND g.archived_at IS NULL ORDER BY x.id LIMIT 1;
  INSERT INTO public.shifts (subgroup_id, organization_id, department_id, sub_department_id, role_id,
         target_employment_type, shift_date, start_time, end_time, paid_break_minutes, lifecycle_status, assignment_status,
         assigned_employee_id, bidding_status, fulfillment_status, is_cancelled)
  VALUES (v_sub, t.organization_id, t.department_id, t.sub_department_id, t.role_id, t.target,
          d, st, en, 15,
          CASE WHEN emp IS NULL THEN 'Published' ELSE 'Draft' END::public.shift_lifecycle,
          CASE WHEN emp IS NULL THEN 'unassigned' ELSE 'assigned' END::public.shift_assignment_status,
          emp,
          CASE WHEN emp IS NULL THEN 'on_bidding' ELSE 'not_on_bidding' END::public.shift_bidding_status,
          CASE WHEN emp IS NULL THEN 'bidding' ELSE 'none' END::public.shift_fulfillment_status, false)
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;

CREATE FUNCTION pg_temp.aa_bid(s uuid, emp uuid, minutes_ago int) RETURNS void
LANGUAGE sql AS $f$
  INSERT INTO public.shift_bids (shift_id, employee_id, status, created_at)
  VALUES (s, emp, 'pending', now() - make_interval(mins => minutes_ago));
$f$;

DO $$
DECLARE
  t record;
  e uuid[];
  f1 uuid; f2 uuid; f3 uuid;
  d1 date := (now() AT TIME ZONE 'Australia/Sydney')::date + 30
             + ((8 - extract(isodow FROM (now() AT TIME ZONE 'Australia/Sydney')::date + 30)::int) % 7);
  r jsonb;
  bids text;
  res text := '';
BEGIN
  SELECT uc.organization_id, uc.department_id, uc.sub_department_id, uc.role_id,
         public.fn_normalize_employment_type(uc.employment_status::text) AS target,
         (array_agg(DISTINCT uc.user_id))[1:3] AS emps
    INTO t
    FROM hr.user_contracts uc
   WHERE uc.status = 'Active' AND uc.sub_department_id IS NOT NULL AND uc.role_id IS NOT NULL
     AND public.fn_normalize_employment_type(uc.employment_status::text)
         IS DISTINCT FROM public.fn_normalize_employment_type('Full Time')
     AND NOT EXISTS (SELECT 1 FROM public.shifts o WHERE o.assigned_employee_id = uc.user_id
                      AND o.shift_date BETWEEN d1 - 2 AND d1 + 2)
     AND EXISTS (SELECT 1 FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
                   WHERE x.sub_department_id = uc.sub_department_id AND g.system_key IS NULL
                     AND x.archived_at IS NULL AND g.archived_at IS NULL)
   GROUP BY 1, 2, 3, 4, 5
  HAVING count(DISTINCT uc.user_id) >= 3
   LIMIT 1;
  IF t IS NULL THEN RAISE EXCEPTION 'SKIPPED: no rostered team with three free contract holders'; END IF;
  e := t.emps;

  f1 := pg_temp.aa_shift(t, d1, '09:00', '13:00', NULL);
  f2 := pg_temp.aa_shift(t, d1, '09:00', '13:00', NULL);
  f3 := pg_temp.aa_shift(t, d1 + 1, '09:00', '13:00', NULL);

  PERFORM pg_temp.aa_bid(f1, e[1], 30);
  PERFORM pg_temp.aa_bid(f1, e[2], 20);
  PERFORM pg_temp.aa_bid(f1, e[3], 10);
  PERFORM pg_temp.aa_bid(f2, e[1], 30);
  -- e1 already works d1 09:30-13:30 (a draft): any shift that morning overlaps.
  PERFORM pg_temp.aa_shift(t, d1, '09:30', '13:30', e[1]);

  -- fcfs: e1 is refused on compliance, e2 is next and wins
  r := public.sm_auto_assign_shift(f1);
  IF NOT coalesce((r->>'success')::boolean, false) OR (r->>'winner_id')::uuid IS DISTINCT FROM e[2]
     OR (r->>'tried')::int <> 2 THEN
    RAISE EXCEPTION 'FAILED (rolled back): fcfs — expected e2 after 2 tries, got %', r;
  END IF;
  SELECT string_agg(b.status, '/' ORDER BY array_position(e, b.employee_id)) INTO bids
    FROM public.shift_bids b WHERE b.shift_id = f1;
  IF bids <> 'rejected/accepted/rejected' OR public.get_shift_state_id(f1) <> 'S4' THEN
    RAISE EXCEPTION 'FAILED (rolled back): fcfs — bids % state %', bids, public.get_shift_state_id(f1);
  END IF;
  res := concat(res, 'fcfs e2 tried=2 ', bids, ' ', public.get_shift_state_id(f1), '; ');

  -- none: the only bidder fails compliance
  r := public.sm_auto_assign_shift(f2);
  IF r->>'error' IS DISTINCT FROM 'NO_COMPLIANT_BIDDER' OR (r->>'tried')::int <> 1
     OR public.get_shift_state_id(f2) <> 'S5' THEN
    RAISE EXCEPTION 'FAILED (rolled back): none — %', r;
  END IF;
  res := concat(res, 'none ', r->>'error', ' ', r->>'tried', '; ');

  -- empty: no bids at all
  r := public.sm_auto_assign_shift(f3);
  IF r->>'error' IS DISTINCT FROM 'NO_COMPLIANT_BIDDER' OR (r->>'tried')::int <> 0 THEN
    RAISE EXCEPTION 'FAILED (rolled back): empty — %', r;
  END IF;
  res := concat(res, 'empty ', r->>'error', ' ', r->>'tried', '; ');

  -- forbidden: a signed-in user with no bid.assign anywhere
  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  r := public.sm_auto_assign_shift(f3);
  PERFORM set_config('request.jwt.claims', '', true);
  IF r->>'error' IS DISTINCT FROM 'FORBIDDEN' OR (r->>'tried')::int <> 0 THEN
    RAISE EXCEPTION 'FAILED (rolled back): forbidden — %', r;
  END IF;
  res := concat(res, 'forbidden ', r->>'error', ' ', r->>'tried', '; ');

  -- repeat: a filled shift is left alone
  r := public.sm_auto_assign_shift(f1);
  IF r->>'error' IS DISTINCT FROM 'ILLEGAL_STATE'
     OR (SELECT assigned_employee_id FROM public.shifts WHERE id = f1) IS DISTINCT FROM e[2] THEN
    RAISE EXCEPTION 'FAILED (rolled back): repeat — %', r;
  END IF;
  res := concat(res, 'repeat ', r->>'error');

  RAISE EXCEPTION 'PASSED (rolled back): %', res;
END
$$;
