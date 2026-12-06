-- A manager's publish is checked for roster-change notice at commit (flag #56).
--
-- BCEC UCA 2009 cl 4.8 (V8_ROSTER_CHANGE_NOTICE, BLOCKING in BCEC v2 from
-- 2026-12-07) needs 8640 minutes' notice for a permanent employee. Before
-- 20261205190100 the gateway's publish ran eba_check_assignment without a
-- proposed_at, so the notice rule never ran at commit and a short-notice
-- publish went through. Puts BCEC's one employee on a Full-Time contract and
-- one assigned Draft shift 1–2 days out, then publishes it through the
-- gateway. Checks:
--   A. the short-notice publish is refused with V8_ROSTER_CHANGE_NOTICE
--   B. the same shift 25 days later publishes (the refusal is the notice, not
--      something else about the fixture)
-- The employee's other rosters may trip other rules too (on dev they also
-- work ICC through December, so V8_CONSECUTIVE_DAYS blocks as well); the
-- gateway reports the first breach in rule order, which is the notice.
-- Ends by raising, so nothing persists.
--
-- Expected output (as the error text): PASSED (rolled back): A B
-- Last run: 2026-12-05 against Supabase dev — PASSED. On the old path
--   (eba_check_assignment with no compliance.request) the same fixture's
--   blocking hits were [V8_CONSECUTIVE_DAYS] only, so A fails before the fix.

DO $$
DECLARE
  c_bcec   constant uuid := 'd33e4259-1410-41cc-ab81-ab4f81c77318';
  -- On or after BCEC v2's start, and under the 6-day notice.
  v_short  constant date := greatest(current_date + 2, DATE '2026-12-07');
  v_con    hr.user_contracts%ROWTYPE;
  v_id     uuid := gen_random_uuid();
  v_tpl    jsonb;
  v_cols   text;
  v_sg     uuid;
  r        jsonb;
BEGIN
  SELECT * INTO v_con FROM hr.user_contracts
   WHERE organization_id = c_bcec AND status = 'Active' ORDER BY id LIMIT 1;
  SELECT to_jsonb(s) INTO v_tpl FROM public.shifts s ORDER BY s.id LIMIT 1;
  SELECT id INTO v_sg FROM public.shift_subgroups
   WHERE organization_id = c_bcec AND sub_department_id = v_con.sub_department_id ORDER BY id LIMIT 1;
  IF v_con.id IS NULL OR v_tpl IS NULL OR v_sg IS NULL THEN
    RAISE EXCEPTION 'SKIPPED: need an active BCEC contract, a subgroup in its sub-department and one shift to copy';
  END IF;

  SET LOCAL session_replication_role = replica;
  UPDATE hr.user_contracts SET employment_status = 'Full-Time' WHERE id = v_con.id;
  -- Copy a shift's row with overrides; generated columns are left to compute.
  SELECT string_agg(quote_ident(column_name), ', ') INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'shifts' AND is_generated = 'NEVER';
  EXECUTE format('INSERT INTO public.shifts (%1$s) SELECT %1$s FROM jsonb_populate_record(NULL::public.shifts, $1)', v_cols)
  USING v_tpl || jsonb_build_object(
      'id', v_id, 'version', 1,
      'organization_id', c_bcec, 'department_id', v_con.department_id,
      'sub_department_id', v_con.sub_department_id, 'role_id', v_con.role_id, 'subgroup_id', v_sg,
      'assigned_employee_id', v_con.user_id, 'user_contract_id', v_con.id,
      'target_employment_type', 'FT', 'timezone', 'Australia/Brisbane',
      'shift_date', v_short, 'start_time', '09:00', 'end_time', '13:00',
      'start_at', NULL, 'end_at', NULL,
      'lifecycle_status', 'Draft', 'assignment_status', 'assigned', 'assignment_outcome', NULL,
      'is_cancelled', false, 'trading_status', 'NoTrade', 'bidding_status', 'not_on_bidding');
  SET LOCAL session_replication_role = origin;

  -- A
  r := public._apply_shift_op_write(v_id, 'publish', '{}'::jsonb, v_con.user_id);
  IF COALESCE((r->>'applied')::boolean, false) OR r->>'rule_id' IS DISTINCT FROM 'V8_ROSTER_CHANGE_NOTICE' THEN
    RAISE EXCEPTION 'FAILED (rolled back): A — short-notice publish answered %', r;
  END IF;

  -- B
  SET LOCAL session_replication_role = replica;
  UPDATE public.shifts SET shift_date = v_short + 25, start_at = NULL, end_at = NULL WHERE id = v_id;
  SET LOCAL session_replication_role = origin;
  r := public._apply_shift_op_write(v_id, 'publish', '{}'::jsonb, v_con.user_id);
  IF NOT COALESCE((r->>'applied')::boolean, false) THEN
    RAISE EXCEPTION 'FAILED (rolled back): B — publish with notice answered %', r;
  END IF;

  RAISE EXCEPTION 'PASSED (rolled back): A B';
END $$;
