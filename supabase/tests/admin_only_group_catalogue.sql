-- Only the organisation's Administrator changes the group catalogue, and every
-- template carries exactly its sub-department's catalogue. Covers
-- 20261129100000_admin_only_group_catalogue. Checks:
--   A. subgroup writes need is_org_admin; can_manage_shift_subgroups is gone
--   B. every existing template holds every active group and subgroup of its
--      sub-department (the backfill)
--   C. a new template is born with them; a subgroup added (or restored) later
--      appears in the sub-department's existing templates
--   D. a template subgroup naming a subgroup the list lacks is refused, and the
--      list is unchanged
--   E. applying a template to a sub-department without that subgroup skips the
--      shift (SUBGROUP_NOT_IN_SUB_DEPARTMENT) and adds nothing to its list
--   F. a template's groups and subgroups cannot be deleted, renamed or moved
--      (shifts can); a rename in Settings reaches the template, and applying to
--      the template's own sub-department still lands after it; deleting the
--      whole template still removes its structure
-- Runs as the system (no JWT). Ends by raising, so every fixture is rolled back.
--
-- Expected output (as the error text):  PASSED (rolled back): A B C D E F

DO $$
DECLARE
    v_passed text := '';
    v_org    uuid;
    v_dept   uuid;
    v_sa     uuid;
    v_sb     uuid;
    v_group  uuid;
    v_probe  uuid;
    v_late   uuid;
    v_tpl    uuid;
    v_tsg    uuid;
    v_day    date;
    v_bad    integer;
    v_before integer;
    v_res    jsonb;
    v_tg     uuid;
    v_tpl2   uuid;
BEGIN
    -- A
    IF to_regprocedure('public.can_manage_shift_subgroups(uuid)') IS NOT NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — can_manage_shift_subgroups still exists';
    END IF;
    SELECT count(*) INTO v_bad FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'shift_subgroups'
       AND policyname IN ('shift_subgroups_insert', 'shift_subgroups_update', 'shift_subgroups_delete')
       AND coalesce(qual, '') || coalesce(with_check, '') NOT LIKE '%is_org_admin(organization_id)%';
    IF v_bad > 0 OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'shift_subgroups'
                      AND policyname IN ('shift_subgroups_insert', 'shift_subgroups_update', 'shift_subgroups_delete')) <> 3 THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — shift_subgroups writes are not the Administrator''s alone';
    END IF;
    v_passed := v_passed || 'A ';

    -- B
    SELECT count(*) INTO v_bad
      FROM public.roster_templates t
      JOIN public.shift_subgroups x ON x.sub_department_id = t.sub_department_id AND x.archived_at IS NULL
      JOIN public.shift_groups g    ON g.id = x.group_id AND g.archived_at IS NULL
     WHERE NOT EXISTS (SELECT 1 FROM public.template_groups tg
                         JOIN public.template_subgroups ts ON ts.group_id = tg.id
                        WHERE tg.template_id = t.id AND ts.subgroup_id = x.id);
    IF v_bad > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — % active subgroup(s) missing from existing templates', v_bad;
    END IF;
    v_passed := v_passed || 'B ';

    -- Fixture: two sub-departments of one department, and a non-Office group.
    SELECT d.organization_id, d.id, a.id, b.id INTO v_org, v_dept, v_sa, v_sb
      FROM public.departments d
      JOIN public.sub_departments a ON a.department_id = d.id
      JOIN public.sub_departments b ON b.department_id = d.id AND b.id <> a.id
     LIMIT 1;
    SELECT id INTO v_group FROM public.shift_groups
     WHERE organization_id = v_org AND system_key IS NULL AND archived_at IS NULL
     ORDER BY sort_order LIMIT 1;
    IF v_sb IS NULL OR v_group IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): fixture — need a department with two sub-departments and a non-Office group';
    END IF;
    INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name)
    VALUES (v_org, v_sa, v_group, 'AdminOnly Probe') RETURNING id INTO v_probe;

    -- C
    INSERT INTO public.roster_templates (name, organization_id, department_id, sub_department_id, status)
    VALUES ('AdminOnly T', v_org, v_dept, v_sa, 'draft') RETURNING id INTO v_tpl;
    SELECT count(*) INTO v_bad
      FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
     WHERE x.sub_department_id = v_sa AND x.archived_at IS NULL AND g.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.template_groups tg JOIN public.template_subgroups ts ON ts.group_id = tg.id
                        WHERE tg.template_id = v_tpl AND ts.subgroup_id = x.id);
    IF v_bad > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — a new template lacks % of its sub-department''s subgroups', v_bad;
    END IF;
    INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, archived_at)
    VALUES (v_org, v_sa, v_group, 'AdminOnly Late', now()) RETURNING id INTO v_late;
    IF EXISTS (SELECT 1 FROM public.template_subgroups WHERE subgroup_id = v_late) THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — an archived subgroup was added to templates';
    END IF;
    UPDATE public.shift_subgroups SET archived_at = NULL WHERE id = v_late;
    IF NOT EXISTS (SELECT 1 FROM public.template_groups tg JOIN public.template_subgroups ts ON ts.group_id = tg.id
                    WHERE tg.template_id = v_tpl AND ts.subgroup_id = v_late) THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — a restored subgroup did not reach the existing template';
    END IF;
    v_passed := v_passed || 'C ';

    -- D
    SELECT count(*) INTO v_before FROM public.shift_subgroups WHERE sub_department_id = v_sa;
    BEGIN
        INSERT INTO public.template_subgroups (group_id, name)
        SELECT id, 'AdminOnly Invented' FROM public.template_groups WHERE template_id = v_tpl AND group_id = v_group;
        RAISE EXCEPTION 'FAILED (rolled back): D — a template invented a subgroup';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
    IF (SELECT count(*) FROM public.shift_subgroups WHERE sub_department_id = v_sa) <> v_before THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — the sub-department''s list changed';
    END IF;
    v_passed := v_passed || 'D ';

    -- E: the probe exists in S_a only; apply to S_b
    SELECT ts.id INTO v_tsg FROM public.template_groups tg JOIN public.template_subgroups ts ON ts.group_id = tg.id
     WHERE tg.template_id = v_tpl AND ts.subgroup_id = v_probe;
    INSERT INTO public.template_shifts (subgroup_id, start_time, end_time, paid_break_minutes,
                                        target_employment_type, day_of_week)
    VALUES (v_tsg, '10:00', '13:00', 0, 'Casual', NULL);
    SELECT d INTO v_day
      FROM generate_series(public.organization_today(v_org) + 30, public.organization_today(v_org) + 45, interval '1 day') AS g(d)
     WHERE extract(dow FROM d) = 3
       AND NOT EXISTS (SELECT 1 FROM public.public_holidays ph WHERE ph.holiday_date = d::date)
     LIMIT 1;
    v_res := public.apply_template_to_date_range_v2(v_tpl, v_day, v_day, NULL, 'debug', v_dept, v_sb);
    IF NOT coalesce((v_res->>'success')::boolean, false)
       OR (v_res->>'shifts_created')::integer <> 0
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_res->'unlawful_instances') e
                       WHERE e->>'breach' = 'SUBGROUP_NOT_IN_SUB_DEPARTMENT'
                         AND e->>'sub_group' = 'AdminOnly Probe') THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — apply did not skip the missing subgroup: %', v_res;
    END IF;
    IF EXISTS (SELECT 1 FROM public.shift_subgroups WHERE sub_department_id = v_sb AND name = 'AdminOnly Probe') THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — apply added the subgroup to the target sub-department''s list';
    END IF;
    v_passed := v_passed || 'E ';

    -- F
    SELECT tg.id INTO v_tg FROM public.template_groups tg WHERE tg.template_id = v_tpl AND tg.group_id = v_group;
    DELETE FROM public.template_subgroups WHERE id = v_tsg;
    DELETE FROM public.template_groups WHERE id = v_tg;
    IF NOT EXISTS (SELECT 1 FROM public.template_subgroups WHERE id = v_tsg)
       OR NOT EXISTS (SELECT 1 FROM public.template_groups WHERE id = v_tg)
       OR NOT EXISTS (SELECT 1 FROM public.template_shifts WHERE subgroup_id = v_tsg) THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — a template group or subgroup could be deleted';
    END IF;
    UPDATE public.template_subgroups SET name = 'AdminOnly Renamed', subgroup_id = v_late WHERE id = v_tsg;
    UPDATE public.template_groups SET name = 'AdminOnly Group' WHERE id = v_tg;
    IF (SELECT (name, subgroup_id) FROM public.template_subgroups WHERE id = v_tsg)
           IS DISTINCT FROM ('AdminOnly Probe'::text, v_probe)
       OR (SELECT name FROM public.template_groups WHERE id = v_tg)
           IS DISTINCT FROM (SELECT name FROM public.shift_groups WHERE id = v_group) THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — a template group or subgroup could be renamed or moved';
    END IF;
    UPDATE public.shift_subgroups SET name = 'AdminOnly Probe 2' WHERE id = v_probe;
    IF (SELECT name FROM public.template_subgroups WHERE id = v_tsg) IS DISTINCT FROM 'AdminOnly Probe 2' THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — a rename in Settings did not reach the template';
    END IF;
    v_res := public.apply_template_to_date_range_v2(v_tpl, v_day, v_day, NULL, 'debug', v_dept, v_sa);
    IF (v_res->>'shifts_created')::integer <> 1
       OR NOT EXISTS (SELECT 1 FROM public.shifts
                       WHERE template_batch_id = (v_res->>'batch_id')::uuid AND subgroup_id = v_probe) THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — apply to the template''s own sub-department missed the renamed subgroup: %', v_res;
    END IF;
    INSERT INTO public.roster_templates (name, organization_id, department_id, sub_department_id, status)
    VALUES ('AdminOnly T2', v_org, v_dept, v_sa, 'draft') RETURNING id INTO v_tpl2;
    DELETE FROM public.roster_templates WHERE id = v_tpl2;
    IF EXISTS (SELECT 1 FROM public.template_groups WHERE template_id = v_tpl2) THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — deleting a template left its structure behind';
    END IF;
    v_passed := v_passed || 'F';

    RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END
$$;
