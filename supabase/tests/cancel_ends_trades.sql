-- Approving leave over a shift in a trade cancels it (code F); a manager can
-- cancel a published full-time shift (code E).
--
-- Before: trg_leave_end_trades ended the trade as the leave was approved, so
-- the traded shift was then unassigned back to bidding and the other person
-- was never told; and FT_NO_CANCEL refused every manual cancel of a full-time
-- shift, which PR #59 also refuses to delete.
--
-- PART 1 — one approval, leave person L, counterpart C:
--   s1  L's PT shift, S7, requester of a MANAGER_PENDING swap   -> Cancelled, code F
--   s2  C's PT shift, S7, the selected offer on that swap       -> back to S4, still C's; C notified
--   s3  L's PT shift, offered (SUBMITTED) on C's OPEN swap      -> offer CANCELLED, s3 unassigned
--   s4  C's PT shift, S6, requester of that OPEN swap           -> swap stays OPEN
--   Expected:  PASSED (rolled back): s1F=1 swap1=CANCELLED s2free=1 offer1=CANCELLED Cnotified=1 offer2=CANCELLED s3open=1 swap2=OPEN
--
-- PART 2 — sm_cancel_shift on a published full-time shift
--   Expected:  PASSED (rolled back): FT cancelled with code E
--
-- Fixtures are written with triggers off; the functions run with every guard
-- on. Each block ends by raising, so nothing persists.

-- ── PART 1 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  ids     uuid[];
  v_ppl   uuid[];
  v_l     uuid;
  v_c     uuid;
  v_appr  uuid;
  v_req   uuid;
  v_sw1   uuid;
  v_sw2   uuid;
  v_of1   uuid;
  v_of2   uuid;
  v_res   jsonb;
  v_got   text;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT array_agg(id ORDER BY id) INTO ids FROM (SELECT id FROM public.shifts ORDER BY id LIMIT 4) s;
  IF coalesce(array_length(ids, 1), 0) < 4 THEN RAISE EXCEPTION 'SKIPPED: need four shifts'; END IF;

  -- two permanent employees with nothing of their own in the window
  SELECT array_agg(u ORDER BY u) INTO v_ppl FROM (
    SELECT DISTINCT uc.user_id AS u FROM hr.user_contracts uc
     WHERE uc.status = 'Active' AND lower(uc.employment_status::text) NOT LIKE '%casual%'
       AND NOT EXISTS (SELECT 1 FROM public.shifts s WHERE s.assigned_employee_id = uc.user_id
                        AND s.shift_date BETWEEN v_today AND v_today + 3)
       AND NOT EXISTS (SELECT 1 FROM public.leave_requests lr WHERE lr.employee_id = uc.user_id
                        AND (lr.start_date AT TIME ZONE 'UTC')::date <= v_today + 3
                        AND (lr.end_date   AT TIME ZONE 'UTC')::date >= v_today)
     ORDER BY 1 LIMIT 2) q;
  v_l := v_ppl[1]; v_c := v_ppl[2];
  SELECT id INTO v_appr FROM public.profiles WHERE id NOT IN (v_l, v_c) ORDER BY id LIMIT 1;
  IF v_l IS NULL OR v_c IS NULL OR v_appr IS NULL THEN
    RAISE EXCEPTION 'SKIPPED: need two free permanent employees and an approver';
  END IF;

  SET LOCAL session_replication_role = replica;
  DELETE FROM public.swap_offers WHERE offered_shift_id = ANY (ids)
     OR swap_request_id IN (SELECT id FROM public.shift_swaps
                             WHERE requester_shift_id = ANY (ids) OR target_shift_id = ANY (ids));
  DELETE FROM public.shift_swaps WHERE requester_shift_id = ANY (ids) OR target_shift_id = ANY (ids);
  DELETE FROM public.billables  WHERE shift_id = ANY (ids);
  DELETE FROM public.timesheets WHERE shift_id = ANY (ids);

  UPDATE public.shifts SET template_instance_id = NULL,
      assignment_status = 'assigned', assignment_outcome = 'confirmed', assigned_at = now(),
      is_cancelled = false, trading_status = 'NoTrade', lifecycle_status = 'Published',
      target_employment_type = 'PT',
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      kickoff_cancel_code = NULL, cancelled_at = NULL,
      start_time = '08:00', end_time = '17:00', break_start = '12:00', break_end = '12:30',
      unpaid_breaks = '[]'::jsonb, unpaid_break_minutes = 30, paid_break_minutes = 30,
      assigned_employee_id = CASE WHEN id IN (ids[1], ids[3]) THEN v_l ELSE v_c END,
      shift_date = CASE WHEN id IN (ids[1], ids[2]) THEN v_today + 1 ELSE v_today + 2 END
  WHERE id = ANY (ids);
  UPDATE public.shifts SET template_instance_id = NULL,
      start_at = (shift_date::text || ' 08:00')::timestamp AT TIME ZONE 'Australia/Sydney',
      end_at   = (shift_date::text || ' 17:00')::timestamp AT TIME ZONE 'Australia/Sydney'
   WHERE id = ANY (ids);

  -- swap1: L asked to trade s1, C's s2 was selected, waiting on a manager (S7 both)
  UPDATE public.shifts SET trading_status = 'TradeAccepted' WHERE id IN (ids[1], ids[2]);
  INSERT INTO public.shift_swaps (requester_id, requester_shift_id, target_id, target_shift_id, status)
  VALUES (v_l, ids[1], v_c, ids[2], 'MANAGER_PENDING') RETURNING id INTO v_sw1;
  INSERT INTO public.swap_offers (swap_request_id, offerer_id, offered_shift_id, status)
  VALUES (v_sw1, v_c, ids[2], 'SELECTED') RETURNING id INTO v_of1;

  -- swap2: C asked to trade s4 (S6); L offered s3, still only offered (s3 stays S4)
  UPDATE public.shifts SET trading_status = 'TradeRequested' WHERE id = ids[4];
  INSERT INTO public.shift_swaps (requester_id, requester_shift_id, status)
  VALUES (v_c, ids[4], 'OPEN') RETURNING id INTO v_sw2;
  INSERT INTO public.swap_offers (swap_request_id, offerer_id, offered_shift_id, status)
  VALUES (v_sw2, v_l, ids[3], 'SUBMITTED') RETURNING id INTO v_of2;

  INSERT INTO public.leave_requests (employee_id, leave_type, start_date, end_date, status, requested_hours)
  VALUES (v_l, 'annual', (v_today + 1)::timestamp AT TIME ZONE 'UTC',
          (v_today + 2)::timestamp AT TIME ZONE 'UTC', 'pending', 15.2)
  RETURNING id INTO v_req;
  DELETE FROM public.notifications WHERE profile_id IN (v_l, v_c) AND entity_id = ANY (ids);
  SET LOCAL session_replication_role = origin;

  v_res := public.sm_approve_leave(v_req, v_appr);
  IF NOT coalesce((v_res->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'FAILED (rolled back): approval refused: %', v_res::text;
  END IF;

  SELECT
       's1F='     || (SELECT count(*) FROM public.shifts WHERE id = ids[1] AND is_cancelled AND kickoff_cancel_code = 'F')
    || ' swap1='  || (SELECT status::text FROM public.shift_swaps WHERE id = v_sw1)
    || ' s2free=' || (SELECT count(*) FROM public.shifts WHERE id = ids[2] AND assigned_employee_id = v_c
                        AND trading_status = 'NoTrade' AND NOT is_cancelled)
    || ' offer1=' || (SELECT status::text FROM public.swap_offers WHERE id = v_of1)
    || ' Cnotified=' || (SELECT count(*) FROM public.notifications
                          WHERE profile_id = v_c AND entity_id = ids[1] AND type = 'shift_cancelled')
    || ' offer2=' || (SELECT status::text FROM public.swap_offers WHERE id = v_of2)
    || ' s3open=' || (SELECT count(*) FROM public.shifts WHERE id = ids[3] AND assigned_employee_id IS NULL
                        AND bidding_status = 'on_bidding')
    || ' swap2='  || (SELECT status::text FROM public.shift_swaps WHERE id = v_sw2)
    INTO v_got;

  IF v_got = 's1F=1 swap1=CANCELLED s2free=1 offer1=CANCELLED Cnotified=1 offer2=CANCELLED s3open=1 swap2=OPEN' THEN
    RAISE EXCEPTION 'PASSED (rolled back): %', v_got;
  END IF;
  RAISE EXCEPTION 'FAILED (rolled back): % | returned %', v_got, v_res::text;
END $$;

-- ── PART 2 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_id    uuid;
  v_emp   uuid;
  v_res   jsonb;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  SELECT id INTO v_id FROM public.shifts ORDER BY id LIMIT 1;
  SELECT uc.user_id INTO v_emp FROM hr.user_contracts uc
   WHERE uc.status = 'Active' AND lower(uc.employment_status::text) NOT LIKE '%casual%'
   ORDER BY uc.user_id LIMIT 1;
  IF v_id IS NULL OR v_emp IS NULL THEN RAISE EXCEPTION 'SKIPPED: need a shift and a permanent employee'; END IF;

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
      shift_date = v_today + 1, start_time = '08:00', end_time = '17:00',
      break_start = '12:00', break_end = '12:30', unpaid_breaks = '[]'::jsonb,
      unpaid_break_minutes = 30, paid_break_minutes = 30,
      start_at = ((v_today + 1)::text || ' 08:00')::timestamp AT TIME ZONE 'Australia/Sydney',
      end_at   = ((v_today + 1)::text || ' 17:00')::timestamp AT TIME ZONE 'Australia/Sydney'
  WHERE id = v_id;
  SET LOCAL session_replication_role = origin;

  v_res := to_jsonb(public.sm_cancel_shift(v_id, 'Event called off'));
  IF NOT coalesce((v_res->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'FAILED (rolled back): manager cancel of a published FT shift refused: %', v_res::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shifts WHERE id = v_id AND is_cancelled AND kickoff_cancel_code = 'E') THEN
    RAISE EXCEPTION 'FAILED (rolled back): cancel reported success but the shift is not cancelled with E';
  END IF;
  RAISE EXCEPTION 'PASSED (rolled back): FT cancelled with code E';
END $$;
