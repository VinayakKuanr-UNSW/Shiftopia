-- =============================================================================
-- Compliance Module Phase 3 — Step 5: Role Overlays & Employment-Type Catalogue
-- =============================================================================
-- Implements multi-organization M9 & Step 5:
--   1. Adds `compliance_overlays text[] NOT NULL DEFAULT '{}'` to `hr.roles`
--      (with GIN index), backfills `'security'` for all existing security roles
--      (matched once from `public.role_name_is_security(name)`), and exposes
--      `compliance_overlays` on `public.roles` WITH (security_invoker = on).
--   2. Rewrites `public.shift_is_security_role(uuid)` and
--      `internal.eba_check_assignment(...)` to read
--      `'security' = ANY (r.compliance_overlays)` rather than matching role names.
--   3. Creates `public.jurisdiction_employment_types` mapping local employment
--      type codes per jurisdiction to the four canonical rule bases
--      ('FT', 'PT', 'FPT', 'CASUAL'), seeds AU types (including BCEC cl 2.2(1)(e)
--      Temporary / Fixed-Term types), and adds `public.resolve_employment_basis`.
--
-- Rewritten live functions (base `pg_get_functiondef` md5 captured 2026-12-05
-- from project srfozdlphoempdattvtx):
--   - public.shift_is_security_role  def_md5=41502570b8dc607665087325cbdc15b8  src_md5=cc5cc1a933499ea6ea22eafbcbfc8416
--   - internal.eba_check_assignment  def_md5=6250c9277edb76af656578568790840d  src_md5=d98ba4ed993dde99a66b3cd6495cbd01
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Role compliance_overlays attribute
-- ---------------------------------------------------------------------------
ALTER TABLE hr.roles
    ADD COLUMN IF NOT EXISTS compliance_overlays text[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_hr_roles_compliance_overlays
    ON hr.roles USING gin (compliance_overlays);

UPDATE hr.roles
   SET compliance_overlays = array_append(compliance_overlays, 'security')
 WHERE public.role_name_is_security(name)
   AND NOT ('security' = ANY (compliance_overlays));

CREATE OR REPLACE VIEW public.roles
WITH (security_invoker = on)
AS
SELECT
    id,
    subdepartment_id,
    remuneration_level,
    name,
    code,
    is_active,
    created_at,
    updated_at,
    description,
    responsibilities,
    forecasting_bucket,
    supervision_ratio_min,
    supervision_ratio_max,
    is_baseline_eligible,
    employment_type,
    eba_level_min,
    eba_level_max,
    typically_salaried,
    compliance_overlays
FROM hr.roles;

GRANT SELECT ON public.roles TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.roles TO authenticated;
GRANT ALL ON public.roles TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Jurisdiction-scoped employment-type catalogue
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.jurisdiction_employment_types (
    jurisdiction text NOT NULL REFERENCES public.jurisdictions(code) ON DELETE CASCADE,
    local_code   text NOT NULL,
    display_name text NOT NULL,
    rule_basis   text NOT NULL CHECK (rule_basis IN ('FT', 'PT', 'FPT', 'CASUAL')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (jurisdiction, local_code)
);

ALTER TABLE public.jurisdiction_employment_types ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.jurisdiction_employment_types FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.jurisdiction_employment_types TO authenticated;
GRANT ALL ON TABLE public.jurisdiction_employment_types TO service_role;

DROP POLICY IF EXISTS jurisdiction_employment_types_read ON public.jurisdiction_employment_types;
CREATE POLICY jurisdiction_employment_types_read
    ON public.jurisdiction_employment_types
    FOR SELECT
    TO authenticated
    USING (true);

DROP POLICY IF EXISTS jurisdiction_employment_types_service_all ON public.jurisdiction_employment_types;
CREATE POLICY jurisdiction_employment_types_service_all
    ON public.jurisdiction_employment_types
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

INSERT INTO public.jurisdiction_employment_types (jurisdiction, local_code, display_name, rule_basis)
SELECT 'AU', v.local_code, v.display_name, v.rule_basis
FROM (VALUES
    ('Full-Time',            'Full-Time',                     'FT'),
    ('FT',                   'Full-Time',                     'FT'),
    ('FULL_TIME',            'Full-Time',                     'FT'),
    ('Part-Time',            'Part-Time',                     'PT'),
    ('PT',                   'Part-Time',                     'PT'),
    ('PART_TIME',            'Part-Time',                     'PT'),
    ('Flexible Part-Time',   'Flexible Part-Time',            'FPT'),
    ('FPT',                  'Flexible Part-Time',            'FPT'),
    ('FLEXI_PART_TIME',      'Flexible Part-Time',            'FPT'),
    ('Casual',               'Casual',                        'CASUAL'),
    ('CASUAL',               'Casual',                        'CASUAL'),
    ('Temporary',            'Temporary (Full-Time basis)',   'FT'),
    ('Fixed-Term Full-Time', 'Fixed-Term Full-Time',          'FT'),
    ('Fixed-Term Part-Time', 'Fixed-Term Part-Time',          'PT')
) AS v(local_code, display_name, rule_basis)
WHERE EXISTS (SELECT 1 FROM public.jurisdictions WHERE code = 'AU')
ON CONFLICT (jurisdiction, local_code) DO UPDATE
    SET display_name = EXCLUDED.display_name,
        rule_basis   = EXCLUDED.rule_basis;

CREATE OR REPLACE FUNCTION public.resolve_employment_basis(
    p_jurisdiction text,
    p_local_type   text
)
RETURNS text
LANGUAGE plpgsql
STABLE PARALLEL SAFE
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_norm  text;
    v_basis text;
BEGIN
    v_norm := lower(btrim(COALESCE(p_local_type, '')));
    IF v_norm = '' THEN
        RETURN 'CASUAL';
    END IF;

    SELECT jet.rule_basis
      INTO v_basis
      FROM unnest(public.jurisdiction_lineage(COALESCE(NULLIF(p_jurisdiction, ''), 'AU'))) WITH ORDINALITY AS lin(code, ord)
      JOIN public.jurisdiction_employment_types jet
        ON jet.jurisdiction = lin.code
       AND lower(btrim(jet.local_code)) = v_norm
     ORDER BY lin.ord ASC
     LIMIT 1;

    IF v_basis IS NOT NULL THEN
        RETURN v_basis;
    END IF;

    -- Backstop for uncatalogued legacy strings (preserves existing AU behavior).
    IF v_norm LIKE 'flexible%' THEN
        RETURN 'FPT';
    ELSIF v_norm LIKE 'full%' THEN
        RETURN 'FT';
    ELSIF v_norm LIKE 'part%' THEN
        RETURN 'PT';
    END IF;

    RETURN 'CASUAL';
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_employment_basis(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_employment_basis(text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Update SQL compliance functions to read compliance_overlays & employment basis
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_is_security_role(p_role_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE PARALLEL SAFE
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM public.roles r
        WHERE r.id = p_role_id AND 'security' = ANY (r.compliance_overlays)
    );
$function$;

CREATE OR REPLACE FUNCTION internal.eba_check_assignment(
    p_shift_id          uuid,
    p_employee_id       uuid,
    p_shift_date        date DEFAULT NULL::date,
    p_start_time        time without time zone DEFAULT NULL::time without time zone,
    p_end_time          time without time zone DEFAULT NULL::time without time zone,
    p_unpaid_break_mins integer DEFAULT NULL::integer,
    p_role_id           uuid DEFAULT NULL::uuid
)
RETURNS TABLE(
    is_compliant boolean,
    rule_id      text,
    rule_name    text,
    tier         text,
    summary      text,
    details      text,
    payload      jsonb
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_shift        public.shifts%ROWTYPE;
    v_contract     hr.user_contracts%ROWTYPE;
    v_date         date;
    v_start        time;
    v_end          time;
    v_unpaid       integer;
    v_role         uuid;
    v_org          uuid;
    v_jurisdiction text;
    v_status       text;
    v_basis        text;
    v_type         text;
    v_security     boolean;
    v_all_salaried boolean;
    v_facts        jsonb;
    v_shifts       jsonb;
    v_rows         integer := 0;
    v_n            integer;
    v_other        record;
    v_role_status  text;
    v_target_ok    boolean;
    v_held         text;
    v_rules        jsonb;
BEGIN
    IF p_employee_id IS NULL THEN
        RETURN QUERY SELECT true, NULL::text, NULL::text, NULL::text, 'No employee assigned'::text, 'Shift has no assigned employee.'::text, '{}'::jsonb;
        RETURN;
    END IF;

    IF p_shift_id IS NOT NULL THEN
        SELECT * INTO v_shift FROM public.shifts s WHERE s.id = p_shift_id;
    END IF;

    v_date   := COALESCE(p_shift_date, v_shift.shift_date);
    v_start  := COALESCE(p_start_time, v_shift.start_time);
    v_end    := COALESCE(p_end_time, v_shift.end_time);
    v_unpaid := COALESCE(p_unpaid_break_mins, v_shift.unpaid_break_minutes, 0);
    v_role   := COALESCE(p_role_id, v_shift.role_id);

    IF v_date IS NULL OR v_start IS NULL OR v_end IS NULL THEN
        RETURN QUERY SELECT true, NULL::text, NULL::text, NULL::text, 'Incomplete shift details'::text, 'Shift missing date or start/end time.'::text, '{}'::jsonb;
        RETURN;
    END IF;

    SELECT uc.* INTO v_contract
      FROM hr.user_contracts uc
     WHERE uc.user_id = p_employee_id
       AND (uc.id = v_shift.user_contract_id
            OR (uc.start_date <= v_date
                AND (uc.end_date IS NULL OR uc.end_date >= v_date)
                AND (v_shift.sub_department_id IS NULL
                     OR uc.sub_department_id = v_shift.sub_department_id
                     OR uc.sub_department_id IS NULL)))
     ORDER BY (uc.id = v_shift.user_contract_id) IS TRUE DESC,
              (public.fn_normalize_employment_type(uc.employment_status::text)
                   IS NOT DISTINCT FROM v_shift.target_employment_type) DESC,
              (uc.role_id IS NOT DISTINCT FROM v_role) DESC,
              (uc.sub_department_id IS NOT DISTINCT FROM v_shift.sub_department_id) DESC,
              uc.remuneration_level DESC NULLS LAST,
              uc.id
     LIMIT 1;

    v_org := COALESCE(v_shift.organization_id, v_contract.organization_id);

    -- Per-shift layered resolution: Statute ∘ Agreement(contract or org default) ∘ Policy.
    v_rules := internal.compliance_rules_for_shift(
        v_org,
        v_contract.id,
        v_date
    );

    SELECT o.jurisdiction INTO v_jurisdiction
      FROM public.organizations o
     WHERE o.id = v_org;

    v_status := COALESCE(v_contract.employment_status::text,
                         (SELECT p.employment_type::text FROM public.profiles p WHERE p.id = p_employee_id));
    v_basis  := public.resolve_employment_basis(COALESCE(v_jurisdiction, 'AU'), v_status);
    v_type   := CASE v_basis
                    WHEN 'FPT' THEN 'FLEXI_PART_TIME'
                    WHEN 'FT'  THEN 'FULL_TIME'
                    WHEN 'PT'  THEN 'PART_TIME'
                    ELSE 'CASUAL'
                END;

    v_security := EXISTS (SELECT 1 FROM public.roles r WHERE r.id = v_role AND 'security' = ANY (r.compliance_overlays))
               OR EXISTS (SELECT 1 FROM hr.user_contracts uc JOIN public.roles r ON r.id = uc.role_id
                           WHERE uc.user_id = p_employee_id AND uc.status = 'Active' AND 'security' = ANY (r.compliance_overlays));

    SELECT COUNT(*) > 0 AND bool_and(COALESCE(uc.pay_basis = 'salary', false)) INTO v_all_salaried
      FROM hr.user_contracts uc WHERE uc.user_id = p_employee_id AND uc.status = 'Active';
    v_all_salaried := COALESCE(v_all_salaried, false);

    v_facts := jsonb_build_object(
        'organization_id', v_org,
        'contract_id',   v_contract.id,
        'contract_type', v_type,
        'is_security',   v_security,
        'rest_gap_8h',   COALESCE((SELECT p.rest_gap_agreement_8h FROM public.profiles p WHERE p.id = p_employee_id), false),
        'student_visa',  EXISTS (SELECT 1 FROM public.employee_licenses el
                                  WHERE el.employee_id = p_employee_id
                                    AND el.license_type = 'WorkRights'
                                    AND el.has_restricted_work_limit
                                    AND (el.expiration_date IS NULL OR el.expiration_date >= v_date)),
        'cycle_weeks',   v_contract.ordinary_hours_cycle_weeks,
        'cycle_anchor',  v_contract.ordinary_hours_cycle_anchor);

    SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_shifts FROM (
        SELECT s.id, s.shift_date, s.start_time, s.end_time,
               s.unpaid_break_minutes, s.paid_break_minutes,
               public.shift_breaks_total_minutes(s.unpaid_breaks, s.break_start, s.break_end, s.unpaid_break_minutes) AS meal_break_minutes,
               COALESCE(s.is_training, false) AS is_training,
               COALESCE(uc.engagement_kind = 'multi_hire', false) AS is_multi_hire,
               COALESCE(uc.pay_basis = 'salary', v_all_salaried) AS is_salaried,
               false AS is_candidate
          FROM public.shifts s
          LEFT JOIN hr.user_contracts uc ON uc.id = s.user_contract_id AND uc.user_id = p_employee_id
         WHERE s.assigned_employee_id = p_employee_id
           AND s.id IS DISTINCT FROM p_shift_id
           AND NOT COALESCE(s.is_cancelled, false)
           AND s.lifecycle_status <> 'Cancelled'
           AND s.shift_date BETWEEN v_date - 56 AND v_date + 56
        UNION ALL
        SELECT p_shift_id, v_date, v_start, v_end, v_unpaid, COALESCE(v_shift.paid_break_minutes, 0),
               CASE
                 WHEN p_unpaid_break_mins IS NOT NULL AND p_unpaid_break_mins > 0 THEN p_unpaid_break_mins
                 ELSE public.shift_breaks_total_minutes(v_shift.unpaid_breaks, v_shift.break_start, v_shift.break_end, v_unpaid)
               END,
               COALESCE(v_shift.is_training, false),
               COALESCE(v_contract.engagement_kind = 'multi_hire', false),
               COALESCE(v_contract.pay_basis = 'salary', v_all_salaried),
               true
    ) x;

    RETURN QUERY
    SELECT false, 'V8_LEAVE_CONFLICT'::text, 'Approved Leave'::text, 'BLOCKING'::text,
           'Employee is on approved leave'::text,
           format('This shift falls on %s, a day the employee has approved %s leave. Approved leave is a hard unavailability — unassign the leave or pick another employee.',
                  to_char(v_date, 'YYYY-MM-DD'), replace(lr.leave_type, '_', ' ')),
           jsonb_build_object('leave_type', lr.leave_type, 'date', v_date)
      FROM public.leave_requests lr
     WHERE lr.employee_id = p_employee_id
       AND lr.status = 'approved'
       AND v_date BETWEEN (lr.start_date AT TIME ZONE 'UTC')::date AND (lr.end_date AT TIME ZONE 'UTC')::date;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n;

    IF p_shift_id IS NOT NULL THEN
        FOR v_other IN
            WITH req AS (
                SELECT ss.skill_id FROM public.shift_skills ss WHERE ss.shift_id = p_shift_id
                UNION
                SELECT (jsonb_array_elements_text(v_shift.required_skills))::uuid
                 WHERE jsonb_typeof(v_shift.required_skills) = 'array'
            )
            SELECT req.skill_id, sk.name AS skill_name,
                   EXISTS (SELECT 1 FROM public.employee_skills es WHERE es.employee_id = p_employee_id AND es.skill_id = req.skill_id) AS is_held,
                   (SELECT MAX(es.expiration_date) FROM public.employee_skills es WHERE es.employee_id = p_employee_id AND es.skill_id = req.skill_id) AS expires
              FROM req JOIN public.skills sk ON sk.id = req.skill_id
        LOOP
            IF NOT v_other.is_held THEN
                v_rows := v_rows + 1;
                RETURN QUERY SELECT false, 'V8_QUALIFICATIONS'::text, 'Qualifications'::text, 'BLOCKING'::text,
                    'Missing required skill'::text,
                    format('Required skill "%s" not held by employee.', v_other.skill_name),
                    jsonb_build_object('skill_id', v_other.skill_id, 'skill_name', v_other.skill_name);
            ELSIF v_other.expires IS NOT NULL AND v_other.expires < v_date THEN
                v_rows := v_rows + 1;
                RETURN QUERY SELECT false, 'V8_QUALIFICATION_EXPIRED'::text, 'Expired Qualification'::text, 'BLOCKING'::text,
                    'Required skill expired before shift date'::text,
                    format('Skill "%s" expired on %s before shift date %s.', v_other.skill_name, to_char(v_other.expires, 'YYYY-MM-DD'), to_char(v_date, 'YYYY-MM-DD')),
                    jsonb_build_object('skill_id', v_other.skill_id, 'skill_name', v_other.skill_name, 'expiration_date', v_other.expires);
            END IF;
        END LOOP;

        FOR v_other IN
            WITH req AS (
                SELECT sl.license_id FROM public.shift_licenses sl WHERE sl.shift_id = p_shift_id AND COALESCE(sl.is_required, true)
                UNION
                SELECT (jsonb_array_elements_text(v_shift.required_licenses))::uuid
                 WHERE jsonb_typeof(v_shift.required_licenses) = 'array'
            )
            SELECT req.license_id, l.name AS license_name,
                   EXISTS (SELECT 1 FROM public.employee_licenses el WHERE el.employee_id = p_employee_id AND el.license_id = req.license_id) AS is_held,
                   (SELECT MAX(el.expiration_date) FROM public.employee_licenses el WHERE el.employee_id = p_employee_id AND el.license_id = req.license_id) AS expires
              FROM req JOIN public.licenses l ON l.id = req.license_id
        LOOP
            IF NOT v_other.is_held THEN
                v_rows := v_rows + 1;
                RETURN QUERY SELECT false, 'V8_QUALIFICATIONS'::text, 'Qualifications'::text, 'BLOCKING'::text,
                    'Missing required license'::text,
                    format('Required license "%s" not held by employee.', v_other.license_name),
                    jsonb_build_object('license_id', v_other.license_id, 'license_name', v_other.license_name);
            ELSIF v_other.expires IS NOT NULL AND v_other.expires < v_date THEN
                v_rows := v_rows + 1;
                RETURN QUERY SELECT false, 'V8_QUALIFICATION_EXPIRED'::text, 'Expired Qualification'::text, 'BLOCKING'::text,
                    'Required license expired before shift date'::text,
                    format('License "%s" expired on %s before shift date %s.', v_other.license_name, to_char(v_other.expires, 'YYYY-MM-DD'), to_char(v_date, 'YYYY-MM-DD')),
                    jsonb_build_object('license_id', v_other.license_id, 'license_name', v_other.license_name, 'expiration_date', v_other.expires);
            END IF;
        END LOOP;
    END IF;

    IF NULLIF(v_shift.target_employment_type, '') IS NOT NULL THEN
        SELECT uc.employment_status::text INTO v_role_status
          FROM hr.user_contracts uc
         WHERE uc.user_id = p_employee_id
           AND uc.status = 'Active'
           AND uc.role_id = v_role
           AND (v_shift.sub_department_id IS NULL OR uc.sub_department_id = v_shift.sub_department_id OR uc.sub_department_id IS NULL)
         ORDER BY (uc.sub_department_id IS NOT DISTINCT FROM v_shift.sub_department_id) DESC,
                  (uc.sub_department_id IS NOT NULL) DESC,
                  uc.id
         LIMIT 1;

        IF v_role_status IS NOT NULL THEN
            v_held := v_role_status;
            v_target_ok := public.fn_normalize_employment_type(v_role_status) = v_shift.target_employment_type
                       AND (NOT COALESCE(v_shift.target_requires_flexible, false) OR lower(btrim(v_role_status)) LIKE 'flexible%');
        ELSE
            SELECT string_agg(DISTINCT uc.employment_status::text, ', '),
                   COALESCE(bool_or(public.fn_normalize_employment_type(uc.employment_status::text) = v_shift.target_employment_type
                                    AND (NOT COALESCE(v_shift.target_requires_flexible, false)
                                         OR lower(btrim(uc.employment_status::text)) LIKE 'flexible%')), false)
              INTO v_held, v_target_ok
              FROM hr.user_contracts uc
             WHERE uc.user_id = p_employee_id
               AND uc.status = 'Active'
               AND (v_shift.sub_department_id IS NULL OR uc.sub_department_id = v_shift.sub_department_id OR uc.sub_department_id IS NULL);
        END IF;

        IF NOT v_target_ok THEN
            v_rows := v_rows + 1;
            RETURN QUERY SELECT false, 'V8_EMPLOYMENT_TARGET'::text, 'Employment Target'::text, 'BLOCKING'::text,
                CASE WHEN COALESCE(v_shift.target_requires_flexible, false) THEN 'Requires Flexible Part-Time' ELSE 'Employment target mismatch' END,
                format('This shift is for %s staff, but the employee holds %s for this %s.',
                       CASE WHEN COALESCE(v_shift.target_requires_flexible, false) THEN 'Flexible Part-Time' ELSE v_shift.target_employment_type END,
                       COALESCE(v_held, 'no active contract'),
                       CASE WHEN v_role_status IS NOT NULL THEN 'role' ELSE 'sub-department' END),
                jsonb_build_object('target_employment_type', v_shift.target_employment_type, 'employee_status', v_held);
        END IF;
    END IF;

    RETURN QUERY SELECT * FROM internal.eba_evaluate(v_facts, v_shifts, v_rules);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n;

    IF v_rows = 0 THEN
        RETURN QUERY SELECT true, NULL::text, NULL::text, NULL::text, 'Passed'::text, 'All EBA compliance checks passed.'::text, '{}'::jsonb;
    END IF;
END;
$function$;
