-- Dynamic shift groups (expand, follow-up to phase 1): the catalogue's
-- SECURITY DEFINER trigger functions were created with Supabase's default
-- grants, so anon (and PUBLIC) could EXECUTE them through /rest/v1/rpc.
-- scripts/rls_guard.sql check 5 (CI rls-audit) forbids any SECURITY DEFINER
-- function in public that anon can execute.
--
-- Triggers do not need the firing role to hold EXECUTE (it is checked once,
-- at CREATE TRIGGER), so this changes nothing for inserts and updates.
-- authenticated and service_role keep their explicit grants, as for every
-- other trigger function here.

REVOKE EXECUTE ON FUNCTION public.fn_shift_group_rules()                  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_shift_subgroup_rules()               FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_seed_organization_office_group()     FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_seed_sub_department_administration() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_roster_subgroup_catalogue_link()     FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_shift_subgroup_link()                FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_template_group_catalogue_link()      FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_template_subgroup_catalogue_link()   FROM PUBLIC, anon;
