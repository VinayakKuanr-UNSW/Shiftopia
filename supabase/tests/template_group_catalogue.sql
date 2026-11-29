-- A template shows its organisation's groups as they are now (dynamic shift
-- groups, phase 5). Covers 20261129050000_template_group_catalogue. Checks:
--   A. v_template_full still runs as the caller and keeps its SELECT grants;
--      one template row per group is enforced
--   B. it lists every active group of the template's organisation exactly
--      once, with the list's current name, colour and Office lock
--   C. a group added after the template comes back as 'temp-group-<id>', empty;
--      an archived group shows only where the template still holds it
--   D. saving the view's own output, plus a subgroup in the new group, stores
--      the group's id and links the subgroup in the template's sub-department
-- Runs as the system (no JWT). Ends by raising, so every fixture is rolled back.
--
-- Expected output (as the error text):  PASSED (rolled back): A B C D
-- Last run: 2026-11-29 in the dashboard, inside a rolled-back dry run of
-- phases 1 + 2 + 5 — FAILED before them, PASSED after.

DO $$
DECLARE
    v_passed text := '';
    v_tpl    public.roster_templates%ROWTYPE;
    v_groups jsonb;
    v_new    uuid;
    v_old    uuid;
    v_bad    integer;
    v_res    record;
BEGIN
    -- A
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.v_template_full'::regclass
                     AND 'security_invoker=true' = ANY (reloptions))
       OR NOT has_table_privilege('authenticated', 'public.v_template_full', 'SELECT') THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — v_template_full lost security_invoker or its grant';
    END IF;
    IF to_regclass('public.template_groups_template_group_key') IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — no one-row-per-group key on template_groups';
    END IF;
    v_passed := v_passed || 'A ';

    SELECT * INTO v_tpl FROM public.roster_templates ORDER BY created_at LIMIT 1;
    IF v_tpl.id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): fixture — no template';
    END IF;

    -- B
    SELECT groups::jsonb INTO v_groups FROM public.v_template_full WHERE id = v_tpl.id;
    SELECT count(*) INTO v_bad
      FROM public.shift_groups g
     WHERE g.organization_id = v_tpl.organization_id AND g.archived_at IS NULL
       AND (SELECT count(*) FROM jsonb_array_elements(v_groups) e
             WHERE e->>'groupId' = g.id::text AND e->>'name' = g.name AND e->>'color' = g.color
               AND (e->>'systemKey') IS NOT DISTINCT FROM g.system_key) <> 1;
    IF v_bad > 0 OR jsonb_array_length(v_groups) <>
       (SELECT count(*) FROM public.shift_groups g WHERE g.organization_id = v_tpl.organization_id AND g.archived_at IS NULL) THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — the template does not list its organisation''s groups once each (% off)', v_bad;
    END IF;
    v_passed := v_passed || 'B ';

    -- C
    INSERT INTO public.shift_groups (organization_id, name, color, sort_order)
    VALUES (v_tpl.organization_id, 'Phase5 Hall', 'teal', 90) RETURNING id INTO v_new;
    INSERT INTO public.shift_groups (organization_id, name, color, sort_order, archived_at)
    VALUES (v_tpl.organization_id, 'Phase5 Gone', 'rose', 91, now()) RETURNING id INTO v_old;
    SELECT groups::jsonb INTO v_groups FROM public.v_template_full WHERE id = v_tpl.id;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_groups) e
                    WHERE e->>'id' = 'temp-group-' || v_new::text
                      AND e->>'groupId' = v_new::text AND jsonb_array_length(e->'subGroups') = 0) THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — a new group does not appear as temp-group-<id>';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_groups) e WHERE e->>'groupId' = v_old::text) THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — an archived group the template does not hold is listed';
    END IF;
    v_passed := v_passed || 'C ';

    -- D: the editor saves what it read, with one new subgroup in the new group
    SELECT jsonb_agg(CASE WHEN e->>'groupId' = v_new::text
                          THEN jsonb_set(e, '{subGroups}', jsonb_build_array(jsonb_build_object(
                                   'id', 'temp-sub-1', 'name', 'Phase5 Bar', 'sortOrder', 0, 'shifts', '[]'::jsonb)))
                          ELSE e END)
      INTO v_groups
      FROM jsonb_array_elements(v_groups) e;
    SELECT * INTO v_res FROM public.save_template_full(v_tpl.id, v_tpl.version, v_tpl.name, v_tpl.description, v_groups, NULL);
    IF NOT coalesce(v_res.success, false) THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — save_template_full refused the view''s own output: %', v_res.error_message;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.template_groups tg
                     JOIN public.template_subgroups ts ON ts.group_id = tg.id
                     JOIN public.shift_subgroups x     ON x.id = ts.subgroup_id
                    WHERE tg.template_id = v_tpl.id AND tg.group_id = v_new
                      AND x.group_id = v_new AND x.sub_department_id = v_tpl.sub_department_id
                      AND x.name = 'Phase5 Bar') THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — the new group or its subgroup was not stored against the list';
    END IF;
    SELECT groups::jsonb INTO v_groups FROM public.v_template_full WHERE id = v_tpl.id;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_groups) e WHERE e->>'id' LIKE 'temp-group-%' AND e->>'groupId' = v_new::text) THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — after saving, the new group still reads as unsaved';
    END IF;
    v_passed := v_passed || 'D';

    RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END
$$;
