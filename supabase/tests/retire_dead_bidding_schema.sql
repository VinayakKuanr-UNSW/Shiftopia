-- Dead bidding schema retired
-- (supabase/migrations/20261202090243_retire_dead_bidding_schema.sql).
--
-- Catalog checks only: each line names something that must be gone, plus
-- sm_select_bid_winner no longer described as deprecated. Bid behaviour
-- after the drop is covered by re-running bidding_b1_integrity.sql and
-- sm_auto_assign_shift.sql.
--
-- Expected output (as the error text):
--   PASSED: dead shift_bids columns 0; bid_status/bidding_priority 0;
--   employee_suitability_scores 0; trg_bid_lock_check 0; winner comment current
-- Before the migration: FAILED with the leftovers listed.

DO $t$
DECLARE
  v_cols  text;
  v_types text;
  v_left  text := '';
BEGIN
  SELECT string_agg(column_name, ',' ORDER BY column_name) INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'shift_bids'
     AND column_name IN ('allocation_reason', 'bid_priority', 'bid_rank', 'hours_limit_valid',
                         'rest_period_valid', 'skill_match_percentage', 'suitability_score',
                         'reviewed_at', 'reviewed_by');
  IF v_cols IS NOT NULL THEN v_left := v_left || 'columns ' || v_cols || '; '; END IF;

  SELECT string_agg(typname, ',' ORDER BY typname) INTO v_types
    FROM pg_type WHERE typnamespace = 'public'::regnamespace
     AND typname IN ('bid_status', 'bidding_priority');
  IF v_types IS NOT NULL THEN v_left := v_left || 'types ' || v_types || '; '; END IF;

  IF to_regclass('public.employee_suitability_scores') IS NOT NULL THEN
    v_left := v_left || 'table employee_suitability_scores; ';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bid_lock_check')
     OR to_regprocedure('public.trg_bid_lock_check()') IS NOT NULL THEN
    v_left := v_left || 'trg_bid_lock_check; ';
  END IF;
  IF obj_description('public.sm_select_bid_winner(uuid,uuid,uuid)'::regprocedure, 'pg_proc') ILIKE '%DEPRECATED%' THEN
    v_left := v_left || 'sm_select_bid_winner still described as deprecated; ';
  END IF;

  IF v_left <> '' THEN
    RAISE EXCEPTION 'FAILED: %', v_left;
  END IF;
  RAISE EXCEPTION 'PASSED: dead shift_bids columns 0; bid_status/bidding_priority 0; employee_suitability_scores 0; trg_bid_lock_check 0; winner comment current';
END
$t$;
