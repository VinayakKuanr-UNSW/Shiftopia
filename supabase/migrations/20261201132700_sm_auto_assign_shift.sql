-- ============================================================================
-- Auto-Assign on the server, first come, first served, one shift per call.
--
-- The Open Bids "Auto-Assign" button used to run, in the browser, a full
-- compliance check per bidder (several queries each) and then call
-- sm_select_bid_winner. sm_auto_assign_shift does it in the database: it walks
-- the shift's pending bids oldest first (a re-bid carries a fresh created_at,
-- so it is at the back) and awards the first bidder sm_select_bid_winner
-- accepts. The gateway's own compliance check (internal.eba_check_assignment)
-- is the one that decides.
--
--   * a compliance refusal (WRITE_REJECTED) or a bid withdrawn meanwhile
--     (WINNER_NOT_PENDING) moves on to the next bidder;
--   * any other refusal (BIDDING_CLOSED, ILLEGAL_STATE, SHIFT_GONE, …) ends the
--     call at once, since no other bidder can change it;
--   * nobody left: NO_COMPLIANT_BIDDER.
--
-- The caller must hold bid.assign where the shift is, checked before any lock
-- is taken or any bid is read, so a caller without it learns nothing. The shift
-- row is then locked (FOR UPDATE, as sm_select_bid_winner and withdraw_bid_rpc
-- do) so the bids walked are the bids that are live, and it must be open for
-- bidding (S5): a repeat call on a filled shift answers ILLEGAL_STATE and
-- changes nothing. One shift per call keeps each request well inside
-- PostgREST's statement timeout and lets the app show progress and stop
-- between shifts.
--
-- Builds on sm_select_bid_winner as applied in 20261201120000.
-- Tests: supabase/tests/sm_auto_assign_shift.sql (dashboard, rolled back),
--        tests/integration/flows/bid-auto-assign.int.test.ts (CI).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sm_auto_assign_shift(p_shift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_shift public.shifts%ROWTYPE;
  v_state text;
  v_bid   record;
  v_res   jsonb;
  v_err   text;
  v_tried int := 0;
BEGIN
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'SHIFT_GONE', 'tried', 0);
  END IF;

  IF auth.uid() IS NOT NULL AND NOT public.user_has_action_in_scope(
       'bid.assign', v_shift.organization_id, v_shift.department_id, v_shift.sub_department_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'FORBIDDEN', 'tried', 0);
  END IF;

  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF v_shift.is_cancelled THEN
    RETURN jsonb_build_object('success', false, 'error', 'SHIFT_GONE', 'tried', 0);
  END IF;
  -- only an open bidding shift (S5) is auto-assigned; a filled one answers
  -- ILLEGAL_STATE rather than "nobody compliant"
  v_state := public.get_shift_fsm_state(
    v_shift.lifecycle_status, v_shift.assignment_status, v_shift.assignment_outcome,
    v_shift.trading_status, v_shift.is_cancelled, v_shift.bidding_status);
  IF NOT public.fsm_op_is_legal(v_state, 'select_winner') THEN
    RETURN jsonb_build_object('success', false, 'error', 'ILLEGAL_STATE', 'state', v_state, 'tried', 0);
  END IF;

  FOR v_bid IN
    SELECT b.employee_id
      FROM public.shift_bids b
     WHERE b.shift_id = p_shift_id AND b.status = 'pending'
     ORDER BY b.created_at, b.id
  LOOP
    v_tried := v_tried + 1;
    v_res := public.sm_select_bid_winner(p_shift_id, v_bid.employee_id);
    IF COALESCE((v_res->>'success')::boolean, false) THEN
      RETURN jsonb_build_object('success', true, 'winner_id', v_bid.employee_id, 'tried', v_tried);
    END IF;
    v_err := COALESCE(v_res->>'error', 'GATEWAY_FAILURE');
    IF v_err NOT IN ('WRITE_REJECTED', 'WINNER_NOT_PENDING') THEN
      RETURN jsonb_build_object('success', false, 'error', v_err, 'tried', v_tried);
    END IF;
  END LOOP;

  RETURN jsonb_build_object('success', false, 'error', 'NO_COMPLIANT_BIDDER', 'tried', v_tried);
END;
$function$;

REVOKE ALL ON FUNCTION public.sm_auto_assign_shift(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sm_auto_assign_shift(uuid) TO authenticated;
