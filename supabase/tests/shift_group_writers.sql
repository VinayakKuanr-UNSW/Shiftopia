-- Shifts are written and read through the group/subgroup lists, not per-day
-- rosters (dynamic shift groups, phase 2). Covers
-- 20261129031500_shift_group_writers. Checks:
--   A. a shift needs no roster; it needs a sub-department
--   B. a shift inserted with only subgroup_id is placed (no roster columns)
--   C. placement refuses another sub-department's subgroup and an archived one;
--      archiving a subgroup with upcoming shifts is refused
--   D. Office holds full-time shifts only, and full-time shifts only Office
--   E. sm_create_shift takes subgroup_id; sm_move_shift / gateway edit move by it
--   F. template apply writes list subgroups (no rosters), skips what is already
--      applied, preview agrees, undo would remove exactly what it made
--   G. get_roster_summary groups by list subgroup and counts every shift
--   H. published shifts freeze subgroup_id; get_roster_summary is not anon's
-- Runs as the system (no JWT), so permission guards pass; they are covered by
-- the RLS / access suites. Ends by raising, so every fixture is rolled back.
--
-- Expected output (as the error text):  PASSED (rolled back): A B C D E F G H
-- Last run: 2026-11-29 in the dashboard, inside a rolled-back dry run of
-- phases 1 + 2 — FAILED before them, PASSED after.

DO $$
DECLARE
    v_passed  text := '';
    v_src     public.shifts%ROWTYPE;
    v_sub     uuid;          -- a non-Office list subgroup of v_src's sub-department
    v_other   uuid;          -- another one, same sub-department
    v_admin   uuid;          -- that sub-department's Administration
    v_foreign uuid;          -- a subgroup of a different sub-department
    v_new     uuid;
    v_id      uuid;
    v_row     public.shifts%ROWTYPE;
    v_res     jsonb;
    v_tpl     public.roster_templates%ROWTYPE;
    v_from    date;
    v_n1      integer;
    v_n2      integer;
    v_cnt     bigint;
    v_sum     bigint;
BEGIN
    -- A
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'shifts'
                  AND column_name IN ('roster_id', 'roster_subgroup_id') AND is_nullable = 'NO')
       OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'shifts'
                         AND column_name = 'sub_department_id' AND is_nullable = 'NO') THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — shifts still need a roster, or may lack a sub-department';
    END IF;
    v_passed := v_passed || 'A ';

    -- Fixture: a future, non-Office, non-cancelled shift to copy shapes from.
    SELECT s.* INTO v_src
      FROM public.shifts s
      JOIN public.shift_subgroups x ON x.id = s.subgroup_id
      JOIN public.shift_groups g    ON g.id = x.group_id
     WHERE s.shift_date > (now() AT TIME ZONE 'Australia/Sydney')::date + 1
       AND g.system_key IS NULL AND NOT s.is_cancelled
     ORDER BY s.shift_date LIMIT 1;
    IF v_src.id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): fixture — no future non-Office shift to copy';
    END IF;
    v_sub := v_src.subgroup_id;
    SELECT id INTO v_admin FROM public.shift_subgroups
     WHERE sub_department_id = v_src.sub_department_id AND system_key = 'administration';
    INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name)
    SELECT organization_id, sub_department_id, group_id, 'Phase2 Other' FROM public.shift_subgroups WHERE id = v_sub
    RETURNING id INTO v_other;
    SELECT x.id INTO v_foreign FROM public.shift_subgroups x
     WHERE x.sub_department_id <> v_src.sub_department_id AND x.system_key IS NULL LIMIT 1;
    IF v_foreign IS NULL THEN
        SELECT x.id INTO v_foreign FROM public.shift_subgroups x
         WHERE x.sub_department_id <> v_src.sub_department_id LIMIT 1;
    END IF;

    -- B
    INSERT INTO public.shifts (organization_id, department_id, sub_department_id, subgroup_id,
           role_id, target_employment_type, shift_date, start_time, end_time,
           break_start, break_end, unpaid_breaks, paid_break_minutes, unpaid_break_minutes,
           lifecycle_status, assignment_status, bidding_status, fulfillment_status, is_cancelled)
    VALUES (v_src.organization_id, v_src.department_id, v_src.sub_department_id, v_sub,
           v_src.role_id, v_src.target_employment_type, v_src.shift_date, v_src.start_time, v_src.end_time,
           v_src.break_start, v_src.break_end, v_src.unpaid_breaks, v_src.paid_break_minutes, v_src.unpaid_break_minutes,
           'Draft', 'unassigned', 'not_on_bidding', 'none', false)
    RETURNING id INTO v_new;
    SELECT * INTO v_row FROM public.shifts WHERE id = v_new;
    IF v_row.subgroup_id IS DISTINCT FROM v_sub OR v_row.roster_id IS NOT NULL OR v_row.roster_subgroup_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — a subgroup-only shift was not placed as given';
    END IF;
    v_passed := v_passed || 'B ';

    -- C
    BEGIN
        UPDATE public.shifts SET subgroup_id = v_foreign WHERE id = v_new;
        RAISE EXCEPTION 'FAILED (rolled back): C — a shift took another sub-department''s subgroup';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;
    BEGIN
        UPDATE public.shift_subgroups SET archived_at = now() WHERE id = v_sub;
        RAISE EXCEPTION 'FAILED (rolled back): C — a subgroup with upcoming shifts was archived';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE public.shift_subgroups SET archived_at = now() WHERE id = v_other;  -- empty: allowed
    BEGIN
        UPDATE public.shifts SET subgroup_id = v_other WHERE id = v_new;
        RAISE EXCEPTION 'FAILED (rolled back): C — a shift moved into an archived subgroup';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE public.shift_subgroups SET archived_at = NULL WHERE id = v_other;
    v_passed := v_passed || 'C ';

    -- D
    IF v_src.target_employment_type IS DISTINCT FROM 'FT' THEN
        BEGIN
            UPDATE public.shifts SET subgroup_id = v_admin WHERE id = v_new;
            RAISE EXCEPTION 'FAILED (rolled back): D — a non-full-time shift went into Office';
        EXCEPTION WHEN check_violation THEN NULL;
        END;
    END IF;
    BEGIN
        UPDATE public.shifts SET target_employment_type = 'FT' WHERE id = v_new;
        RAISE EXCEPTION 'FAILED (rolled back): D — a full-time shift sat outside Office';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    v_passed := v_passed || 'D ';

    -- E
    v_id := public.sm_create_shift(
        jsonb_build_object(
            'organization_id', v_src.organization_id, 'department_id', v_src.department_id,
            'sub_department_id', v_src.sub_department_id, 'subgroup_id', v_other,
            'role_id', v_src.role_id, 'target_employment_type', v_src.target_employment_type,
            'shift_date', v_src.shift_date, 'start_time', v_src.start_time, 'end_time', v_src.end_time,
            'break_start', v_src.break_start, 'break_end', v_src.break_end,
            'unpaid_breaks', v_src.unpaid_breaks,
            'paid_break_minutes', v_src.paid_break_minutes, 'unpaid_break_minutes', v_src.unpaid_break_minutes),
        NULL);
    SELECT * INTO v_row FROM public.shifts WHERE id = v_id;
    IF v_row.subgroup_id IS DISTINCT FROM v_other OR v_row.roster_id IS NOT NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — sm_create_shift did not create into the subgroup';
    END IF;
    v_res := public.sm_move_shift(p_shift_id => v_id, p_subgroup_id => v_sub);
    IF NOT (v_res->>'success')::boolean OR (SELECT subgroup_id FROM public.shifts WHERE id = v_id) IS DISTINCT FROM v_sub THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — sm_move_shift did not move by subgroup: %', v_res;
    END IF;
    SELECT * INTO v_row FROM public.shifts WHERE id = v_id;
    v_res := public.sm_apply_shift_op(v_id, v_row.version, 'edit', jsonb_build_object('subgroup_id', v_other));
    IF (SELECT subgroup_id FROM public.shifts WHERE id = v_id) IS DISTINCT FROM v_other THEN
        RAISE EXCEPTION 'FAILED (rolled back): E — gateway edit did not move by subgroup: %', v_res;
    END IF;
    v_passed := v_passed || 'E ';

    -- F
    SELECT * INTO v_tpl FROM public.roster_templates
     WHERE EXISTS (SELECT 1 FROM public.template_groups tg
                     JOIN public.template_subgroups ts ON ts.group_id = tg.id
                     JOIN public.template_shifts sh    ON sh.subgroup_id = ts.id
                    WHERE tg.template_id = roster_templates.id)
     LIMIT 1;
    IF v_tpl.id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — no template with shifts to apply (fixture data missing)';
    END IF;
    v_from := public.organization_today(v_tpl.organization_id) + 90;
    v_res := public.apply_template_to_date_range_v2(v_tpl.id, v_from, v_from + 6, NULL, 'debug', NULL, NULL);
    v_n1 := (v_res->>'shifts_created')::integer;
    IF NOT (v_res->>'success')::boolean OR v_n1 = 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — template apply created nothing: %', v_res;
    END IF;
    IF EXISTS (SELECT 1 FROM public.shifts
                WHERE template_batch_id = (v_res->>'batch_id')::uuid
                  AND (roster_id IS NOT NULL OR roster_subgroup_id IS NOT NULL OR subgroup_id IS NULL)) THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — template apply still wrote per-day roster rows';
    END IF;
    IF (SELECT count(*) FROM public.shifts s JOIN public.shift_subgroups x ON x.id = s.subgroup_id
         WHERE s.template_batch_id = (v_res->>'batch_id')::uuid
           AND x.sub_department_id <> v_tpl.sub_department_id) > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — template shifts landed outside the template''s sub-department';
    END IF;
    v_n2 := (public.apply_template_to_date_range_v2(v_tpl.id, v_from, v_from + 6, NULL, 'debug', NULL, NULL)->>'shifts_created')::integer;
    IF v_n2 <> 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — re-applying the same template added % shift(s)', v_n2;
    END IF;
    v_res := public.preview_template_application(v_tpl.id, v_from, v_from + 6, NULL, NULL);
    IF (v_res->>'would_create')::integer <> 0 OR (v_res->>'already_applied')::integer < v_n1 THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — preview disagrees with the apply: %', v_res;
    END IF;
    SELECT public.undo_template_batch(b.id, NULL, true) INTO v_res
      FROM public.roster_template_batches b
     WHERE b.template_id = v_tpl.id AND b.start_date = v_from
     ORDER BY b.applied_at LIMIT 1;
    IF (v_res->>'shifts_deleted')::integer <> v_n1 THEN
        RAISE EXCEPTION 'FAILED (rolled back): F — undo would remove % of the % shifts it made', v_res->>'shifts_deleted', v_n1;
    END IF;
    v_passed := v_passed || 'F ';

    -- G
    SELECT count(*) INTO v_cnt FROM public.shifts
     WHERE organization_id = v_src.organization_id AND shift_date BETWEEN v_from AND v_from + 6;
    SELECT coalesce(sum(total_shifts), 0) INTO v_sum
      FROM public.get_roster_summary(v_src.organization_id, v_from, v_from + 6);
    IF v_cnt = 0 OR v_sum <> v_cnt
       OR EXISTS (SELECT 1 FROM public.get_roster_summary(v_src.organization_id, v_from, v_from + 6)
                   WHERE group_name IS NULL OR subgroup_id IS NULL OR group_color IS NULL) THEN
        RAISE EXCEPTION 'FAILED (rolled back): G — summary counted % of % shifts, or lost a group', v_sum, v_cnt;
    END IF;
    v_passed := v_passed || 'G ';

    -- H
    IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_shift_published_frozen()'::regprocedure)
       NOT LIKE '%NEW.subgroup_id%' THEN
        RAISE EXCEPTION 'FAILED (rolled back): H — a published shift can still change subgroup';
    END IF;
    IF has_function_privilege('anon', 'public.get_roster_summary(uuid,date,date,uuid[],uuid[])', 'EXECUTE') THEN
        RAISE EXCEPTION 'FAILED (rolled back): H — anon can still run get_roster_summary';
    END IF;
    v_passed := v_passed || 'H';

    RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END
$$;
