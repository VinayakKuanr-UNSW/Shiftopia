-- ============================================================================
-- Retire the bidding schema nothing uses (database audit, 2026-12-02).
--
-- 1. shift_bids columns with no reader or writer anywhere (app, edge
--    functions, optimizer, SQL): allocation_reason, bid_priority, bid_rank,
--    hours_limit_valid, rest_period_valid, skill_match_percentage,
--    suitability_score — every row holds the column default. reviewed_at and
--    reviewed_by are never set; sm_place_bid only cleared them on a re-bid and
--    delete_user_entirely only cleared reviewed_by, so both functions are
--    rewritten without them. idx_shift_bids_reviewed_by and the reviewed_by
--    foreign key go with the column.
-- 2. Enums bid_status and bidding_priority: no column, function or policy uses
--    them (shift_bids.status is text with a CHECK).
-- 3. employee_suitability_scores: 0 rows and no writer; the bid panel read it
--    as an optional score override that never exists. Its trigger uses the
--    shared update_timestamp(), which stays.
-- 4. trg_bid_lock_check: refused a bid insert once the shift had started.
--    sm_place_bid is the only writer that inserts bids (client writes were
--    revoked in B2) and refuses BIDDING_CLOSED first, under the shift lock.
-- 5. sm_select_bid_winner's comment called it a deprecated wrapper to be
--    dropped; it is the manual pick and sm_auto_assign_shift's per-bid step.
--    Its p_user_id argument is never read, but the deployed frontend (main)
--    still sends it, so the signature stays until PR #86 is live (flagged in
--    docs/things-we-flag.md).
--
-- Prior definitions (md5 of pg_get_functiondef, checked against Supabase
-- before applying):
--   delete_user_entirely    5fd9697035b333ec726c48bf2ed1790f
--   sm_place_bid            531fb57e753ae084307fce538f99b608
--
-- Test: supabase/tests/retire_dead_bidding_schema.sql
-- ============================================================================

-- ── 1. Functions that touched the dropped columns ──────────────────────────
CREATE OR REPLACE FUNCTION public.sm_place_bid(p_shift_id uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_shift  public.shifts%ROWTYPE;
  v_bid    public.shift_bids%ROWTYPE;
  v_rule   text;
  v_detail text;
  v_bid_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated', 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND OR public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
       v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled, v_shift.bidding_status) <> 'S5' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This shift is not open for bidding', 'code', 'NOT_ON_BIDDING');
  END IF;
  IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp
                                AT TIME ZONE COALESCE(v_shift.timezone, 'Australia/Sydney')) <= now() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bidding closed: the shift has started', 'code', 'BIDDING_CLOSED');
  END IF;
  IF v_caller IN (v_shift.last_dropped_by, v_shift.last_rejected_by) THEN
    RETURN jsonb_build_object('success', false, 'error', 'You dropped or declined this shift, so you cannot bid on it', 'code', 'EXCLUDED');
  END IF;

  SELECT * INTO v_bid FROM public.shift_bids
   WHERE shift_id = p_shift_id AND employee_id = v_caller FOR UPDATE;
  IF FOUND AND v_bid.status = 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'You have already bid on this shift', 'code', 'ALREADY_BID');
  END IF;

  -- hard impossibilities only; every other rule is checked when a winner is picked
  SELECT c.rule_id, c.details INTO v_rule, v_detail
    FROM internal.eba_check_assignment(p_shift_id, v_caller) c
   WHERE c.tier = 'BLOCKING'
     AND c.rule_id IN ('V8_LEAVE_CONFLICT', 'V8_NO_OVERLAP', 'V8_QUALIFICATIONS',
                       'V8_QUALIFICATION_EXPIRED', 'V8_EMPLOYMENT_TARGET')
   LIMIT 1;
  IF v_rule IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_detail, 'code', v_rule);
  END IF;

  IF v_bid.id IS NULL THEN
    INSERT INTO public.shift_bids (shift_id, employee_id, status, notes)
    VALUES (p_shift_id, v_caller, 'pending', p_notes)
    RETURNING id INTO v_bid_id;
  ELSE
    UPDATE public.shift_bids SET
      status      = 'pending',
      notes       = p_notes,
      created_at  = now(),
      updated_at  = now()
    WHERE id = v_bid.id
    RETURNING id INTO v_bid_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'bid_id', v_bid_id);
EXCEPTION WHEN unique_violation THEN
  -- a concurrent bid by the same employee won the race
  RETURN jsonb_build_object('success', false, 'error', 'You have already bid on this shift', 'code', 'ALREADY_BID');
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_user_entirely(user_uuid uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'Users can only be deleted from the database, not from the app.';
  END IF;

  PERFORM set_config('app.shift_purge', 'user', true);
  DELETE FROM public.shifts WHERE assigned_employee_id = user_uuid;
  PERFORM set_config('app.shift_purge', '', true);
  UPDATE public.billables SET approved_by = NULL WHERE approved_by = user_uuid;
  UPDATE public.billables SET payroll_exported_by = NULL WHERE payroll_exported_by = user_uuid;
  UPDATE public.availabilities SET approved_by = NULL WHERE approved_by = user_uuid;
  UPDATE public.shift_swaps SET approved_by = NULL WHERE approved_by = user_uuid;
  UPDATE public.leave_requests SET approved_by = NULL WHERE approved_by = user_uuid;
  UPDATE public.roster_templates
     SET last_edited_by = NULL, published_by = NULL, created_by = NULL
   WHERE last_edited_by = user_uuid OR published_by = user_uuid OR created_by = user_uuid;
  UPDATE public.app_access_certificates SET created_by = NULL WHERE created_by = user_uuid;
  UPDATE public.roster_template_batches SET applied_by = NULL WHERE applied_by = user_uuid;

  DELETE FROM public.cancellation_history WHERE employee_id = user_uuid;
  DELETE FROM public.billables WHERE employee_id = user_uuid;
  DELETE FROM public.timesheets WHERE employee_id = user_uuid;
  DELETE FROM public.autoschedule_assignments WHERE employee_id = user_uuid;
  DELETE FROM public.leave_requests WHERE employee_id = user_uuid;
  DELETE FROM public.app_access_certificates WHERE user_id = user_uuid;
  DELETE FROM public.user_contracts WHERE user_id = user_uuid;

  DELETE FROM public.profiles WHERE id = user_uuid;
  DELETE FROM auth.users WHERE id = user_uuid;
END;
$function$;

-- ── 2. Dead columns ─────────────────────────────────────────────────────────
ALTER TABLE public.shift_bids
  DROP COLUMN allocation_reason,
  DROP COLUMN bid_priority,
  DROP COLUMN bid_rank,
  DROP COLUMN hours_limit_valid,
  DROP COLUMN rest_period_valid,
  DROP COLUMN skill_match_percentage,
  DROP COLUMN suitability_score,
  DROP COLUMN reviewed_at,
  DROP COLUMN reviewed_by;

-- ── 3. Dead enums ───────────────────────────────────────────────────────────
DROP TYPE public.bid_status;
DROP TYPE public.bidding_priority;

-- ── 4. Dead table ───────────────────────────────────────────────────────────
DROP TABLE public.employee_suitability_scores;

-- ── 5. Redundant start-time trigger ─────────────────────────────────────────
DROP TRIGGER trg_bid_lock_check ON public.shift_bids;
DROP FUNCTION public.trg_bid_lock_check();

-- ── 6. sm_select_bid_winner says what it is ─────────────────────────────────
COMMENT ON FUNCTION public.sm_select_bid_winner(uuid, uuid, uuid) IS
  'Award an open (S5) shift to one pending bidder: refuses SHIFT_GONE, ILLEGAL_STATE, WINNER_NOT_PENDING, BIDDING_CLOSED, then writes through sm_apply_shift_op(select_winner), which authorises the caller and runs compliance. Used by the manual pick and by sm_auto_assign_shift. p_user_id is ignored.';
