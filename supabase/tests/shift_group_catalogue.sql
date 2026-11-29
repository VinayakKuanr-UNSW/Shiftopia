-- Groups and subgroups are lists an organisation owns (dynamic shift groups,
-- phase 1). Covers 20261129012819_shift_group_catalogue. Checks:
--   A. access: RLS on, anon reads nothing, clients cannot write system_key or
--      move a row between organisations / sub-departments
--   B. every organisation has exactly one Office; every sub-department exactly
--      one Administration, under its own organisation's Office
--   C. every shift, roster subgroup and template (sub)group links to the list
--      entry its old placement names (same sub-department, same group name,
--      same subgroup name; Administration under Office)
--   D. the shift → subgroup key carries organisation + sub-department
--   E. a new organisation gets Office; a new sub-department gets Administration
--   F. locks: Office cannot be renamed / archived / deleted, Administration
--      cannot be renamed, Office holds nothing else, a subgroup cannot use
--      another organisation's group; cascades still pass
--   G. old write paths keep the links filled: a new roster subgroup creates
--      its list entry, a rename relabels it, a moved shift follows its subgroup
-- Ends by raising, so every fixture is rolled back.
--
-- Expected output (as the error text):  PASSED (rolled back): A B C D E F G
-- Last run: 2026-11-29 against Supabase dev inside a rolled-back dry run of the
-- migration — FAILED before it (no shift_groups), PASSED after.

DO $$
DECLARE
    v_passed  text := '';
    v_bad     integer;
    v_org     uuid;
    v_dept    uuid;
    v_sub     uuid;
    v_office  uuid;
    v_admin   uuid;
    v_icc     uuid := '00000000-0000-0000-0000-000000000001';
    v_rg      record;
    v_rs      uuid;
    v_link    uuid;
    v_shift   record;
    v_target  record;
BEGIN
    -- A
    IF to_regclass('public.shift_groups') IS NULL OR to_regclass('public.shift_subgroups') IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — shift_groups / shift_subgroups do not exist';
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.shift_groups'::regclass)
       OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.shift_subgroups'::regclass) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — RLS is off on a list table';
    END IF;
    IF has_table_privilege('anon', 'public.shift_groups', 'SELECT')
       OR has_table_privilege('anon', 'public.shift_subgroups', 'SELECT') THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — anon can read a list table';
    END IF;
    IF has_column_privilege('authenticated', 'public.shift_groups', 'system_key', 'INSERT')
       OR has_column_privilege('authenticated', 'public.shift_groups', 'system_key', 'UPDATE')
       OR has_column_privilege('authenticated', 'public.shift_groups', 'organization_id', 'UPDATE')
       OR has_column_privilege('authenticated', 'public.shift_subgroups', 'system_key', 'INSERT')
       OR has_column_privilege('authenticated', 'public.shift_subgroups', 'sub_department_id', 'UPDATE')
       OR has_column_privilege('authenticated', 'public.shift_subgroups', 'group_id', 'UPDATE') THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — a client can write system_key or a scope column';
    END IF;
    IF NOT has_column_privilege('authenticated', 'public.shift_groups', 'color', 'UPDATE') THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — a client cannot recolour a group';
    END IF;
    v_passed := v_passed || 'A ';

    -- B
    SELECT count(*) INTO v_bad FROM public.organizations o
     WHERE (SELECT count(*) FROM public.shift_groups g
             WHERE g.organization_id = o.id AND g.system_key = 'office') <> 1;
    IF v_bad > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — % organisation(s) without exactly one Office', v_bad;
    END IF;
    SELECT count(*) INTO v_bad FROM public.sub_departments s
      JOIN public.departments d ON d.id = s.department_id
     WHERE (SELECT count(*) FROM public.shift_subgroups x
              JOIN public.shift_groups g ON g.id = x.group_id
             WHERE x.sub_department_id = s.id AND x.system_key = 'administration'
               AND g.system_key = 'office' AND g.organization_id = d.organization_id) <> 1;
    IF v_bad > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — % sub-department(s) without exactly one Administration', v_bad;
    END IF;
    v_passed := v_passed || 'B ';

    -- C
    SELECT count(*) INTO v_bad
      FROM public.shifts sh
      JOIN public.roster_subgroups rs ON rs.id = sh.roster_subgroup_id
      JOIN public.roster_groups rg    ON rg.id = rs.roster_group_id
      JOIN public.shift_subgroups x   ON x.id = sh.subgroup_id
      JOIN public.shift_groups g      ON g.id = x.group_id
     WHERE x.id IS DISTINCT FROM rs.subgroup_id
        OR x.sub_department_id IS DISTINCT FROM sh.sub_department_id
        OR lower(g.name) <> lower(rg.name)
        OR (g.system_key IS NULL AND lower(x.name) <> lower(btrim(rs.name)))
        OR (g.system_key = 'office' AND x.system_key IS DISTINCT FROM 'administration');
    IF v_bad > 0 OR (SELECT count(*) FROM public.shifts) <>
                    (SELECT count(*) FROM public.shifts sh JOIN public.shift_subgroups x ON x.id = sh.subgroup_id) THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — % shift(s) link to the wrong list entry', v_bad;
    END IF;
    SELECT count(*) INTO v_bad
      FROM public.template_subgroups ts
      JOIN public.template_groups tg ON tg.id = ts.group_id
      JOIN public.roster_templates t ON t.id = tg.template_id
      JOIN public.shift_groups g     ON g.id = tg.group_id
      JOIN public.shift_subgroups x  ON x.id = ts.subgroup_id
     WHERE g.organization_id <> t.organization_id
        OR lower(g.name) <> lower(tg.name)
        OR x.group_id <> g.id
        OR x.sub_department_id <> t.sub_department_id
        OR (g.system_key IS NULL AND lower(x.name) <> lower(btrim(ts.name)));
    IF v_bad > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — % template subgroup(s) link to the wrong list entry', v_bad;
    END IF;
    v_passed := v_passed || 'C ';

    -- D
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
         WHERE c.conrelid = 'public.shifts'::regclass AND c.contype = 'f'
           AND c.confrelid = 'public.shift_subgroups'::regclass
           AND (SELECT array_agg(a.attname ORDER BY k.ord)
                  FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
               = ARRAY['subgroup_id', 'organization_id', 'sub_department_id']::name[]) THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — shifts → shift_subgroups key is not (subgroup, organisation, sub-department)';
    END IF;
    v_passed := v_passed || 'D ';

    -- E
    INSERT INTO public.organizations (name, timezone) VALUES ('Phase 1 test org', 'Australia/Brisbane')
    RETURNING id INTO v_org;
    SELECT id INTO v_office FROM public.shift_groups WHERE organization_id = v_org AND system_key = 'office';
    IF v_office IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — a new organisation got no Office group';
    END IF;
    INSERT INTO public.departments (organization_id, name) VALUES (v_org, 'Test dept') RETURNING id INTO v_dept;
    INSERT INTO public.sub_departments (department_id, name) VALUES (v_dept, 'Test team') RETURNING id INTO v_sub;
    SELECT id INTO v_admin FROM public.shift_subgroups
     WHERE sub_department_id = v_sub AND system_key = 'administration' AND group_id = v_office;
    IF v_admin IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — a new sub-department got no Administration subgroup';
    END IF;
    v_passed := v_passed || 'E ';

    -- F
    BEGIN
        UPDATE public.shift_groups SET name = 'Head Office' WHERE id = v_office;
        RAISE EXCEPTION 'FAILED (rolled back): F — Office was renamed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE public.shift_groups SET archived_at = now() WHERE id = v_office;
        RAISE EXCEPTION 'FAILED (rolled back): F — Office was archived';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        DELETE FROM public.shift_groups WHERE id = v_office;
        RAISE EXCEPTION 'FAILED (rolled back): F — Office was deleted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE public.shift_groups SET color = 'violet', sort_order = 9 WHERE id = v_office;  -- allowed
    BEGIN
        UPDATE public.shift_subgroups SET name = 'Admin' WHERE id = v_admin;
        RAISE EXCEPTION 'FAILED (rolled back): F — Administration was renamed';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name)
        VALUES (v_org, v_sub, v_office, 'Reception');
        RAISE EXCEPTION 'FAILED (rolled back): F — Office took a subgroup other than Administration';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name)
        SELECT v_org, v_sub, g.id, 'Borrowed' FROM public.shift_groups g
         WHERE g.organization_id = v_icc AND g.system_key IS NULL LIMIT 1;
        RAISE EXCEPTION 'FAILED (rolled back): F — a subgroup used another organisation''s group';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    INSERT INTO public.shift_groups (organization_id, name, color) VALUES (v_org, '  Hall A  ', 'teal');
    IF NOT EXISTS (SELECT 1 FROM public.shift_groups WHERE organization_id = v_org AND name = 'Hall A') THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — a group name was not trimmed';
    END IF;
    BEGIN
        INSERT INTO public.shift_groups (organization_id, name) VALUES (v_org, 'HALL a');
        RAISE EXCEPTION 'FAILED (rolled back): F — two groups share a name';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    DELETE FROM public.sub_departments WHERE id = v_sub;  -- cascade takes Administration with it
    IF EXISTS (SELECT 1 FROM public.shift_subgroups WHERE id = v_admin) THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — Administration outlived its sub-department';
    END IF;
    v_passed := v_passed || 'F ';

    -- G
    SELECT rg.id, r.sub_department_id INTO v_rg
      FROM public.roster_groups rg JOIN public.rosters r ON r.id = rg.roster_id
     WHERE rg.external_id = 'convention_centre'
     ORDER BY r.start_date DESC LIMIT 1;
    INSERT INTO public.roster_subgroups (roster_group_id, name, sort_order)
    VALUES (v_rg.id, 'Phase1 Link Test', 99) RETURNING id, subgroup_id INTO v_rs, v_link;
    IF NOT EXISTS (SELECT 1 FROM public.shift_subgroups
                    WHERE id = v_link AND name = 'Phase1 Link Test' AND sub_department_id = v_rg.sub_department_id) THEN
        RAISE EXCEPTION 'FAILED (rolled back): G — a new roster subgroup did not create its list entry';
    END IF;
    UPDATE public.roster_subgroups SET name = 'Phase1 Renamed' WHERE id = v_rs;
    IF (SELECT subgroup_id FROM public.roster_subgroups WHERE id = v_rs) IS DISTINCT FROM v_link
       OR (SELECT name FROM public.shift_subgroups WHERE id = v_link) <> 'Phase1 Renamed' THEN
        RAISE EXCEPTION 'FAILED (rolled back): G — a roster rename did not relabel its list entry';
    END IF;

    -- Own fixture: an unassigned draft copy of a future non-Office shift (same
    -- roster, times and breaks, so every shape rule it already passed holds).
    INSERT INTO public.shifts (roster_id, roster_subgroup_id, organization_id, department_id, sub_department_id,
           role_id, target_employment_type, shift_date, start_time, end_time,
           break_start, break_end, unpaid_breaks, paid_break_minutes, unpaid_break_minutes,
           lifecycle_status, assignment_status, bidding_status, fulfillment_status, is_cancelled)
    SELECT s.roster_id, s.roster_subgroup_id, s.organization_id, s.department_id, s.sub_department_id,
           s.role_id, s.target_employment_type, s.shift_date, s.start_time, s.end_time,
           s.break_start, s.break_end, s.unpaid_breaks, s.paid_break_minutes, s.unpaid_break_minutes,
           'Draft', 'unassigned', 'not_on_bidding', 'none', false
      FROM public.shifts s
      JOIN public.roster_subgroups rs ON rs.id = s.roster_subgroup_id
      JOIN public.roster_groups rg    ON rg.id = rs.roster_group_id
     WHERE s.shift_date > (now() AT TIME ZONE 'Australia/Sydney')::date + 1
       AND rg.external_id <> 'office' AND NOT s.is_cancelled
     ORDER BY s.shift_date LIMIT 1
    RETURNING id, roster_id, subgroup_id INTO v_shift;
    IF v_shift.id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): G — no future non-Office shift to copy (fixture data missing)';
    END IF;
    IF v_shift.subgroup_id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): G — a new shift got no subgroup link';
    END IF;
    SELECT rs.id, rs.subgroup_id INTO v_target
      FROM public.roster_subgroups rs JOIN public.roster_groups rg ON rg.id = rs.roster_group_id
     WHERE rg.roster_id = v_shift.roster_id AND rg.external_id <> 'office'
       AND rs.subgroup_id <> v_shift.subgroup_id
     LIMIT 1;
    UPDATE public.shifts SET roster_subgroup_id = v_target.id WHERE id = v_shift.id;
    IF (SELECT subgroup_id FROM public.shifts WHERE id = v_shift.id) IS DISTINCT FROM v_target.subgroup_id THEN
        RAISE EXCEPTION 'FAILED (rolled back): G — a moved shift did not follow its new subgroup';
    END IF;
    v_passed := v_passed || 'G';

    RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END
$$;
