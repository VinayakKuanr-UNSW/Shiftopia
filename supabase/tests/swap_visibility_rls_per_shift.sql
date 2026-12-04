-- shifts_select_offered_swaps / shifts_select_open_swaps: per-shift swap lookup.
--
-- Covers 20261105213506. Two checks:
--  1. Neither policy scans shift_swaps itself any more (that form re-ran the
--     swap RLS on every swap ever made). Fails against the old definitions.
--  2. internal.caller_can_see_swap agrees with swaps_select_scoped: for fixture
--     swaps (OPEN with a target, MANAGER_PENDING, CANCELLED, one with a live
--     offer) and a spread of users, the helper's answer equals what the user
--     actually sees in shift_swaps under RLS. Fails if the policy is edited
--     without the helper.
-- Ends by raising, so the fixture rows are always rolled back.
--
-- Expected output (as the error text):
--   PASSED (rolled back): <n> user x swap cases, <a> visible, <b> hidden, 0 mismatches
-- Last green: 2026-11-06 against Supabase dev (126 cases, 36 visible, 90 hidden)
-- and the 1M-shift bench; FAILED on the structure check before the migration.

DO $$
DECLARE
  emp   uuid[];
  sft   uuid[];
  users uuid[];
  sw    uuid[] := array[gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  req   uuid[];
  tgt   uuid[];
  rsh   uuid[];
  u     uuid;
  i     int;
  v_helper boolean;
  v_rls    boolean;
  n_seen   int := 0;
  n_hidden int := 0;
  bad      text := '';
BEGIN
  -- 1. structure
  IF EXISTS (SELECT 1 FROM pg_policy
              WHERE polrelid = 'public.shifts'::regclass
                AND polname IN ('shifts_select_offered_swaps', 'shifts_select_open_swaps')
                AND pg_get_expr(polqual, polrelid) ~ 'FROM shift_swaps') THEN
    RAISE EXCEPTION 'FAILED (rolled back): a shifts policy still scans shift_swaps directly';
  END IF;

  -- 2. fixtures: one assigned shift each for four employees, spread over
  --    sub-departments where the data allows, none already in a live swap
  SELECT array_agg(emp_id ORDER BY k), array_agg(shift_id ORDER BY k) INTO emp, sft
  FROM (
    SELECT emp_id, shift_id,
           row_number() OVER (ORDER BY spread, sub, emp_id) AS k
      FROM (SELECT e.*, row_number() OVER (PARTITION BY sub ORDER BY emp_id) AS spread
              FROM (SELECT DISTINCT ON (s.assigned_employee_id) s.assigned_employee_id AS emp_id,
                           s.id AS shift_id, s.sub_department_id AS sub
                      FROM public.shifts s
                     WHERE s.assigned_employee_id IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM public.shift_swaps x
                                        WHERE x.requester_shift_id = s.id
                                          AND x.status IN ('OPEN', 'MANAGER_PENDING'))
                     ORDER BY s.assigned_employee_id, s.id) e) f
     ORDER BY k
     LIMIT 4
  ) x;
  IF coalesce(array_length(emp, 1), 0) < 4 THEN
    RAISE EXCEPTION 'SKIPPED: need assigned shifts for four employees';
  END IF;

  req := array[emp[1], emp[3], emp[2]];
  tgt := array[emp[2], emp[1], NULL];
  rsh := array[sft[1], sft[3], sft[2]];
  INSERT INTO public.shift_swaps (id, requester_id, requester_shift_id, target_id, target_shift_id, status)
  VALUES (sw[1], req[1], rsh[1], tgt[1], sft[2], 'OPEN'),
         (sw[2], req[2], rsh[2], tgt[2], sft[1], 'MANAGER_PENDING'),
         (sw[3], req[3], rsh[3], NULL,   NULL,   'CANCELLED');
  INSERT INTO public.swap_offers (swap_request_id, offerer_id, offered_shift_id, status)
  VALUES (sw[1], emp[4], sft[4], 'SUBMITTED');

  -- the four parties, plus active contract holders across levels and places
  SELECT array_agg(DISTINCT x) INTO users FROM (
    SELECT unnest(emp) AS x
    UNION ALL
    (SELECT uc.user_id FROM public.user_contracts uc WHERE uc.status = 'Active'
      ORDER BY uc.access_level, uc.sub_department_id, uc.user_id LIMIT 40)
  ) y;

  SET LOCAL ROLE authenticated;
  FOREACH u IN ARRAY users LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', u, 'role', 'authenticated')::text, true);
    FOR i IN 1..3 LOOP
      v_rls := EXISTS (SELECT 1 FROM public.shift_swaps WHERE id = sw[i]);
      v_helper := internal.caller_can_see_swap(sw[i], req[i], tgt[i], rsh[i]);
      IF v_helper IS DISTINCT FROM v_rls THEN
        bad := bad || format('user %s swap %s: rls=%s helper=%s; ', u, i, v_rls, v_helper);
      ELSIF v_rls THEN
        n_seen := n_seen + 1;
      ELSE
        n_hidden := n_hidden + 1;
      END IF;
    END LOOP;
  END LOOP;
  RESET ROLE;

  IF bad <> '' THEN
    RAISE EXCEPTION 'FAILED (rolled back): %', bad;
  END IF;
  IF n_seen = 0 OR n_hidden = 0 THEN
    RAISE EXCEPTION 'FAILED (rolled back): fixture did not cover both outcomes (visible=%, hidden=%)', n_seen, n_hidden;
  END IF;
  RAISE EXCEPTION 'PASSED (rolled back): % user x swap cases, % visible, % hidden, 0 mismatches',
    n_seen + n_hidden, n_seen, n_hidden;
END $$;
