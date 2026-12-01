-- shift_bidding_status no longer carries the legacy on_bidding_normal /
-- on_bidding_urgent values (retire_legacy_bidding_status migration).
--
-- Checks, in order:
--   1. the enum is exactly not_on_bidding, bidding_closed_no_winner, on_bidding
--   2. no function names a legacy value
--   3. policy shifts_select_bidding and check chk_bidding_requires_unassigned
--      still gate on 'on_bidding' and name no legacy value
--   4. the column default is still 'not_on_bidding'
--   5. get_shift_fsm_state and the three KPI functions still run
-- Ends by raising, so everything is rolled back.
--
-- Expected output (as the error text):
--   PASSED (rolled back): enum has 3 values; no function, policy or check names a legacy value
-- Before the migration:
--   FAILED (rolled back): enum is not_on_bidding,on_bidding_normal,on_bidding_urgent,bidding_closed_no_winner,on_bidding

DO $$
DECLARE
    v_labels text;
    v_names  text;
    v_expr   text;
BEGIN
    SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) INTO v_labels
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typname = 'shift_bidding_status';
    IF v_labels IS DISTINCT FROM 'not_on_bidding,bidding_closed_no_winner,on_bidding' THEN
        RAISE EXCEPTION 'FAILED (rolled back): enum is %', v_labels;
    END IF;

    SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_names
      FROM pg_proc p
     WHERE p.prosrc ~ 'on_bidding_(normal|urgent)';
    IF v_names IS NOT NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): functions still name a legacy value: %', v_names;
    END IF;

    SELECT pg_get_expr(polqual, polrelid) INTO v_expr
      FROM pg_policy WHERE polrelid = 'public.shifts'::regclass AND polname = 'shifts_select_bidding';
    IF v_expr IS NULL OR v_expr !~ '''on_bidding''' OR v_expr ~ 'on_bidding_(normal|urgent)' THEN
        RAISE EXCEPTION 'FAILED (rolled back): shifts_select_bidding is %', coalesce(v_expr, 'missing');
    END IF;

    SELECT pg_get_constraintdef(oid) INTO v_expr
      FROM pg_constraint WHERE conrelid = 'public.shifts'::regclass AND conname = 'chk_bidding_requires_unassigned';
    IF v_expr IS NULL OR v_expr !~ '''on_bidding''' OR v_expr ~ 'on_bidding_(normal|urgent)' THEN
        RAISE EXCEPTION 'FAILED (rolled back): chk_bidding_requires_unassigned is %', coalesce(v_expr, 'missing');
    END IF;

    SELECT pg_get_expr(d.adbin, d.adrelid) INTO v_expr
      FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
     WHERE d.adrelid = 'public.shifts'::regclass AND a.attname = 'bidding_status';
    IF v_expr IS DISTINCT FROM '''not_on_bidding''::shift_bidding_status' THEN
        RAISE EXCEPTION 'FAILED (rolled back): bidding_status default is %', coalesce(v_expr, 'missing');
    END IF;

    IF public.get_shift_fsm_state('Published', 'unassigned', NULL, 'NoTrade', false, 'on_bidding') <> 'S5' THEN
        RAISE EXCEPTION 'FAILED (rolled back): get_shift_fsm_state(Published, unassigned, on_bidding) is not S5';
    END IF;
    PERFORM * FROM public.get_bidding_kpis(current_date - 60, current_date + 60);
    PERFORM * FROM public.get_manager_scorecard(current_date - 60, current_date + 60);
    PERFORM * FROM public.get_marketplace_kpis(current_date - 60, current_date + 60);

    RAISE EXCEPTION 'PASSED (rolled back): enum has 3 values; no function, policy or check names a legacy value';
END
$$;
