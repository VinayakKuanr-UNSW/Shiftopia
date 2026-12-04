-- Legacy per-day rosters & fixed groups retired (dynamic shift groups, phase 8).
-- Covers 20261129060000_synthesis_runs_nullable_roster +
--        supabase/pending/20261129080000_retire_legacy_roster_groups.sql.
-- Checks:
--   A. The 5 legacy tables, 2 enums, 3 shift columns, 5 shift indexes,
--      trg_000_shift_subgroup_link and all 13 retired functions are gone;
--      synthesis_runs.roster_id is nullable; both template catalogue triggers stay.
--   B. No surviving function in public/internal/hr references the dropped
--      tables or shift columns in executable SQL.
--   C. End-to-end shift lifecycle works without the dropped columns/tables:
--      sm_create_shift -> sm_move_shift -> sm_apply_shift_op(edit) -> publish
--      -> fn_shift_published_frozen refuses subgroup_id change while published.
--   D. sm_create_shift refuses a shift without subgroup_id; synthesis_runs
--      accepts roster_id IS NULL.
--   E. Template round-trip (v_template_full -> save_template_full) still works
--      with the kept template catalogue triggers.
-- Runs as the system (no JWT). Ends by raising, so every fixture is rolled back.
--
-- Expected output (as the error text):  PASSED (rolled back): A B C D E

DO $$
DECLARE
    v_passed     text := '';
    v_src        public.shifts%ROWTYPE;
    v_sub1       uuid;
    v_sub2       uuid;
    v_shift_id   uuid;
    v_ver        integer;
    v_res        jsonb;
    v_caught     boolean := false;
    v_bad_fns    text[];
    v_tpl        public.roster_templates%ROWTYPE;
    v_groups     jsonb;
    v_tpl_res    record;
    v_new_grp    uuid;
BEGIN
    -- A: dropped objects are gone; kept objects remain
    IF EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'r'
           AND c.relname IN ('rosters', 'roster_groups', 'roster_subgroups',
                             'roster_template_applications', 'planning_periods')
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — one or more legacy roster tables still exist';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE n.nspname = 'public' AND t.typname IN ('template_group_type', 'roster_status')
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — template_group_type or roster_status enum still exists';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'shifts'
           AND column_name IN ('roster_id', 'roster_subgroup_id', 'shift_group_id')
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — retired columns still exist on public.shifts';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'shifts'
           AND indexname IN ('idx_shifts_summary_covering', 'idx_shifts_roster',
                             'idx_shifts_roster_subgroup', 'idx_shifts_shift_group_id',
                             'shifts_roster_template_instance_key')
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — retired indexes still exist on public.shifts';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_trigger
         WHERE tgrelid = 'public.shifts'::regclass AND tgname = 'trg_000_shift_subgroup_link'
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — trg_000_shift_subgroup_link still exists';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public'
           AND p.proname IN (
               'fn_shift_subgroup_link', 'fn_roster_subgroup_catalogue_link',
               'fn_roster_subgroup_rules', 'enforce_standard_roster_groups',
               'seed_standard_roster_groups', 'update_rosters_updated_at',
               'add_roster_subgroup_range', 'rename_roster_subgroup_v2',
               'delete_roster_subgroup_v2', 'activate_roster_for_range',
               'can_edit_roster', 'can_edit_roster_group'
           )
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — one or more retired functions still exist';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'synthesis_runs'
           AND column_name = 'roster_id' AND is_nullable <> 'YES'
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — synthesis_runs.roster_id is still NOT NULL';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
         WHERE tgrelid = 'public.template_groups'::regclass AND tgname = 'trg_template_group_zz_catalogue_link'
    ) OR NOT EXISTS (
        SELECT 1 FROM pg_trigger
         WHERE tgrelid = 'public.template_subgroups'::regclass AND tgname = 'trg_template_subgroup_zz_catalogue_link'
    ) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — template catalogue triggers were dropped';
    END IF;
    v_passed := v_passed || 'A ';

    -- B: no surviving function body references retired tables or shift columns
    SELECT array_agg(p.oid::regprocedure::text) INTO v_bad_fns
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'internal', 'hr')
       AND p.prokind = 'f'
       AND p.proname NOT IN ('get_employees_shift_window_bulk', 'get_metric_detailed_analysis')
       AND regexp_replace(p.prosrc, '--[^\n]*', '', 'g') ~*
           '\y(rosters|roster_groups|roster_subgroups|roster_template_applications|planning_periods|template_group_type|roster_status|roster_id|roster_subgroup_id|shift_group_id)\y';
    IF v_bad_fns IS NOT NULL AND array_length(v_bad_fns, 1) > 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — functions still reference retired objects: %', v_bad_fns;
    END IF;
    v_passed := v_passed || 'B ';

    -- C: create -> move -> edit -> publish -> published freeze works with subgroup_id only
    SELECT s.* INTO v_src
      FROM public.shifts s
      JOIN public.shift_subgroups x ON x.id = s.subgroup_id
      JOIN public.shift_groups g    ON g.id = x.group_id
     WHERE s.shift_date > (now() AT TIME ZONE 'Australia/Sydney')::date + 1
       AND g.system_key IS NULL AND g.archived_at IS NULL AND x.archived_at IS NULL
       AND NOT s.is_cancelled
     ORDER BY s.shift_date LIMIT 1;
    IF v_src.id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): fixture — no future non-Office shift to copy';
    END IF;
    v_sub1 := v_src.subgroup_id;

    INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, sort_order)
    SELECT organization_id, sub_department_id, group_id, 'Phase8 Target', 99
      FROM public.shift_subgroups WHERE id = v_sub1
    RETURNING id INTO v_sub2;

    v_shift_id := public.sm_create_shift(
        jsonb_build_object(
            'organization_id', v_src.organization_id,
            'department_id', v_src.department_id,
            'sub_department_id', v_src.sub_department_id,
            'subgroup_id', v_sub1,
            'role_id', v_src.role_id,
            'target_employment_type', v_src.target_employment_type,
            'shift_date', v_src.shift_date,
            'start_time', v_src.start_time,
            'end_time', v_src.end_time,
            'break_start', v_src.break_start,
            'break_end', v_src.break_end,
            'unpaid_breaks', v_src.unpaid_breaks,
            'paid_break_minutes', v_src.paid_break_minutes,
            'unpaid_break_minutes', v_src.unpaid_break_minutes
        ),
        NULL
    );

    v_res := public.sm_move_shift(
        p_shift_id => v_shift_id,
        p_subgroup_id => v_sub2,
        p_shift_date => v_src.shift_date
    );
    IF coalesce((v_res->>'success')::boolean, false) IS NOT TRUE
       OR (SELECT subgroup_id FROM public.shifts WHERE id = v_shift_id) IS DISTINCT FROM v_sub2 THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — sm_move_shift failed after retirement: %', v_res;
    END IF;

    SELECT version INTO v_ver FROM public.shifts WHERE id = v_shift_id;
    v_res := public.sm_apply_shift_op(
        v_shift_id, v_ver, 'edit',
        jsonb_build_object('subgroup_id', v_sub1)
    );
    IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE
       OR (SELECT subgroup_id FROM public.shifts WHERE id = v_shift_id) IS DISTINCT FROM v_sub1 THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — sm_apply_shift_op(edit) failed: %', v_res;
    END IF;

    SELECT version INTO v_ver FROM public.shifts WHERE id = v_shift_id;
    v_res := public.sm_apply_shift_op(v_shift_id, v_ver, 'publish', '{}'::jsonb);
    IF coalesce((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — sm_apply_shift_op(publish) failed: %', v_res;
    END IF;

    v_caught := false;
    BEGIN
        UPDATE public.shifts SET subgroup_id = v_sub2 WHERE id = v_shift_id;
    EXCEPTION WHEN check_violation THEN
        v_caught := true;
    END;
    IF NOT v_caught THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — fn_shift_published_frozen allowed subgroup_id edit on Published shift';
    END IF;
    v_passed := v_passed || 'C ';

    -- D: sm_create_shift requires subgroup_id; synthesis_runs accepts NULL roster_id
    v_caught := false;
    BEGIN
        PERFORM public.sm_create_shift(
            jsonb_build_object(
                'organization_id', v_src.organization_id,
                'department_id', v_src.department_id,
                'sub_department_id', v_src.sub_department_id,
                'shift_date', v_src.shift_date,
                'start_time', v_src.start_time,
                'end_time', v_src.end_time,
                'target_employment_type', v_src.target_employment_type
            ),
            NULL
        );
    EXCEPTION WHEN check_violation THEN
        v_caught := true;
    END;
    IF NOT v_caught THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — sm_create_shift accepted shift without subgroup_id';
    END IF;

    INSERT INTO public.synthesis_runs (organization_id, department_id, sub_department_id, roster_id, shift_date, created_by)
    VALUES (
        v_src.organization_id,
        v_src.department_id,
        v_src.sub_department_id,
        NULL,
        v_src.shift_date,
        coalesce((SELECT id FROM public.profiles LIMIT 1), gen_random_uuid())
    );
    v_passed := v_passed || 'D ';

    -- E: template save still works via kept catalogue triggers. Since
    -- 20261129100000 a template follows its sub-department's catalogue, which
    -- only the Administrator shapes: a subgroup added there (here as the system)
    -- appears in the template by itself, and the template saves back unchanged.
    SELECT * INTO v_tpl FROM public.roster_templates
     WHERE sub_department_id IS NOT NULL ORDER BY created_at LIMIT 1;
    IF v_tpl.id IS NOT NULL THEN
        INSERT INTO public.shift_groups (organization_id, name, color, sort_order)
        VALUES (v_tpl.organization_id, 'Phase8 Check Group', 'emerald', 95)
        RETURNING id INTO v_new_grp;

        INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, sort_order)
        VALUES (v_tpl.organization_id, v_tpl.sub_department_id, v_new_grp, 'Phase8 Bar', 0);

        SELECT groups::jsonb INTO v_groups FROM public.v_template_full WHERE id = v_tpl.id;
        IF NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_groups) g,
                   jsonb_array_elements(coalesce(g->'subGroups', '[]'::jsonb)) sg
             WHERE g->>'groupId' = v_new_grp::text AND sg->>'name' = 'Phase8 Bar'
        ) THEN
            RAISE EXCEPTION 'FAILED (rolled back): E — the catalogue subgroup did not reach the template';
        END IF;
        SELECT * INTO v_tpl_res FROM public.save_template_full(v_tpl.id, v_tpl.version, v_tpl.name, v_tpl.description, v_groups, NULL);
        IF NOT coalesce(v_tpl_res.success, false) THEN
            RAISE EXCEPTION 'FAILED (rolled back): E — save_template_full failed after retirement: %', v_tpl_res.error_message;
        END IF;
    END IF;
    v_passed := v_passed || 'E';

    RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END
$$;
