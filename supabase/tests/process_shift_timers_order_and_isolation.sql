-- process_shift_timers: swap expiry runs before auto-start, and one failing
-- step no longer rolls back the others.
--
-- Two blocks; run each on its own. Both repurpose existing assigned shifts
-- (triggers off only while the fixture is written; the processor runs with
-- every guard on) and end by raising, so everything is rolled back.
--
-- PART 1 — order. A shift in a trade (S6) reaches kickoff with its swap still
-- OPEN. The trade must end first (S6 -> S4) and the shift then start (S4 -> S8).
-- Auto-start used to run first, so the trade_expired event read S8 -> S8 and the
-- shift's last note claimed "reverted to confirmed (S4)" on a running shift.
--   Expected:  PASSED (rolled back): from=S6 to=S4 now=InProgress/NoTrade note=Auto-started
--
-- PART 2 — isolation. Swap expiry is made to fail (a throwaway trigger on
-- shift_swaps). A plain confirmed shift due to start must still start, and the
-- failure must be recorded in internal.timer_step_failures.
--   Expected:  PASSED (rolled back): started=InProgress failure=SWAP_EXPIRED returned=SWAP_EXPIRED_FAILED

-- ── PART 1 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_shift uuid;
  v_emp   uuid;
  v_ev    jsonb;
  v_now   text;
BEGIN
  SELECT id, assigned_employee_id INTO v_shift, v_emp FROM public.shifts
  WHERE assigned_employee_id IS NOT NULL ORDER BY id LIMIT 1;
  IF v_shift IS NULL THEN RAISE EXCEPTION 'SKIPPED: need an assigned shift'; END IF;

  SET LOCAL session_replication_role = replica;
  DELETE FROM public.billables WHERE shift_id = v_shift;
  DELETE FROM public.timesheets WHERE shift_id = v_shift;
  UPDATE public.shifts SET
      lifecycle_status = 'Published', assignment_status = 'assigned',
      assignment_outcome = 'confirmed', is_cancelled = false,
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      trading_status = 'TradeRequested', trade_requested_at = now() - interval '1 hour',
      shift_date = '2019-03-11',
      start_at = now() - interval '1 minute', end_at = now() + interval '3 hours'
  WHERE id = v_shift;
  INSERT INTO public.shift_swaps (requester_id, requester_shift_id, swap_type, status)
  VALUES (v_emp, v_shift, 'swap', 'OPEN');
  SET LOCAL session_replication_role = origin;

  PERFORM public.process_shift_timers();

  SELECT metadata INTO v_ev FROM public.shift_events
  WHERE shift_id = v_shift AND metadata->>'op' = 'trade_expired'
  ORDER BY event_time DESC LIMIT 1;
  SELECT lifecycle_status || '/' || trading_status || ' note=' || split_part(last_modified_reason, ':', 1)
    INTO v_now FROM public.shifts WHERE id = v_shift;

  IF v_ev->>'from_state' = 'S6' AND v_ev->>'to_state' = 'S4'
     AND v_now = 'InProgress/NoTrade note=Auto-started' THEN
    RAISE EXCEPTION 'PASSED (rolled back): from=S6 to=S4 now=InProgress/NoTrade note=Auto-started';
  END IF;
  RAISE EXCEPTION 'FAILED (rolled back): from=% to=% now=%',
    v_ev->>'from_state', v_ev->>'to_state', v_now;
END $$;

-- ── PART 2 ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  ids     uuid[];
  v_emp   uuid;
  v_ops   text;
  v_state text;
  v_fail  text;
BEGIN
  SELECT array_agg(id ORDER BY id) INTO ids FROM (
    SELECT id FROM public.shifts WHERE assigned_employee_id IS NOT NULL ORDER BY id LIMIT 2) s;
  IF coalesce(array_length(ids, 1), 0) < 2 THEN RAISE EXCEPTION 'SKIPPED: need two assigned shifts'; END IF;
  SELECT assigned_employee_id INTO v_emp FROM public.shifts WHERE id = ids[1];

  SET LOCAL session_replication_role = replica;
  DELETE FROM public.billables WHERE shift_id = ANY (ids);
  DELETE FROM public.timesheets WHERE shift_id = ANY (ids);
  -- ids[1]: in a trade at kickoff, so swap expiry has a row to fail on
  UPDATE public.shifts SET
      lifecycle_status = 'Published', assignment_status = 'assigned',
      assignment_outcome = 'confirmed', is_cancelled = false,
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      trading_status = 'TradeRequested', shift_date = '2019-03-12',
      start_at = now() - interval '1 minute', end_at = now() + interval '3 hours'
  WHERE id = ids[1];
  -- ids[2]: a plain confirmed shift due to start
  UPDATE public.shifts SET
      lifecycle_status = 'Published', assignment_status = 'assigned',
      assignment_outcome = 'confirmed', is_cancelled = false,
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      trading_status = 'NoTrade', shift_date = '2019-03-13',
      start_at = now() - interval '1 minute', end_at = now() + interval '3 hours'
  WHERE id = ids[2];
  INSERT INTO public.shift_swaps (requester_id, requester_shift_id, swap_type, status)
  VALUES (v_emp, ids[1], 'swap', 'OPEN');
  SET LOCAL session_replication_role = origin;

  CREATE FUNCTION public.zz_test_swap_boom() RETURNS trigger LANGUAGE plpgsql AS
    'BEGIN RAISE EXCEPTION ''injected failure''; END';
  CREATE TRIGGER zz_test_swap_boom BEFORE UPDATE ON public.shift_swaps
    FOR EACH ROW EXECUTE FUNCTION public.zz_test_swap_boom();

  BEGIN
    SELECT string_agg(operation, ',') INTO v_ops FROM public.process_shift_timers();
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'FAILED (rolled back): the whole run aborted: %', SQLERRM;
  END;

  SELECT lifecycle_status::text INTO v_state FROM public.shifts WHERE id = ids[2];
  SELECT step INTO v_fail FROM internal.timer_step_failures
  WHERE message LIKE '%injected failure%' ORDER BY failed_at DESC LIMIT 1;

  IF v_state = 'InProgress' AND v_fail = 'SWAP_EXPIRED' AND v_ops LIKE '%SWAP_EXPIRED_FAILED%' THEN
    RAISE EXCEPTION 'PASSED (rolled back): started=InProgress failure=SWAP_EXPIRED returned=SWAP_EXPIRED_FAILED';
  END IF;
  RAISE EXCEPTION 'FAILED (rolled back): started=% failure=% returned=%', v_state, v_fail, v_ops;
END $$;
