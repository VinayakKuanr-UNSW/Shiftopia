-- An organization's Administrator stays inside their own organization on the
-- tables T7 closed (multi-organization.md §1 T7, flag #60,
-- 20261205190000_tenant_isolation_t7_closeout).
--
-- Before that migration pay_periods, system_config, work_rules and
-- demand_templates were readable by every signed-in user (SELECT USING true)
-- and writable by any Administrator; templates and broadcast groups made any
-- zeta their admin everywhere. Dev's one real zeta is Administrator of both
-- ICC and BCEC, so this makes an ICC-only employee ICC's Administrator, puts
-- one row of each kind in BCEC, and checks as that person:
--   A. none of BCEC's rows is visible (pay_periods, system_config, work_rules,
--      demand_templates, a published roster template)
--   B. writing into BCEC is refused (insert raises, update touches nothing)
--   C. their own organization still works: they read ICC's system_config and
--      insert an ICC pay period (so A and B are isolation, not a dead account)
--   D. broadcast groups: no role in BCEC's group, admin of ICC's
-- Ends by raising, so nothing persists.
--
-- Expected output (as the error text): PASSED (rolled back): A B C D
-- Last run: 2026-12-05 against Supabase dev — PASSED. Before the migration A
--   fails: the four tables' read policies were baseline USING (true).

DO $$
DECLARE
  c_icc   constant uuid := '00000000-0000-0000-0000-000000000001';
  c_bcec  constant uuid := 'd33e4259-1410-41cc-ab81-ab4f81c77318';
  v_usr   uuid;
  v_tpl   uuid := gen_random_uuid();
  v_bg    uuid := gen_random_uuid();
  v_ig    uuid := gen_random_uuid();
  v_seen  integer;
  v_rows  integer;
  v_role  text;
  v_irole text;
BEGIN
  SELECT ac.user_id INTO v_usr
    FROM public.app_access_certificates ac
    JOIN hr.user_contracts uc ON uc.id = ac.contract_id AND uc.status = 'Active'
   WHERE ac.organization_id = c_icc AND ac.is_active AND ac.access_level = 'beta'
     AND NOT EXISTS (SELECT 1 FROM hr.user_contracts x WHERE x.user_id = ac.user_id AND x.organization_id <> c_icc)
   ORDER BY ac.user_id LIMIT 1;
  IF v_usr IS NULL THEN
    RAISE EXCEPTION 'SKIPPED: need an ICC-only employee with an active beta certificate';
  END IF;

  SET LOCAL session_replication_role = replica;
  UPDATE public.app_access_certificates
     SET access_level = 'zeta', certificate_type = 'Y', department_id = NULL, sub_department_id = NULL
   WHERE user_id = v_usr AND organization_id = c_icc AND is_active;
  INSERT INTO public.pay_periods (organization_id, period_start_date, period_end_date, cutoff_date)
       VALUES (c_bcec, DATE '2099-01-01', DATE '2099-01-14', DATE '2099-01-15');
  INSERT INTO public.system_config (organization_id, config_key, config_value) VALUES (c_bcec, 't7_probe', '{}');
  INSERT INTO public.work_rules (organization_id, rule_name, rule_value) VALUES (c_bcec, 't7_probe', '{}');
  INSERT INTO public.demand_templates (organization_id, template_code, cluster_key, shifts)
       VALUES (c_bcec, 't7_probe', '{}', '[]');
  INSERT INTO public.roster_templates (id, name, status, organization_id)
       VALUES (v_tpl, 't7_probe', 'published', c_bcec);
  INSERT INTO public.broadcast_groups (id, name, created_by, organization_id)
       VALUES (v_bg, 't7_probe BCEC', v_usr, c_bcec), (v_ig, 't7_probe ICC', v_usr, c_icc);
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_usr, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';

  -- A
  SELECT (SELECT count(*) FROM public.pay_periods      WHERE organization_id = c_bcec)
       + (SELECT count(*) FROM public.system_config    WHERE organization_id = c_bcec)
       + (SELECT count(*) FROM public.work_rules       WHERE organization_id = c_bcec)
       + (SELECT count(*) FROM public.demand_templates WHERE organization_id = c_bcec)
       + (SELECT count(*) FROM public.roster_templates WHERE id = v_tpl)
    INTO v_seen;
  IF v_seen > 0 THEN
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'FAILED (rolled back): A — ICC Administrator sees % BCEC row(s)', v_seen;
  END IF;

  -- B
  BEGIN
    INSERT INTO public.pay_periods (organization_id, period_start_date, period_end_date, cutoff_date)
         VALUES (c_bcec, DATE '2099-02-01', DATE '2099-02-14', DATE '2099-02-15');
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'FAILED (rolled back): B — ICC Administrator inserted a BCEC pay period';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.system_config SET description = 't7' WHERE organization_id = c_bcec;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows > 0 THEN
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'FAILED (rolled back): B — ICC Administrator updated % BCEC system_config row(s)', v_rows;
  END IF;

  -- C
  SELECT count(*) INTO v_seen FROM public.system_config WHERE organization_id = c_icc;
  BEGIN
    INSERT INTO public.pay_periods (organization_id, period_start_date, period_end_date, cutoff_date)
         VALUES (c_icc, DATE '2099-03-01', DATE '2099-03-14', DATE '2099-03-15');
  EXCEPTION WHEN others THEN
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'FAILED (rolled back): C — ICC Administrator could not insert an ICC pay period: %', SQLERRM;
  END;
  IF v_seen = 0 THEN
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION 'FAILED (rolled back): C — ICC Administrator sees no ICC system_config';
  END IF;

  -- D
  v_role  := public.get_broadcast_group_role(v_bg);
  v_irole := public.get_broadcast_group_role(v_ig);
  EXECUTE 'RESET ROLE';
  IF v_role IS NOT NULL OR v_irole IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'FAILED (rolled back): D — role in BCEC group %, in ICC group %', v_role, v_irole;
  END IF;

  RAISE EXCEPTION 'PASSED (rolled back): A B C D';
END $$;
