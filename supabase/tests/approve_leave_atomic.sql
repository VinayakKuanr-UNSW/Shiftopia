-- sm_approve_leave: approving leave clears the roster in ONE transaction.
--
-- Before this migration approval was three client calls (approve -> look up
-- conflicts -> delete/unassign). Since PR #59 sm_delete_shift refuses a
-- PUBLISHED shift (code SHIFT_PUBLISHED), so a published full-time shift on
-- approved leave was never removed: the manager got a "needs action" toast and
-- the employee stayed rostered on a day they were approved to be absent.
--
-- Now one SECURITY DEFINER function does the lot, and a published full-time
-- shift is CANCELLED with kickoff_cancel_code 'F' (new; A-E were taken) and the
-- assignee is notified.
--
-- PART 1 — the four outcomes, from one approval over four shifts of one person:
--   FT Published  (S4)            -> Cancelled, code 'F', assignee notified
--   FT Draft      (S2)            -> deleted outright
--   PT Published  (S4)            -> unassigned, back on bidding (S5)
--   FT Published but already started -> untouched, reported as kept
--   Expected:  PASSED (rolled back): cancelledF=1 deleted=1 unassigned=1 kept=1 notified=1
--
-- PART 2 — the backdoor is shut (structural, no fixture):
--   A. internal.cancel_shift_unchecked is executable by nobody but its owner
--   B. leave_requests_manager_update can no longer set status='approved'
--   C. sm_approve_leave IS executable by authenticated, so the app can call it
--   Expected:  PASSED (rolled back): A B C
--
-- PART 3 — the FT_NO_CANCEL exception is not a hole. RLS lets clients UPDATE
-- public.shifts directly (shifts_update_rbac for a manager, shifts_update_own
-- for the assignee), so writing kickoff_cancel_code='F' by hand must still be
-- refused: only internal.cancel_shift_unchecked may cancel a full-time shift.
--   Expected:  PASSED (rolled back): direct code-F update refused
--
-- Triggers are off only while the fixture is written; the function runs with
-- every guard on. Both blocks end by raising, so nothing persists.

-- ── PART 1 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  ids      uuid[];
  v_emp    uuid;
  v_appr   uuid;
  v_req    uuid;
  v_res    jsonb;
  v_got    text;
  v_notif  int;
  v_today  date;
BEGIN
  SELECT array_agg(id ORDER BY id) INTO ids FROM (
    SELECT id FROM public.shifts ORDER BY id LIMIT 4) s;
  IF coalesce(array_length(ids, 1), 0) < 4 THEN
    RAISE EXCEPTION 'SKIPPED: need four shifts';
  END IF;
  v_today := (now() AT TIME ZONE 'UTC')::date;

  -- A permanent employee with nothing of their own in the leave window:
  -- enforce_leave_type_eligibility refuses annual leave to anyone whose only
  -- active contracts are casual (ICC EBA cl 12.5(b)), and a real shift or leave
  -- of theirs inside the window would be swept into the approval and counted.
  SELECT uc.user_id INTO v_emp
    FROM hr.user_contracts uc
   WHERE uc.status = 'Active'
     AND lower(uc.employment_status::text) NOT LIKE '%casual%'
     AND NOT EXISTS (
       SELECT 1 FROM public.shifts s
        WHERE s.assigned_employee_id = uc.user_id
          AND s.shift_date BETWEEN v_today - 1 AND v_today + 2)
     AND NOT EXISTS (
       SELECT 1 FROM public.leave_requests lr
        WHERE lr.employee_id = uc.user_id
          AND (lr.start_date AT TIME ZONE 'UTC')::date <= v_today + 2
          AND (lr.end_date   AT TIME ZONE 'UTC')::date >= v_today - 1)
   ORDER BY uc.user_id LIMIT 1;
  SELECT id INTO v_appr FROM public.profiles WHERE id <> v_emp ORDER BY id LIMIT 1;
  IF v_emp IS NULL OR v_appr IS NULL THEN
    RAISE EXCEPTION 'SKIPPED: need a free permanent employee and a different approver';
  END IF;

  SET LOCAL session_replication_role = replica;
  DELETE FROM public.billables  WHERE shift_id = ANY (ids);
  DELETE FROM public.timesheets WHERE shift_id = ANY (ids);

  -- All four belong to the person going on leave, inside the leave dates.
  -- The shape CHECKs leave little room: an FT day needs net >= 456 min, a gross
  -- over 5h needs a 30-60 min meal break with both times, and net >= 480 needs a
  -- 30 min paid rest pause. 08:00-17:00 less a 12:00-12:30 meal break = 510 net.
  UPDATE public.shifts SET template_instance_id = NULL,
      assigned_employee_id = v_emp, assigned_at = now(),
      assignment_status = 'assigned', assignment_outcome = 'confirmed',
      is_cancelled = false, trading_status = 'NoTrade',
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      kickoff_cancel_code = NULL, cancelled_at = NULL,
      shift_date = v_today + 1,
      start_time = '08:00', end_time = '17:00',
      break_start = '12:00', break_end = '12:30',
      unpaid_breaks = '[]'::jsonb,
      unpaid_break_minutes = 30, paid_break_minutes = 30,
      start_at = ((v_today + 1)::text || ' 08:00')::timestamp AT TIME ZONE 'Australia/Sydney',
      end_at   = ((v_today + 1)::text || ' 17:00')::timestamp AT TIME ZONE 'Australia/Sydney'
  WHERE id = ANY (ids);

  -- Whether a shift counts as started is _shift_delete_refusal's call, from
  -- shift_date + start_time in Sydney, so the dates below are what decide it.
  -- ids[1] FT Published, tomorrow   -> cancel with code F
  UPDATE public.shifts SET lifecycle_status = 'Published', target_employment_type = 'FT'
   WHERE id = ids[1];
  -- ids[2] FT Draft, tomorrow       -> delete
  UPDATE public.shifts SET lifecycle_status = 'Draft', target_employment_type = 'FT'
   WHERE id = ids[2];
  -- ids[3] PT Published, in two days -> unassign back to bidding
  UPDATE public.shifts SET template_instance_id = NULL, lifecycle_status = 'Published', target_employment_type = 'PT',
      shift_date = v_today + 2,
      start_at = ((v_today + 2)::text || ' 08:00')::timestamp AT TIME ZONE 'Australia/Sydney',
      end_at   = ((v_today + 2)::text || ' 17:00')::timestamp AT TIME ZONE 'Australia/Sydney'
   WHERE id = ids[3];
  -- ids[4] FT Published, yesterday -> already started, so untouched
  UPDATE public.shifts SET template_instance_id = NULL, lifecycle_status = 'Published', target_employment_type = 'FT',
      shift_date = v_today - 1,
      start_at = ((v_today - 1)::text || ' 08:00')::timestamp AT TIME ZONE 'Australia/Sydney',
      end_at   = ((v_today - 1)::text || ' 17:00')::timestamp AT TIME ZONE 'Australia/Sydney'
   WHERE id = ids[4];

  -- Leave dates are stored as UTC midnight of the intended day. It starts
  -- yesterday so the started shift falls inside it: retro-dated leave is normal.
  INSERT INTO public.leave_requests (employee_id, leave_type, start_date, end_date, status, requested_hours)
  VALUES (v_emp, 'annual',
          (v_today - 1)::timestamp AT TIME ZONE 'UTC',
          (v_today + 2)::timestamp AT TIME ZONE 'UTC', 'pending', 7.6)
  RETURNING id INTO v_req;

  -- notify_user writes profile_id (user_id is a separate, unused column here),
  -- and skips a repeat for the same profile+type+entity within 10 seconds.
  DELETE FROM public.notifications WHERE profile_id = v_emp AND entity_id = ANY (ids);
  SET LOCAL session_replication_role = origin;

  v_res := public.sm_approve_leave(v_req, v_appr);
  IF NOT coalesce((v_res->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'FAILED (rolled back): approval refused: %', v_res::text;
  END IF;

  SELECT count(*) INTO v_notif FROM public.notifications
   WHERE profile_id = v_emp AND entity_id = ids[1] AND type = 'shift_cancelled';

  SELECT
    'cancelledF=' || (SELECT count(*) FROM public.shifts
        WHERE id = ids[1] AND lifecycle_status = 'Cancelled'
          AND is_cancelled AND kickoff_cancel_code = 'F')
 || ' deleted='   || (SELECT count(*) FROM (SELECT 1 WHERE NOT EXISTS
        (SELECT 1 FROM public.shifts WHERE id = ids[2])) q)
 || ' unassigned='|| (SELECT count(*) FROM public.shifts
        WHERE id = ids[3] AND assigned_employee_id IS NULL
          AND lifecycle_status = 'Published' AND bidding_status = 'on_bidding')
 || ' kept='      || (SELECT count(*) FROM public.shifts
        WHERE id = ids[4] AND assigned_employee_id = v_emp
          AND lifecycle_status = 'Published' AND NOT is_cancelled)
 || ' notified='  || v_notif
    INTO v_got;

  IF (SELECT status FROM public.leave_requests WHERE id = v_req) <> 'approved' THEN
    RAISE EXCEPTION 'FAILED (rolled back): leave not approved; %', v_got;
  END IF;
  IF v_got = 'cancelledF=1 deleted=1 unassigned=1 kept=1 notified=1' THEN
    RAISE EXCEPTION 'PASSED (rolled back): %', v_got;
  END IF;
  RAISE EXCEPTION 'FAILED (rolled back): % | returned %', v_got, v_res::text;
END $$;

-- ── PART 2 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_unchecked oid := 'internal.cancel_shift_unchecked(uuid,text,text,integer)'::regprocedure;
  v_approve   oid := 'public.sm_approve_leave(uuid,uuid)'::regprocedure;
  v_grantees  text;
  v_check     text;
  v_passed    text := '';
BEGIN
  -- A. the unchecked cancel is reachable only as its owner
  SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',')
    INTO v_grantees
  FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
  WHERE p.oid = v_unchecked AND a.privilege_type = 'EXECUTE'
    AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) <> 'postgres');
  IF v_grantees IS NOT NULL THEN
    RAISE EXCEPTION 'FAILED (rolled back): A - cancel_shift_unchecked also executable by: %', v_grantees;
  END IF;
  v_passed := v_passed || 'A ';

  -- B. a manager can no longer flip status straight to approved
  SELECT pg_get_expr(pol.polwithcheck, pol.polrelid) INTO v_check
  FROM pg_policy pol
  WHERE pol.polrelid = 'public.leave_requests'::regclass
    AND pol.polname = 'leave_requests_manager_update';
  IF v_check IS NULL OR v_check NOT LIKE '%approved%' THEN
    RAISE EXCEPTION 'FAILED (rolled back): B - manager UPDATE has no WITH CHECK blocking approved: %',
      coalesce(v_check, '<null>');
  END IF;
  v_passed := v_passed || 'B ';

  -- C. the app can still call the one legitimate path
  IF NOT has_function_privilege('authenticated', v_approve, 'EXECUTE') THEN
    RAISE EXCEPTION 'FAILED (rolled back): C - authenticated cannot execute sm_approve_leave';
  END IF;
  v_passed := v_passed || 'C';

  RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END $$;

-- ── PART 3 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_id      uuid;
  v_emp     uuid;
  v_today   date;
  v_blocked boolean := false;
  v_err     text;
BEGIN
  SELECT id INTO v_id FROM public.shifts ORDER BY id LIMIT 1;
  v_today := (now() AT TIME ZONE 'UTC')::date;
  SELECT uc.user_id INTO v_emp FROM hr.user_contracts uc
   WHERE uc.status = 'Active' AND lower(uc.employment_status::text) NOT LIKE '%casual%'
   ORDER BY uc.user_id LIMIT 1;
  IF v_id IS NULL OR v_emp IS NULL THEN
    RAISE EXCEPTION 'SKIPPED: need a shift and a permanent employee';
  END IF;

  SET LOCAL session_replication_role = replica;
  DELETE FROM public.billables  WHERE shift_id = v_id;
  DELETE FROM public.timesheets WHERE shift_id = v_id;
  UPDATE public.shifts SET template_instance_id = NULL,
      assigned_employee_id = v_emp, assigned_at = now(),
      assignment_status = 'assigned', assignment_outcome = 'confirmed',
      is_cancelled = false, trading_status = 'NoTrade',
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      kickoff_cancel_code = NULL, cancelled_at = NULL,
      lifecycle_status = 'Published', target_employment_type = 'FT',
      shift_date = v_today + 1,
      start_time = '08:00', end_time = '17:00',
      break_start = '12:00', break_end = '12:30',
      unpaid_breaks = '[]'::jsonb,
      unpaid_break_minutes = 30, paid_break_minutes = 30,
      start_at = ((v_today + 1)::text || ' 08:00')::timestamp AT TIME ZONE 'Australia/Sydney',
      end_at   = ((v_today + 1)::text || ' 17:00')::timestamp AT TIME ZONE 'Australia/Sydney'
  WHERE id = v_id;
  SET LOCAL session_replication_role = origin;

  -- exactly what a client could send: the cancel fields and the code, by hand
  BEGIN
    UPDATE public.shifts SET
        lifecycle_status = 'Cancelled', is_cancelled = true,
        cancelled_at = now(), kickoff_cancel_code = 'F',
        last_modified_reason = 'by hand'
    WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
    v_err := SQLERRM;
  END;

  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FAILED (rolled back): a direct update cancelled a full-time shift by writing code F itself';
  END IF;
  IF v_err NOT LIKE '%cannot be cancelled%' THEN
    RAISE EXCEPTION 'FAILED (rolled back): refused, but not by FT_NO_CANCEL: %', v_err;
  END IF;
  RAISE EXCEPTION 'PASSED (rolled back): direct code-F update refused';
END $$;
