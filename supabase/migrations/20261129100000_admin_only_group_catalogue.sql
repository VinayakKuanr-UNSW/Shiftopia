-- The group catalogue is the organisation Administrator's alone, and every
-- template carries exactly its sub-department's catalogue.
--
-- Before: shift_subgroups INSERT/UPDATE/DELETE was open to anyone with
-- roster.edit or template.manage in the sub-department (can_manage_shift_subgroups),
-- and internal.resolve_shift_subgroup CREATED a catalogue subgroup whenever a
-- template subgroup (save_template_full) or a template apply named one the
-- sub-department did not have. Both ran inside SECURITY DEFINER code, so RLS
-- could not stop them. A template held only Office › Administration until a
-- manager added the rest by hand.
--
-- After:
--   1. resolve_shift_subgroup only LOOKS UP (NULL when missing).
--   2. A template subgroup naming an unknown subgroup is refused (like groups).
--   3. Applying a template skips, and reports, shifts whose subgroup the target
--      sub-department does not have (SUBGROUP_NOT_IN_SUB_DEPARTMENT).
--   4. internal.sync_template_structure adds every active group and every active
--      subgroup of the template's sub-department that the template lacks. It
--      runs when a template is created, when an Administrator adds or restores
--      a group or subgroup, and once now for every existing template.
--   5. shift_subgroups writes need is_org_admin, as shift_groups already do.
-- Removing or archiving never deletes template rows: an archived entry stays
-- in the templates that hold it, shifts intact, and apply skips it.

-- ── 1. Look up, never create ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION internal.resolve_shift_subgroup(
    p_org uuid, p_sub_dept uuid, p_group uuid, p_name text,
    p_required integer DEFAULT 0, p_min integer DEFAULT 0)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_id uuid;
BEGIN
    IF EXISTS (SELECT 1 FROM public.shift_groups g WHERE g.id = p_group AND g.system_key = 'office') THEN
        SELECT s.id INTO v_id FROM public.shift_subgroups s
         WHERE s.sub_department_id = p_sub_dept AND s.system_key = 'administration';
        RETURN v_id;
    END IF;

    SELECT s.id INTO v_id FROM public.shift_subgroups s
     WHERE s.sub_department_id = p_sub_dept AND s.group_id = p_group
       AND lower(s.name) = lower(btrim(p_name));
    RETURN v_id;
END;
$function$;

-- ── 2. A template subgroup must be on the list ──────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_template_subgroup_catalogue_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_org   uuid;
    v_sub   uuid;
    v_group uuid;
BEGIN
    SELECT t.organization_id, t.sub_department_id, tg.group_id
      INTO v_org, v_sub, v_group
      FROM public.template_groups tg
      JOIN public.roster_templates t ON t.id = tg.template_id
     WHERE tg.id = NEW.group_id;

    IF NEW.subgroup_id IS NULL
       OR (TG_OP = 'UPDATE' AND NEW.name IS DISTINCT FROM OLD.name
           AND NEW.subgroup_id IS NOT DISTINCT FROM OLD.subgroup_id) THEN
        NEW.subgroup_id := internal.resolve_shift_subgroup(v_org, v_sub, v_group, NEW.name);
        IF NEW.subgroup_id IS NULL THEN
            RAISE EXCEPTION 'This sub-department has no subgroup called "%" in that group. Only the organisation''s Administrator adds subgroups, in Settings.', btrim(NEW.name)
                USING ERRCODE = 'check_violation', HINT = 'UNKNOWN_SUBGROUP';
        END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.shift_subgroups s
                       WHERE s.id = NEW.subgroup_id
                         AND s.sub_department_id = v_sub AND s.group_id = v_group) THEN
        RAISE EXCEPTION 'The subgroup is not under this template''s group and sub-department.'
            USING ERRCODE = 'check_violation', HINT = 'SUBGROUP_SCOPE_MISMATCH';
    END IF;
    RETURN NEW;
END;
$function$;

-- ── 3. Apply skips a subgroup the target sub-department does not have ───────
CREATE OR REPLACE FUNCTION public.apply_template_to_date_range_v2(p_template_id uuid, p_start_date date, p_end_date date, p_user_id uuid, p_source text DEFAULT 'roster_modal'::text, p_target_department_id uuid DEFAULT NULL::uuid, p_target_sub_department_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_template record;
    v_curr_date date;
    v_batch_id uuid;
    v_total_shifts integer := 0;
    v_shifts_skipped integer := 0;
    v_tg record;
    v_tsg record;
    v_ts record;
    v_breach_window text;
    v_subgroup_id uuid;
    v_archived boolean;
    v_tz text;
    v_shift_start_timestamp timestamptz;
    v_shift_end_timestamp timestamptz;
    v_dept_id uuid;
    v_sub_dept_id uuid;
    v_dow integer;
    v_new_shift_id uuid;
    v_breach text;
    v_shifts_skipped_unlawful integer := 0;
    v_unlawful jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.sm_require_template_apply(p_template_id, p_target_department_id, p_target_sub_department_id);
  IF NOT public.sm_request_is_system() THEN
    p_user_id := auth.uid();
  END IF;
    SELECT * INTO v_template FROM roster_templates WHERE id = p_template_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Template not found');
    END IF;

    v_dept_id := COALESCE(p_target_department_id, v_template.department_id);
    v_sub_dept_id := COALESCE(p_target_sub_department_id, v_template.sub_department_id);
    v_tz := public.organization_timezone(v_template.organization_id);

    INSERT INTO roster_template_batches (
        template_id, applied_at, applied_by, start_date, end_date, source
    )
    VALUES (
        p_template_id, now(), p_user_id, p_start_date, p_end_date, p_source
    )
    RETURNING id INTO v_batch_id;

    PERFORM set_config('app.audit.via_gateway', '1', true);

    FOR v_curr_date IN (SELECT generate_series(p_start_date, p_end_date, '1 day'::interval)::date) LOOP

        v_dow := (EXTRACT(DOW FROM v_curr_date))::integer;

        PERFORM pg_advisory_xact_lock(hashtextextended(
            'template_apply:' || v_curr_date::text || ':' || v_dept_id::text || ':' || COALESCE(v_sub_dept_id::text, ''), 0));


        FOR v_tg IN (SELECT * FROM template_groups WHERE template_id = p_template_id) LOOP

            FOR v_tsg IN (SELECT * FROM template_subgroups WHERE group_id = v_tg.id) LOOP
                -- The template's own sub-department: the list subgroup it holds.
                -- Another one: that sub-department's subgroup of the same (current)
                -- name, or NULL when its list has none (only an Administrator adds).
                v_subgroup_id := CASE
                    WHEN v_sub_dept_id = v_template.sub_department_id AND v_tsg.subgroup_id IS NOT NULL
                        THEN v_tsg.subgroup_id
                    ELSE internal.resolve_shift_subgroup(
                        v_template.organization_id, v_sub_dept_id, v_tg.group_id,
                        coalesce((SELECT x.name FROM public.shift_subgroups x WHERE x.id = v_tsg.subgroup_id), v_tsg.name))
                END;
                SELECT (x.archived_at IS NOT NULL OR g.archived_at IS NOT NULL) INTO v_archived
                  FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
                 WHERE x.id = v_subgroup_id;

                FOR v_ts IN (SELECT * FROM template_shifts WHERE subgroup_id = v_tsg.id) LOOP
                    IF v_ts.day_of_week IS NULL OR v_ts.day_of_week = v_dow THEN

                        IF NOT EXISTS (
                            SELECT 1 FROM shifts
                            WHERE sub_department_id = v_sub_dept_id
                              AND shift_date = v_curr_date
                              AND template_instance_id = v_ts.id
                        ) THEN
                            v_shift_start_timestamp := (v_curr_date || ' ' || v_ts.start_time)::timestamp AT TIME ZONE v_tz;
                            v_shift_end_timestamp := (v_curr_date || ' ' || v_ts.end_time)::timestamp AT TIME ZONE v_tz;

                            IF v_ts.end_time < v_ts.start_time THEN
                                v_shift_end_timestamp := v_shift_end_timestamp + interval '1 day';
                            END IF;

                            IF v_shift_start_timestamp <= now() THEN
                                v_shifts_skipped := v_shifts_skipped + 1;
                                CONTINUE;
                            END IF;

                            IF v_subgroup_id IS NULL OR v_archived THEN
                                v_shifts_skipped_unlawful := v_shifts_skipped_unlawful + 1;
                                v_unlawful := v_unlawful || jsonb_build_object(
                                    'date', v_curr_date, 'template_shift_id', v_ts.id,
                                    'group', v_tg.name, 'sub_group', v_tsg.name,
                                    'role_id', v_ts.role_id, 'start_time', v_ts.start_time,
                                    'end_time', v_ts.end_time,
                                    'breach', CASE WHEN v_subgroup_id IS NULL
                                                   THEN 'SUBGROUP_NOT_IN_SUB_DEPARTMENT'
                                                   ELSE 'SUBGROUP_ARCHIVED' END);
                                CONTINUE;
                            END IF;
                            v_breach_window := public.shift_break_window_breach(
                                v_ts.start_time, v_ts.end_time, COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.break_start, v_ts.break_end, v_ts.unpaid_breaks);
                            v_breach := public.shift_day_typed_shortfall(
                                v_curr_date,
                                v_ts.start_time,
                                v_ts.end_time,
                                COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.target_employment_type,
                                v_ts.target_requires_flexible,
                                false,
                                v_ts.role_id,
                                public.organization_jurisdiction(v_template.organization_id)
                            );
                            v_breach := COALESCE(v_breach_window, v_breach);
                            IF v_breach IS NOT NULL THEN
                                v_shifts_skipped_unlawful := v_shifts_skipped_unlawful + 1;
                                v_unlawful := v_unlawful || jsonb_build_object(
                                    'date',              v_curr_date,
                                    'template_shift_id', v_ts.id,
                                    'group',             v_tg.name,
                                    'sub_group',         v_tsg.name,
                                    'role_id',           v_ts.role_id,
                                    'start_time',        v_ts.start_time,
                                    'end_time',          v_ts.end_time,
                                    'breach',            v_breach
                                );
                                CONTINUE;
                            END IF;

                            INSERT INTO shifts (
                                organization_id, department_id, sub_department_id,
                                role_id, shift_date, start_time, end_time,
                                start_at, end_at,
                                paid_break_minutes, unpaid_break_minutes, break_start, break_end, unpaid_breaks,
                                template_id, template_instance_id, is_from_template,
                                template_batch_id,
                                subgroup_id,
                                lifecycle_status, notes,
                                created_by_user_id,
                                required_skills,
                                required_licenses,
                                event_ids
                            )
                            VALUES (
                                v_template.organization_id, v_dept_id, v_sub_dept_id,
                                v_ts.role_id, v_curr_date, v_ts.start_time, v_ts.end_time,
                                v_shift_start_timestamp, v_shift_end_timestamp,
                                COALESCE(v_ts.paid_break_minutes, 0), COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.break_start, v_ts.break_end, COALESCE(v_ts.unpaid_breaks, '[]'::jsonb),
                                p_template_id, v_ts.id, true,
                                v_batch_id,
                                v_subgroup_id,
                                'Draft', v_ts.notes,
                                p_user_id,
                                to_jsonb(v_ts.required_skills),
                                to_jsonb(v_ts.required_licenses),
                                '[]'::jsonb
                            )
                            RETURNING id INTO v_new_shift_id;

                            INSERT INTO public.shift_events (
                                shift_id, employee_id, actor_id, event_type, metadata, actor_role, domain
                            ) VALUES (
                                v_new_shift_id,
                                NULL,
                                p_user_id,
                                'OP_APPLIED'::public.shift_event_type,
                                jsonb_build_object(
                                    'op', 'create',
                                    'domain', 'lifecycle',
                                    'from_state', NULL,
                                    'to_state', 'S1',
                                    'source', 'apply_template_to_date_range_v2',
                                    'creation_source', 'template'
                                ),
                                CASE WHEN p_user_id IS NULL THEN 'system' ELSE 'manager' END,
                                'lifecycle'
                            );

                            v_total_shifts := v_total_shifts + 1;
                        END IF;
                    END IF;
                END LOOP;
            END LOOP;
        END LOOP;
    END LOOP;

    PERFORM set_config('app.audit.via_gateway', '0', true);

    UPDATE roster_templates
    SET
        status = 'published',
        updated_at = NOW(),
        last_used_at = NOW(),
        is_active = true
    WHERE id = p_template_id;

    RETURN jsonb_build_object(
        'success', true,
        'shifts_created', v_total_shifts,
        'shifts_skipped', v_shifts_skipped,
        'shifts_skipped_unlawful', v_shifts_skipped_unlawful,
        'unlawful_instances', v_unlawful,
        'batch_id', v_batch_id
    );
END;
$function$;

-- ── 4. A template carries its sub-department's whole catalogue ──────────────
CREATE OR REPLACE FUNCTION internal.sync_template_structure(p_template_id uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
    INSERT INTO public.template_groups (template_id, group_id, name, color, sort_order)
    SELECT t.id, g.id, g.name, g.color, g.sort_order
      FROM public.roster_templates t
      JOIN public.shift_groups g ON g.organization_id = t.organization_id AND g.archived_at IS NULL
     WHERE t.id = p_template_id
       AND NOT EXISTS (SELECT 1 FROM public.template_groups tg
                        WHERE tg.template_id = t.id AND tg.group_id = g.id)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.template_subgroups (group_id, subgroup_id, name, sort_order)
    SELECT tg.id, x.id, x.name, x.sort_order
      FROM public.roster_templates t
      JOIN public.template_groups tg ON tg.template_id = t.id
      JOIN public.shift_groups g     ON g.id = tg.group_id AND g.archived_at IS NULL
      JOIN public.shift_subgroups x  ON x.group_id = tg.group_id
                                    AND x.sub_department_id = t.sub_department_id
                                    AND x.archived_at IS NULL
     WHERE t.id = p_template_id
       AND NOT EXISTS (SELECT 1 FROM public.template_subgroups ts
                        WHERE ts.group_id = tg.id
                          AND (ts.subgroup_id = x.id OR lower(ts.name) = lower(x.name)))
    ON CONFLICT DO NOTHING;
$function$;
REVOKE ALL ON FUNCTION internal.sync_template_structure(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_seed_fixed_template_groups()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'hr'
AS $function$
BEGIN
    PERFORM internal.sync_template_structure(NEW.id);
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_shift_group_into_templates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    PERFORM internal.sync_template_structure(t.id)
       FROM public.roster_templates t
      WHERE t.organization_id = NEW.organization_id;
    RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_shift_group_into_templates() FROM PUBLIC, anon;

CREATE TRIGGER trg_shift_group_into_templates
    AFTER INSERT OR UPDATE OF archived_at ON public.shift_groups
    FOR EACH ROW WHEN (NEW.archived_at IS NULL)
    EXECUTE FUNCTION public.fn_shift_group_into_templates();

CREATE OR REPLACE FUNCTION public.fn_shift_subgroup_into_templates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    PERFORM internal.sync_template_structure(t.id)
       FROM public.roster_templates t
      WHERE t.sub_department_id = NEW.sub_department_id;
    RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_shift_subgroup_into_templates() FROM PUBLIC, anon;

CREATE TRIGGER trg_shift_subgroup_into_templates
    AFTER INSERT OR UPDATE OF archived_at ON public.shift_subgroups
    FOR EACH ROW WHEN (NEW.archived_at IS NULL)
    EXECUTE FUNCTION public.fn_shift_subgroup_into_templates();

SELECT internal.sync_template_structure(t.id) FROM public.roster_templates t;

-- ── 5. Subgroups: the organisation's Administrator only ─────────────────────
DROP POLICY shift_subgroups_insert ON public.shift_subgroups;
DROP POLICY shift_subgroups_update ON public.shift_subgroups;
DROP POLICY shift_subgroups_delete ON public.shift_subgroups;
CREATE POLICY shift_subgroups_insert ON public.shift_subgroups FOR INSERT TO authenticated
    WITH CHECK (public.is_org_admin(organization_id));
CREATE POLICY shift_subgroups_update ON public.shift_subgroups FOR UPDATE TO authenticated
    USING (public.is_org_admin(organization_id)) WITH CHECK (public.is_org_admin(organization_id));
CREATE POLICY shift_subgroups_delete ON public.shift_subgroups FOR DELETE TO authenticated
    USING (public.is_org_admin(organization_id));

DROP FUNCTION public.can_manage_shift_subgroups(uuid);

-- ── 6. A template's structure is fixed: shifts change, groups/subgroups don't ─
-- Nobody deletes, re-parents or renames a template group or subgroup. A DELETE
-- is kept silently (RETURN NULL) rather than refused, because save_template_full
-- deletes whatever an editor did not send back, and an editor opened before an
-- Administrator added a subgroup would otherwise fail to save. The one way a
-- row goes is with its parent: deleting the template cascades to its groups,
-- and a group's cascade to its subgroups, and by then the parent row is gone.
-- Names always read from the list, so a rename in Settings is the only rename.
CREATE OR REPLACE FUNCTION public.fn_template_group_structure_fixed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public.roster_templates t WHERE t.id = OLD.template_id) THEN
            RETURN NULL;
        END IF;
        RETURN OLD;
    END IF;
    NEW.template_id := OLD.template_id;
    NEW.group_id    := OLD.group_id;
    NEW.name        := coalesce((SELECT g.name FROM public.shift_groups g WHERE g.id = OLD.group_id), OLD.name);
    RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_template_group_structure_fixed() FROM PUBLIC, anon;

CREATE TRIGGER trg_template_group_a_structure_fixed
    BEFORE UPDATE OR DELETE ON public.template_groups
    FOR EACH ROW EXECUTE FUNCTION public.fn_template_group_structure_fixed();

CREATE OR REPLACE FUNCTION public.fn_template_subgroup_structure_fixed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM public.template_groups tg WHERE tg.id = OLD.group_id) THEN
            RETURN NULL;
        END IF;
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        NEW.group_id    := OLD.group_id;
        NEW.subgroup_id := coalesce(OLD.subgroup_id, NEW.subgroup_id);
    END IF;
    IF NEW.subgroup_id IS NOT NULL THEN
        NEW.name := coalesce((SELECT x.name FROM public.shift_subgroups x WHERE x.id = NEW.subgroup_id), NEW.name);
    END IF;
    RETURN NEW;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_template_subgroup_structure_fixed() FROM PUBLIC, anon;

-- "a" sorts before trg_template_subgroup_rules and *_zz_catalogue_link.
CREATE TRIGGER trg_template_subgroup_a_structure_fixed
    BEFORE INSERT OR UPDATE OR DELETE ON public.template_subgroups
    FOR EACH ROW EXECUTE FUNCTION public.fn_template_subgroup_structure_fixed();

-- A rename in Settings reaches every template that holds the subgroup.
CREATE OR REPLACE FUNCTION public.fn_shift_subgroup_rename_into_templates()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    UPDATE public.template_subgroups SET name = NEW.name
     WHERE subgroup_id = NEW.id AND name IS DISTINCT FROM NEW.name;
    RETURN NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_shift_subgroup_rename_into_templates() FROM PUBLIC, anon;

CREATE TRIGGER trg_shift_subgroup_rename_into_templates
    AFTER UPDATE OF name ON public.shift_subgroups
    FOR EACH ROW WHEN (NEW.name IS DISTINCT FROM OLD.name)
    EXECUTE FUNCTION public.fn_shift_subgroup_rename_into_templates();

UPDATE public.template_subgroups ts SET name = x.name
  FROM public.shift_subgroups x
 WHERE x.id = ts.subgroup_id AND ts.name IS DISTINCT FROM x.name;
