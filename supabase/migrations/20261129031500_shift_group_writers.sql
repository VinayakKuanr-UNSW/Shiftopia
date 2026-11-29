-- Dynamic shift groups, phase 2 (database): every writer and reader of a
-- shift's place uses the lists (shift_groups / shift_subgroups) instead of
-- per-day rosters. A shift is placed by subgroup_id + its own date; nothing
-- here creates a roster, a roster group or a roster subgroup any more.
--
-- Old columns stay readable until phase 8 drops them: shifts.roster_id,
-- roster_subgroup_id and shift_group_id become optional and unvalidated. A
-- caller still writing roster_subgroup_id is linked by phase 1's
-- trg_000_shift_subgroup_link, so the old screens keep working until the
-- new client ships with this migration.
--
-- Rewritten from the repo's latest definitions, all confirmed equal to live
-- (md5(prosrc), 2026-11-29). Big bodies are edited by exact single-match
-- replacement (scratchpad build_phase2.py), small ones are written out.
--
-- Also fixed here (docs/things-we-flag.md): template apply/preview used
-- Sydney time for every organisation (#1); get_roster_summary was EXECUTE-able
-- by anon (#5).

-- ── 1. A shift no longer needs a roster ─────────────────────────────────────
ALTER TABLE public.shifts ALTER COLUMN roster_id DROP NOT NULL;
ALTER TABLE public.shifts ALTER COLUMN roster_subgroup_id DROP NOT NULL;

-- "Already applied" is per sub-department, day and template shift (was per
-- roster, which was the same thing while rosters were one sub-department-day).
CREATE UNIQUE INDEX shifts_template_instance_day_key
    ON public.shifts (sub_department_id, shift_date, template_instance_id)
    WHERE template_instance_id IS NOT NULL;

-- Bucket View reads by (organisation, day, subgroup); the old covering index
-- keyed roster_subgroup_id and goes in phase 8.
CREATE INDEX idx_shifts_summary_by_subgroup
    ON public.shifts (organization_id, shift_date, subgroup_id)
    INCLUDE (assigned_employee_id, lifecycle_status, is_cancelled, net_length_minutes);

-- ── 2. Placement: the subgroup decides, and the scope must hold together ────
CREATE OR REPLACE FUNCTION public.fn_shift_placement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF TG_OP = 'UPDATE'
       AND OLD.subgroup_id       IS NOT DISTINCT FROM NEW.subgroup_id
       AND OLD.organization_id   IS NOT DISTINCT FROM NEW.organization_id
       AND OLD.department_id     IS NOT DISTINCT FROM NEW.department_id
       AND OLD.sub_department_id IS NOT DISTINCT FROM NEW.sub_department_id THEN
        RETURN NEW;
    END IF;

    IF NEW.subgroup_id IS NULL THEN
        RAISE EXCEPTION 'A shift needs a subgroup.'
            USING ERRCODE = 'check_violation', HINT = 'NO_SUBGROUP';
    END IF;

    -- The subgroup key already ties subgroup, organisation and sub-department
    -- together; this ties in the department.
    IF NOT EXISTS (SELECT 1
                     FROM public.sub_departments s
                     JOIN public.departments d ON d.id = s.department_id
                    WHERE s.id = NEW.sub_department_id
                      AND d.id = NEW.department_id
                      AND d.organization_id = NEW.organization_id) THEN
        RAISE EXCEPTION 'The shift''s sub-department is not in its department and organisation.'
            USING ERRCODE = 'check_violation', HINT = 'ROSTER_SCOPE_MISMATCH';
    END IF;

    IF (TG_OP = 'INSERT' OR NEW.subgroup_id IS DISTINCT FROM OLD.subgroup_id)
       AND EXISTS (SELECT 1 FROM public.shift_subgroups x
                     JOIN public.shift_groups g ON g.id = x.group_id
                    WHERE x.id = NEW.subgroup_id
                      AND (x.archived_at IS NOT NULL OR g.archived_at IS NOT NULL)) THEN
        RAISE EXCEPTION 'That subgroup is archived. Restore it, or choose another, to put shifts in it.'
            USING ERRCODE = 'check_violation', HINT = 'SUBGROUP_ARCHIVED';
    END IF;

    RETURN NEW;
END;
$function$;

DROP TRIGGER trg_shift_placement ON public.shifts;
CREATE TRIGGER trg_shift_placement
    BEFORE INSERT OR UPDATE OF subgroup_id, organization_id, department_id, sub_department_id
    ON public.shifts
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_placement();

-- ── 3. Office (the locked system group) holds full-time shifts only ─────────
CREATE OR REPLACE FUNCTION public.fn_shift_office_is_ft_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_is_office boolean;
BEGIN
    SELECT g.system_key IS NOT DISTINCT FROM 'office' INTO v_is_office
      FROM public.shift_subgroups x
      JOIN public.shift_groups g ON g.id = x.group_id
     WHERE x.id = NEW.subgroup_id;
    IF coalesce(v_is_office, false)
       AND NEW.target_employment_type IS DISTINCT FROM 'FT' THEN
        RAISE EXCEPTION
            'The Office group holds full-time shifts only (target_employment_type = %).',
            COALESCE(NEW.target_employment_type, 'NULL')
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.target_employment_type = 'FT' AND NOT coalesce(v_is_office, false) THEN
        RAISE EXCEPTION 'Full-time shifts belong in the Office group only.'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER trg_shift_z_office_is_ft_only ON public.shifts;
CREATE TRIGGER trg_shift_z_office_is_ft_only
    BEFORE INSERT OR UPDATE OF subgroup_id, target_employment_type
    ON public.shifts
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_office_is_ft_only();

CREATE OR REPLACE FUNCTION public.fn_template_shift_office_is_ft_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_is_office boolean;
BEGIN
    SELECT g.system_key IS NOT DISTINCT FROM 'office'
      INTO v_is_office
      FROM template_subgroups sg
      JOIN template_groups tg ON tg.id = sg.group_id
      JOIN shift_groups g     ON g.id = tg.group_id
     WHERE sg.id = NEW.subgroup_id;
    IF coalesce(v_is_office, false)
       AND NEW.target_employment_type IS DISTINCT FROM 'FT' THEN
        RAISE EXCEPTION
            'The Office group holds full-time shifts only (target_employment_type = %).',
            COALESCE(NEW.target_employment_type, 'NULL')
            USING ERRCODE = 'check_violation';
    END IF;
    IF NOT coalesce(v_is_office, false)
       AND NEW.target_employment_type = 'FT' THEN
        RAISE EXCEPTION
            'Full-time shifts belong in the Office group only.'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- ── 4. Permission scope comes from the subgroup when one is given ───────────
CREATE OR REPLACE FUNCTION public.sm_require_shift_data_action(p_shift_data jsonb, p_action text)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_roster uuid; v_org uuid; v_dept uuid; v_sub uuid;
BEGIN
  IF public.sm_request_is_system() THEN RETURN; END IF;
  IF NULLIF(p_shift_data->>'subgroup_id', '') IS NOT NULL THEN
    -- The subgroup is authoritative: the shift is created where it lives.
    SELECT x.organization_id, s.department_id, x.sub_department_id INTO v_org, v_dept, v_sub
      FROM public.shift_subgroups x
      JOIN public.sub_departments s ON s.id = x.sub_department_id
     WHERE x.id = (p_shift_data->>'subgroup_id')::uuid;
  ELSE
    v_roster := NULLIF(p_shift_data->>'roster_id', '')::uuid;
    IF v_roster IS NULL AND NULLIF(p_shift_data->>'roster_subgroup_id', '') IS NOT NULL THEN
      SELECT g.roster_id INTO v_roster
        FROM public.roster_subgroups sg JOIN public.roster_groups g ON g.id = sg.roster_group_id
       WHERE sg.id = (p_shift_data->>'roster_subgroup_id')::uuid;
    END IF;
    IF v_roster IS NOT NULL THEN
      SELECT organization_id, department_id, sub_department_id INTO v_org, v_dept, v_sub
        FROM public.rosters WHERE id = v_roster;
    END IF;
  END IF;
  v_org  := COALESCE(v_org,  NULLIF(p_shift_data->>'organization_id', '')::uuid);
  v_dept := COALESCE(v_dept, NULLIF(p_shift_data->>'department_id', '')::uuid);
  v_sub  := COALESCE(v_sub,  NULLIF(p_shift_data->>'sub_department_id', '')::uuid);
  PERFORM public.sm_require_scope(p_action, v_org, v_dept, v_sub);
END;
$function$;

-- ── 5. Moving a shift: by subgroup (new) or the old roster params ───────────
DROP FUNCTION public.sm_move_shift(uuid, text, text, uuid, uuid, date, uuid);
CREATE FUNCTION public.sm_move_shift(
    p_shift_id uuid,
    p_group_type text DEFAULT NULL::text,
    p_sub_group_name text DEFAULT NULL::text,
    p_shift_group_id uuid DEFAULT NULL::uuid,
    p_roster_subgroup_id uuid DEFAULT NULL::uuid,
    p_shift_date date DEFAULT NULL::date,
    p_user_id uuid DEFAULT NULL::uuid,
    p_subgroup_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.sm_require_shift_action(p_shift_id, 'shift.edit');
  UPDATE shifts SET
      subgroup_id        = COALESCE(p_subgroup_id, subgroup_id),
      -- a subgroup move leaves the per-day roster columns behind (phase 8 drops them)
      shift_group_id     = CASE WHEN p_subgroup_id IS NOT NULL THEN NULL ELSE p_shift_group_id END,
      roster_subgroup_id = CASE WHEN p_subgroup_id IS NOT NULL THEN NULL ELSE p_roster_subgroup_id END,
      roster_id          = CASE WHEN p_subgroup_id IS NOT NULL THEN NULL ELSE roster_id END,
      shift_date         = COALESCE(p_shift_date, shift_date),
      updated_at         = NOW(),
      last_modified_by   = p_user_id
  WHERE id = p_shift_id;
  IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Shift not found or already deleted');
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.sm_move_shift(uuid, text, text, uuid, uuid, date, uuid, uuid)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sm_move_shift(uuid, text, text, uuid, uuid, date, uuid, uuid)
    TO authenticated, service_role;

-- ── 6. Bucket View: one cell per day and list subgroup, with its group ──────
DROP FUNCTION public.get_roster_summary(uuid, date, date, uuid[], uuid[]);
CREATE FUNCTION public.get_roster_summary(
    p_organization_id uuid, p_start_date date, p_end_date date,
    p_department_ids uuid[] DEFAULT NULL::uuid[], p_sub_department_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(shift_date date, group_id uuid, group_name text, group_color text, group_sort integer,
               subgroup_id uuid, sub_group_name text, subgroup_sort integer,
               total_shifts integer, assigned_shifts integer, open_shifts integer,
               published_shifts integer, draft_shifts integer, cancelled_shifts integer,
               total_net_minutes bigint, unique_employees integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'hr'
AS $function$
  SELECT
    s.shift_date,
    g.id, g.name, g.color, g.sort_order,
    x.id, x.name, x.sort_order,
    COUNT(*)::int                                                   AS total_shifts,
    COUNT(*) FILTER (WHERE s.assigned_employee_id IS NOT NULL)::int AS assigned_shifts,
    COUNT(*) FILTER (WHERE s.assigned_employee_id IS NULL)::int     AS open_shifts,
    COUNT(*) FILTER (WHERE s.lifecycle_status IN ('Published', 'InProgress', 'Completed'))::int AS published_shifts,
    COUNT(*) FILTER (WHERE s.lifecycle_status = 'Draft')::int       AS draft_shifts,
    COUNT(*) FILTER (WHERE s.is_cancelled)::int                     AS cancelled_shifts,
    COALESCE(SUM(s.net_length_minutes), 0)::bigint                  AS total_net_minutes,
    COUNT(DISTINCT s.assigned_employee_id)::int                     AS unique_employees
  FROM public.shifts s
  JOIN public.shift_subgroups x ON x.id = s.subgroup_id
  JOIN public.shift_groups g    ON g.id = x.group_id
  WHERE s.organization_id = p_organization_id
    AND s.shift_date BETWEEN p_start_date AND p_end_date
    AND (p_department_ids IS NULL OR s.department_id = ANY(p_department_ids))
    AND (p_sub_department_ids IS NULL OR s.sub_department_id = ANY(p_sub_department_ids))
  GROUP BY s.shift_date, g.id, g.name, g.color, g.sort_order, x.id, x.name, x.sort_order
  ORDER BY s.shift_date, g.sort_order, g.name, x.sort_order, x.name;
$function$;
REVOKE ALL ON FUNCTION public.get_roster_summary(uuid, date, date, uuid[], uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_roster_summary(uuid, date, date, uuid[], uuid[])
    TO authenticated, service_role;

-- ── 7. A new template starts with the organisation's active groups ──────────
CREATE OR REPLACE FUNCTION public.fn_seed_fixed_template_groups()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'hr'
AS $function$
BEGIN
    INSERT INTO public.template_groups (template_id, group_id, name, color, sort_order)
    SELECT NEW.id, g.id, g.name, g.color, g.sort_order
      FROM public.shift_groups g
     WHERE g.organization_id = NEW.organization_id AND g.archived_at IS NULL;
    -- Office holds its one fixed subgroup, Administration, as on the calendar.
    INSERT INTO public.template_subgroups (group_id, subgroup_id, name, sort_order)
    SELECT tg.id, x.id, x.name, 0
      FROM public.template_groups tg
      JOIN public.shift_groups g    ON g.id = tg.group_id AND g.system_key = 'office'
      JOIN public.shift_subgroups x ON x.group_id = g.id
                                   AND x.sub_department_id = NEW.sub_department_id
                                   AND x.system_key = 'administration'
     WHERE tg.template_id = NEW.id;
    RETURN NEW;
END;
$function$;

-- ── 8. Rewritten from the latest definitions (generated) ────────────────────
-- sm_create_shift: a shift can be created into a subgroup directly (subgroup_id); a roster is no longer required.
CREATE OR REPLACE FUNCTION public.sm_create_shift(p_shift_data jsonb, p_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_shift_id uuid;
    v_roster_id uuid;
    v_roster_subgroup_id uuid;
    v_shift_group_id uuid;
    v_sub_group_name text;
    v_subgroup_id uuid;
    v_creation_source text;
    v_assignment_source text;
    v_unpaid_breaks jsonb;
BEGIN
  PERFORM public.sm_require_shift_data_action(p_shift_data, 'shift.create');
  IF NOT public.sm_request_is_system() THEN
    p_user_id := auth.uid();
  END IF;
    v_roster_id          := (p_shift_data->>'roster_id')::uuid;
    v_roster_subgroup_id := (p_shift_data->>'roster_subgroup_id')::uuid;
    v_shift_group_id     := (p_shift_data->>'shift_group_id')::uuid;
    v_sub_group_name     := p_shift_data->>'sub_group_name';
    v_subgroup_id        := NULLIF(p_shift_data->>'subgroup_id', '')::uuid;

    v_creation_source := COALESCE(
        p_shift_data->>'creation_source',
        CASE WHEN COALESCE((p_shift_data->>'is_from_template')::boolean, false) THEN 'template' ELSE 'manual' END
    );

    v_assignment_source := CASE
        WHEN (p_shift_data->>'assigned_employee_id') IS NOT NULL
        THEN COALESCE(p_shift_data->>'assignment_source', 'direct')
        ELSE NULL
    END;

    IF v_roster_id IS NULL AND v_subgroup_id IS NULL THEN
        RAISE EXCEPTION 'A shift needs a subgroup (subgroup_id).' USING ERRCODE = 'check_violation', HINT = 'NO_SUBGROUP';
    END IF;

    IF v_subgroup_id IS NULL AND v_roster_subgroup_id IS NULL AND v_shift_group_id IS NOT NULL AND v_sub_group_name IS NOT NULL THEN
        SELECT id INTO v_roster_subgroup_id
        FROM roster_subgroups
        WHERE roster_group_id = v_shift_group_id
          AND (LOWER(name) = LOWER(v_sub_group_name)
               OR LOWER(name) = LOWER(REPLACE(v_sub_group_name, '_', ' ')))
        LIMIT 1;

        IF v_roster_subgroup_id IS NULL THEN
            INSERT INTO public.roster_subgroups (
                roster_group_id,
                name,
                sort_order
            ) VALUES (
                v_shift_group_id,
                v_sub_group_name,
                999
            )
            RETURNING id INTO v_roster_subgroup_id;
        END IF;
    END IF;

    v_unpaid_breaks := CASE
        WHEN p_shift_data ? 'unpaid_breaks' AND jsonb_typeof(p_shift_data->'unpaid_breaks') = 'array'
        THEN p_shift_data->'unpaid_breaks'
        ELSE '[]'::jsonb
    END;

    PERFORM set_config('app.audit.via_gateway', '1', true);

    INSERT INTO shifts (
        roster_id, department_id, shift_date, start_time, end_time,
        organization_id, sub_department_id, display_order,
        shift_group_id, roster_subgroup_id, subgroup_id, role_id,
        paid_break_minutes, unpaid_break_minutes, break_start, break_end, unpaid_breaks, timezone,
        assigned_employee_id, required_skills, required_licenses, event_ids, tags, notes,
        template_id, is_from_template, template_instance_id,
        lifecycle_status, created_by_user_id, creation_source,
        target_employment_type, target_requires_flexible, is_training,
        created_at, updated_at
    ) VALUES (
        v_roster_id,
        (p_shift_data->>'department_id')::uuid,
        (p_shift_data->>'shift_date')::date,
        (p_shift_data->>'start_time')::time,
        (p_shift_data->>'end_time')::time,
        (p_shift_data->>'organization_id')::uuid,
        (p_shift_data->>'sub_department_id')::uuid,
        COALESCE((p_shift_data->>'display_order')::integer, 0),
        v_shift_group_id,
        v_roster_subgroup_id,
        v_subgroup_id,
        (p_shift_data->>'role_id')::uuid,
        COALESCE((p_shift_data->>'paid_break_minutes')::integer, 0),
        COALESCE((p_shift_data->>'unpaid_break_minutes')::integer, 0),
        NULLIF(p_shift_data->>'break_start', '')::time,
        NULLIF(p_shift_data->>'break_end', '')::time,
        v_unpaid_breaks,
        COALESCE(p_shift_data->>'timezone', 'Australia/Sydney'),
        (p_shift_data->>'assigned_employee_id')::uuid,
        COALESCE(p_shift_data->'required_skills', '[]'::jsonb),
        COALESCE(p_shift_data->'required_licenses', '[]'::jsonb),
        COALESCE(p_shift_data->'event_ids', '[]'::jsonb),
        COALESCE(p_shift_data->'tags', '[]'::jsonb),
        p_shift_data->>'notes',
        (p_shift_data->>'template_id')::uuid,
        COALESCE((p_shift_data->>'is_from_template')::boolean, false),
        (p_shift_data->>'template_instance_id')::uuid,
        'Draft'::shift_lifecycle,
        p_user_id,
        v_creation_source,
        NULLIF(p_shift_data->>'target_employment_type', ''),
        COALESCE((p_shift_data->>'target_requires_flexible')::boolean, false),
        COALESCE((p_shift_data->>'is_training')::boolean, false),
        NOW(), NOW()
    )
    RETURNING id INTO v_shift_id;

    PERFORM set_config('app.audit.via_gateway', '0', true);

    INSERT INTO public.shift_events (
        shift_id, employee_id, actor_id, event_type, metadata, actor_role, domain
    ) VALUES (
        v_shift_id,
        (p_shift_data->>'assigned_employee_id')::uuid,
        p_user_id,
        'OP_APPLIED'::public.shift_event_type,
        jsonb_build_object(
            'op', 'create',
            'domain', 'lifecycle',
            'from_state', NULL,
            'to_state', CASE WHEN (p_shift_data->>'assigned_employee_id') IS NOT NULL THEN 'S2' ELSE 'S1' END,
            'source', 'sm_create_shift',
            'creation_source', v_creation_source,
            'assigned_employee_id', (p_shift_data->>'assigned_employee_id')::uuid,
            'assignment_source', v_assignment_source
        ),
        CASE WHEN p_user_id IS NULL THEN 'system' ELSE 'manager' END,
        'lifecycle'
    );

    RETURN v_shift_id;
END;
$function$;

-- Gateway edit: subgroup_id is an editable field. Setting it clears the per-day roster columns, which phase 8 drops.
CREATE OR REPLACE FUNCTION public._apply_shift_op_write(
    p_shift_id uuid,
    p_op text,
    p_payload jsonb,
    p_actor uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'internal'
AS $function$
DECLARE
  v_cur            RECORD;
  v_winner         uuid;
  v_emp            uuid;
  v_swap           public.shift_swaps%ROWTYPE;
  v_edit_state     text;
  v_new_emp        uuid;
  v_do_assign      boolean := false;
  v_do_unassign    boolean := false;
  v_assign_src     text;
  v_breach_rule    text;
  v_breach_details text;
  v_offer_deadline timestamptz;
BEGIN
  SELECT * INTO v_cur FROM public.shifts WHERE id = p_shift_id;

  IF p_op = 'assign' THEN
    v_emp := NULLIF(p_payload->>'employee_id', '')::uuid;
    IF v_emp IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'MISSING_EMPLOYEE_ID');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_emp::text));

    SELECT rule_id, details INTO v_breach_rule, v_breach_details
      FROM internal.eba_check_assignment(p_shift_id, v_emp) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
     WHERE tier = 'BLOCKING'
     ORDER BY c.eba_ord
     LIMIT 1;

    IF v_breach_rule IS NOT NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
    END IF;

    UPDATE public.shifts SET
      assigned_employee_id = v_emp,
      assigned_at          = NOW(),
      assignment_status    = 'assigned'::public.shift_assignment_status,
      assignment_outcome   = CASE WHEN lifecycle_status = 'Published'
                                  THEN 'confirmed'::public.shift_assignment_outcome
                                  ELSE assignment_outcome END,
      bidding_status       = CASE WHEN lifecycle_status = 'Published'
                                  THEN 'not_on_bidding'::public.shift_bidding_status
                                  ELSE bidding_status END,
      last_modified_by     = p_actor,
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'unassign' THEN
    IF v_cur.assigned_employee_id IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'ALREADY_UNASSIGNED');
    END IF;

    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'none'::public.shift_fulfillment_status,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Unassigned via shift gateway'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'publish' THEN
    -- the same rules as sm_bulk_publish_shifts: nothing publishes once started,
    -- and full-time shifts are confirmed directly, never offered or bid on
    IF COALESCE(v_cur.start_at, (v_cur.shift_date::text || ' ' || v_cur.start_time::text)::timestamp AT TIME ZONE COALESCE(v_cur.timezone, 'Australia/Sydney')) <= now() THEN
      RETURN jsonb_build_object('applied', false, 'note', 'SHIFT_STARTED');
    END IF;
    IF v_cur.target_employment_type = 'FT' AND v_cur.assigned_employee_id IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'FT_NEEDS_ASSIGNEE');
    END IF;

    IF v_cur.assigned_employee_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_cur.assigned_employee_id::text));

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(p_shift_id, v_cur.assigned_employee_id) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;

      IF v_cur.target_employment_type = 'FT' THEN
        UPDATE public.shifts SET
          lifecycle_status   = 'Published'::public.shift_lifecycle,
          fulfillment_status = 'scheduled'::public.shift_fulfillment_status,
          assignment_outcome = 'confirmed'::public.shift_assignment_outcome,
          offer_expires_at   = NULL,
          bidding_status     = 'not_on_bidding'::public.shift_bidding_status,
          published_at       = NOW(),
          last_modified_by   = p_actor,
          updated_at         = NOW()
        WHERE id = p_shift_id;
        RETURN jsonb_build_object('applied', true);
      END IF;

      -- Standard S3 Offer flow for all assigned non-FT shifts.
      -- Expiry uses Tiered Formula B with guaranteed bidding reserves.
      v_offer_deadline := public.fn_calculate_offer_deadline(
        COALESCE(
          v_cur.start_at,
          (v_cur.shift_date::text || ' ' || v_cur.start_time::text)::timestamp AT TIME ZONE COALESCE(v_cur.timezone, 'Australia/Sydney')
        ),
        NOW()
      );

      INSERT INTO public.shift_offers (shift_id, employee_id, status, offer_expires_at)
      VALUES (p_shift_id, v_cur.assigned_employee_id, 'Pending', v_offer_deadline)
      ON CONFLICT (shift_id, employee_id) DO UPDATE
        SET offer_expires_at = EXCLUDED.offer_expires_at,
            status           = 'Pending',
            updated_at       = NOW();

      UPDATE public.shifts SET
        lifecycle_status       = 'Published'::public.shift_lifecycle,
        fulfillment_status     = 'offered'::public.shift_fulfillment_status,
        assignment_outcome     = NULL,
        offer_expires_at       = v_offer_deadline,
        bidding_status         = 'not_on_bidding'::public.shift_bidding_status,
        published_at           = NOW(),
        last_modified_by       = p_actor,
        updated_at             = NOW()
      WHERE id = p_shift_id;
    ELSE
      -- Unassigned shifts open for open bidding up to kickoff.
      UPDATE public.shifts SET
        lifecycle_status     = 'Published'::public.shift_lifecycle,
        fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
        bidding_status       = 'on_bidding'::public.shift_bidding_status,
        published_at         = NOW(),
        last_modified_by     = p_actor,
        updated_at           = NOW()
      WHERE id = p_shift_id;
    END IF;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'unpublish' THEN
    -- see sm_unpublish_shift: no unpublish once the shift has started
    IF COALESCE(v_cur.start_at, (v_cur.shift_date::text || ' ' || v_cur.start_time::text)::timestamp AT TIME ZONE COALESCE(v_cur.timezone, 'Australia/Sydney')) <= now() THEN
      RETURN jsonb_build_object('applied', false, 'note', 'SHIFT_STARTED');
    END IF;

    UPDATE public.shift_offers SET status = 'cancelled', updated_at = NOW()
    WHERE shift_id = p_shift_id AND status = 'pending';

    UPDATE public.shifts SET
      lifecycle_status     = 'Draft'::public.shift_lifecycle,
      fulfillment_status   = 'none'::public.shift_fulfillment_status,
      assignment_outcome   = NULL,
      bidding_status       = 'not_on_bidding'::public.shift_bidding_status,
      offer_expires_at     = NULL,
      published_at         = NULL,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Unpublished via shift gateway'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'accept_offer' THEN
    UPDATE public.shift_offers SET status = 'accepted', responded_at = NOW(), updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id = v_cur.assigned_employee_id AND status = 'pending';

    UPDATE public.shifts SET
      assignment_outcome = 'confirmed'::public.shift_assignment_outcome,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'reject_offer' THEN
    UPDATE public.shift_offers SET
      status = 'rejected', responded_at = NOW(),
      response_notes = p_payload->>'reason', updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id = v_cur.assigned_employee_id AND status = 'pending';

    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
      last_rejected_by     = v_cur.assigned_employee_id,
      bidding_status       = 'on_bidding'::public.shift_bidding_status,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Offer rejected by employee'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'expire_offer' THEN
    UPDATE public.shift_offers SET status = 'expired', updated_at = NOW()
    WHERE shift_id = p_shift_id AND status = 'pending';

    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'none'::public.shift_fulfillment_status,
      last_dropped_by      = v_cur.assigned_employee_id,
      bidding_status       = 'not_on_bidding'::public.shift_bidding_status,
      last_modified_by     = p_actor,
      last_modified_reason = 'Offer expired',
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'request_trade' THEN
    UPDATE public.shifts SET
      trading_status     = 'TradeRequested'::public.shift_trading,
      trade_requested_at = NOW(),
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'cancel_trade' THEN
    UPDATE public.shift_swaps SET
      status = 'CANCELLED'::public.swap_request_status,
      reason = COALESCE(p_payload->>'reason', 'Trade request cancelled'),
      status_changed_at = NOW(),
      updated_at = NOW()
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status IN ('OPEN', 'OFFER_SELECTED', 'MANAGER_PENDING');

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id IN (
      SELECT CASE WHEN requester_shift_id = p_shift_id THEN target_shift_id ELSE requester_shift_id END
      FROM public.shift_swaps
      WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
    ) AND id <> p_shift_id;

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'drop_shift' THEN
    -- Even if dropped minutes before start, shift is pushed to open bidding
    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
      last_dropped_by      = v_cur.assigned_employee_id,
      bidding_status       = 'on_bidding'::public.shift_bidding_status,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Dropped by employee'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'select_winner' THEN
    v_winner := COALESCE(NULLIF(p_payload->>'winner_id', ''), NULLIF(p_payload->>'employee_id', ''))::uuid;
    IF v_winner IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'MISSING_WINNER_ID');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_winner::text));

    SELECT rule_id, details INTO v_breach_rule, v_breach_details
      FROM internal.eba_check_assignment(p_shift_id, v_winner) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
     WHERE tier = 'BLOCKING'
     ORDER BY c.eba_ord
     LIMIT 1;

    IF v_breach_rule IS NOT NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
    END IF;

    UPDATE public.shift_bids SET status = 'accepted', updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id = v_winner;

    UPDATE public.shift_bids SET status = 'rejected', updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id <> v_winner
      AND status = 'pending';

    UPDATE public.shifts SET
      assigned_employee_id = v_winner,
      assigned_at          = NOW(),
      assignment_status    = 'assigned'::public.shift_assignment_status,
      assignment_outcome   = 'confirmed'::public.shift_assignment_outcome,
      bidding_status       = 'not_on_bidding'::public.shift_bidding_status,
      fulfillment_status   = 'scheduled'::public.shift_fulfillment_status,
      last_modified_by     = p_actor,
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'edit' THEN
    IF NOT (p_payload ?| ARRAY[
      'start_time','end_time','shift_date','paid_break_minutes',
      'unpaid_break_minutes','break_start','break_end','unpaid_breaks',
      'notes','role_id','sub_department_id',
      'display_order',
      'shift_group_id','shift_subgroup_id','subgroup_id','timezone','is_training',
      'assigned_employee_id','required_skills','required_licenses','event_ids'
    ]) THEN
      RETURN jsonb_build_object('applied', false, 'note', 'NO_EDITABLE_FIELDS');
    END IF;

    IF p_payload ? 'assigned_employee_id' THEN
      v_edit_state := public.get_shift_fsm_state(
        v_cur.lifecycle_status, v_cur.assignment_status, v_cur.assignment_outcome,
        v_cur.trading_status, v_cur.is_cancelled, v_cur.bidding_status);
      v_new_emp := NULLIF(p_payload->>'assigned_employee_id', '')::uuid;

      IF v_new_emp IS NOT NULL
          AND v_new_emp IS DISTINCT FROM v_cur.assigned_employee_id
          AND public.fsm_op_is_legal(v_edit_state, 'assign') THEN
        v_do_assign  := true;
        v_assign_src := COALESCE(NULLIF(p_payload->>'assignment_source', ''), 'manual');
      ELSIF v_new_emp IS NULL
          AND v_cur.assigned_employee_id IS NOT NULL
          AND public.fsm_op_is_legal(v_edit_state, 'unassign') THEN
        v_do_unassign := true;
      END IF;
    END IF;

    IF v_do_assign THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_new_emp::text));

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(
          p_shift_id,
          v_new_emp,
          COALESCE(NULLIF(p_payload->>'shift_date','')::date, v_cur.shift_date),
          COALESCE(NULLIF(p_payload->>'start_time','')::time, v_cur.start_time),
          COALESCE(NULLIF(p_payload->>'end_time','')::time, v_cur.end_time),
          COALESCE((p_payload->>'unpaid_break_minutes')::int, v_cur.unpaid_break_minutes),
          COALESCE(NULLIF(p_payload->>'role_id','')::uuid, v_cur.role_id)
        ) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;
    ELSIF v_cur.assigned_employee_id IS NOT NULL AND NOT v_do_unassign AND (
      p_payload ? 'start_time' OR p_payload ? 'end_time' OR p_payload ? 'shift_date' OR
      p_payload ? 'role_id' OR p_payload ? 'unpaid_break_minutes' OR
      p_payload ? 'break_start' OR p_payload ? 'break_end' OR p_payload ? 'unpaid_breaks'
    ) THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_cur.assigned_employee_id::text));

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(
          p_shift_id,
          v_cur.assigned_employee_id,
          COALESCE(NULLIF(p_payload->>'shift_date','')::date, v_cur.shift_date),
          COALESCE(NULLIF(p_payload->>'start_time','')::time, v_cur.start_time),
          COALESCE(NULLIF(p_payload->>'end_time','')::time, v_cur.end_time),
          COALESCE((p_payload->>'unpaid_break_minutes')::int, v_cur.unpaid_break_minutes),
          COALESCE(NULLIF(p_payload->>'role_id','')::uuid, v_cur.role_id)
        ) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;
    END IF;

    UPDATE public.shifts SET
      start_time            = COALESCE(NULLIF(p_payload->>'start_time','')::time, start_time),
      end_time              = COALESCE(NULLIF(p_payload->>'end_time','')::time, end_time),
      shift_date            = COALESCE(NULLIF(p_payload->>'shift_date','')::date, shift_date),
      paid_break_minutes    = COALESCE((p_payload->>'paid_break_minutes')::int, paid_break_minutes),
      unpaid_break_minutes  = COALESCE((p_payload->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      break_start           = CASE WHEN p_payload ? 'break_start' THEN NULLIF(p_payload->>'break_start', '')::time ELSE break_start END,
      break_end             = CASE WHEN p_payload ? 'break_end' THEN NULLIF(p_payload->>'break_end', '')::time ELSE break_end END,
      unpaid_breaks         = CASE
                                WHEN p_payload ? 'unpaid_breaks' THEN
                                  CASE WHEN jsonb_typeof(p_payload->'unpaid_breaks') = 'array'
                                       THEN p_payload->'unpaid_breaks'
                                       ELSE '[]'::jsonb
                                  END
                                ELSE unpaid_breaks
                              END,
      notes                 = CASE WHEN p_payload ? 'notes' THEN p_payload->>'notes' ELSE notes END,
      role_id               = COALESCE(NULLIF(p_payload->>'role_id','')::uuid, role_id),
      sub_department_id     = COALESCE(NULLIF(p_payload->>'sub_department_id','')::uuid, sub_department_id),
      subgroup_id           = COALESCE(NULLIF(p_payload->>'subgroup_id','')::uuid, subgroup_id),
      shift_group_id        = CASE WHEN NULLIF(p_payload->>'subgroup_id','') IS NOT NULL THEN NULL
                                   ELSE COALESCE(NULLIF(p_payload->>'shift_group_id','')::uuid, shift_group_id) END,
      roster_subgroup_id    = CASE WHEN NULLIF(p_payload->>'subgroup_id','') IS NOT NULL THEN NULL
                                   ELSE COALESCE(NULLIF(p_payload->>'shift_subgroup_id','')::uuid, roster_subgroup_id) END,
      roster_id             = CASE WHEN NULLIF(p_payload->>'subgroup_id','') IS NOT NULL THEN NULL ELSE roster_id END,
      display_order         = COALESCE((p_payload->>'display_order')::int, display_order),
      timezone              = COALESCE(NULLIF(p_payload->>'timezone',''), timezone),
      is_training           = COALESCE((p_payload->>'is_training')::boolean, is_training),
      required_skills       = CASE WHEN p_payload ? 'required_skills' THEN COALESCE(p_payload->'required_skills', '[]'::jsonb) ELSE required_skills END,
      required_licenses     = CASE WHEN p_payload ? 'required_licenses' THEN COALESCE(p_payload->'required_licenses', '[]'::jsonb) ELSE required_licenses END,
      event_ids             = CASE WHEN p_payload ? 'event_ids' THEN COALESCE(p_payload->'event_ids', '[]'::jsonb) ELSE event_ids END,
      assigned_employee_id  = CASE WHEN v_do_assign   THEN v_new_emp
                                   WHEN v_do_unassign THEN NULL
                                   ELSE assigned_employee_id END,
      assigned_at           = CASE WHEN v_do_assign   THEN NOW()
                                   WHEN v_do_unassign THEN NULL
                                   ELSE assigned_at END,
      assignment_status     = CASE WHEN v_do_assign   THEN 'assigned'::public.shift_assignment_status
                                   WHEN v_do_unassign THEN 'unassigned'::public.shift_assignment_status
                                   ELSE assignment_status END,
      assignment_outcome    = CASE WHEN v_do_unassign THEN NULL ELSE assignment_outcome END,
      fulfillment_status    = CASE WHEN v_do_unassign THEN 'none'::public.shift_fulfillment_status
                                   ELSE fulfillment_status END,
      last_modified_by      = p_actor,
      last_modified_reason  = COALESCE(p_payload->>'reason', last_modified_reason),
      updated_at            = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'delete' THEN
    RETURN jsonb_build_object('applied', false, 'note', 'USE_SM_DELETE_SHIFT');

  ELSIF p_op = 'approve_trade' THEN
    IF COALESCE((p_payload->>'compliance_ok')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object('applied', false, 'note', 'COMPLIANCE_NOT_CONFIRMED');
    END IF;

    SELECT * INTO v_swap
    FROM public.shift_swaps
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status = 'MANAGER_PENDING'
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('applied', false, 'note', 'NO_MANAGER_PENDING_SWAP');
    END IF;

    IF v_swap.target_id IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'UNRESOLVED_SWAP_TARGET');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || LEAST(v_swap.requester_id, v_swap.target_id)::text));
    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || GREATEST(v_swap.requester_id, v_swap.target_id)::text));

    PERFORM public.sm_approve_peer_swap(
      v_swap.requester_shift_id, v_swap.target_shift_id,
      v_swap.requester_id, v_swap.target_id);

    UPDATE public.shift_swaps SET
      status            = 'APPROVED'::public.swap_request_status,
      manager_approved  = TRUE,
      approved_by       = p_actor,
      approved_at       = NOW(),
      status_changed_at = NOW(),
      updated_at        = NOW()
    WHERE id = v_swap.id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'reject_trade' THEN
    SELECT * INTO v_swap
    FROM public.shift_swaps
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status = 'MANAGER_PENDING'
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('applied', false, 'note', 'NO_MANAGER_PENDING_SWAP');
    END IF;

    UPDATE public.shift_swaps SET
      status            = 'REJECTED'::public.swap_request_status,
      reason            = COALESCE(NULLIF(p_payload->>'reason',''), 'Rejected by manager'),
      rejection_reason  = COALESCE(NULLIF(p_payload->>'reason',''), 'Rejected by manager'),
      status_changed_at = NOW(),
      updated_at        = NOW()
    WHERE id = v_swap.id AND status = 'MANAGER_PENDING';

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id IN (
      SELECT CASE WHEN requester_shift_id = p_shift_id THEN target_shift_id ELSE requester_shift_id END
      FROM public.shift_swaps
      WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
    ) AND id <> p_shift_id;

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);
  ELSE
    RETURN jsonb_build_object('applied', false, 'note', 'UNSUPPORTED_OP');
  END IF;
END;
$function$;

-- Gateway change log: a subgroup move is recorded like every other edited field.
CREATE OR REPLACE FUNCTION public.sm_apply_shift_op(p_shift_id uuid, p_expected_version integer, p_op text, p_payload jsonb DEFAULT '{}'::jsonb, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller     uuid := auth.uid();
  v_pre        RECORD;
  v_cur        RECORD;
  v_state      text;
  v_to_state   text;
  v_write      jsonb;
  v_event      public.shift_event_type;
  v_actor_role text;
  v_domain     text;
  v_changes    jsonb := '{}'::jsonb;
BEGIN
  IF v_caller IS NOT NULL AND NOT (
       EXISTS (
            SELECT 1 FROM public.app_access_certificates c
            WHERE c.user_id = v_caller
              AND c.is_active = true
              AND c.access_level IN ('gamma', 'delta', 'epsilon', 'zeta')
          )
     ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  END IF;

  SELECT * INTO v_pre
  FROM public.shifts
  WHERE id = p_shift_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'GONE');
  END IF;

  -- scope guard (20261011 access matrix): the caller must hold this op's
  -- action over THIS shift's place, not merely a manager level somewhere.
  IF v_caller IS NOT NULL AND NOT public.user_has_action_in_scope(
       CASE p_op
         WHEN 'publish'       THEN 'shift.publish'
         WHEN 'unpublish'     THEN 'shift.publish'
         WHEN 'delete'        THEN 'shift.delete'
         WHEN 'assign'        THEN 'shift.assign'
         WHEN 'unassign'      THEN 'shift.assign'
         WHEN 'select_winner' THEN 'bid.assign'
         WHEN 'approve_trade' THEN 'swap.approve'
         WHEN 'reject_trade'  THEN 'swap.approve'
         WHEN 'create'        THEN 'shift.create'
         ELSE 'shift.edit'
       END,
       v_pre.organization_id, v_pre.department_id, v_pre.sub_department_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORBIDDEN');
  END IF;

  IF p_idempotency_key IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.shift_events e
       WHERE e.shift_id = p_shift_id
         AND e.metadata->>'idem' = p_idempotency_key::text
     ) THEN
    RETURN jsonb_build_object(
      'ok', true, 'code', 'IDEMPOTENT_REPLAY', 'version', v_pre.version
    );
  END IF;

  IF v_pre.version <> p_expected_version THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'VERSION_CONFLICT',
      'current_version', v_pre.version,
      'current_state', public.get_shift_fsm_state(
        v_pre.lifecycle_status, v_pre.assignment_status, v_pre.assignment_outcome,
        v_pre.trading_status, v_pre.is_cancelled, v_pre.bidding_status),
      'last_modified_by', v_pre.last_modified_by,
      'updated_at', v_pre.updated_at,
      'server_row', to_jsonb(v_pre)
    );
  END IF;

  v_state := public.get_shift_fsm_state(
    v_pre.lifecycle_status, v_pre.assignment_status, v_pre.assignment_outcome,
    v_pre.trading_status, v_pre.is_cancelled, v_pre.bidding_status);

  IF NOT public.fsm_op_is_legal(v_state, p_op) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ILLEGAL_TRANSITION',
      'current_state', v_state,
      'attempted', p_op
    );
  END IF;

  PERFORM set_config('app.audit.via_gateway', '1', true);
  v_write := public._apply_shift_op_write(p_shift_id, p_op, p_payload, v_caller);
  PERFORM set_config('app.audit.via_gateway', '0', true);

  SELECT * INTO v_cur FROM public.shifts WHERE id = p_shift_id;

  -- scope guard, destination (20261011 access matrix): an edit that moves the
  -- shift to another place needs the same authority there. Raising undoes the
  -- write.
  IF v_caller IS NOT NULL
     AND (v_cur.organization_id, v_cur.department_id, v_cur.sub_department_id)
         IS DISTINCT FROM (v_pre.organization_id, v_pre.department_id, v_pre.sub_department_id)
     AND NOT public.user_has_action_in_scope('shift.edit', v_cur.organization_id, v_cur.department_id, v_cur.sub_department_id) THEN
    RAISE EXCEPTION 'Not authorised: shift.edit is not granted to you where this shift is moving'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE((v_write->>'applied')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'WRITE_REJECTED',
      'note', v_write->>'note',
      'rule_id', v_write->>'rule_id',
      'details', v_write->>'details',
      'version', v_cur.version,
      'state', public.get_shift_fsm_state(
        v_cur.lifecycle_status, v_cur.assignment_status, v_cur.assignment_outcome,
        v_cur.trading_status, v_cur.is_cancelled, v_cur.bidding_status)
    );
  END IF;

  v_to_state := public.get_shift_fsm_state(
    v_cur.lifecycle_status, v_cur.assignment_status, v_cur.assignment_outcome,
    v_cur.trading_status, v_cur.is_cancelled, v_cur.bidding_status);

  IF p_op IN ('edit', 'move') THEN
    IF v_pre.start_time IS DISTINCT FROM v_cur.start_time THEN
      v_changes := v_changes || jsonb_build_object('start_time',
        jsonb_build_object('old', to_jsonb(v_pre.start_time), 'new', to_jsonb(v_cur.start_time)));
    END IF;
    IF v_pre.end_time IS DISTINCT FROM v_cur.end_time THEN
      v_changes := v_changes || jsonb_build_object('end_time',
        jsonb_build_object('old', to_jsonb(v_pre.end_time), 'new', to_jsonb(v_cur.end_time)));
    END IF;
    IF v_pre.shift_date IS DISTINCT FROM v_cur.shift_date THEN
      v_changes := v_changes || jsonb_build_object('shift_date',
        jsonb_build_object('old', to_jsonb(v_pre.shift_date), 'new', to_jsonb(v_cur.shift_date)));
    END IF;
    IF v_pre.paid_break_minutes IS DISTINCT FROM v_cur.paid_break_minutes THEN
      v_changes := v_changes || jsonb_build_object('paid_break_minutes',
        jsonb_build_object('old', to_jsonb(v_pre.paid_break_minutes), 'new', to_jsonb(v_cur.paid_break_minutes)));
    END IF;
    IF v_pre.unpaid_break_minutes IS DISTINCT FROM v_cur.unpaid_break_minutes THEN
      v_changes := v_changes || jsonb_build_object('unpaid_break_minutes',
        jsonb_build_object('old', to_jsonb(v_pre.unpaid_break_minutes), 'new', to_jsonb(v_cur.unpaid_break_minutes)));
    END IF;
    IF v_pre.break_start IS DISTINCT FROM v_cur.break_start THEN
      v_changes := v_changes || jsonb_build_object('break_start',
        jsonb_build_object('old', to_jsonb(v_pre.break_start), 'new', to_jsonb(v_cur.break_start)));
    END IF;
    IF v_pre.break_end IS DISTINCT FROM v_cur.break_end THEN
      v_changes := v_changes || jsonb_build_object('break_end',
        jsonb_build_object('old', to_jsonb(v_pre.break_end), 'new', to_jsonb(v_cur.break_end)));
    END IF;
    IF v_pre.notes IS DISTINCT FROM v_cur.notes THEN
      v_changes := v_changes || jsonb_build_object('notes',
        jsonb_build_object('old', to_jsonb(v_pre.notes), 'new', to_jsonb(v_cur.notes)));
    END IF;
    IF v_pre.role_id IS DISTINCT FROM v_cur.role_id THEN
      v_changes := v_changes || jsonb_build_object('role_id',
        jsonb_build_object('old', to_jsonb(v_pre.role_id), 'new', to_jsonb(v_cur.role_id)));
    END IF;
    IF v_pre.sub_department_id IS DISTINCT FROM v_cur.sub_department_id THEN
      v_changes := v_changes || jsonb_build_object('sub_department_id',
        jsonb_build_object('old', to_jsonb(v_pre.sub_department_id), 'new', to_jsonb(v_cur.sub_department_id)));
    END IF;

    IF v_pre.display_order IS DISTINCT FROM v_cur.display_order THEN
      v_changes := v_changes || jsonb_build_object('display_order',
        jsonb_build_object('old', to_jsonb(v_pre.display_order), 'new', to_jsonb(v_cur.display_order)));
    END IF;
    IF v_pre.shift_group_id IS DISTINCT FROM v_cur.shift_group_id THEN
      v_changes := v_changes || jsonb_build_object('shift_group_id',
        jsonb_build_object('old', to_jsonb(v_pre.shift_group_id), 'new', to_jsonb(v_cur.shift_group_id)));
    END IF;
    IF v_pre.roster_subgroup_id IS DISTINCT FROM v_cur.roster_subgroup_id THEN
      v_changes := v_changes || jsonb_build_object('roster_subgroup_id',
        jsonb_build_object('old', to_jsonb(v_pre.roster_subgroup_id), 'new', to_jsonb(v_cur.roster_subgroup_id)));
    END IF;
    IF v_pre.subgroup_id IS DISTINCT FROM v_cur.subgroup_id THEN
      v_changes := v_changes || jsonb_build_object('subgroup_id',
        jsonb_build_object('old', to_jsonb(v_pre.subgroup_id), 'new', to_jsonb(v_cur.subgroup_id)));
    END IF;
    IF v_pre.timezone IS DISTINCT FROM v_cur.timezone THEN
      v_changes := v_changes || jsonb_build_object('timezone',
        jsonb_build_object('old', to_jsonb(v_pre.timezone), 'new', to_jsonb(v_cur.timezone)));
    END IF;
    IF v_pre.is_training IS DISTINCT FROM v_cur.is_training THEN
      v_changes := v_changes || jsonb_build_object('is_training',
        jsonb_build_object('old', to_jsonb(v_pre.is_training), 'new', to_jsonb(v_cur.is_training)));
    END IF;
    IF v_pre.required_skills IS DISTINCT FROM v_cur.required_skills THEN
      v_changes := v_changes || jsonb_build_object('required_skills',
        jsonb_build_object('old', to_jsonb(v_pre.required_skills), 'new', to_jsonb(v_cur.required_skills)));
    END IF;
    IF v_pre.required_licenses IS DISTINCT FROM v_cur.required_licenses THEN
      v_changes := v_changes || jsonb_build_object('required_licenses',
        jsonb_build_object('old', to_jsonb(v_pre.required_licenses), 'new', to_jsonb(v_cur.required_licenses)));
    END IF;
    IF v_pre.event_ids IS DISTINCT FROM v_cur.event_ids THEN
      v_changes := v_changes || jsonb_build_object('event_ids',
        jsonb_build_object('old', to_jsonb(v_pre.event_ids), 'new', to_jsonb(v_cur.event_ids)));
    END IF;
    IF v_pre.assigned_employee_id IS DISTINCT FROM v_cur.assigned_employee_id THEN
      v_changes := v_changes || jsonb_build_object('assignment',
        jsonb_build_object('old', to_jsonb(v_pre.assigned_employee_id), 'new', to_jsonb(v_cur.assigned_employee_id)));
    END IF;
  END IF;

  IF v_caller IS NULL THEN
    v_actor_role := 'system';
  ELSIF EXISTS (
          SELECT 1 FROM public.app_access_certificates c
          WHERE c.user_id = v_caller
            AND c.is_active = true
            AND c.access_level IN ('gamma', 'delta', 'epsilon', 'zeta')
        ) THEN
    v_actor_role := 'manager';
  ELSE
    v_actor_role := 'employee';
  END IF;

  v_domain := CASE p_op
                WHEN 'create'        THEN 'lifecycle'
                WHEN 'publish'       THEN 'lifecycle'
                WHEN 'unpublish'     THEN 'lifecycle'
                WHEN 'delete'        THEN 'lifecycle'
                WHEN 'assign'        THEN 'assignment'
                WHEN 'unassign'      THEN 'assignment'
                WHEN 'select_winner' THEN 'marketplace'
                WHEN 'edit'          THEN 'schedule'
                WHEN 'move'          THEN 'schedule'
                WHEN 'approve_trade' THEN 'trade'
                WHEN 'reject_trade'  THEN 'trade'
                ELSE 'lifecycle'
              END;

  v_event := CASE
               WHEN p_op = 'assign'        THEN 'ASSIGNED'
               WHEN p_op = 'select_winner' THEN 'ASSIGNED'
               WHEN p_op = 'unpublish'     THEN 'UNASSIGNED'
               WHEN p_op = 'delete' AND v_cur.assigned_employee_id IS NOT NULL
                                           THEN 'CANCELLED'
               ELSE 'OP_APPLIED'
             END::public.shift_event_type;

  INSERT INTO public.shift_events (
    shift_id, employee_id, actor_id, event_type, metadata,
    actor_role, domain, shift_version, idempotency_key
  )
  VALUES (
    p_shift_id,
    v_cur.assigned_employee_id,
    v_caller,
    v_event,
    jsonb_build_object(
      'op',                p_op,
      'reason',            p_payload->>'reason',
      'from_state',        v_state,
      'to_state',          v_to_state,
      'from_version',      p_expected_version,
      'to_version',        v_cur.version,
      'idem',              p_idempotency_key,
      'source',            'sm_apply_shift_op',
      'assignment_source', p_payload->>'assignment_source',
      'payload',           p_payload,
      'write',             v_write
    )
    || CASE WHEN p_op IN ('edit', 'move')
            THEN jsonb_build_object('changes', v_changes)
            ELSE '{}'::jsonb
       END,
    v_actor_role,
    v_domain,
    v_cur.version,
    p_idempotency_key
  );

  RETURN jsonb_build_object(
    'ok', true,
    'code', 'APPLIED',
    'version', v_cur.version,
    'state', v_to_state
  );

EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Error in sm_apply_shift_op (shift=%, op=%): %', p_shift_id, p_op, SQLERRM;
  RETURN jsonb_build_object('ok', false, 'code', 'ERROR', 'error', SQLERRM);
END;
$function$;

-- A published shift cannot change subgroup without being unpublished, as for its other placement fields.
CREATE OR REPLACE FUNCTION public.fn_shift_published_frozen()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF OLD.lifecycle_status <> 'Published' OR NEW.lifecycle_status <> 'Published' THEN
    RETURN NEW;
  END IF;

  IF (NEW.shift_date, NEW.start_time, NEW.end_time, NEW.unpaid_break_minutes, NEW.paid_break_minutes,
      NEW.break_start, NEW.break_end, NEW.unpaid_breaks, NEW.role_id, NEW.organization_id,
      NEW.department_id, NEW.sub_department_id, NEW.shift_group_id, NEW.roster_subgroup_id, NEW.subgroup_id,
      NEW.timezone, NEW.is_training, NEW.required_skills, NEW.required_licenses, NEW.notes,
      NEW.display_order, NEW.event_ids, NEW.target_employment_type, NEW.target_requires_flexible)
     IS DISTINCT FROM
     (OLD.shift_date, OLD.start_time, OLD.end_time, OLD.unpaid_break_minutes, OLD.paid_break_minutes,
      OLD.break_start, OLD.break_end, OLD.unpaid_breaks, OLD.role_id, OLD.organization_id,
      OLD.department_id, OLD.sub_department_id, OLD.shift_group_id, OLD.roster_subgroup_id, OLD.subgroup_id,
      OLD.timezone, OLD.is_training, OLD.required_skills, OLD.required_licenses, OLD.notes,
      OLD.display_order, OLD.event_ids, OLD.target_employment_type, OLD.target_requires_flexible) THEN
    RAISE EXCEPTION 'UNPUBLISH_TO_EDIT: a published shift cannot be edited — unpublish it first'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.assigned_employee_id IS NOT NULL
     AND NEW.assigned_employee_id IS NOT NULL
     AND NEW.assigned_employee_id IS DISTINCT FROM OLD.assigned_employee_id
     AND OLD.trading_status IS DISTINCT FROM 'TradeAccepted' THEN
    RAISE EXCEPTION 'UNPUBLISH_TO_REASSIGN: a published shift cannot change hands — unpublish it first'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$;

-- Template apply: shifts go straight into the target sub-department's subgroups, found or created by name under the template group's group. No per-day rosters, groups or subgroups. "Already applied" is per (sub-department, day, template shift). An archived subgroup or group is skipped and reported. Times use the organisation's timezone (flag #1).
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
                -- The target sub-department's own subgroup of that name (created
                -- if it has none yet: sub-departments create subgroups freely).
                v_subgroup_id := internal.resolve_shift_subgroup(
                    v_template.organization_id, v_sub_dept_id, v_tg.group_id, v_tsg.name);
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

                            IF v_archived THEN
                                v_shifts_skipped_unlawful := v_shifts_skipped_unlawful + 1;
                                v_unlawful := v_unlawful || jsonb_build_object(
                                    'date', v_curr_date, 'template_shift_id', v_ts.id,
                                    'group', v_tg.name, 'sub_group', v_tsg.name,
                                    'role_id', v_ts.role_id, 'start_time', v_ts.start_time,
                                    'end_time', v_ts.end_time, 'breach', 'SUBGROUP_ARCHIVED');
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

-- Template preview mirrors the apply: duplicates are matched on the list subgroup, and "from today" is the organisation's today.
CREATE OR REPLACE FUNCTION public.preview_template_application(p_template_id uuid, p_start_date date, p_end_date date, p_target_department_id uuid DEFAULT NULL::uuid, p_target_sub_department_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- Read-only. Mirrors apply_template_to_date_range_v2's matching (target scope,
-- day_of_week NULL = every day, one instance per template shift per day) so the
-- confirmation shows what the apply will meet. It does not predict the shifts the
-- apply will hold back as starting in the past or as breaching a day-typed rule;
-- the apply reports those itself.
DECLARE
    v_template record;
    v_dept     uuid;
    v_sub      uuid;
    v_from     date;
    v_existing jsonb;
    v_manual   integer;
    v_would    integer;
    v_already  integer;
    v_dupes    integer;
BEGIN
  -- authz guard: the same check the apply itself makes
  PERFORM public.sm_require_template_apply(p_template_id, p_target_department_id, p_target_sub_department_id);

    SELECT * INTO v_template FROM public.roster_templates WHERE id = p_template_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Template not found');
    END IF;
    IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
        RAISE EXCEPTION 'The date range is empty.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_dept := COALESCE(p_target_department_id, v_template.department_id);
    v_sub  := COALESCE(p_target_sub_department_id, v_template.sub_department_id);
    v_from := GREATEST(p_start_date, public.organization_today(v_template.organization_id));

    -- What is already on those days, by the template it came from.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'template_id',      e.template_id,
               'name',             COALESCE(rt.name, 'A deleted template'),
               'shifts',           e.n,
               'first_date',       e.first_date,
               'last_date',        e.last_date,
               'is_this_template', e.template_id = p_template_id
           ) ORDER BY e.first_date, rt.name), '[]'::jsonb)
      INTO v_existing
      FROM (SELECT s.template_id, count(*) AS n, min(s.shift_date) AS first_date, max(s.shift_date) AS last_date
              FROM public.shifts s
             WHERE s.department_id = v_dept
               AND s.sub_department_id IS NOT DISTINCT FROM v_sub
               AND s.shift_date BETWEEN v_from AND p_end_date
               AND NOT COALESCE(s.is_cancelled, false)
               AND s.template_id IS NOT NULL
             GROUP BY s.template_id) e
      LEFT JOIN public.roster_templates rt ON rt.id = e.template_id;

    SELECT count(*) INTO v_manual
      FROM public.shifts s
     WHERE s.department_id = v_dept
       AND s.sub_department_id IS NOT DISTINCT FROM v_sub
       AND s.shift_date BETWEEN v_from AND p_end_date
       AND NOT COALESCE(s.is_cancelled, false)
       AND s.template_id IS NULL;

    -- What this template would add.
    WITH days AS (
        SELECT d::date AS day FROM generate_series(v_from, p_end_date, interval '1 day') d
    ),
    inst AS (
        SELECT dd.day, ts.id AS ts_id, ts.start_time, ts.end_time, ts.role_id,
               tg.group_id,
               tsg.name AS sub_name
          FROM public.template_groups tg
          JOIN public.template_subgroups tsg ON tsg.group_id = tg.id
          JOIN public.template_shifts ts     ON ts.subgroup_id = tsg.id
          CROSS JOIN days dd
         WHERE tg.template_id = p_template_id
           AND (ts.day_of_week IS NULL OR ts.day_of_week = EXTRACT(DOW FROM dd.day)::integer)
    ),
    judged AS (
        SELECT
            -- the apply skips an instance already on that day's roster
            EXISTS (SELECT 1 FROM public.shifts s
                     WHERE s.template_instance_id = i.ts_id
                       AND s.shift_date = i.day
                       AND s.department_id = v_dept
                       AND s.sub_department_id IS NOT DISTINCT FROM v_sub) AS already,
            -- an identical shift from somewhere else: same sub-group, times and role
            EXISTS (SELECT 1 FROM public.shifts s
                     JOIN public.shift_subgroups x ON x.id = s.subgroup_id
                     WHERE s.department_id = v_dept
                       AND s.sub_department_id IS NOT DISTINCT FROM v_sub
                       AND s.shift_date = i.day
                       AND NOT COALESCE(s.is_cancelled, false)
                       AND x.group_id = i.group_id
                       AND lower(x.name) = lower(btrim(i.sub_name))
                       AND s.start_time = i.start_time
                       AND s.end_time = i.end_time
                       AND s.role_id IS NOT DISTINCT FROM i.role_id
                       AND s.template_instance_id IS DISTINCT FROM i.ts_id) AS duplicate
          FROM inst i
    )
    SELECT count(*) FILTER (WHERE NOT already),
           count(*) FILTER (WHERE already),
           count(*) FILTER (WHERE NOT already AND duplicate)
      INTO v_would, v_already, v_dupes
      FROM judged;

    RETURN jsonb_build_object(
        'success',            true,
        'from_date',          v_from,
        'to_date',            p_end_date,
        'existing_templates', v_existing,
        'manual_shifts',      v_manual,
        'would_create',       v_would,
        'already_applied',    v_already,
        'duplicates',         v_dupes
    );
END;
$function$;

-- Template undo removes the shifts it may remove and leaves subgroups alone (flag #3).
CREATE OR REPLACE FUNCTION public.undo_template_batch(p_batch_id uuid, p_user_id uuid DEFAULT NULL::uuid, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_batch     record;
    v_scope     record;
    v_delete    integer;
    v_assigned  integer;
    v_published integer;
    v_kept      integer;
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_template_edit((SELECT b.template_id FROM public.roster_template_batches b WHERE b.id = p_batch_id));

    SELECT * INTO v_batch FROM public.roster_template_batches WHERE id = p_batch_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'This application no longer exists.');
    END IF;

    -- Taking shifts off a roster needs the right to delete shifts there.
    FOR v_scope IN
        SELECT DISTINCT organization_id, department_id, sub_department_id
          FROM public.shifts WHERE template_batch_id = p_batch_id
    LOOP
        PERFORM public.sm_require_scope('shift.delete', v_scope.organization_id, v_scope.department_id, v_scope.sub_department_id);
    END LOOP;

    SELECT count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NULL),
           count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NULL AND s.assigned_employee_id IS NOT NULL),
           count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NULL AND s.lifecycle_status = 'Published'),
           count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NOT NULL)
      INTO v_delete, v_assigned, v_published, v_kept
      FROM public.shifts s
     WHERE s.template_batch_id = p_batch_id;

    IF NOT p_dry_run THEN
        DELETE FROM public.shifts s
         WHERE s.template_batch_id = p_batch_id
           AND public._shift_delete_refusal(s) IS NULL;
        -- Subgroups stay: they are the sub-department's own list (flag #3).

        -- An application with started shifts left stays in the history.
        IF NOT EXISTS (SELECT 1 FROM public.shifts WHERE template_batch_id = p_batch_id) THEN
            DELETE FROM public.roster_template_batches WHERE id = p_batch_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success',        true,
        'dry_run',        p_dry_run,
        'batch_id',       p_batch_id,
        'template_id',    v_batch.template_id,
        'start_date',     v_batch.start_date,
        'end_date',       v_batch.end_date,
        'shifts_deleted', v_delete,
        'assigned',       v_assigned,
        'published',      v_published,
        'shifts_kept',    v_kept
    );
END;
$function$;
