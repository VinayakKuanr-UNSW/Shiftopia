-- process_shift_timers: a full-time draft reaching kickoff is cancelled like any
-- other draft, and does not stop the rest of the step (flag #26).
--
-- The draft step cancels every draft at kickoff in ONE UPDATE. A full-time row
-- tripped trg_full_time_shift_rules (FT_NO_CANCEL), so the whole statement
-- failed and no draft anywhere was cancelled: 4,776 failures from 2026-11-30.
--
-- One existing full-time shift and one existing non-full-time shift become
-- unassigned drafts due to start (triggers off only while the fixture is
-- written; the processor runs with every guard on). Ends by raising, so
-- everything is rolled back.
--   Expected:  PASSED (rolled back): ft=Cancelled/C other=Cancelled/C failures=0

DO $$
DECLARE
  v_ft    uuid;
  v_other uuid;
  v_ft_s  text;
  v_ot_s  text;
  v_fails int;
BEGIN
  SELECT id INTO v_ft FROM public.shifts
  WHERE target_employment_type = 'FT' ORDER BY id LIMIT 1;
  SELECT id INTO v_other FROM public.shifts
  WHERE target_employment_type IS DISTINCT FROM 'FT' ORDER BY id LIMIT 1;
  IF v_ft IS NULL OR v_other IS NULL THEN
    RAISE EXCEPTION 'SKIPPED: need a full-time shift and a non-full-time shift';
  END IF;

  SET LOCAL session_replication_role = replica;
  DELETE FROM public.billables WHERE shift_id IN (v_ft, v_other);
  DELETE FROM public.timesheets WHERE shift_id IN (v_ft, v_other);
  UPDATE public.shifts SET
      lifecycle_status = 'Draft', assignment_status = 'unassigned',
      assignment_outcome = NULL, assigned_employee_id = NULL,
      is_cancelled = false, cancelled_at = NULL, kickoff_cancel_code = NULL,
      bidding_status = 'not_on_bidding', fulfillment_status = 'none',
      trading_status = 'NoTrade', template_instance_id = NULL,
      shift_date = CASE WHEN id = v_ft THEN DATE '2019-03-14' ELSE DATE '2019-03-15' END,
      start_at = now() - interval '1 minute', end_at = now() + interval '3 hours'
  WHERE id IN (v_ft, v_other);
  SET LOCAL session_replication_role = origin;

  PERFORM public.process_shift_timers();

  SELECT lifecycle_status || '/' || coalesce(kickoff_cancel_code, '-') INTO v_ft_s
    FROM public.shifts WHERE id = v_ft;
  SELECT lifecycle_status || '/' || coalesce(kickoff_cancel_code, '-') INTO v_ot_s
    FROM public.shifts WHERE id = v_other;
  SELECT count(*) INTO v_fails FROM internal.timer_step_failures
  WHERE step = 'DRAFT_KICKOFF_CANCELLED' AND failed_at >= now();

  IF v_ft_s = 'Cancelled/C' AND v_ot_s = 'Cancelled/C' AND v_fails = 0 THEN
    RAISE EXCEPTION 'PASSED (rolled back): ft=Cancelled/C other=Cancelled/C failures=0';
  END IF;
  RAISE EXCEPTION 'FAILED (rolled back): ft=% other=% failures=%', v_ft_s, v_ot_s, v_fails;
END $$;
