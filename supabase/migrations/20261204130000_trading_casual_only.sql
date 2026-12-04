-- Trading is for casual shifts only (business spec "Shift Trading Module",
-- 2026-12-04, tenet 2: "Full-time and part-time rosters do not use this module").
-- Supersedes D10 in docs/design/shift-trading/01-trading-fsm.md.
--
-- Full-time was already refused (fn_full_time_shift_rules: FT_NO_TRADING), but only
-- when the shift entered S6/S7, so a full-time shift could still be offered and
-- failed at acceptance. Part-time (incl. Flexible Part-Time) traded freely.
--
-- Both functions are copied verbatim from 20261204100000_venue_time_everywhere.sql
-- (regenerated from live pg_get_functiondef that day; nothing later redefines
-- them) with one added check each, refusing a shift whose target is not Casual:
--   sm_create_swap_request — the posted shift        → CASUAL_ONLY
--   sm_submit_swap_offer   — the offered shift       → CASUAL_ONLY
-- Accept and approve need no check: both shifts passed one of these, and a
-- published shift's target cannot change (fn_shift_published_frozen). The
-- employment-target trigger already makes a Casual shift's holder Casual.
-- Grants are kept by CREATE OR REPLACE.
-- Test: supabase/tests/trading_t6_casual_only.sql

-- A live trade on a non-casual shift would outlive the rule. Refuse rather than
-- end it silently; there are none on dev today.
DO $guard$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n
    FROM public.shift_swaps sw
    JOIN public.shifts s ON s.id IN (sw.requester_shift_id, sw.target_shift_id)
   WHERE sw.status IN ('OPEN', 'MANAGER_PENDING')
     AND s.target_employment_type IS DISTINCT FROM 'Casual';
  SELECT n + count(*) INTO n
    FROM public.swap_offers o
    JOIN public.shift_swaps sw ON sw.id = o.swap_request_id
    JOIN public.shifts s ON s.id = o.offered_shift_id
   WHERE o.status IN ('SUBMITTED', 'SELECTED')
     AND sw.status IN ('OPEN', 'MANAGER_PENDING')
     AND s.target_employment_type IS DISTINCT FROM 'Casual';
  IF n > 0 THEN
    RAISE EXCEPTION '% live trade row(s) involve a non-casual shift; end them before applying', n;
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.sm_create_swap_request(p_requester_shift_id uuid, p_target_id uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller  uuid := auth.uid();
  v_shift   shifts%ROWTYPE;
  v_start   timestamptz;
  v_swap_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Not authenticated', 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT * INTO v_shift FROM shifts WHERE id = p_requester_shift_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Shift not found', 'code', 'SHIFT_NOT_FOUND');
  END IF;

  IF v_shift.assigned_employee_id IS DISTINCT FROM v_caller AND NOT public.can_act_on_shift('swap.approve', v_shift.id) THEN
    RETURN json_build_object('success', false, 'error', 'You are not assigned to this shift', 'code', 'FORBIDDEN');
  END IF;

  IF v_shift.target_employment_type IS DISTINCT FROM 'Casual' THEN
    RETURN json_build_object('success', false, 'error', 'Only casual shifts can be traded', 'code', 'CASUAL_ONLY');
  END IF;

  v_start := COALESCE(
    v_shift.start_at,
    (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp
      AT TIME ZONE v_shift.timezone
  );
  IF v_start IS NOT NULL AND v_start <= now() THEN
    RETURN json_build_object('success', false, 'error', 'Time locked: shift has already started', 'code', 'TIME_LOCKED');
  END IF;

  IF v_shift.trading_status IS DISTINCT FROM 'NoTrade' THEN
    RETURN json_build_object('success', false, 'error', 'This shift is already in a trade', 'code', 'TRADE_IN_PROGRESS');
  END IF;

  IF public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
       v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled) <> 'S4' THEN
    RETURN json_build_object('success', false, 'error', 'Only a confirmed shift can be posted for trade', 'code', 'INVALID_STATE');
  END IF;

  IF public.shift_is_held(p_requester_shift_id) THEN
    RETURN json_build_object('success', false, 'error', 'This shift is offered in another trade — withdraw that offer first', 'code', 'TRADE_IN_PROGRESS');
  END IF;

  IF EXISTS (
    SELECT 1 FROM shift_swaps
    WHERE requester_shift_id = p_requester_shift_id
      AND status IN ('OPEN', 'MANAGER_PENDING')
  ) THEN
    RETURN json_build_object('success', false, 'error', 'An active swap already exists for this shift', 'code', 'SWAP_EXISTS');
  END IF;

  INSERT INTO shift_swaps (requester_id, requester_shift_id, target_id, reason, status)
  VALUES (v_caller, p_requester_shift_id, p_target_id, p_reason, 'OPEN')
  RETURNING id INTO v_swap_id;

  UPDATE shifts
  SET trading_status = 'TradeRequested', trade_requested_at = now()
  WHERE id = p_requester_shift_id;

  RETURN json_build_object('success', true, 'swap_id', v_swap_id);
EXCEPTION WHEN OTHERS THEN
  RETURN json_build_object('success', false, 'error', SQLERRM, 'code', SQLSTATE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.sm_submit_swap_offer(p_swap_id uuid, p_offered_shift_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller   uuid := auth.uid();
  v_swap     public.shift_swaps%ROWTYPE;
  v_shift    public.shifts%ROWTYPE;
  v_req      public.shifts%ROWTYPE;
  v_offer_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Not authenticated', 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT * INTO v_swap FROM public.shift_swaps WHERE id = p_swap_id FOR UPDATE;
  IF NOT FOUND OR v_swap.status <> 'OPEN' THEN
    RETURN json_build_object('success', false, 'error', 'This trade is no longer open for offers', 'code', 'SWAP_NOT_OPEN');
  END IF;
  IF v_swap.requester_id = v_caller OR v_swap.requester_shift_id = p_offered_shift_id THEN
    RETURN json_build_object('success', false, 'error', 'You cannot offer on your own trade', 'code', 'INVALID_OFFER');
  END IF;

  SELECT * INTO v_req FROM public.shifts WHERE id = v_swap.requester_shift_id;
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_offered_shift_id FOR UPDATE;
  IF NOT FOUND OR v_shift.assigned_employee_id IS DISTINCT FROM v_caller THEN
    RETURN json_build_object('success', false, 'error', 'You can only offer one of your own shifts', 'code', 'INVALID_OFFER');
  END IF;
  IF v_shift.target_employment_type IS DISTINCT FROM 'Casual' THEN
    RETURN json_build_object('success', false, 'error', 'Only casual shifts can be traded', 'code', 'CASUAL_ONLY');
  END IF;
  IF public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
       v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled) <> 'S4' THEN
    RETURN json_build_object('success', false, 'error', 'Only a confirmed shift that is not being traded can be offered', 'code', 'INVALID_OFFER');
  END IF;
  IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp
                                AT TIME ZONE v_shift.timezone) <= now()
     OR COALESCE(v_req.start_at, (v_req.shift_date::text || ' ' || v_req.start_time::text)::timestamp
                                AT TIME ZONE v_req.timezone) <= now() THEN
    RETURN json_build_object('success', false, 'error', 'Time locked: a shift has already started', 'code', 'TIME_LOCKED');
  END IF;
  IF public.shift_is_held(p_offered_shift_id) THEN
    RETURN json_build_object('success', false, 'error', 'That shift is already offered in a trade', 'code', 'SHIFT_ALREADY_OFFERED');
  END IF;
  IF EXISTS (SELECT 1 FROM public.swap_offers
              WHERE swap_request_id = p_swap_id AND offerer_id = v_caller
                AND status IN ('SUBMITTED', 'SELECTED')) THEN
    RETURN json_build_object('success', false, 'error', 'You already have an offer on this trade', 'code', 'OFFER_EXISTS');
  END IF;

  INSERT INTO public.swap_offers (swap_request_id, offerer_id, offered_shift_id, status)
  VALUES (p_swap_id, v_caller, p_offered_shift_id, 'SUBMITTED')
  RETURNING id INTO v_offer_id;

  RETURN json_build_object('success', true, 'offer_id', v_offer_id);
EXCEPTION WHEN unique_violation THEN
  -- a concurrent submit won the race for the same peer slot or the same shift
  RETURN json_build_object('success', false, 'error', 'That shift or offer slot was just taken', 'code', 'SHIFT_ALREADY_OFFERED');
END;
$function$;
