-- ============================================================================
-- Compliance Module Phase 3 — Step 2a: Layers, lifecycle, strictness & merge
-- ============================================================================
-- Part of docs/architecture/compliance-module-phase-3-plan.md (Step 2) and
-- docs/architecture/multi-organization.md §16 (M4–M6, M8, D1, D3, D4).
--
-- Live base function definitions verified 2026-12-05 (pg_get_functiondef md5):
--   public.can_read_compliance_rule_set(uuid)                   de90fa1f5608bb6e30c5ebca8dc57340
--   internal.fn_invalidate_compliance_rule_set_cache()          955fa26aab2411bf7b4ec31abf86cdb9
--   internal.compliance_rule_set_for(uuid, date)                bde7f712524d70029527415a7c49f7f0
--   public.get_compliance_rule_set(uuid, date)                  05990e1f7b20e5f05251476f8f8bb723
-- ============================================================================

-- ── 1. Schema extensions: layers, lifecycle, citation_variants ───────────────

ALTER TABLE public.compliance_rule_sets
    ADD COLUMN layer           text        NOT NULL DEFAULT 'agreement'
        CHECK (layer IN ('statute', 'agreement', 'policy')),
    ADD COLUMN status          text        NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'published')),
    ADD COLUMN version         integer     NOT NULL DEFAULT 1
        CHECK (version >= 1),
    ADD COLUMN supersedes      uuid        NULL REFERENCES public.compliance_rule_sets(id) ON DELETE RESTRICT,
    ADD COLUMN published_at    timestamptz NULL,
    ADD COLUMN published_by    uuid        NULL,
    ADD COLUMN organization_id uuid        NULL REFERENCES public.organizations(id) ON DELETE RESTRICT;

UPDATE public.compliance_rule_sets
   SET layer        = 'agreement',
       status       = 'published',
       version      = 1,
       published_at = COALESCE(published_at, created_at)
 WHERE status = 'draft';

ALTER TABLE public.compliance_rule_sets
    DROP CONSTRAINT compliance_rule_sets_code_key,
    ADD CONSTRAINT compliance_rule_sets_code_version_key UNIQUE (code, version),
    ADD CONSTRAINT compliance_rule_sets_policy_org_check
        CHECK ((layer = 'policy' AND organization_id IS NOT NULL)
               OR (layer IN ('statute', 'agreement') AND organization_id IS NULL)),
    ADD CONSTRAINT compliance_rule_sets_published_at_check
        CHECK ((status = 'published') = (published_at IS NOT NULL));

ALTER TABLE public.compliance_rule_set_rules
    ADD COLUMN citation_variants jsonb NULL
        CHECK (citation_variants IS NULL OR jsonb_typeof(citation_variants) = 'object');

-- ── 2. Layered organization mappings & jurisdiction statute mappings ─────────

ALTER TABLE public.organization_compliance_rule_sets
    ADD COLUMN layer text NOT NULL DEFAULT 'agreement'
        CHECK (layer IN ('agreement', 'policy'));

ALTER TABLE public.organization_compliance_rule_sets
    DROP CONSTRAINT org_compliance_rule_sets_no_overlap,
    ADD CONSTRAINT org_compliance_rule_sets_no_overlap
        EXCLUDE USING gist (
            organization_id WITH =,
            layer WITH =,
            daterange(valid_from, valid_to, '[]') WITH &&
        );

DROP INDEX IF EXISTS public.idx_org_compliance_rule_sets_lookup;
CREATE INDEX idx_org_compliance_rule_sets_lookup
    ON public.organization_compliance_rule_sets (organization_id, layer, valid_from, valid_to);

CREATE TABLE public.jurisdiction_statute_rule_sets (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    jurisdiction text        NOT NULL REFERENCES public.jurisdictions(code) ON DELETE RESTRICT,
    rule_set_id  uuid        NOT NULL REFERENCES public.compliance_rule_sets(id) ON DELETE RESTRICT,
    valid_from   date        NOT NULL,
    valid_to     date,
    created_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT jurisdiction_statute_period_in_order
        CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT jurisdiction_statute_no_overlap
        EXCLUDE USING gist (
            jurisdiction WITH =,
            daterange(valid_from, valid_to, '[]') WITH &&
        )
);

CREATE INDEX idx_jurisdiction_statute_rule_sets_lookup
    ON public.jurisdiction_statute_rule_sets (jurisdiction, valid_from, valid_to);

ALTER TABLE public.jurisdiction_statute_rule_sets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.jurisdiction_statute_rule_sets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.jurisdiction_statute_rule_sets TO authenticated;
GRANT ALL ON public.jurisdiction_statute_rule_sets TO service_role;

CREATE POLICY jurisdiction_statute_rule_sets_select
    ON public.jurisdiction_statute_rule_sets
    FOR SELECT
    TO authenticated
    USING (public.sm_request_is_system() OR auth.uid() IS NOT NULL);

-- ── 3. Contract → Agreement link (D1) ────────────────────────────────────────

ALTER TABLE hr.user_contracts
    ADD COLUMN agreement_rule_set_id uuid    NULL REFERENCES public.compliance_rule_sets(id) ON DELETE RESTRICT,
    ADD COLUMN agreement_excluded    boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT user_contracts_agreement_exclusive
        CHECK (NOT (agreement_excluded AND agreement_rule_set_id IS NOT NULL));

CREATE OR REPLACE FUNCTION hr.fn_user_contracts_agreement_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_layer  text;
    v_status text;
BEGIN
    IF NEW.agreement_rule_set_id IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT rs.layer, rs.status INTO v_layer, v_status
      FROM public.compliance_rule_sets rs
     WHERE rs.id = NEW.agreement_rule_set_id;
    IF NOT FOUND OR v_layer <> 'agreement' OR v_status <> 'published' THEN
        RAISE EXCEPTION 'Contract agreement_rule_set_id % must reference a published agreement rule set',
            NEW.agreement_rule_set_id
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION hr.fn_user_contracts_agreement_check() FROM PUBLIC, anon;

CREATE TRIGGER trg_user_contracts_agreement_check
    BEFORE INSERT OR UPDATE OF agreement_rule_set_id ON hr.user_contracts
    FOR EACH ROW EXECUTE FUNCTION hr.fn_user_contracts_agreement_check();

CREATE OR REPLACE VIEW public.user_contracts
WITH (security_invoker = on) AS
SELECT id, user_id, organization_id, department_id, sub_department_id, role_id, status, start_date, end_date, notes,
       created_at, updated_at, created_by, access_level, employment_status, contracted_weekly_hours, is_apprentice,
       apprentice_type, apprentice_year, has_completed_year_12, is_trainee, trainee_category, trainee_level,
       trainee_exit_year, trainee_years_out, trainee_aqf_level, trainee_year, is_training_on_job, prefers_sba_loading,
       is_sws, sws_capacity_percentage, is_sws_trial, sws_trial_start_date, annual_guaranteed_hours, remuneration_level,
       ordinary_span_start, ordinary_span_end, ordinary_days, position_id, ordinary_hours_cycle_weeks,
       ordinary_hours_cycle_anchor, pay_basis, eba_exclusion_reason, annual_salary, engagement_kind,
       multi_hire_request_ref, agreement_rule_set_id, agreement_excluded
  FROM hr.user_contracts;

REVOKE ALL ON public.user_contracts FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_contracts TO authenticated;
GRANT ALL ON public.user_contracts TO service_role;

-- ── 4. Read RLS, mapping checks, immutability & cache invalidation ───────────

CREATE OR REPLACE FUNCTION public.can_read_compliance_rule_set(p_rule_set_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
    SELECT (public.sm_request_is_system() OR auth.uid() IS NOT NULL)
       AND p_rule_set_id IS NOT NULL
       AND (
           public.sm_request_is_system()
           OR EXISTS (
               SELECT 1
                 FROM public.compliance_rule_sets rs
                WHERE rs.id = p_rule_set_id
                  AND (
                      (rs.layer = 'statute' AND rs.status = 'published')
                      OR (rs.layer = 'agreement' AND rs.status = 'published' AND (
                          EXISTS (
                              SELECT 1 FROM public.organization_compliance_rule_sets ocrs
                               WHERE ocrs.rule_set_id = rs.id
                                 AND public.is_org_member(ocrs.organization_id)
                          )
                          OR EXISTS (
                              SELECT 1 FROM hr.user_contracts uc
                               WHERE uc.agreement_rule_set_id = rs.id
                                 AND public.is_org_member(uc.organization_id)
                          )
                      ))
                      OR (rs.layer = 'policy' AND rs.organization_id IS NOT NULL AND (
                          (rs.status = 'published' AND public.is_org_member(rs.organization_id))
                          OR (rs.status = 'draft' AND public.is_org_admin(rs.organization_id))
                      ))
                  )
           )
       );
$function$;

CREATE OR REPLACE FUNCTION public.fn_org_compliance_rule_set_layer_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_rs public.compliance_rule_sets;
BEGIN
    SELECT * INTO v_rs FROM public.compliance_rule_sets WHERE id = NEW.rule_set_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Compliance rule set % not found', NEW.rule_set_id USING ERRCODE = '23503';
    END IF;
    IF v_rs.status <> 'published' THEN
        RAISE EXCEPTION 'Compliance rule set % is %; only published rule sets may be mapped to an organization',
            v_rs.code, v_rs.status USING ERRCODE = '55000';
    END IF;
    IF v_rs.layer <> NEW.layer THEN
        RAISE EXCEPTION 'Compliance rule set % is in layer %, cannot be mapped as %',
            v_rs.code, v_rs.layer, NEW.layer USING ERRCODE = '23514';
    END IF;
    IF NEW.layer = 'policy' AND v_rs.organization_id IS DISTINCT FROM NEW.organization_id THEN
        RAISE EXCEPTION 'Policy rule set % belongs to another organization', v_rs.code USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_org_compliance_rule_set_layer_check() FROM PUBLIC, anon;

CREATE TRIGGER trg_org_compliance_rule_sets_layer_check
    BEFORE INSERT OR UPDATE ON public.organization_compliance_rule_sets
    FOR EACH ROW EXECUTE FUNCTION public.fn_org_compliance_rule_set_layer_check();

CREATE OR REPLACE FUNCTION public.fn_jurisdiction_statute_rule_set_check()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_rs public.compliance_rule_sets;
BEGIN
    SELECT * INTO v_rs FROM public.compliance_rule_sets WHERE id = NEW.rule_set_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Compliance rule set % not found', NEW.rule_set_id USING ERRCODE = '23503';
    END IF;
    IF v_rs.status <> 'published' THEN
        RAISE EXCEPTION 'Statute rule set % is %; only published rule sets may be mapped to a jurisdiction',
            v_rs.code, v_rs.status USING ERRCODE = '55000';
    END IF;
    IF v_rs.layer <> 'statute' THEN
        RAISE EXCEPTION 'Rule set % is in layer %, cannot be mapped as a jurisdiction statute',
            v_rs.code, v_rs.layer USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_jurisdiction_statute_rule_set_check() FROM PUBLIC, anon;

CREATE TRIGGER trg_jurisdiction_statute_rule_sets_check
    BEFORE INSERT OR UPDATE ON public.jurisdiction_statute_rule_sets
    FOR EACH ROW EXECUTE FUNCTION public.fn_jurisdiction_statute_rule_set_check();

CREATE OR REPLACE FUNCTION public.fn_compliance_rule_set_published_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
    IF current_setting('compliance.rule_set_lock', true) = 'off' OR OLD.status <> 'published' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'compliance rule set % (v%) is published and cannot be deleted',
            OLD.code, OLD.version USING ERRCODE = '55000';
    END IF;
    RAISE EXCEPTION 'compliance rule set % (v%) is published and immutable',
        OLD.code, OLD.version USING ERRCODE = '55000';
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_compliance_rule_set_published_lock() FROM PUBLIC, anon;

CREATE TRIGGER trg_compliance_rule_set_published_lock
    BEFORE UPDATE OR DELETE ON public.compliance_rule_sets
    FOR EACH ROW EXECUTE FUNCTION public.fn_compliance_rule_set_published_lock();

CREATE OR REPLACE FUNCTION public.fn_compliance_rule_set_rule_published_lock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_set_id uuid := COALESCE(NEW.rule_set_id, OLD.rule_set_id);
    v_rs     public.compliance_rule_sets;
BEGIN
    IF current_setting('compliance.rule_set_lock', true) = 'off' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;
    SELECT * INTO v_rs FROM public.compliance_rule_sets WHERE id = v_set_id;
    IF v_rs.status = 'published' THEN
        RAISE EXCEPTION 'rules of published compliance rule set % (v%) are immutable',
            v_rs.code, v_rs.version USING ERRCODE = '55000';
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_compliance_rule_set_rule_published_lock() FROM PUBLIC, anon;

CREATE TRIGGER trg_compliance_rule_set_rule_published_lock
    BEFORE INSERT OR UPDATE OR DELETE ON public.compliance_rule_set_rules
    FOR EACH ROW EXECUTE FUNCTION public.fn_compliance_rule_set_rule_published_lock();

CREATE OR REPLACE FUNCTION internal.fn_invalidate_compliance_rule_set_cache()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
    PERFORM set_config('compliance.rs_org', '', true);
    PERFORM set_config('compliance.rs_key', '', true);
    PERFORM set_config('compliance.rs_from', '', true);
    PERFORM set_config('compliance.rs_to', '', true);
    PERFORM set_config('compliance.rs_json', '', true);
    RETURN NULL;
END;
$function$;

CREATE TRIGGER trg_jurisdiction_statute_rule_sets_cache_inval
    AFTER INSERT OR UPDATE OR DELETE ON public.jurisdiction_statute_rule_sets
    FOR EACH STATEMENT EXECUTE FUNCTION internal.fn_invalidate_compliance_rule_set_cache();

-- ── 5. Strictness metadata, origins & stricter-wins merge ────────────────────

-- BEGIN GENERATED PARAM_STRICTNESS (do not edit by hand — run scripts/gen-compliance-strictness.mjs)
CREATE OR REPLACE FUNCTION internal.compliance_param_strictness(
    p_rule_id text,
    p_key     text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_dir text;
BEGIN
    v_dir := CASE p_rule_id || ':' || p_key
        WHEN 'FT_ONE_SHIFT_PER_DAY:max_shifts' THEN 'lower'
        WHEN 'SHAPE_BREAK_WINDOW:increment_minutes' THEN 'higher'
        WHEN 'SHAPE_FT_MIN_DAY:min_minutes' THEN 'higher'
        WHEN 'SHAPE_MAX_DURATION:max_minutes' THEN 'lower'
        WHEN 'SHAPE_MAX_DURATION:security_max_minutes' THEN 'lower'
        WHEN 'SHAPE_MEAL_BREAK:threshold_minutes' THEN 'lower'
        WHEN 'SHAPE_MEAL_BREAK:min_minutes' THEN 'higher'
        WHEN 'SHAPE_MEAL_BREAK_CEILING:max_minutes' THEN 'lower'
        WHEN 'SHAPE_MEAL_BREAK_CEILING:ft_security_max_minutes' THEN 'lower'
        WHEN 'SHAPE_MEAL_BREAK_TIMING:latest_minutes' THEN 'lower'
        WHEN 'SHAPE_MIN_ENGAGEMENT:standard_minutes' THEN 'higher'
        WHEN 'SHAPE_MIN_ENGAGEMENT:sunday_minutes' THEN 'higher'
        WHEN 'SHAPE_MIN_ENGAGEMENT:training_minutes' THEN 'higher'
        WHEN 'SHAPE_MIN_ENGAGEMENT_PH:min_minutes' THEN 'higher'
        WHEN 'SHAPE_REST_PAUSE_1:threshold_minutes' THEN 'lower'
        WHEN 'SHAPE_REST_PAUSE_1:duration_minutes' THEN 'higher'
        WHEN 'SHAPE_REST_PAUSE_2:threshold_minutes' THEN 'lower'
        WHEN 'SHAPE_REST_PAUSE_2:total_duration_minutes' THEN 'higher'
        WHEN 'SHAPE_REST_PAUSE_INCREMENT:increment_minutes' THEN 'higher'
        WHEN 'SHAPE_SPREAD_GUARDRAIL:max_spread_minutes' THEN 'lower'
        WHEN 'V8_20_IN_28:max_workdays' THEN 'lower'
        WHEN 'V8_20_IN_28:window_days' THEN 'higher'
        WHEN 'V8_CASUAL_SECURITY_ENGAGEMENT:min_minutes' THEN 'higher'
        WHEN 'V8_CASUAL_SECURITY_SPREAD:max_spread_minutes' THEN 'lower'
        WHEN 'V8_DAILY_MEAL_BREAK:threshold_minutes' THEN 'lower'
        WHEN 'V8_DAILY_MEAL_BREAK:min_minutes' THEN 'higher'
        WHEN 'V8_FT_DAYS_OFF:enforce' THEN 'higher'
        WHEN 'V8_FT_DAYS_OFF:pair_length_days' THEN 'higher'
        WHEN 'V8_FT_DAYS_OFF:min_observable_window_days' THEN 'lower'
        WHEN 'V8_MAX_DAILY_ENGAGEMENTS:max_engagements' THEN 'lower'
        WHEN 'V8_MAX_DAILY_HOURS:max_minutes' THEN 'lower'
        WHEN 'V8_MAX_DAILY_HOURS:security_max_minutes' THEN 'lower'
        WHEN 'V8_MIN_REST_GAP:min_minutes' THEN 'higher'
        WHEN 'V8_MIN_REST_GAP:agreement_min_minutes' THEN 'higher'
        WHEN 'V8_MIN_REST_GAP:multi_hire_min_minutes' THEN 'higher'
        WHEN 'V8_ORD_HOURS_AVG:cycle_weeks' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:weekly_limit_hours' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:security_cycle_weeks' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:security_weekly_limit_hours' THEN 'lower'
        WHEN 'V8_ORD_HOURS_CONTRACTED:window_days' THEN 'lower'
        WHEN 'V8_ORD_HOURS_PEAK:peak_window_days' THEN 'higher'
        WHEN 'V8_SPLIT_SHIFT:max_gap_minutes' THEN 'lower'
        WHEN 'V8_SPLIT_SHIFT_SPREAD:max_spread_minutes' THEN 'lower'
        WHEN 'V8_STREAK_LIMIT:max_consecutive_days' THEN 'lower'
        WHEN 'V8_STUDENT_VISA_LIMIT:max_hours' THEN 'lower'
        WHEN 'V8_STUDENT_VISA_LIMIT:window_days' THEN 'higher'
        ELSE NULL
    END;
    IF v_dir IS NULL THEN
        RAISE EXCEPTION 'Compliance parameter %.% has no registered strictness direction and cannot be merged',
            COALESCE(p_rule_id, '(null)'), COALESCE(p_key, '(null)')
            USING ERRCODE = 'P0002';
    END IF;
    RETURN v_dir;
END;
$function$;
-- END GENERATED PARAM_STRICTNESS

REVOKE ALL ON FUNCTION internal.compliance_param_strictness(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_param_strictness(text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.compliance_platform_invariant_rules()
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT ARRAY[
        'SHAPE_VALID_RANGE', 'SHAPE_BREAK_EXCEEDS_SHIFT',
        'V8_NO_OVERLAP', 'V8_LEAVE_CONFLICT',
        'V8_QUALIFICATIONS', 'V8_QUALIFICATION_EXPIRED', 'V8_EMPLOYMENT_TARGET'
    ]::text[];
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_policy_editable_rule(p_rule_id text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT p_rule_id IN ('SHAPE_SPREAD_GUARDRAIL', 'V8_AVAILABILITY_CONFLICT');
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_registered_rules()
RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT '{
        "SHAPE_VALID_RANGE": "BLOCKING", "SHAPE_BREAK_EXCEEDS_SHIFT": "BLOCKING",
        "SHAPE_MAX_DURATION": "BLOCKING", "SHAPE_SPREAD_GUARDRAIL": "WARNING",
        "SHAPE_FT_MIN_DAY": "BLOCKING", "SHAPE_MIN_ENGAGEMENT": "BLOCKING",
        "SHAPE_MIN_ENGAGEMENT_PH": "BLOCKING", "SHAPE_BREAK_WINDOW": "BLOCKING",
        "SHAPE_MEAL_BREAK": "BLOCKING", "SHAPE_MEAL_BREAK_CEILING": "BLOCKING",
        "SHAPE_MEAL_BREAK_TIMING": "WARNING", "SHAPE_SECURITY_PAID_BREAK": "BLOCKING",
        "SHAPE_REST_PAUSE_INCREMENT": "BLOCKING", "SHAPE_REST_PAUSE_1": "BLOCKING",
        "SHAPE_REST_PAUSE_2": "BLOCKING", "V8_NO_OVERLAP": "BLOCKING",
        "V8_LEAVE_CONFLICT": "BLOCKING", "V8_QUALIFICATIONS": "BLOCKING",
        "V8_QUALIFICATION_EXPIRED": "BLOCKING", "V8_EMPLOYMENT_TARGET": "BLOCKING",
        "V8_MIN_REST_GAP": "BLOCKING", "V8_MAX_DAILY_HOURS": "BLOCKING",
        "V8_SPLIT_SHIFT_SPREAD": "BLOCKING", "V8_CASUAL_SECURITY_SPREAD": "BLOCKING",
        "V8_CASUAL_SECURITY_ENGAGEMENT": "BLOCKING", "V8_SPLIT_SHIFT": "WARNING",
        "V8_MULTI_HIRE_ELIGIBILITY": "WARNING", "V8_MAX_DAILY_ENGAGEMENTS": "BLOCKING",
        "V8_DAILY_MEAL_BREAK": "BLOCKING", "V8_20_IN_28": "BLOCKING",
        "V8_STREAK_LIMIT": "BLOCKING", "V8_STUDENT_VISA_LIMIT": "BLOCKING",
        "V8_ORD_HOURS_AVG": "BLOCKING", "V8_ORD_HOURS_CONTRACTED": "WARNING",
        "V8_ORD_HOURS_PEAK": "WARNING", "V8_FT_DAYS_OFF": "WARNING",
        "V8_AVAILABILITY_CONFLICT": "WARNING", "FT_ONE_SHIFT_PER_DAY": "BLOCKING"
    }'::jsonb;
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_merge_param_value(p_rule_id text, p_key text, p_a jsonb, p_b jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_dir text := internal.compliance_param_strictness(p_rule_id, p_key);
    v_ta  text := jsonb_typeof(p_a);
    v_tb  text := jsonb_typeof(p_b);
BEGIN
    IF p_a IS NULL THEN RETURN p_b; END IF;
    IF p_b IS NULL THEN RETURN p_a; END IF;
    IF v_ta <> v_tb THEN
        RAISE EXCEPTION 'Cannot merge %.%: incompatible JSON types (% vs %)', p_rule_id, p_key, v_ta, v_tb USING ERRCODE = '22023';
    END IF;
    IF v_ta = 'number' THEN
        IF v_dir = 'lower' THEN RETURN CASE WHEN (p_b::text)::numeric < (p_a::text)::numeric THEN p_b ELSE p_a END;
        ELSE RETURN CASE WHEN (p_b::text)::numeric > (p_a::text)::numeric THEN p_b ELSE p_a END; END IF;
    ELSIF v_ta = 'boolean' THEN
        IF v_dir = 'higher' THEN RETURN to_jsonb((p_a::text)::boolean OR (p_b::text)::boolean);
        ELSE RETURN to_jsonb((p_a::text)::boolean AND (p_b::text)::boolean); END IF;
    ELSIF v_ta = 'array' THEN
        IF v_dir = 'higher' THEN
            RETURN (SELECT COALESCE(jsonb_agg(val ORDER BY val), '[]'::jsonb) FROM (
                SELECT DISTINCT (e::text)::numeric AS val FROM jsonb_array_elements(p_a) e
                UNION SELECT DISTINCT (e::text)::numeric AS val FROM jsonb_array_elements(p_b) e) u);
        ELSE
            RETURN (SELECT COALESCE(jsonb_agg(val ORDER BY val), '[]'::jsonb) FROM (
                SELECT (e::text)::numeric AS val FROM jsonb_array_elements(p_a) e
                INTERSECT SELECT (e::text)::numeric AS val FROM jsonb_array_elements(p_b) e) u);
        END IF;
    END IF;
    RAISE EXCEPTION 'Unsupported parameter type % for %.%', v_ta, p_rule_id, p_key USING ERRCODE = '22023';
END;
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_is_weaker_param(p_rule_id text, p_key text, p_baseline jsonb, p_candidate jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_dir text := internal.compliance_param_strictness(p_rule_id, p_key);
    v_tb  text := jsonb_typeof(p_baseline);
    v_tc  text := jsonb_typeof(p_candidate);
BEGIN
    IF p_baseline IS NULL OR p_candidate IS NULL THEN RETURN false; END IF;
    IF v_tb <> v_tc THEN
        RAISE EXCEPTION 'Cannot compare %.%: incompatible JSON types (% vs %)', p_rule_id, p_key, v_tb, v_tc USING ERRCODE = '22023';
    END IF;
    IF v_tb = 'number' THEN
        IF v_dir = 'lower' THEN RETURN (p_candidate::text)::numeric > (p_baseline::text)::numeric;
        ELSE RETURN (p_candidate::text)::numeric < (p_baseline::text)::numeric; END IF;
    ELSIF v_tb = 'boolean' THEN
        IF v_dir = 'higher' THEN RETURN (p_baseline::text)::boolean AND NOT (p_candidate::text)::boolean;
        ELSE RETURN (NOT (p_baseline::text)::boolean) AND (p_candidate::text)::boolean; END IF;
    ELSIF v_tb = 'array' THEN
        IF v_dir = 'higher' THEN
            RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(p_baseline) b WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidate) c WHERE (c::text)::numeric = (b::text)::numeric));
        ELSE
            RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidate) c WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_baseline) b WHERE (b::text)::numeric = (c::text)::numeric));
        END IF;
    END IF;
    RAISE EXCEPTION 'Unsupported parameter type % for %.%', v_tb, p_rule_id, p_key USING ERRCODE = '22023';
END;
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_rule_citation_variant(p_rules jsonb, p_rule_id text, p_variant text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_variants jsonb; v_branch text;
BEGIN
    IF p_rules IS NULL OR NOT (p_rules ? p_rule_id) THEN
        RAISE EXCEPTION 'Compliance rule set is missing rule %', p_rule_id USING ERRCODE = 'P0002';
    END IF;
    IF p_variant IS NOT NULL THEN
        v_variants := p_rules -> p_rule_id -> 'citation_variants';
        IF v_variants IS NOT NULL AND jsonb_typeof(v_variants) = 'object' THEN
            v_branch := NULLIF(v_variants ->> p_variant, '');
            IF v_branch IS NOT NULL THEN RETURN v_branch; END IF;
        END IF;
    END IF;
    RETURN internal.compliance_rule_citation(p_rules, p_rule_id);
END;
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_merge_rule_layers(p_layers jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_invariants text[] := internal.compliance_platform_invariant_rules();
    v_registry   jsonb  := internal.compliance_registered_rules();
    v_result     jsonb  := '{}'::jsonb;
    v_rule_id    text; v_reg_tier text; v_layer_obj jsonb; v_rule_obj jsonb;
    v_layer_name text; v_decided_by text; v_enabled boolean; v_tier text;
    v_params     jsonb; v_citation text; v_variants jsonb; v_win_layer text; v_win_by text;
    v_has_en     boolean; v_r_en boolean; v_r_tier text; v_r_params jsonb; v_r_cite text;
    v_r_vars     jsonb; v_tightened boolean; v_k text; v_new_val jsonb; v_merged_val jsonb;
BEGIN
    IF p_layers IS NULL OR jsonb_typeof(p_layers) <> 'array' THEN
        RAISE EXCEPTION 'compliance_merge_rule_layers requires a jsonb array of layers' USING ERRCODE = '22023';
    END IF;
    FOR v_rule_id, v_reg_tier IN SELECT key, value #>> '{}' FROM jsonb_each(v_registry) LOOP
        IF v_rule_id = ANY (v_invariants) THEN
            v_citation := ''; v_variants := NULL;
            FOR v_layer_obj IN SELECT elem FROM jsonb_array_elements(p_layers) AS elem LOOP
                v_rule_obj := v_layer_obj -> 'rules' -> v_rule_id;
                IF v_rule_obj IS NOT NULL THEN
                    IF NULLIF(v_rule_obj ->> 'citation', '') IS NOT NULL THEN v_citation := v_rule_obj ->> 'citation'; END IF;
                    IF v_rule_obj -> 'citation_variants' IS NOT NULL AND jsonb_typeof(v_rule_obj -> 'citation_variants') = 'object' THEN
                        v_variants := COALESCE(v_variants, '{}'::jsonb) || (v_rule_obj -> 'citation_variants');
                    END IF;
                END IF;
            END LOOP;
            v_result := jsonb_set(v_result, ARRAY[v_rule_id], jsonb_build_object(
                'enabled', true, 'tier', 'BLOCKING', 'params', '{}'::jsonb,
                'citation', v_citation, 'citation_variants', v_variants,
                'layer', 'platform', 'decided_by', 'platform'), true);
            CONTINUE;
        END IF;

        v_has_en := false; v_enabled := false; v_tier := v_reg_tier; v_params := '{}'::jsonb;
        v_citation := ''; v_variants := NULL; v_win_layer := NULL; v_win_by := NULL;

        FOR v_layer_obj IN SELECT elem FROM jsonb_array_elements(p_layers) AS elem LOOP
            v_rule_obj := v_layer_obj -> 'rules' -> v_rule_id;
            CONTINUE WHEN v_rule_obj IS NULL;
            v_layer_name := v_layer_obj ->> 'layer';
            v_decided_by := (v_layer_obj ->> 'code') || '@v' || COALESCE(v_layer_obj ->> 'version', '1');
            v_r_en       := COALESCE((v_rule_obj ->> 'enabled')::boolean, false);
            v_r_tier     := COALESCE(v_rule_obj ->> 'tier', v_reg_tier);
            v_r_params   := COALESCE(v_rule_obj -> 'params', '{}'::jsonb);
            v_r_cite     := COALESCE(v_rule_obj ->> 'citation', '');
            v_r_vars     := CASE WHEN jsonb_typeof(v_rule_obj -> 'citation_variants') = 'object' THEN v_rule_obj -> 'citation_variants' ELSE NULL END;
            IF NOT v_r_en THEN
                IF NOT v_has_en THEN
                    v_tier := v_r_tier; v_params := v_r_params; v_citation := v_r_cite;
                    v_variants := v_r_vars; v_win_layer := v_layer_name; v_win_by := v_decided_by;
                END IF;
                CONTINUE;
            END IF;
            IF NOT v_has_en THEN
                v_has_en := true; v_enabled := true; v_tier := v_r_tier; v_params := v_r_params;
                v_citation := v_r_cite; v_variants := v_r_vars; v_win_layer := v_layer_name; v_win_by := v_decided_by;
            ELSE
                v_tightened := false;
                IF v_r_tier = 'BLOCKING' AND v_tier <> 'BLOCKING' THEN v_tier := 'BLOCKING'; v_tightened := true; END IF;
                FOR v_k, v_new_val IN SELECT key, value FROM jsonb_each(v_r_params) LOOP
                    IF NOT (v_params ? v_k) THEN
                        v_params := jsonb_set(v_params, ARRAY[v_k], v_new_val, true); v_tightened := true;
                    ELSE
                        v_merged_val := internal.compliance_merge_param_value(v_rule_id, v_k, v_params -> v_k, v_new_val);
                        IF v_merged_val IS DISTINCT FROM (v_params -> v_k) THEN
                            v_params := jsonb_set(v_params, ARRAY[v_k], v_merged_val, true); v_tightened := true;
                        END IF;
                    END IF;
                END LOOP;
                IF v_tightened THEN
                    v_win_layer := v_layer_name; v_win_by := v_decided_by;
                    IF v_r_cite <> '' THEN v_citation := v_r_cite; END IF;
                    IF v_r_vars IS NOT NULL THEN v_variants := COALESCE(v_variants, '{}'::jsonb) || v_r_vars; END IF;
                END IF;
            END IF;
        END LOOP;

        v_result := jsonb_set(v_result, ARRAY[v_rule_id], jsonb_build_object(
            'enabled', v_enabled, 'tier', v_tier, 'params', v_params,
            'citation', v_citation, 'citation_variants', v_variants,
            'layer', v_win_layer, 'decided_by', v_win_by), true);
    END LOOP;
    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION internal.compliance_platform_invariant_rules() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_policy_editable_rule(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_registered_rules() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_merge_param_value(text, text, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_is_weaker_param(text, text, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_rule_citation_variant(jsonb, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_merge_rule_layers(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_platform_invariant_rules() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_policy_editable_rule(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_registered_rules() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_merge_param_value(text, text, jsonb, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_is_weaker_param(text, text, jsonb, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_citation_variant(jsonb, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_merge_rule_layers(jsonb) TO authenticated, service_role;

-- ── 6. Per-shift resolver: Statute ∘ Agreement(contract or org) ∘ Policy ─────

CREATE OR REPLACE FUNCTION internal.compliance_rules_for_shift(p_organization_id uuid, p_contract_id uuid, p_on_date date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_agr_key text := 'DEFAULT'; v_agr_set_id uuid := NULL; v_agr_excluded boolean := false;
    v_cache_key text; v_cached_key text; v_cached_from text; v_cached_to text; v_cached_json text;
    v_jur text; v_lineage text[]; v_layers jsonb := '[]'::jsonb;
    v_eff_from date := NULL; v_eff_to date := NULL; v_rec record; v_set_rules jsonb; v_merged jsonb;
BEGIN
    IF p_organization_id IS NULL OR p_on_date IS NULL THEN
        RAISE EXCEPTION 'Compliance rule set resolution requires organization_id and on_date' USING ERRCODE = '22023';
    END IF;
    IF p_contract_id IS NOT NULL THEN
        SELECT uc.agreement_rule_set_id, uc.agreement_excluded INTO v_agr_set_id, v_agr_excluded FROM hr.user_contracts uc WHERE uc.id = p_contract_id;
        IF v_agr_excluded THEN v_agr_key := 'NONE';
        ELSIF v_agr_set_id IS NOT NULL THEN v_agr_key := v_agr_set_id::text; END IF;
    END IF;
    v_cache_key := p_organization_id::text || ':' || v_agr_key;
    v_cached_key := NULLIF(current_setting('compliance.rs_key', true), '');
    IF v_cached_key = v_cache_key THEN
        v_cached_from := NULLIF(current_setting('compliance.rs_from', true), '');
        v_cached_to   := NULLIF(current_setting('compliance.rs_to', true), '');
        v_cached_json := NULLIF(current_setting('compliance.rs_json', true), '');
        IF v_cached_from IS NOT NULL AND v_cached_json IS NOT NULL AND p_on_date >= v_cached_from::date AND (v_cached_to IS NULL OR p_on_date <= v_cached_to::date) THEN
            RETURN v_cached_json::jsonb;
        END IF;
    END IF;

    v_jur := public.organization_jurisdiction(p_organization_id);
    IF v_jur IS NOT NULL THEN
        v_lineage := public.jurisdiction_lineage(v_jur);
        IF v_lineage IS NOT NULL THEN
            FOR v_rec IN
                SELECT rs.id, rs.code, rs.version, rs.layer, js.valid_from, js.valid_to
                  FROM unnest(v_lineage) WITH ORDINALITY AS lin(code, depth)
                  JOIN public.jurisdiction_statute_rule_sets js ON js.jurisdiction = lin.code AND js.valid_from <= p_on_date AND (js.valid_to IS NULL OR p_on_date <= js.valid_to)
                  JOIN public.compliance_rule_sets rs ON rs.id = js.rule_set_id AND rs.status = 'published' AND rs.layer = 'statute'
                 ORDER BY lin.depth DESC
            LOOP
                SELECT COALESCE(jsonb_object_agg(r.rule_id, jsonb_build_object('enabled', r.enabled, 'tier', r.tier, 'params', r.params, 'citation', r.citation, 'citation_variants', r.citation_variants)), '{}'::jsonb)
                  INTO v_set_rules FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rec.id;
                v_layers := v_layers || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'code', v_rec.code, 'version', v_rec.version, 'rules', v_set_rules));
                v_eff_from := CASE WHEN v_eff_from IS NULL THEN v_rec.valid_from ELSE GREATEST(v_eff_from, v_rec.valid_from) END;
                IF v_rec.valid_to IS NOT NULL THEN v_eff_to := CASE WHEN v_eff_to IS NULL THEN v_rec.valid_to ELSE LEAST(v_eff_to, v_rec.valid_to) END; END IF;
            END LOOP;
        END IF;
    END IF;

    IF NOT v_agr_excluded THEN
        IF v_agr_set_id IS NOT NULL THEN
            SELECT rs.id, rs.code, rs.version, rs.layer, DATE '1900-01-01' AS valid_from, NULL::date AS valid_to INTO v_rec
              FROM public.compliance_rule_sets rs WHERE rs.id = v_agr_set_id AND rs.status = 'published' AND rs.layer = 'agreement';
        ELSE
            SELECT rs.id, rs.code, rs.version, rs.layer, ocrs.valid_from, ocrs.valid_to INTO v_rec
              FROM public.organization_compliance_rule_sets ocrs
              JOIN public.compliance_rule_sets rs ON rs.id = ocrs.rule_set_id AND rs.status = 'published' AND rs.layer = 'agreement'
             WHERE ocrs.organization_id = p_organization_id AND ocrs.layer = 'agreement' AND ocrs.valid_from <= p_on_date AND (ocrs.valid_to IS NULL OR p_on_date <= ocrs.valid_to) LIMIT 1;
        END IF;
        IF FOUND THEN
            SELECT COALESCE(jsonb_object_agg(r.rule_id, jsonb_build_object('enabled', r.enabled, 'tier', r.tier, 'params', r.params, 'citation', r.citation, 'citation_variants', r.citation_variants)), '{}'::jsonb)
              INTO v_set_rules FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rec.id;
            v_layers := v_layers || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'code', v_rec.code, 'version', v_rec.version, 'rules', v_set_rules));
            v_eff_from := CASE WHEN v_eff_from IS NULL THEN v_rec.valid_from ELSE GREATEST(v_eff_from, v_rec.valid_from) END;
            IF v_rec.valid_to IS NOT NULL THEN v_eff_to := CASE WHEN v_eff_to IS NULL THEN v_rec.valid_to ELSE LEAST(v_eff_to, v_rec.valid_to) END; END IF;
        END IF;
    END IF;

    SELECT rs.id, rs.code, rs.version, rs.layer, ocrs.valid_from, ocrs.valid_to INTO v_rec
      FROM public.organization_compliance_rule_sets ocrs
      JOIN public.compliance_rule_sets rs ON rs.id = ocrs.rule_set_id AND rs.status = 'published' AND rs.layer = 'policy'
     WHERE ocrs.organization_id = p_organization_id AND ocrs.layer = 'policy' AND ocrs.valid_from <= p_on_date AND (ocrs.valid_to IS NULL OR p_on_date <= ocrs.valid_to) LIMIT 1;
    IF FOUND THEN
        SELECT COALESCE(jsonb_object_agg(r.rule_id, jsonb_build_object('enabled', r.enabled, 'tier', r.tier, 'params', r.params, 'citation', r.citation, 'citation_variants', r.citation_variants)), '{}'::jsonb)
          INTO v_set_rules FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rec.id;
        v_layers := v_layers || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'code', v_rec.code, 'version', v_rec.version, 'rules', v_set_rules));
        v_eff_from := CASE WHEN v_eff_from IS NULL THEN v_rec.valid_from ELSE GREATEST(v_eff_from, v_rec.valid_from) END;
        IF v_rec.valid_to IS NOT NULL THEN v_eff_to := CASE WHEN v_eff_to IS NULL THEN v_rec.valid_to ELSE LEAST(v_eff_to, v_rec.valid_to) END; END IF;
    END IF;

    IF jsonb_array_length(v_layers) = 0 THEN
        RAISE EXCEPTION 'No compliance rule set configured for organization % on %', p_organization_id, p_on_date USING ERRCODE = 'P0002';
    END IF;

    v_merged := internal.compliance_merge_rule_layers(v_layers);

    SELECT LEAST(COALESCE(v_eff_to, DATE '9999-12-31'),
                 COALESCE((SELECT MIN(ocrs.valid_from) - 1 FROM public.organization_compliance_rule_sets ocrs WHERE ocrs.organization_id = p_organization_id AND ocrs.valid_from > p_on_date), DATE '9999-12-31'),
                 COALESCE((SELECT MIN(js.valid_from) - 1 FROM public.jurisdiction_statute_rule_sets js WHERE v_lineage IS NOT NULL AND js.jurisdiction = ANY (v_lineage) AND js.valid_from > p_on_date), DATE '9999-12-31'))
      INTO v_eff_to;
    IF v_eff_to = DATE '9999-12-31' THEN v_eff_to := NULL; END IF;

    PERFORM set_config('compliance.rs_key',  v_cache_key, true);
    PERFORM set_config('compliance.rs_from', COALESCE(v_eff_from, p_on_date)::text, true);
    PERFORM set_config('compliance.rs_to',   COALESCE(v_eff_to::text, ''), true);
    PERFORM set_config('compliance.rs_json', v_merged::text, true);
    RETURN v_merged;
END;
$function$;

REVOKE ALL ON FUNCTION internal.compliance_rules_for_shift(uuid, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_rules_for_shift(uuid, uuid, date) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.compliance_rule_set_for(p_organization_id uuid, p_on_date date)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$ SELECT internal.compliance_rules_for_shift(p_organization_id, NULL::uuid, p_on_date); $function$;

DROP FUNCTION public.get_compliance_rule_set(uuid, date);

CREATE FUNCTION public.get_compliance_rule_set(p_organization_id uuid, p_on_date date, p_contract_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_rules jsonb; v_jur text; v_lineage text[]; v_agr_set_id uuid := NULL; v_agr_excluded boolean := false;
    v_layers_meta jsonb := '[]'::jsonb; v_has_primary boolean := false;
    v_prim_id uuid; v_prim_code text; v_prim_name text; v_prim_instr text; v_prim_jur text; v_prim_layer text; v_prim_version integer;
    v_eff_from date := NULL; v_eff_to date := NULL; v_rec record;
BEGIN
    IF p_organization_id IS NULL OR p_on_date IS NULL THEN
        RAISE EXCEPTION 'organization_id and on_date are required' USING ERRCODE = '22023';
    END IF;
    IF NOT public.sm_request_is_system() AND auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Not authorised to read compliance rule sets' USING ERRCODE = '42501';
    END IF;
    v_rules := internal.compliance_rules_for_shift(p_organization_id, p_contract_id, p_on_date);
    IF p_contract_id IS NOT NULL THEN
        SELECT uc.agreement_rule_set_id, uc.agreement_excluded INTO v_agr_set_id, v_agr_excluded FROM hr.user_contracts uc WHERE uc.id = p_contract_id;
    END IF;
    v_jur := public.organization_jurisdiction(p_organization_id);
    IF v_jur IS NOT NULL THEN
        v_lineage := public.jurisdiction_lineage(v_jur);
        IF v_lineage IS NOT NULL THEN
            FOR v_rec IN
                SELECT rs.id, rs.code, rs.name, rs.instrument, rs.jurisdiction, rs.layer, rs.version, js.valid_from, js.valid_to
                  FROM unnest(v_lineage) WITH ORDINALITY AS lin(code, depth)
                  JOIN public.jurisdiction_statute_rule_sets js ON js.jurisdiction = lin.code AND js.valid_from <= p_on_date AND (js.valid_to IS NULL OR p_on_date <= js.valid_to)
                  JOIN public.compliance_rule_sets rs ON rs.id = js.rule_set_id AND rs.status = 'published' AND rs.layer = 'statute'
                 ORDER BY lin.depth DESC
            LOOP
                v_layers_meta := v_layers_meta || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'id', v_rec.id, 'code', v_rec.code, 'name', v_rec.name, 'instrument', v_rec.instrument, 'version', v_rec.version, 'valid_from', v_rec.valid_from, 'valid_to', v_rec.valid_to));
                v_eff_from := CASE WHEN v_eff_from IS NULL THEN v_rec.valid_from ELSE GREATEST(v_eff_from, v_rec.valid_from) END;
                IF v_rec.valid_to IS NOT NULL THEN v_eff_to := CASE WHEN v_eff_to IS NULL THEN v_rec.valid_to ELSE LEAST(v_eff_to, v_rec.valid_to) END; END IF;
                IF NOT v_has_primary THEN v_has_primary := true; v_prim_id := v_rec.id; v_prim_code := v_rec.code; v_prim_name := v_rec.name; v_prim_instr := v_rec.instrument; v_prim_jur := v_rec.jurisdiction; v_prim_layer := v_rec.layer; v_prim_version := v_rec.version; END IF;
            END LOOP;
        END IF;
    END IF;
    IF NOT v_agr_excluded THEN
        IF v_agr_set_id IS NOT NULL THEN
            SELECT rs.id, rs.code, rs.name, rs.instrument, rs.jurisdiction, rs.layer, rs.version, DATE '1900-01-01' AS valid_from, NULL::date AS valid_to INTO v_rec
              FROM public.compliance_rule_sets rs WHERE rs.id = v_agr_set_id AND rs.status = 'published' AND rs.layer = 'agreement';
        ELSE
            SELECT rs.id, rs.code, rs.name, rs.instrument, rs.jurisdiction, rs.layer, rs.version, ocrs.valid_from, ocrs.valid_to INTO v_rec
              FROM public.organization_compliance_rule_sets ocrs
              JOIN public.compliance_rule_sets rs ON rs.id = ocrs.rule_set_id AND rs.status = 'published' AND rs.layer = 'agreement'
             WHERE ocrs.organization_id = p_organization_id AND ocrs.layer = 'agreement' AND ocrs.valid_from <= p_on_date AND (ocrs.valid_to IS NULL OR p_on_date <= ocrs.valid_to) LIMIT 1;
        END IF;
        IF FOUND THEN
            v_layers_meta := v_layers_meta || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'id', v_rec.id, 'code', v_rec.code, 'name', v_rec.name, 'instrument', v_rec.instrument, 'version', v_rec.version, 'valid_from', v_rec.valid_from, 'valid_to', v_rec.valid_to));
            v_eff_from := CASE WHEN v_eff_from IS NULL THEN v_rec.valid_from ELSE GREATEST(v_eff_from, v_rec.valid_from) END;
            IF v_rec.valid_to IS NOT NULL THEN v_eff_to := CASE WHEN v_eff_to IS NULL THEN v_rec.valid_to ELSE LEAST(v_eff_to, v_rec.valid_to) END; END IF;
            v_has_primary := true; v_prim_id := v_rec.id; v_prim_code := v_rec.code; v_prim_name := v_rec.name; v_prim_instr := v_rec.instrument; v_prim_jur := v_rec.jurisdiction; v_prim_layer := v_rec.layer; v_prim_version := v_rec.version;
        END IF;
    END IF;
    SELECT rs.id, rs.code, rs.name, rs.instrument, rs.jurisdiction, rs.layer, rs.version, ocrs.valid_from, ocrs.valid_to INTO v_rec
      FROM public.organization_compliance_rule_sets ocrs
      JOIN public.compliance_rule_sets rs ON rs.id = ocrs.rule_set_id AND rs.status = 'published' AND rs.layer = 'policy'
     WHERE ocrs.organization_id = p_organization_id AND ocrs.layer = 'policy' AND ocrs.valid_from <= p_on_date AND (ocrs.valid_to IS NULL OR p_on_date <= ocrs.valid_to) LIMIT 1;
    IF FOUND THEN
        v_layers_meta := v_layers_meta || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'id', v_rec.id, 'code', v_rec.code, 'name', v_rec.name, 'instrument', v_rec.instrument, 'version', v_rec.version, 'valid_from', v_rec.valid_from, 'valid_to', v_rec.valid_to));
        v_eff_from := CASE WHEN v_eff_from IS NULL THEN v_rec.valid_from ELSE GREATEST(v_eff_from, v_rec.valid_from) END;
        IF v_rec.valid_to IS NOT NULL THEN v_eff_to := CASE WHEN v_eff_to IS NULL THEN v_rec.valid_to ELSE LEAST(v_eff_to, v_rec.valid_to) END; END IF;
        IF NOT v_has_primary THEN v_has_primary := true; v_prim_id := v_rec.id; v_prim_code := v_rec.code; v_prim_name := v_rec.name; v_prim_instr := v_rec.instrument; v_prim_jur := v_rec.jurisdiction; v_prim_layer := v_rec.layer; v_prim_version := v_rec.version; END IF;
    END IF;
    RETURN jsonb_build_object('id', v_prim_id, 'code', v_prim_code, 'name', v_prim_name, 'instrument', v_prim_instr, 'jurisdiction', COALESCE(v_jur, v_prim_jur), 'layer', v_prim_layer, 'version', v_prim_version, 'valid_from', v_eff_from, 'valid_to', v_eff_to, 'layers', v_layers_meta, 'rules', v_rules);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_compliance_rule_set(uuid, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compliance_rule_set(uuid, date, uuid) TO authenticated, service_role;

-- ── 7. Lifecycle RPC: publish_compliance_rule_set ────────────────────────────

CREATE OR REPLACE FUNCTION public.publish_compliance_rule_set(p_rule_set_id uuid, p_valid_from date DEFAULT NULL, p_valid_to date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_rs public.compliance_rule_sets; v_jur text; v_lineage text[]; v_check_date date := COALESCE(p_valid_from, CURRENT_DATE);
    v_stat_layers jsonb := '[]'::jsonb; v_stat_rules jsonb := NULL; v_set_rules jsonb;
    v_reg jsonb := internal.compliance_registered_rules(); v_rec record; v_r record; v_stat_entry jsonb; v_k text; v_stat_val jsonb;
BEGIN
    SELECT * INTO v_rs FROM public.compliance_rule_sets WHERE id = p_rule_set_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Compliance rule set % not found', p_rule_set_id USING ERRCODE = 'P0002'; END IF;
    IF v_rs.layer IN ('statute', 'agreement') THEN
        IF NOT public.sm_request_is_system() THEN RAISE EXCEPTION 'Only the platform may publish % rule sets', v_rs.layer USING ERRCODE = '42501'; END IF;
    ELSE
        IF NOT public.sm_request_is_system() AND NOT public.is_org_admin(v_rs.organization_id) THEN RAISE EXCEPTION 'Only an organization Administrator may publish policy rule sets' USING ERRCODE = '42501'; END IF;
    END IF;
    IF v_rs.status <> 'draft' THEN RAISE EXCEPTION 'Compliance rule set % (v%) is already published', v_rs.code, v_rs.version USING ERRCODE = '55000'; END IF;
    IF p_valid_to IS NOT NULL AND (p_valid_from IS NULL OR p_valid_to < p_valid_from) THEN RAISE EXCEPTION 'valid_to must be on or after valid_from' USING ERRCODE = '22023'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rs.id) THEN RAISE EXCEPTION 'Compliance rule set % (v%) has no rules', v_rs.code, v_rs.version USING ERRCODE = '55000'; END IF;

    IF v_rs.layer = 'policy' THEN
        FOR v_r IN SELECT r.rule_id, r.enabled, r.tier FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rs.id LOOP
            IF NOT internal.compliance_policy_editable_rule(v_r.rule_id) THEN
                IF NOT v_r.enabled THEN RAISE EXCEPTION 'Policy rule set cannot disable non-policy rule %', v_r.rule_id USING ERRCODE = '42501'; END IF;
                IF v_reg ? v_r.rule_id AND v_r.tier <> (v_reg ->> v_r.rule_id) THEN RAISE EXCEPTION 'Policy rule set cannot retier non-policy rule % (registry tier is %)', v_r.rule_id, (v_reg ->> v_r.rule_id) USING ERRCODE = '42501'; END IF;
            END IF;
        END LOOP;
    END IF;

    IF v_rs.layer IN ('agreement', 'policy') THEN
        v_jur := CASE WHEN v_rs.layer = 'policy' THEN public.organization_jurisdiction(v_rs.organization_id) ELSE v_rs.jurisdiction END;
        IF v_jur IS NOT NULL THEN
            v_lineage := public.jurisdiction_lineage(v_jur);
            IF v_lineage IS NOT NULL THEN
                FOR v_rec IN
                    SELECT rs.id, rs.code, rs.version, rs.layer
                      FROM unnest(v_lineage) WITH ORDINALITY AS lin(code, depth)
                      JOIN public.jurisdiction_statute_rule_sets js ON js.jurisdiction = lin.code AND js.valid_from <= v_check_date AND (js.valid_to IS NULL OR v_check_date <= js.valid_to)
                      JOIN public.compliance_rule_sets rs ON rs.id = js.rule_set_id AND rs.status = 'published' AND rs.layer = 'statute'
                     ORDER BY lin.depth DESC
                LOOP
                    SELECT COALESCE(jsonb_object_agg(r.rule_id, jsonb_build_object('enabled', r.enabled, 'tier', r.tier, 'params', r.params, 'citation', r.citation, 'citation_variants', r.citation_variants)), '{}'::jsonb)
                      INTO v_set_rules FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rec.id;
                    v_stat_layers := v_stat_layers || jsonb_build_array(jsonb_build_object('layer', v_rec.layer, 'code', v_rec.code, 'version', v_rec.version, 'rules', v_set_rules));
                END LOOP;
            END IF;
        END IF;
        IF jsonb_array_length(v_stat_layers) > 0 THEN
            v_stat_rules := internal.compliance_merge_rule_layers(v_stat_layers);
            FOR v_r IN SELECT r.rule_id, r.enabled, r.tier, r.params FROM public.compliance_rule_set_rules r WHERE r.rule_set_id = v_rs.id LOOP
                v_stat_entry := v_stat_rules -> v_r.rule_id;
                CONTINUE WHEN v_stat_entry IS NULL OR COALESCE((v_stat_entry ->> 'layer'), '') <> 'statute' OR NOT COALESCE((v_stat_entry ->> 'enabled')::boolean, false);
                IF NOT v_r.enabled THEN RAISE EXCEPTION 'Cannot publish %: rule % is mandated by Statute (%) and cannot be disabled', v_rs.code, v_r.rule_id, v_stat_entry ->> 'decided_by' USING ERRCODE = '23514'; END IF;
                IF (v_stat_entry ->> 'tier') = 'BLOCKING' AND v_r.tier <> 'BLOCKING' THEN RAISE EXCEPTION 'Cannot publish %: rule % is BLOCKING under Statute (%) and cannot be downgraded to %', v_rs.code, v_r.rule_id, v_stat_entry ->> 'decided_by', v_r.tier USING ERRCODE = '23514'; END IF;
                FOR v_k, v_stat_val IN SELECT key, value FROM jsonb_each(v_stat_entry -> 'params') LOOP
                    IF (v_r.params ? v_k) AND internal.compliance_is_weaker_param(v_r.rule_id, v_k, v_stat_val, v_r.params -> v_k) THEN
                        RAISE EXCEPTION 'Cannot publish %: %.% (%) is weaker than Statute % (%)', v_rs.code, v_r.rule_id, v_k, v_r.params ->> v_k, v_stat_entry ->> 'decided_by', v_stat_val::text USING ERRCODE = '23514';
                    END IF;
                END LOOP;
            END LOOP;
        END IF;
    END IF;

    UPDATE public.compliance_rule_sets SET status = 'published', published_at = now(), published_by = auth.uid() WHERE id = v_rs.id;

    IF p_valid_from IS NOT NULL THEN
        IF v_rs.layer = 'statute' THEN
            IF v_rs.jurisdiction IS NULL THEN RAISE EXCEPTION 'Statute rule set % has no jurisdiction', v_rs.code USING ERRCODE = '22023'; END IF;
            UPDATE public.jurisdiction_statute_rule_sets js SET valid_to = p_valid_from - 1 WHERE js.jurisdiction = v_rs.jurisdiction AND js.valid_to IS NULL AND js.valid_from < p_valid_from;
            INSERT INTO public.jurisdiction_statute_rule_sets (jurisdiction, rule_set_id, valid_from, valid_to) VALUES (v_rs.jurisdiction, v_rs.id, p_valid_from, p_valid_to);
        ELSIF v_rs.layer = 'policy' THEN
            UPDATE public.organization_compliance_rule_sets ocrs SET valid_to = p_valid_from - 1 WHERE ocrs.organization_id = v_rs.organization_id AND ocrs.layer = 'policy' AND ocrs.valid_to IS NULL AND ocrs.valid_from < p_valid_from;
            INSERT INTO public.organization_compliance_rule_sets (organization_id, rule_set_id, layer, valid_from, valid_to) VALUES (v_rs.organization_id, v_rs.id, 'policy', p_valid_from, p_valid_to);
        END IF;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.publish_compliance_rule_set(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_compliance_rule_set(uuid, date, date) TO authenticated, service_role;

-- ── 8. Seeds: AU Statute, ICC Agreement re-layer, Policy sets, BCEC draft ────

DO $$
BEGIN
    PERFORM set_config('compliance.rule_set_lock', 'off', true);

    INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, published_at)
    SELECT '10000000-0000-4000-8000-000000000010'::uuid, 'au_statute_2025', 'Australian Federal Employment Statute', 'Migration Act 1958 (Cth)',
           CASE WHEN EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = 'AU') THEN 'AU' ELSE NULL END,
           'statute', 'published', 1, now()
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
    VALUES ('10000000-0000-4000-8000-000000000010'::uuid, 'V8_STUDENT_VISA_LIMIT', true, 'BLOCKING', '{"max_hours":48,"window_days":14}'::jsonb, 'Migration Act 1958 (Cth), visa condition 8105')
    ON CONFLICT (rule_set_id, rule_id) DO NOTHING;

    IF EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = 'AU') THEN
        INSERT INTO public.jurisdiction_statute_rule_sets (id, jurisdiction, rule_set_id, valid_from, valid_to)
        VALUES ('10000000-0000-4000-8000-000000000201'::uuid, 'AU', '10000000-0000-4000-8000-000000000010'::uuid, DATE '2024-01-01', NULL::date)
        ON CONFLICT DO NOTHING;
    END IF;

    DELETE FROM public.compliance_rule_set_rules
     WHERE rule_set_id = '10000000-0000-4000-8000-000000000001'::uuid
       AND rule_id IN ('V8_STUDENT_VISA_LIMIT', 'SHAPE_SPREAD_GUARDRAIL', 'V8_AVAILABILITY_CONFLICT');

    UPDATE public.compliance_rule_set_rules SET citation_variants = CASE rule_id
        WHEN 'V8_ORD_HOURS_AVG' THEN '{"security":"ICC EBA Sch 3 §3.1(d)"}'::jsonb
        WHEN 'SHAPE_MEAL_BREAK' THEN '{"ft_security":"ICC EBA Sch 3 §3.2(a)","security":"ICC EBA Sch 3 §5.3(a)"}'::jsonb
        WHEN 'SHAPE_MEAL_BREAK_CEILING' THEN '{"ft_security":"ICC EBA Sch 3 §3.2(a)","security":"ICC EBA Sch 3 §5.3(a)"}'::jsonb
        WHEN 'SHAPE_MEAL_BREAK_TIMING' THEN '{"ft_security":"ICC EBA Sch 3 §3.2(b)","security":"ICC EBA Sch 3 §5.3(b)"}'::jsonb
        WHEN 'V8_DAILY_MEAL_BREAK' THEN '{"ft_security":"ICC EBA Sch 3 §3.2(a)","security":"ICC EBA Sch 3 §5.3(a)"}'::jsonb
        WHEN 'V8_MIN_REST_GAP' THEN '{"agreement":"ICC EBA cl 40.2","multi_hire":"ICC EBA cl 40.3 / cl 13.1(f)"}'::jsonb
        WHEN 'SHAPE_MAX_DURATION' THEN '{"security":"ICC EBA Sch 3 §3.1 / §5.3"}'::jsonb
        WHEN 'V8_MAX_DAILY_HOURS' THEN '{"security":"ICC EBA Sch 3 §3.1 / §5.3"}'::jsonb
        ELSE citation_variants END
     WHERE rule_set_id = '10000000-0000-4000-8000-000000000001'::uuid
       AND rule_id IN ('V8_ORD_HOURS_AVG', 'SHAPE_MEAL_BREAK', 'SHAPE_MEAL_BREAK_CEILING', 'SHAPE_MEAL_BREAK_TIMING', 'V8_DAILY_MEAL_BREAK', 'V8_MIN_REST_GAP', 'SHAPE_MAX_DURATION', 'V8_MAX_DAILY_HOURS');

    IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = '00000000-0000-0000-0000-000000000001'::uuid) THEN
        INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, published_at, organization_id)
        VALUES ('10000000-0000-4000-8000-000000000020'::uuid, 'icc_sydney_policy', 'ICC Sydney Scheduling Policy', 'ICC Sydney Scheduling Policy',
                CASE WHEN EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = 'AU-NSW') THEN 'AU-NSW' ELSE NULL END,
                'policy', 'published', 1, now(), '00000000-0000-0000-0000-000000000001'::uuid)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
        VALUES ('10000000-0000-4000-8000-000000000020'::uuid, 'SHAPE_SPREAD_GUARDRAIL', true, 'WARNING', '{"max_spread_minutes":720}'::jsonb, 'ICC Sydney scheduling guideline'),
               ('10000000-0000-4000-8000-000000000020'::uuid, 'V8_AVAILABILITY_CONFLICT', true, 'WARNING', '{}'::jsonb, 'Roster preferences')
        ON CONFLICT (rule_set_id, rule_id) DO NOTHING;
        INSERT INTO public.organization_compliance_rule_sets (id, organization_id, rule_set_id, layer, valid_from, valid_to)
        VALUES ('10000000-0000-4000-8000-000000000120'::uuid, '00000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-4000-8000-000000000020'::uuid, 'policy', DATE '2024-01-01', NULL::date)
        ON CONFLICT DO NOTHING;
    END IF;

    IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid) THEN
        INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, published_at, organization_id)
        VALUES ('10000000-0000-4000-8000-000000000021'::uuid, 'bcec_policy', 'BCEC Scheduling Policy', 'BCEC Scheduling Policy',
                CASE WHEN EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = 'AU-QLD-BNE') THEN 'AU-QLD-BNE' ELSE NULL END,
                'policy', 'published', 1, now(), 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid)
        ON CONFLICT (id) DO NOTHING;
        INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
        VALUES ('10000000-0000-4000-8000-000000000021'::uuid, 'SHAPE_SPREAD_GUARDRAIL', true, 'WARNING', '{"max_spread_minutes":720}'::jsonb, 'Venue scheduling guideline'),
               ('10000000-0000-4000-8000-000000000021'::uuid, 'V8_AVAILABILITY_CONFLICT', true, 'WARNING', '{}'::jsonb, 'Roster preferences')
        ON CONFLICT (rule_set_id, rule_id) DO NOTHING;
        INSERT INTO public.organization_compliance_rule_sets (id, organization_id, rule_set_id, layer, valid_from, valid_to)
        VALUES ('10000000-0000-4000-8000-000000000121'::uuid, 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid, '10000000-0000-4000-8000-000000000021'::uuid, 'policy', DATE '2024-01-01', NULL::date)
        ON CONFLICT DO NOTHING;
    END IF;

    INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, published_at)
    SELECT '10000000-0000-4000-8000-000000000002'::uuid, 'bcec_uca_2009', 'BCEC Union Collective Agreement 2009', 'Brisbane Convention & Exhibition Centre Union Collective Agreement 2009',
           CASE WHEN EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = 'AU-QLD-BNE') THEN 'AU-QLD-BNE' ELSE NULL END,
           'agreement', 'draft', 1, NULL::timestamptz
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation, citation_variants)
    VALUES
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_MAX_DURATION', true, 'BLOCKING', '{"max_minutes":720,"security_max_minutes":720}'::jsonb, 'BCEC UCA 2009 cl 4.3(4) / cl 4.4(1)', '{"security":"BCEC UCA 2009 Security MOA (b)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_FT_MIN_DAY', true, 'BLOCKING', '{"min_minutes":456}'::jsonb, 'BCEC UCA 2009 cl 4.1(1)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_MIN_ENGAGEMENT', true, 'BLOCKING', '{"standard_minutes":180,"sunday_minutes":180,"training_minutes":180}'::jsonb, 'BCEC UCA 2009 cl 4.2(4) / cl 4.3(4) / cl 4.4(4)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_MIN_ENGAGEMENT_PH', true, 'BLOCKING', '{"min_minutes":240}'::jsonb, 'BCEC UCA 2009 cl 5.10(1)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_BREAK_WINDOW', true, 'BLOCKING', '{"increment_minutes":1}'::jsonb, 'BCEC UCA 2009 cl 4.6', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_MEAL_BREAK', true, 'WARNING', '{"min_minutes":30,"threshold_minutes":360}'::jsonb, 'BCEC UCA 2009 cl 4.6(1)-(3)', '{"security":"BCEC UCA 2009 Security MOA (d)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_MEAL_BREAK_CEILING', true, 'BLOCKING', '{"ft_security_max_minutes":30,"max_minutes":60}'::jsonb, 'BCEC UCA 2009 cl 4.6(1)', '{"ft_security":"BCEC UCA 2009 Security MOA (d)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_MEAL_BREAK_TIMING', true, 'WARNING', '{"latest_minutes":360}'::jsonb, 'BCEC UCA 2009 cl 4.6(3)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_SECURITY_PAID_BREAK', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009 (Security MOA (d) provides an unpaid 30-minute meal break)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_REST_PAUSE_INCREMENT', true, 'BLOCKING', '{"increment_minutes":10}'::jsonb, 'BCEC UCA 2009 cl 4.7(1)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_REST_PAUSE_1', true, 'BLOCKING', '{"duration_minutes":10,"threshold_minutes":240}'::jsonb, 'BCEC UCA 2009 cl 4.7(1)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'SHAPE_REST_PAUSE_2', true, 'BLOCKING', '{"threshold_minutes":456,"total_duration_minutes":20}'::jsonb, 'BCEC UCA 2009 cl 4.7(1)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_LEAVE_CONFLICT', true, 'BLOCKING', '{}'::jsonb, 'BCEC UCA 2009 Part 5', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_QUALIFICATIONS', true, 'BLOCKING', '{}'::jsonb, 'BCEC UCA 2009 cl 2.9 / cl 2.10', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_QUALIFICATION_EXPIRED', true, 'BLOCKING', '{}'::jsonb, 'BCEC UCA 2009 cl 2.9 / cl 2.10', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_MIN_REST_GAP', true, 'BLOCKING', '{"agreement_min_minutes":480,"min_minutes":600,"multi_hire_min_minutes":480}'::jsonb, 'BCEC UCA 2009 cl 4.10(1)', '{"multi_hire":"BCEC UCA 2009 cl 2.4(e)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_MAX_DAILY_HOURS', true, 'BLOCKING', '{"max_minutes":720,"security_max_minutes":720}'::jsonb, 'BCEC UCA 2009 cl 4.3(4) / cl 4.4(1)', '{"security":"BCEC UCA 2009 Security MOA (b)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_SPLIT_SHIFT_SPREAD', true, 'BLOCKING', '{"max_spread_minutes":720}'::jsonb, 'BCEC UCA 2009 cl 4.11', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_CASUAL_SECURITY_SPREAD', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_CASUAL_SECURITY_ENGAGEMENT', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_SPLIT_SHIFT', false, 'WARNING', '{}'::jsonb, 'Not in BCEC UCA 2009 (cl 4.11 sets no maximum gap)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_MULTI_HIRE_ELIGIBILITY', true, 'WARNING', '{}'::jsonb, 'BCEC UCA 2009 cl 2.4', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_MAX_DAILY_ENGAGEMENTS', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009 (cl 4.4(5) permits any number of casual shifts per day)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_DAILY_MEAL_BREAK', true, 'WARNING', '{"min_minutes":30,"threshold_minutes":360}'::jsonb, 'BCEC UCA 2009 cl 4.6(2)-(3)', '{"security":"BCEC UCA 2009 Security MOA (d)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_20_IN_28', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_STREAK_LIMIT', true, 'BLOCKING', '{"max_consecutive_days":10}'::jsonb, 'BCEC UCA 2009 cl 4.3(6)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_ORD_HOURS_AVG', true, 'BLOCKING', '{"cycle_weeks":4,"security_cycle_weeks":4,"security_weekly_limit_hours":40.25,"weekly_limit_hours":38}'::jsonb, 'BCEC UCA 2009 cl 4.1(1)', '{"security":"BCEC UCA 2009 Security MOA (c)"}'::jsonb),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_ORD_HOURS_CONTRACTED', true, 'WARNING', '{"window_days":7}'::jsonb, 'BCEC UCA 2009 cl 4.2(2)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_ORD_HOURS_PEAK', true, 'WARNING', '{"peak_window_days":[7,14,21]}'::jsonb, 'BCEC UCA 2009 cl 4.1(1)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'V8_FT_DAYS_OFF', true, 'WARNING', '{"enforce":false,"min_observable_window_days":14,"pair_length_days":2}'::jsonb, 'BCEC UCA 2009 cl 4.1(2)', NULL),
        ('10000000-0000-4000-8000-000000000002'::uuid, 'FT_ONE_SHIFT_PER_DAY', true, 'BLOCKING', '{"max_shifts":1}'::jsonb, 'BCEC UCA 2009 cl 4.1(2)', NULL)
    ON CONFLICT (rule_set_id, rule_id) DO NOTHING;

    PERFORM set_config('compliance.rule_set_lock', '', true);
END $$;
