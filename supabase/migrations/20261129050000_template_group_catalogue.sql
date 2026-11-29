-- Dynamic shift groups, phase 5 (database): a template shows its
-- organisation's groups as they are now.
--
-- v_template_full lists every active group of the template's organisation,
-- named and coloured from shift_groups (a rename or recolour in Settings
-- reaches every template), with the Office lock (systemKey) and archived
-- state. A group the template has never stored comes back with the id
-- 'temp-group-<group id>', which the editor already treats as new: saving
-- inserts it with its groupId. Archived groups appear only where the template
-- still holds them. Subgroups carry their list entry (subgroupId) and its
-- current name.
--
-- save_template_full stores the groupId of a newly inserted template group
-- (phase 1's trigger checks it belongs to the template's organisation); one
-- template row per group from here on.
--
-- Built from the repo's latest definitions (view: 20261103104637; function:
-- 20261103104637, equal to live by md5 2026-11-29). CREATE OR REPLACE VIEW
-- resets security_invoker, so it is set again below.

CREATE UNIQUE INDEX template_groups_template_group_key
    ON public.template_groups (template_id, group_id);

CREATE OR REPLACE VIEW public.v_template_full AS
 SELECT id,
    name,
    description,
    status,
    organization_id,
    published_month,
    published_at,
    published_by,
    start_date,
    end_date,
    created_by,
    last_edited_by,
    version,
    created_at,
    updated_at,
    is_base_template,
    department_id,
    sub_department_id,
    ( SELECT count(*) AS count
           FROM roster_template_batches rtb
          WHERE rtb.template_id = t.id) AS applied_count,
    COALESCE(( SELECT json_agg(json_build_object(
                'id', COALESCE(tg.id::text, 'temp-group-' || g.id::text),
                'groupId', g.id,
                'name', g.name,
                'description', tg.description,
                'color', g.color,
                'icon', tg.icon,
                'sortOrder', g.sort_order,
                'systemKey', g.system_key,
                'archived', g.archived_at IS NOT NULL,
                'subGroups', ( SELECT COALESCE(json_agg(json_build_object(
                        'id', tsg.id,
                        'subgroupId', tsg.subgroup_id,
                        'name', COALESCE(x.name, tsg.name),
                        'description', tsg.description,
                        'sortOrder', tsg.sort_order,
                        'systemKey', x.system_key,
                        'archived', x.archived_at IS NOT NULL,
                        'shifts', ( SELECT COALESCE(json_agg(json_build_object('id', s.id, 'name', COALESCE(s.name, s.role_name), 'roleId', s.role_id, 'roleName', s.role_name, 'remunerationLevelId', NULL::uuid, 'remunerationLevel', s.remuneration_level, 'remunerationLevelName', s.remuneration_level_name, 'startTime', to_char(s.start_time::interval, 'HH24:MI'::text), 'endTime', to_char(s.end_time::interval, 'HH24:MI'::text), 'paidBreakDuration', COALESCE(s.paid_break_minutes, 0), 'unpaidBreakDuration', COALESCE(s.unpaid_break_minutes, 0), 'breakStart', to_char(s.break_start::interval, 'HH24:MI'::text), 'breakEnd', to_char(s.break_end::interval, 'HH24:MI'::text), 'unpaidBreaks', COALESCE(s.unpaid_breaks, '[]'::jsonb), 'skills', COALESCE(s.required_skills, ARRAY[]::text[]), 'licenses', COALESCE(s.required_licenses, ARRAY[]::text[]), 'siteTags', COALESCE(s.site_tags, ARRAY[]::text[]), 'eventTags', COALESCE(s.event_tags, ARRAY[]::text[]), 'notes', s.notes, 'netLength', s.net_length_hours, 'sortOrder', s.sort_order, 'dayOfWeek', s.day_of_week, 'targetEmploymentType', s.target_employment_type, 'targetRequiresFlexible', s.target_requires_flexible) ORDER BY s.sort_order, s.start_time), '[]'::json) AS "coalesce"
                           FROM template_shifts s
                          WHERE s.subgroup_id = tsg.id)) ORDER BY tsg.sort_order), '[]'::json)
                   FROM template_subgroups tsg
                   LEFT JOIN shift_subgroups x ON x.id = tsg.subgroup_id
                  WHERE tsg.group_id = tg.id)
            ) ORDER BY g.sort_order, g.name)
           FROM shift_groups g
           LEFT JOIN template_groups tg ON tg.template_id = t.id AND tg.group_id = g.id
          WHERE g.organization_id = t.organization_id
            AND (g.archived_at IS NULL OR tg.id IS NOT NULL)), '[]'::json) AS groups
   FROM roster_templates t;

ALTER VIEW public.v_template_full SET (security_invoker = true);

-- save_template_full: a newly inserted template group keeps its groupId.
CREATE OR REPLACE FUNCTION public.save_template_full(
  p_template_id uuid,
  p_expected_version integer,
  p_name text,
  p_description text,
  p_groups jsonb,
  p_user_id uuid
)
RETURNS TABLE(success boolean, new_version integer, error_message text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_current_version integer;
    v_new_version integer;
    v_group jsonb;
    v_subgroup jsonb;
    v_shift jsonb;
    v_group_id uuid;
    v_subgroup_id uuid;
    v_shift_id uuid;
    v_existing_group_ids uuid[] := '{}';
    v_existing_subgroup_ids uuid[] := '{}';
    v_existing_shift_ids uuid[] := '{}';
BEGIN
  PERFORM public.sm_require_template_edit(p_template_id);
    SELECT version INTO v_current_version
    FROM roster_templates
    WHERE id = p_template_id;

    IF v_current_version IS NULL THEN
        RETURN QUERY SELECT false, NULL::integer, 'Template not found'::text;
        RETURN;
    END IF;

    IF v_current_version != p_expected_version THEN
        RETURN QUERY SELECT false, v_current_version, 'Version mismatch - template has been modified'::text;
        RETURN;
    END IF;

    v_new_version := v_current_version + 1;
    UPDATE roster_templates
    SET
        name = p_name,
        description = NULLIF(p_description, ''),
        version = v_new_version,
        updated_at = now(),
        last_edited_by = p_user_id
    WHERE id = p_template_id;

    FOR v_group IN SELECT * FROM jsonb_array_elements(p_groups)
    LOOP
        v_group_id := NULL;
        IF (v_group->>'id') IS NOT NULL AND (v_group->>'id') NOT LIKE 'temp-%' THEN
            BEGIN
                v_group_id := (v_group->>'id')::uuid;
            EXCEPTION WHEN OTHERS THEN
                v_group_id := NULL;
            END;
        END IF;

        IF v_group_id IS NOT NULL THEN
            UPDATE template_groups
            SET
                name = v_group->>'name',
                description = v_group->>'description',
                color = COALESCE(v_group->>'color', '#3b82f6'),
                icon = v_group->>'icon',
                sort_order = COALESCE((v_group->>'sortOrder')::integer, 0)
            WHERE id = v_group_id;

            v_existing_group_ids := array_append(v_existing_group_ids, v_group_id);
        ELSE
            INSERT INTO template_groups (template_id, group_id, name, description, color, icon, sort_order)
            VALUES (
                p_template_id,
                NULLIF(v_group->>'groupId', '')::uuid,
                v_group->>'name',
                v_group->>'description',
                COALESCE(v_group->>'color', '#3b82f6'),
                v_group->>'icon',
                COALESCE((v_group->>'sortOrder')::integer, 0)
            )
            RETURNING id INTO v_group_id;

            v_existing_group_ids := array_append(v_existing_group_ids, v_group_id);
        END IF;

        IF (v_group->'subGroups') IS NOT NULL THEN
            FOR v_subgroup IN SELECT * FROM jsonb_array_elements(v_group->'subGroups')
            LOOP
                v_subgroup_id := NULL;
                IF (v_subgroup->>'id') IS NOT NULL AND (v_subgroup->>'id') NOT LIKE 'temp-%' THEN
                    BEGIN
                        v_subgroup_id := (v_subgroup->>'id')::uuid;
                    EXCEPTION WHEN OTHERS THEN
                        v_subgroup_id := NULL;
                    END;
                END IF;

                IF v_subgroup_id IS NOT NULL THEN
                    UPDATE template_subgroups
                    SET
                        name = v_subgroup->>'name',
                        description = v_subgroup->>'description',
                        sort_order = COALESCE((v_subgroup->>'sortOrder')::integer, 0)
                    WHERE id = v_subgroup_id;

                    v_existing_subgroup_ids := array_append(v_existing_subgroup_ids, v_subgroup_id);
                ELSE
                    INSERT INTO template_subgroups (group_id, name, description, sort_order)
                    VALUES (
                        v_group_id,
                        v_subgroup->>'name',
                        v_subgroup->>'description',
                        COALESCE((v_subgroup->>'sortOrder')::integer, 0)
                    )
                    RETURNING id INTO v_subgroup_id;

                    v_existing_subgroup_ids := array_append(v_existing_subgroup_ids, v_subgroup_id);
                END IF;

                IF (v_subgroup->'shifts') IS NOT NULL THEN
                    FOR v_shift IN SELECT * FROM jsonb_array_elements(v_subgroup->'shifts')
                    LOOP
                        v_shift_id := NULL;
                        IF (v_shift->>'id') IS NOT NULL AND (v_shift->>'id') NOT LIKE 'temp-%' THEN
                            BEGIN
                                v_shift_id := (v_shift->>'id')::uuid;
                            EXCEPTION WHEN OTHERS THEN
                                v_shift_id := NULL;
                            END;
                        END IF;

                        IF v_shift_id IS NOT NULL THEN
                            UPDATE template_shifts
                            SET
                                name = v_shift->>'name',
                                role_id = NULLIF(v_shift->>'roleId', '')::uuid,
                                role_name = v_shift->>'roleName',
                                remuneration_level = NULLIF(v_shift->>'remunerationLevel', '')::smallint,
                                remuneration_level_name = v_shift->>'remunerationLevelName',
                                start_time = (v_shift->>'startTime')::time,
                                end_time = (v_shift->>'endTime')::time,
                                paid_break_minutes = COALESCE((v_shift->>'paidBreakDuration')::integer, 0),
                                unpaid_break_minutes = COALESCE((v_shift->>'unpaidBreakDuration')::integer, 0),
                                break_start = NULLIF(v_shift->>'breakStart', '')::time,
                                break_end = NULLIF(v_shift->>'breakEnd', '')::time,
                                unpaid_breaks = CASE
                                    WHEN v_shift ? 'unpaidBreaks' AND jsonb_typeof(v_shift->'unpaidBreaks') = 'array'
                                    THEN v_shift->'unpaidBreaks'
                                    ELSE template_shifts.unpaid_breaks
                                END,
                                required_skills = COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'skills') t(x)),
                                    '{}'
                                ),
                                required_licenses = COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'licenses') t(x)),
                                    '{}'
                                ),
                                site_tags = COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'siteTags') t(x)),
                                    '{}'
                                ),
                                event_tags = COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'eventTags') t(x)),
                                    '{}'
                                ),
                                notes = v_shift->>'notes',
                                sort_order = COALESCE((v_shift->>'sortOrder')::integer, 0),
                                day_of_week = (v_shift->>'dayOfWeek')::integer,
                                target_employment_type = COALESCE(
                                    NULLIF(v_shift->>'targetEmploymentType', ''),
                                    template_shifts.target_employment_type
                                ),
                                target_requires_flexible = COALESCE(
                                    (v_shift->>'targetRequiresFlexible')::boolean,
                                    template_shifts.target_requires_flexible
                                )
                            WHERE id = v_shift_id;

                            v_existing_shift_ids := array_append(v_existing_shift_ids, v_shift_id);
                        ELSE
                            INSERT INTO template_shifts (
                                subgroup_id,
                                name,
                                role_id,
                                role_name,
                                remuneration_level,
                                remuneration_level_name,
                                start_time,
                                end_time,
                                paid_break_minutes,
                                unpaid_break_minutes,
                                break_start,
                                break_end,
                                unpaid_breaks,
                                required_skills,
                                required_licenses,
                                site_tags,
                                event_tags,
                                notes,
                                sort_order,
                                day_of_week,
                                target_employment_type,
                                target_requires_flexible
                            )
                            VALUES (
                                v_subgroup_id,
                                v_shift->>'name',
                                NULLIF(v_shift->>'roleId', '')::uuid,
                                v_shift->>'roleName',
                                NULLIF(v_shift->>'remunerationLevel', '')::smallint,
                                v_shift->>'remunerationLevelName',
                                (v_shift->>'startTime')::time,
                                (v_shift->>'endTime')::time,
                                COALESCE((v_shift->>'paidBreakDuration')::integer, 0),
                                COALESCE((v_shift->>'unpaidBreakDuration')::integer, 0),
                                NULLIF(v_shift->>'breakStart', '')::time,
                                NULLIF(v_shift->>'breakEnd', '')::time,
                                CASE
                                    WHEN v_shift ? 'unpaidBreaks' AND jsonb_typeof(v_shift->'unpaidBreaks') = 'array'
                                    THEN v_shift->'unpaidBreaks'
                                    ELSE '[]'::jsonb
                                END,
                                COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'skills') t(x)),
                                    '{}'
                                ),
                                COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'licenses') t(x)),
                                    '{}'
                                ),
                                COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'siteTags') t(x)),
                                    '{}'
                                ),
                                COALESCE(
                                    (SELECT array_agg(x) FROM jsonb_array_elements_text(v_shift->'eventTags') t(x)),
                                    '{}'
                                ),
                                v_shift->>'notes',
                                COALESCE((v_shift->>'sortOrder')::integer, 0),
                                (v_shift->>'dayOfWeek')::integer,
                                NULLIF(v_shift->>'targetEmploymentType', ''),
                                COALESCE((v_shift->>'targetRequiresFlexible')::boolean, false)
                            )
                            RETURNING id INTO v_shift_id;

                            v_existing_shift_ids := array_append(v_existing_shift_ids, v_shift_id);
                        END IF;
                    END LOOP;
                END IF;

                DELETE FROM template_shifts
                WHERE subgroup_id = v_subgroup_id
                AND id != ALL(v_existing_shift_ids);
            END LOOP;
        END IF;

        DELETE FROM template_subgroups
        WHERE group_id = v_group_id
        AND id != ALL(v_existing_subgroup_ids);
    END LOOP;

    DELETE FROM template_groups
    WHERE template_id = p_template_id
    AND id != ALL(v_existing_group_ids);

    RETURN QUERY SELECT true, v_new_version, NULL::text;
END;
$function$;
