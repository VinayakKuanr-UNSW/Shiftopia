-- Shared fixture for the trading tests (trading_t1 … trading_t5).
--
-- pg_temp.trading_fixture(n) returns n employees and n shifts, shift i assigned
-- to employee i and confirmed (S4, NoTrade), so a test never depends on what the
-- database happens to hold (flag #22: dev had one employee with future shifts, so
-- every trading test SKIPPED).
--
--   * Shifts are COPIES of one existing non-full-time shift (new id, each on its
--     own day about 400 days ahead, no template instance), written with triggers
--     off. Full-time shifts are avoided: trg_full_time_shift_rules refuses the
--     bidding, cancel and unassign the tests drive.
--   * Employees could really hold that shift: an Active contract covering its
--     sub-department, and every such contract of the shift's employment type —
--     the rule fn_enforce_shift_employment_target applies when a trade or a fill
--     moves the shift to someone else. And none holds swap.approve over its scope,
--     judged by user_has_action_in_scope as each of them (the check the trade RPCs
--     make); the FORBIDDEN cases depend on it. The shift to copy is the first
--     sub-department/role/target combination with n such employees.
--
-- Call it inside the test's transaction; the test ROLLBACKs, so nothing persists.
-- It is a pg_temp function: run this file first in the same session, e.g.
--   cat supabase/tests/trading_fixture.sql supabase/tests/trading_t1_offer_integrity.sql | prod_psql
-- tests/integration/flows/trading.int.test.ts does the same in CI.

CREATE OR REPLACE FUNCTION pg_temp.trading_fixture(p_n integer)
RETURNS TABLE (emp uuid[], sft uuid[])
LANGUAGE plpgsql AS $fx$
DECLARE
  donor  public.shifts%ROWTYPE;
  cols   text;
  emps   uuid[] := '{}';
  sfts   uuid[] := '{}';
  e      uuid;
  v_id   uuid;
  v_day  date;
  v_from timestamptz;
BEGIN
  <<pick>>
  FOR donor IN
    SELECT DISTINCT ON (sub_department_id, role_id, target_employment_type) *
      FROM public.shifts
     WHERE target_employment_type IS DISTINCT FROM 'FT' AND organization_id IS NOT NULL
     ORDER BY sub_department_id, role_id, target_employment_type, id
  LOOP
    emps := '{}';
    FOR e IN
      SELECT uc.user_id FROM hr.user_contracts uc
       WHERE uc.status = 'Active'
         AND (donor.sub_department_id IS NULL OR uc.sub_department_id = donor.sub_department_id
              OR uc.sub_department_id IS NULL)
       GROUP BY uc.user_id
      HAVING bool_and(public.fn_normalize_employment_type(uc.employment_status::text) = donor.target_employment_type)
       ORDER BY uc.user_id
    LOOP
      PERFORM set_config('request.jwt.claims', json_build_object('sub', e, 'role', 'authenticated')::text, true);
      IF NOT public.user_has_action_in_scope('swap.approve', donor.organization_id,
                                             donor.department_id, donor.sub_department_id) THEN
        emps := emps || e;
        EXIT pick WHEN cardinality(emps) = p_n;
      END IF;
    END LOOP;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
  IF cardinality(emps) < p_n THEN
    RAISE EXCEPTION 'SKIPPED: no non-full-time shift has % employees who could hold it and lack swap.approve', p_n;
  END IF;

  -- Every column but the generated ones (scheduled/net length are computed).
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO cols
    FROM pg_attribute
   WHERE attrelid = 'public.shifts'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = '';

  -- SET, not set_config: Supabase lets postgres change this setting only through SET.
  SET LOCAL session_replication_role = replica;
  FOR i IN 1 .. p_n LOOP
    v_id   := gen_random_uuid();
    v_day  := (now() AT TIME ZONE donor.timezone)::date + 400 + i;
    v_from := (v_day + donor.start_time) AT TIME ZONE donor.timezone;
    EXECUTE format('INSERT INTO public.shifts (%s) SELECT %s FROM jsonb_populate_record(NULL::public.shifts, $1)', cols, cols)
      USING to_jsonb(donor) || jsonb_build_object(
        'id', v_id, 'shift_date', v_day, 'start_at', v_from,
        'end_at', v_from + COALESCE(donor.end_at - donor.start_at, interval '3 hours'),
        'assigned_employee_id', emps[i], 'assignment_status', 'assigned', 'assignment_outcome', 'confirmed',
        'lifecycle_status', 'Published', 'trading_status', 'NoTrade', 'trade_requested_at', NULL,
        'is_cancelled', false, 'cancelled_at', NULL, 'kickoff_cancel_code', NULL,
        'bidding_status', 'not_on_bidding', 'fulfillment_status', 'none', 'target_requires_flexible', false,
        'template_instance_id', NULL, 'version', 1);
    sfts := sfts || v_id;
  END LOOP;
  SET LOCAL session_replication_role = origin;

  RETURN QUERY SELECT emps, sfts;
END
$fx$;
