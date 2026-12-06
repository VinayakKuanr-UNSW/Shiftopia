-- =============================================================================
-- Multi-tenancy T7 closeout: eliminate remaining global-zeta / cross-org holes
-- =============================================================================
-- Completes docs/architecture/multi-organization.md §1 (T7) and flag #60:
--   1. pay_periods, system_config, work_rules, demand_templates gain
--      organization_id NOT NULL + org-scoped RLS (replaces global is_admin()
--      and holds_action('demand.manage') + SELECT USING (true)).
--   2. employee_performance_metrics & employee_performance_snapshots write
--      policies replace global is_zeta() with org-scoped is_employee_org_admin().
--   3. roster_templates (and template_groups / template_subgroups /
--      template_shifts), can_edit_template(), and sm_require_template_create_in()
--      replace global auth_can_manage_templates() with is_org_admin(), and scope
--      published template reads to org members.
--   4. Broadcasts (broadcast_groups, broadcast_channels, broadcasts,
--      broadcast_attachments, broadcast_acknowledgements, broadcast_notifications,
--      broadcast_read_status, group_participants, storage.objects
--      broadcast-attachments) and get_broadcast_group_role() replace global
--      is_broadcast_system_manager() / is_zeta() with org-scoped checks.
--   5. get_employee_shift_window() scopes manager shift.view checks and returned
--      rows to organizations shared with the caller.
--
-- Rewritten functions (live pg_proc md5(prosrc) before this migration):
--   public.can_edit_template             : 09ff923dc6fa299b077d8cada672f42f
--   public.sm_require_template_create_in : 65c50bd28890b41c1ce60bc4b5b45cb3
--   public.get_broadcast_group_role      : b2c565153648889049512ba638144611
--   public.get_employee_shift_window     : 2e2190dd273f04e2df34fc62101de34d
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Organization-scoped admin / membership helpers
-- ---------------------------------------------------------------------------

-- Whether the caller is an Administrator (org.manage) of at least one
-- organization in which p_employee_id holds (or held) a contract.
CREATE OR REPLACE FUNCTION public.is_employee_org_admin(p_employee_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT auth.uid() IS NOT NULL
       AND p_employee_id IS NOT NULL
       AND EXISTS (
           SELECT 1
             FROM hr.user_contracts uc
            WHERE uc.user_id = p_employee_id
              AND public.is_org_admin(uc.organization_id)
       );
$function$;

REVOKE ALL ON FUNCTION public.is_employee_org_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_employee_org_admin(uuid) TO authenticated, service_role;

-- Whether the caller may read a roster template (published in an org they belong
-- to, or holding template.view over the template's place).
CREATE OR REPLACE FUNCTION public.can_read_template(p_template_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT auth.uid() IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.roster_templates t
         WHERE t.id = p_template_id
           AND ((t.status = 'published'::public.template_status AND public.is_org_member(t.organization_id))
                OR public.user_has_action_in_scope('template.view', t.organization_id, t.department_id, t.sub_department_id))
    );
$function$;

REVOKE ALL ON FUNCTION public.can_read_template(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_template(uuid) TO authenticated, service_role;

-- Whether the caller is an organization administrator for a broadcast's owning
-- organization (resolved from broadcast.organization_id or its group).
CREATE OR REPLACE FUNCTION public.is_broadcast_org_admin(p_broadcast_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT auth.uid() IS NOT NULL
       AND p_broadcast_id IS NOT NULL
       AND EXISTS (
           SELECT 1
             FROM public.broadcasts b
             JOIN public.broadcast_channels bc ON bc.id = b.channel_id
             JOIN public.broadcast_groups bg ON bg.id = bc.group_id
            WHERE b.id = p_broadcast_id
              AND public.is_org_admin(COALESCE(b.organization_id, bg.organization_id))
       );
$function$;

REVOKE ALL ON FUNCTION public.is_broadcast_org_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_broadcast_org_admin(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. public.pay_periods — add organization_id + org-scoped RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.pay_periods
    ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES public.organizations(id);

UPDATE public.pay_periods
   SET organization_id = '00000000-0000-0000-0000-000000000001'
 WHERE organization_id IS NULL;

ALTER TABLE public.pay_periods
    ALTER COLUMN organization_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pay_periods_organization_id
    ON public.pay_periods (organization_id, period_start_date DESC);

DROP POLICY IF EXISTS "Everyone can view pay periods" ON public.pay_periods;
DROP POLICY IF EXISTS "Admins can manage pay periods" ON public.pay_periods;
DROP POLICY IF EXISTS "Admins can update pay periods" ON public.pay_periods;
DROP POLICY IF EXISTS "pay_periods_select" ON public.pay_periods;
DROP POLICY IF EXISTS "pay_periods_insert" ON public.pay_periods;
DROP POLICY IF EXISTS "pay_periods_update" ON public.pay_periods;
DROP POLICY IF EXISTS "pay_periods_delete" ON public.pay_periods;

CREATE POLICY "pay_periods_select" ON public.pay_periods
    FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));

CREATE POLICY "pay_periods_insert" ON public.pay_periods
    FOR INSERT TO authenticated
    WITH CHECK (public.is_org_admin(organization_id));

CREATE POLICY "pay_periods_update" ON public.pay_periods
    FOR UPDATE TO authenticated
    USING (public.is_org_admin(organization_id))
    WITH CHECK (public.is_org_admin(organization_id));

CREATE POLICY "pay_periods_delete" ON public.pay_periods
    FOR DELETE TO authenticated
    USING (public.is_org_admin(organization_id));

-- ---------------------------------------------------------------------------
-- 3. public.system_config — add organization_id + org-scoped RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.system_config
    ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES public.organizations(id);

UPDATE public.system_config
   SET organization_id = '00000000-0000-0000-0000-000000000001'
 WHERE organization_id IS NULL;

ALTER TABLE public.system_config
    ALTER COLUMN organization_id SET NOT NULL;

ALTER TABLE public.system_config
    DROP CONSTRAINT IF EXISTS system_config_config_key_key;

ALTER TABLE public.system_config
    ADD CONSTRAINT system_config_org_config_key_key UNIQUE (organization_id, config_key);

DROP POLICY IF EXISTS "Everyone can view system config" ON public.system_config;
DROP POLICY IF EXISTS "system_config_admin_write" ON public.system_config;
DROP POLICY IF EXISTS "system_config_select" ON public.system_config;

CREATE POLICY "system_config_select" ON public.system_config
    FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));

CREATE POLICY "system_config_admin_write" ON public.system_config
    FOR ALL TO authenticated
    USING (public.is_org_admin(organization_id))
    WITH CHECK (public.is_org_admin(organization_id));

-- ---------------------------------------------------------------------------
-- 4. public.work_rules — add organization_id + org-scoped RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.work_rules
    ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES public.organizations(id);

UPDATE public.work_rules
   SET organization_id = '00000000-0000-0000-0000-000000000001'
 WHERE organization_id IS NULL;

ALTER TABLE public.work_rules
    ALTER COLUMN organization_id SET NOT NULL;

ALTER TABLE public.work_rules
    DROP CONSTRAINT IF EXISTS work_rules_rule_name_key;

ALTER TABLE public.work_rules
    ADD CONSTRAINT work_rules_org_rule_name_key UNIQUE (organization_id, rule_name);

DROP POLICY IF EXISTS "Everyone can view work rules" ON public.work_rules;
DROP POLICY IF EXISTS "work_rules_admin_write" ON public.work_rules;
DROP POLICY IF EXISTS "work_rules_select" ON public.work_rules;

CREATE POLICY "work_rules_select" ON public.work_rules
    FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));

CREATE POLICY "work_rules_admin_write" ON public.work_rules
    FOR ALL TO authenticated
    USING (public.is_org_admin(organization_id))
    WITH CHECK (public.is_org_admin(organization_id));

-- ---------------------------------------------------------------------------
-- 5. public.demand_templates — add organization_id + org-scoped RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.demand_templates
    ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES public.organizations(id);

UPDATE public.demand_templates
   SET organization_id = '00000000-0000-0000-0000-000000000001'
 WHERE organization_id IS NULL;

ALTER TABLE public.demand_templates
    ALTER COLUMN organization_id SET NOT NULL;

ALTER TABLE public.demand_templates
    DROP CONSTRAINT IF EXISTS demand_templates_template_code_key;

ALTER TABLE public.demand_templates
    ADD CONSTRAINT demand_templates_org_template_code_key UNIQUE (organization_id, template_code);

DROP POLICY IF EXISTS "authenticated_read_demand_templates" ON public.demand_templates;
DROP POLICY IF EXISTS "manager_insert_demand_templates" ON public.demand_templates;
DROP POLICY IF EXISTS "manager_update_demand_templates" ON public.demand_templates;
DROP POLICY IF EXISTS "manager_delete_demand_templates" ON public.demand_templates;

CREATE POLICY "authenticated_read_demand_templates" ON public.demand_templates
    FOR SELECT TO authenticated
    USING (public.is_org_member(organization_id));

CREATE POLICY "manager_insert_demand_templates" ON public.demand_templates
    FOR INSERT TO authenticated
    WITH CHECK (public.user_has_action_in_scope('demand.manage', organization_id));

CREATE POLICY "manager_update_demand_templates" ON public.demand_templates
    FOR UPDATE TO authenticated
    USING (public.user_has_action_in_scope('demand.manage', organization_id))
    WITH CHECK (public.user_has_action_in_scope('demand.manage', organization_id));

CREATE POLICY "manager_delete_demand_templates" ON public.demand_templates
    FOR DELETE TO authenticated
    USING (public.user_has_action_in_scope('demand.manage', organization_id));

-- ---------------------------------------------------------------------------
-- 6. employee_performance_metrics & employee_performance_snapshots
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "perf_metrics_manager_insert" ON public.employee_performance_metrics;
DROP POLICY IF EXISTS "perf_metrics_manager_update" ON public.employee_performance_metrics;
DROP POLICY IF EXISTS "perf_snapshots_manager_write" ON public.employee_performance_snapshots;

CREATE POLICY "perf_metrics_manager_insert" ON public.employee_performance_metrics
    FOR INSERT TO authenticated
    WITH CHECK (public.is_employee_org_admin(employee_id));

CREATE POLICY "perf_metrics_manager_update" ON public.employee_performance_metrics
    FOR UPDATE TO authenticated
    USING (public.is_employee_org_admin(employee_id) AND is_locked = false)
    WITH CHECK (public.is_employee_org_admin(employee_id));

CREATE POLICY "perf_snapshots_manager_write" ON public.employee_performance_snapshots
    FOR ALL TO authenticated
    USING (public.is_employee_org_admin(employee_id))
    WITH CHECK (public.is_employee_org_admin(employee_id));

-- ---------------------------------------------------------------------------
-- 7. Roster templates — remove global auth_can_manage_templates() bypass
--    and scope published template & child reads to org members
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.can_edit_template(p_template_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.roster_templates t
     WHERE t.id = p_template_id
       AND (public.is_org_admin(t.organization_id)
            OR public.auth_can_create_template(t.organization_id, t.department_id, t.sub_department_id)));
$function$;

REVOKE ALL ON FUNCTION public.can_edit_template(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_edit_template(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sm_require_template_create_in(p_sub_department_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_org uuid; v_dept uuid;
BEGIN
  IF public.sm_request_is_system() THEN RETURN; END IF;
  SELECT d.organization_id, sd.department_id INTO v_org, v_dept
    FROM public.sub_departments sd JOIN public.departments d ON d.id = sd.department_id
   WHERE sd.id = p_sub_department_id;
  IF public.is_org_admin(v_org)
     OR public.auth_can_create_template(v_org, v_dept, p_sub_department_id) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'Not authorised to create templates here' USING ERRCODE = '42501';
END;
$function$;

REVOKE ALL ON FUNCTION public.sm_require_template_create_in(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sm_require_template_create_in(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "roster_templates_select" ON public.roster_templates;
DROP POLICY IF EXISTS "roster_templates_update" ON public.roster_templates;
DROP POLICY IF EXISTS "roster_templates_delete_manager" ON public.roster_templates;

CREATE POLICY "roster_templates_select" ON public.roster_templates
    FOR SELECT TO authenticated
    USING (
        (status = 'published'::public.template_status AND public.is_org_member(organization_id))
        OR public.user_has_action_in_scope('template.view'::text, organization_id, department_id, sub_department_id)
    );

CREATE POLICY "roster_templates_update" ON public.roster_templates
    FOR UPDATE TO authenticated
    USING (
        public.is_org_admin(organization_id)
        OR public.auth_can_create_template(organization_id, department_id, sub_department_id)
    )
    WITH CHECK (
        public.is_org_admin(organization_id)
        OR public.auth_can_create_template(organization_id, department_id, sub_department_id)
    );

CREATE POLICY "roster_templates_delete_manager" ON public.roster_templates
    FOR DELETE TO authenticated
    USING (
        public.is_org_admin(organization_id)
        OR public.auth_can_create_template(organization_id, department_id, sub_department_id)
    );

DROP POLICY IF EXISTS "template_groups_select" ON public.template_groups;
CREATE POLICY "template_groups_select" ON public.template_groups
    FOR SELECT TO authenticated
    USING (public.can_read_template(template_id));

DROP POLICY IF EXISTS "template_subgroups_select" ON public.template_subgroups;
CREATE POLICY "template_subgroups_select" ON public.template_subgroups
    FOR SELECT TO authenticated
    USING (EXISTS (
        SELECT 1 FROM public.template_groups tg
         WHERE tg.id = template_subgroups.group_id
           AND public.can_read_template(tg.template_id)
    ));

DROP POLICY IF EXISTS "template_shifts_select" ON public.template_shifts;
CREATE POLICY "template_shifts_select" ON public.template_shifts
    FOR SELECT TO authenticated
    USING (EXISTS (
        SELECT 1
          FROM public.template_subgroups tsg
          JOIN public.template_groups tg ON tg.id = tsg.group_id
         WHERE tsg.id = template_shifts.subgroup_id
           AND public.can_read_template(tg.template_id)
    ));

-- ---------------------------------------------------------------------------
-- 8. Broadcasts & broadcast-attachments storage — org-scoped admin only
-- ---------------------------------------------------------------------------

UPDATE public.broadcast_groups bg
   SET organization_id = d.organization_id
  FROM public.departments d
 WHERE bg.organization_id IS NULL
   AND bg.department_id = d.id;

ALTER TABLE public.broadcast_groups
    ALTER COLUMN organization_id SET NOT NULL;

CREATE OR REPLACE FUNCTION public.get_broadcast_group_role(p_group_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_role text;
  v_group_org_id uuid;
  v_group_dept_id uuid;
  v_group_sub_dept_id uuid;
BEGIN
  -- Look up the group's place first so Administrator access stays inside its
  -- own organization (T3 / T7).
  SELECT organization_id, department_id, sub_department_id
  INTO v_group_org_id, v_group_dept_id, v_group_sub_dept_id
  FROM public.broadcast_groups
  WHERE id = p_group_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- A. Organization administrator of this group's organization
  IF v_group_org_id IS NOT NULL AND public.is_org_admin(v_group_org_id) THEN
    RETURN 'admin';
  END IF;

  -- B. Explicit participation in the group
  SELECT role INTO v_role
  FROM public.group_participants
  WHERE group_id = p_group_id
    AND employee_id = auth.uid()
  LIMIT 1;

  IF v_role IS NOT NULL THEN
    RETURN v_role;
  END IF;

  -- C. Hierarchy inheritance from any active contract under the group's place:
  -- sub-department if the group names one, else department, else organization.
  IF EXISTS (
    SELECT 1 FROM hr.user_contracts uc
     WHERE uc.user_id = auth.uid() AND uc.status = 'Active'
       AND CASE
             WHEN v_group_sub_dept_id IS NOT NULL THEN uc.sub_department_id = v_group_sub_dept_id
             WHEN v_group_dept_id IS NOT NULL THEN uc.department_id = v_group_dept_id
             WHEN v_group_org_id IS NOT NULL THEN uc.organization_id = v_group_org_id
             ELSE false
           END
  ) THEN
    RETURN 'member';
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_broadcast_group_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_broadcast_group_role(uuid) TO authenticated, service_role;

-- broadcast_groups
DROP POLICY IF EXISTS "broadcast_groups_insert" ON public.broadcast_groups;
DROP POLICY IF EXISTS "broadcast_groups_update" ON public.broadcast_groups;
DROP POLICY IF EXISTS "broadcast_groups_delete" ON public.broadcast_groups;

CREATE POLICY "broadcast_groups_insert" ON public.broadcast_groups
    FOR INSERT TO authenticated
    WITH CHECK (public.is_org_admin(organization_id));

CREATE POLICY "broadcast_groups_update" ON public.broadcast_groups
    FOR UPDATE TO authenticated
    USING (public.is_org_admin(organization_id) OR public.get_broadcast_group_role(id) = 'admin'::text)
    WITH CHECK (public.is_org_admin(organization_id) OR public.get_broadcast_group_role(id) = 'admin'::text);

CREATE POLICY "broadcast_groups_delete" ON public.broadcast_groups
    FOR DELETE TO authenticated
    USING (public.is_org_admin(organization_id));

-- broadcast_channels (get_broadcast_group_role already returns 'admin' for org admin)
DROP POLICY IF EXISTS "broadcast_channels_select" ON public.broadcast_channels;
DROP POLICY IF EXISTS "broadcast_channels_insert" ON public.broadcast_channels;
DROP POLICY IF EXISTS "broadcast_channels_update" ON public.broadcast_channels;
DROP POLICY IF EXISTS "broadcast_channels_delete" ON public.broadcast_channels;

CREATE POLICY "broadcast_channels_select" ON public.broadcast_channels
    FOR SELECT TO authenticated
    USING (public.get_broadcast_group_role(group_id) IS NOT NULL);

CREATE POLICY "broadcast_channels_insert" ON public.broadcast_channels
    FOR INSERT TO authenticated
    WITH CHECK (public.get_broadcast_group_role(group_id) = 'admin'::text);

CREATE POLICY "broadcast_channels_update" ON public.broadcast_channels
    FOR UPDATE TO authenticated
    USING (public.get_broadcast_group_role(group_id) = 'admin'::text)
    WITH CHECK (public.get_broadcast_group_role(group_id) = 'admin'::text);

CREATE POLICY "broadcast_channels_delete" ON public.broadcast_channels
    FOR DELETE TO authenticated
    USING (public.get_broadcast_group_role(group_id) = 'admin'::text);

-- group_participants
DROP POLICY IF EXISTS "group_participants_insert" ON public.group_participants;
DROP POLICY IF EXISTS "group_participants_update" ON public.group_participants;
DROP POLICY IF EXISTS "group_participants_delete" ON public.group_participants;

CREATE POLICY "group_participants_insert" ON public.group_participants
    FOR INSERT TO authenticated
    WITH CHECK (public.get_broadcast_group_role(group_id) = 'admin'::text);

CREATE POLICY "group_participants_update" ON public.group_participants
    FOR UPDATE TO authenticated
    USING (public.get_broadcast_group_role(group_id) = 'admin'::text)
    WITH CHECK (public.get_broadcast_group_role(group_id) = 'admin'::text);

CREATE POLICY "group_participants_delete" ON public.group_participants
    FOR DELETE TO authenticated
    USING (public.get_broadcast_group_role(group_id) = 'admin'::text);

-- broadcasts
DROP POLICY IF EXISTS "broadcasts_select" ON public.broadcasts;
DROP POLICY IF EXISTS "broadcasts_insert" ON public.broadcasts;
DROP POLICY IF EXISTS "broadcasts_update" ON public.broadcasts;
DROP POLICY IF EXISTS "broadcasts_delete" ON public.broadcasts;

CREATE POLICY "broadcasts_select" ON public.broadcasts
    FOR SELECT TO authenticated
    USING (public.get_broadcast_group_role(public.get_broadcast_channel_group_id(channel_id)) IS NOT NULL);

CREATE POLICY "broadcasts_insert" ON public.broadcasts
    FOR INSERT TO authenticated
    WITH CHECK (public.get_broadcast_group_role(public.get_broadcast_channel_group_id(channel_id)) = ANY (ARRAY['admin'::text, 'broadcaster'::text]));

CREATE POLICY "broadcasts_update" ON public.broadcasts
    FOR UPDATE TO authenticated
    USING (public.get_broadcast_group_role(public.get_broadcast_channel_group_id(channel_id)) = ANY (ARRAY['admin'::text, 'broadcaster'::text]))
    WITH CHECK (public.get_broadcast_group_role(public.get_broadcast_channel_group_id(channel_id)) = ANY (ARRAY['admin'::text, 'broadcaster'::text]));

CREATE POLICY "broadcasts_delete" ON public.broadcasts
    FOR DELETE TO authenticated
    USING (public.get_broadcast_group_role(public.get_broadcast_channel_group_id(channel_id)) = 'admin'::text);

-- broadcast_attachments
DROP POLICY IF EXISTS "broadcast_attachments_select" ON public.broadcast_attachments;
DROP POLICY IF EXISTS "broadcast_attachments_insert" ON public.broadcast_attachments;
DROP POLICY IF EXISTS "broadcast_attachments_delete" ON public.broadcast_attachments;

CREATE POLICY "broadcast_attachments_select" ON public.broadcast_attachments
    FOR SELECT TO authenticated
    USING (
        public.is_broadcast_org_admin(broadcast_id)
        OR EXISTS (
            SELECT 1
              FROM public.broadcasts b
              JOIN public.broadcast_channels bc ON bc.id = b.channel_id
             WHERE b.id = broadcast_attachments.broadcast_id
               AND public.get_broadcast_group_role(bc.group_id) IS NOT NULL
        )
    );

CREATE POLICY "broadcast_attachments_insert" ON public.broadcast_attachments
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_broadcast_org_admin(broadcast_id)
        OR EXISTS (
            SELECT 1
              FROM public.broadcasts b
              JOIN public.broadcast_channels bc ON bc.id = b.channel_id
             WHERE b.id = broadcast_attachments.broadcast_id
               AND public.get_broadcast_group_role(bc.group_id) = ANY (ARRAY['admin'::text, 'broadcaster'::text])
        )
    );

CREATE POLICY "broadcast_attachments_delete" ON public.broadcast_attachments
    FOR DELETE TO authenticated
    USING (
        public.is_broadcast_org_admin(broadcast_id)
        OR EXISTS (
            SELECT 1
              FROM public.broadcasts b
              JOIN public.broadcast_channels bc ON bc.id = b.channel_id
             WHERE b.id = broadcast_attachments.broadcast_id
               AND public.get_broadcast_group_role(bc.group_id) = 'admin'::text
        )
    );

-- broadcast_acknowledgements & broadcast_read_status
DROP POLICY IF EXISTS "broadcast_acknowledgements_select" ON public.broadcast_acknowledgements;
CREATE POLICY "broadcast_acknowledgements_select" ON public.broadcast_acknowledgements
    FOR SELECT TO authenticated
    USING (
        employee_id = (SELECT auth.uid() AS uid)
        OR EXISTS (
            SELECT 1
              FROM public.broadcasts b
             WHERE b.id = broadcast_acknowledgements.broadcast_id
               AND public.get_broadcast_group_role(public.get_broadcast_channel_group_id(b.channel_id)) = ANY (ARRAY['admin'::text, 'broadcaster'::text])
        )
    );

DROP POLICY IF EXISTS "broadcast_read_status_select" ON public.broadcast_read_status;
CREATE POLICY "broadcast_read_status_select" ON public.broadcast_read_status
    FOR SELECT TO authenticated
    USING (
        employee_id = (SELECT auth.uid() AS uid)
        OR EXISTS (
            SELECT 1
              FROM public.broadcasts b
             WHERE b.id = broadcast_read_status.broadcast_id
               AND public.get_broadcast_group_role(public.get_broadcast_channel_group_id(b.channel_id)) = ANY (ARRAY['admin'::text, 'broadcaster'::text])
        )
    );

-- broadcast_notifications
DROP POLICY IF EXISTS "broadcast_notifications_insert" ON public.broadcast_notifications;
DROP POLICY IF EXISTS "broadcast_notifications_delete" ON public.broadcast_notifications;

CREATE POLICY "broadcast_notifications_insert" ON public.broadcast_notifications
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_broadcast_org_admin(broadcast_id)
        OR EXISTS (
            SELECT 1
              FROM public.broadcasts b
              JOIN public.broadcast_channels bc ON bc.id = b.channel_id
             WHERE b.id = broadcast_notifications.broadcast_id
               AND public.get_broadcast_group_role(bc.group_id) = ANY (ARRAY['admin'::text, 'broadcaster'::text])
        )
    );

CREATE POLICY "broadcast_notifications_delete" ON public.broadcast_notifications
    FOR DELETE TO authenticated
    USING (
        employee_id = (SELECT auth.uid() AS uid)
        OR public.is_broadcast_org_admin(broadcast_id)
    );

-- storage.objects for broadcast-attachments (org-scoped, never global zeta)
CREATE OR REPLACE FUNCTION internal.broadcast_storage_access(
    p_bucket   text,
    p_name     text,
    p_owner_id text,
    p_action   text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_parts        text[];
    v_uuid         constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
    v_broadcast_id uuid;
    v_group_id     uuid;
    v_role         text;
BEGIN
    IF p_bucket IS DISTINCT FROM 'broadcast-attachments' THEN
        RETURN false;
    END IF;

    IF p_action IN ('SELECT', 'DELETE')
       AND p_owner_id IS NOT NULL
       AND p_owner_id = auth.uid()::text THEN
        RETURN true;
    END IF;

    -- Resolve broadcast via broadcast_attachments (for existing objects) or
    -- first path segment `<broadcast_id>/<filename>` (for uploads & unlinked objects).
    SELECT ba.broadcast_id INTO v_broadcast_id
      FROM public.broadcast_attachments ba
     WHERE ba.storage_path = p_name
     LIMIT 1;

    IF v_broadcast_id IS NULL THEN
        v_parts := string_to_array(p_name, '/');
        IF COALESCE(array_length(v_parts, 1), 0) >= 2 AND v_parts[1] ~ v_uuid THEN
            v_broadcast_id := v_parts[1]::uuid;
        END IF;
    END IF;

    IF v_broadcast_id IS NULL THEN
        RETURN false;
    END IF;

    SELECT bc.group_id INTO v_group_id
      FROM public.broadcasts b
      JOIN public.broadcast_channels bc ON bc.id = b.channel_id
     WHERE b.id = v_broadcast_id;

    IF v_group_id IS NULL THEN
        RETURN false;
    END IF;

    v_role := public.get_broadcast_group_role(v_group_id);

    IF p_action = 'INSERT' THEN
        RETURN COALESCE(v_role = ANY (ARRAY['admin'::text, 'broadcaster'::text]), false);
    ELSE
        RETURN COALESCE(v_role = 'admin'::text, false);
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION internal.broadcast_storage_access(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.broadcast_storage_access(text, text, text, text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Broadcasters can upload broadcast attachments" ON storage.objects;
DROP POLICY IF EXISTS "Broadcast admins can see broadcast attachment objects" ON storage.objects;
DROP POLICY IF EXISTS "Broadcast admins can delete broadcast attachments" ON storage.objects;

CREATE POLICY "Broadcasters can upload broadcast attachments" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (CASE WHEN bucket_id = 'broadcast-attachments'
                     THEN internal.broadcast_storage_access(bucket_id, name, owner_id, 'INSERT')
                     ELSE false END);

CREATE POLICY "Broadcast admins can see broadcast attachment objects" ON storage.objects
    FOR SELECT TO authenticated
    USING (CASE WHEN bucket_id = 'broadcast-attachments'
                THEN internal.broadcast_storage_access(bucket_id, name, owner_id, 'SELECT')
                ELSE false END);

CREATE POLICY "Broadcast admins can delete broadcast attachments" ON storage.objects
    FOR DELETE TO authenticated
    USING (CASE WHEN bucket_id = 'broadcast-attachments'
                THEN internal.broadcast_storage_access(bucket_id, name, owner_id, 'DELETE')
                ELSE false END);

-- ---------------------------------------------------------------------------
-- 9. public.get_employee_shift_window — org-scoped manager visibility
-- ---------------------------------------------------------------------------
-- A manager with non-SELF shift.view still sees the employee's shifts across
-- every department WITHIN a shared organization (required for intra-org EBA
-- rest-gap & overlap checks), but can neither probe employees solely in another
-- organization nor read shifts belonging to an organization the caller does not
-- have access to.

CREATE OR REPLACE FUNCTION public.get_employee_shift_window(
    p_employee_id uuid,
    p_start_date  date,
    p_end_date    date,
    p_exclude_id  uuid DEFAULT NULL::uuid
)
RETURNS TABLE(
    id                   uuid,
    shift_date           date,
    start_time           time without time zone,
    end_time             time without time zone,
    unpaid_break_minutes integer,
    user_contract_id     uuid,
    paid_break_minutes   integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_uid    uuid := auth.uid();
  v_system boolean := public.sm_request_is_system();
BEGIN
  IF NOT v_system AND p_employee_id IS DISTINCT FROM v_uid THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
    END IF;

    IF NOT (
      EXISTS (
        SELECT 1
        FROM hr.user_contracts emp_uc
        JOIN public.app_access_certificates ac
          ON ac.organization_id = emp_uc.organization_id
        JOIN public.rbac_permissions rp
          ON rp.access_level = ac.access_level
        WHERE emp_uc.user_id = p_employee_id
          AND ac.user_id = v_uid
          AND ac.is_active
          AND rp.action_code = 'shift.view'
          AND rp.scope::text <> 'SELF'
        UNION ALL
        SELECT 1
        FROM hr.user_contracts emp_uc
        JOIN hr.user_contracts mgr_uc
          ON mgr_uc.organization_id = emp_uc.organization_id
        JOIN public.rbac_permissions rp
          ON rp.access_level = mgr_uc.access_level
        WHERE emp_uc.user_id = p_employee_id
          AND mgr_uc.user_id = v_uid
          AND mgr_uc.status = 'Active'
          AND rp.action_code = 'shift.view'
          AND rp.scope::text <> 'SELF'
      )
      OR EXISTS (
        SELECT 1
        FROM public.shift_swaps r
        WHERE r.status IN ('OPEN', 'OFFER_SELECTED', 'MANAGER_PENDING')
          AND (
               (r.requester_id = v_uid AND r.target_id = p_employee_id)
            OR (r.requester_id = p_employee_id AND r.target_id = v_uid)
            OR EXISTS (
                 SELECT 1 FROM public.swap_offers o
                 WHERE o.swap_request_id = r.id
                   AND o.status IN ('SUBMITTED', 'SELECTED')
                   AND ((r.requester_id = v_uid AND o.offerer_id = p_employee_id)
                     OR (r.requester_id = p_employee_id AND o.offerer_id = v_uid)))
          )
      )
    ) THEN
      RAISE EXCEPTION 'not authorised to read this employee''s roster'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.shift_date,
    s.start_time,
    s.end_time,
    s.unpaid_break_minutes,
    s.user_contract_id,
    s.paid_break_minutes
  FROM public.shifts s
  WHERE s.assigned_employee_id = p_employee_id
    AND s.shift_date >= p_start_date
    AND s.shift_date <= p_end_date
    AND s.lifecycle_status <> 'Cancelled'
    AND (p_exclude_id IS NULL OR s.id <> p_exclude_id)
    AND (
      v_system
      OR p_employee_id = v_uid
      OR public.is_org_member(s.organization_id)
      OR EXISTS (
        SELECT 1 FROM public.app_access_certificates ac
         WHERE ac.user_id = v_uid AND ac.is_active
           AND ac.organization_id = s.organization_id
      )
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_employee_shift_window(uuid, date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_employee_shift_window(uuid, date, date, uuid) TO authenticated, service_role;
