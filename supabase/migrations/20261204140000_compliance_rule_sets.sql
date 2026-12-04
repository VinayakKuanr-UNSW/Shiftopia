-- ============================================================================
-- Compliance Module Phase 2 — Step 1: Rule-set tables, resolver, and ICC seed
-- ============================================================================
-- Part of docs/architecture/compliance-module-phase-2-plan.md (Step 1) and
-- docs/architecture/multi-organization.md §16 (decisions A1–A3, M11, M16).
--
-- Compliance thresholds live in their own tables (A1), resolved one rule set
-- per organization and date (A2), with ICC Sydney EA 2025 as the FIRST rule
-- set (never a hardcoded fallback) and BCEC mapped to ICC's rule set as the
-- interim H8 mapping (A3).
--
-- Reads: any authenticated member of an organization using the rule set.
-- Writes: service_role only in Phase 2.
-- ============================================================================

-- ── 1. Tables ────────────────────────────────────────────────────────────────

CREATE TABLE public.compliance_rule_sets (
    id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    code         text        NOT NULL UNIQUE CHECK (btrim(code) <> ''),
    name         text        NOT NULL CHECK (btrim(name) <> ''),
    instrument   text        NOT NULL CHECK (btrim(instrument) <> ''),
    jurisdiction text        REFERENCES public.jurisdictions(code) ON DELETE RESTRICT,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.compliance_rule_set_rules (
    rule_set_id uuid    NOT NULL REFERENCES public.compliance_rule_sets(id) ON DELETE CASCADE,
    rule_id     text    NOT NULL CHECK (btrim(rule_id) <> ''),
    enabled     boolean NOT NULL DEFAULT true,
    tier        text    NOT NULL CHECK (tier IN ('BLOCKING', 'WARNING')),
    params      jsonb   NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(params) = 'object'),
    citation    text    NOT NULL DEFAULT '',
    PRIMARY KEY (rule_set_id, rule_id)
);

CREATE TABLE public.organization_compliance_rule_sets (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    rule_set_id     uuid        NOT NULL REFERENCES public.compliance_rule_sets(id) ON DELETE RESTRICT,
    valid_from      date        NOT NULL,
    valid_to        date,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT org_compliance_rule_sets_period_in_order
        CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT org_compliance_rule_sets_no_overlap
        EXCLUDE USING gist (
            organization_id WITH =,
            daterange(valid_from, valid_to, '[]') WITH &&
        )
);

CREATE INDEX idx_org_compliance_rule_sets_lookup
    ON public.organization_compliance_rule_sets (organization_id, valid_from, valid_to);

-- ── 2. RLS & Grants ──────────────────────────────────────────────────────────

ALTER TABLE public.compliance_rule_sets              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_rule_set_rules         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_compliance_rule_sets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.compliance_rule_sets              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.compliance_rule_set_rules         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.organization_compliance_rule_sets FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.compliance_rule_sets              TO authenticated;
GRANT SELECT ON public.compliance_rule_set_rules         TO authenticated;
GRANT SELECT ON public.organization_compliance_rule_sets TO authenticated;

GRANT ALL ON public.compliance_rule_sets              TO service_role;
GRANT ALL ON public.compliance_rule_set_rules         TO service_role;
GRANT ALL ON public.organization_compliance_rule_sets TO service_role;

CREATE OR REPLACE FUNCTION public.can_read_compliance_rule_set(p_rule_set_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT (public.sm_request_is_system() OR auth.uid() IS NOT NULL)
       AND p_rule_set_id IS NOT NULL
       AND (
           public.sm_request_is_system()
           OR EXISTS (
               SELECT 1
                 FROM public.organization_compliance_rule_sets ocrs
                WHERE ocrs.rule_set_id = p_rule_set_id
                  AND public.is_org_member(ocrs.organization_id)
           )
       );
$$;

REVOKE ALL ON FUNCTION public.can_read_compliance_rule_set(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_compliance_rule_set(uuid) TO authenticated, service_role;

CREATE POLICY compliance_rule_sets_select
    ON public.compliance_rule_sets
    FOR SELECT
    TO authenticated
    USING (public.can_read_compliance_rule_set(id));

CREATE POLICY compliance_rule_set_rules_select
    ON public.compliance_rule_set_rules
    FOR SELECT
    TO authenticated
    USING (public.can_read_compliance_rule_set(rule_set_id));

CREATE POLICY organization_compliance_rule_sets_select
    ON public.organization_compliance_rule_sets
    FOR SELECT
    TO authenticated
    USING (public.is_org_member(organization_id));

-- ── 3. Transaction-local cache invalidation ──────────────────────────────────

CREATE OR REPLACE FUNCTION internal.fn_invalidate_compliance_rule_set_cache()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
    PERFORM set_config('compliance.rs_org', '', true);
    PERFORM set_config('compliance.rs_from', '', true);
    PERFORM set_config('compliance.rs_to', '', true);
    PERFORM set_config('compliance.rs_json', '', true);
    RETURN NULL;
END;
$$;

CREATE TRIGGER trg_compliance_rule_sets_cache_inval
    AFTER INSERT OR UPDATE OR DELETE ON public.compliance_rule_sets
    FOR EACH STATEMENT EXECUTE FUNCTION internal.fn_invalidate_compliance_rule_set_cache();

CREATE TRIGGER trg_compliance_rule_set_rules_cache_inval
    AFTER INSERT OR UPDATE OR DELETE ON public.compliance_rule_set_rules
    FOR EACH STATEMENT EXECUTE FUNCTION internal.fn_invalidate_compliance_rule_set_cache();

CREATE TRIGGER trg_org_compliance_rule_sets_cache_inval
    AFTER INSERT OR UPDATE OR DELETE ON public.organization_compliance_rule_sets
    FOR EACH STATEMENT EXECUTE FUNCTION internal.fn_invalidate_compliance_rule_set_cache();

-- ── 4. Resolver & strict parameter accessors ─────────────────────────────────

CREATE OR REPLACE FUNCTION internal.compliance_rule_set_for(
    p_organization_id uuid,
    p_on_date         date
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_cached_org  text;
    v_cached_from text;
    v_cached_to   text;
    v_cached_json text;
    v_rule_set_id uuid;
    v_valid_from  date;
    v_valid_to    date;
    v_rules       jsonb;
BEGIN
    IF p_organization_id IS NULL OR p_on_date IS NULL THEN
        RAISE EXCEPTION 'Compliance rule set resolution requires organization_id and on_date'
            USING ERRCODE = '22023';
    END IF;

    -- No caller check here, like the other internal.eba_* functions: this runs
    -- inside shift triggers under the caller's JWT, and a membership check would
    -- refuse writes by anyone acting on an organization they hold no contract in.

    -- Transaction-local cache (same pattern as eba.checked; cleared on any rule-set write).
    v_cached_org := NULLIF(current_setting('compliance.rs_org', true), '');
    IF v_cached_org = p_organization_id::text THEN
        v_cached_from := NULLIF(current_setting('compliance.rs_from', true), '');
        v_cached_to   := NULLIF(current_setting('compliance.rs_to', true), '');
        v_cached_json := NULLIF(current_setting('compliance.rs_json', true), '');
        IF v_cached_from IS NOT NULL
           AND v_cached_json IS NOT NULL
           AND p_on_date >= v_cached_from::date
           AND (v_cached_to IS NULL OR p_on_date <= v_cached_to::date) THEN
            RETURN v_cached_json::jsonb;
        END IF;
    END IF;

    SELECT ocrs.rule_set_id, ocrs.valid_from, ocrs.valid_to
      INTO v_rule_set_id, v_valid_from, v_valid_to
      FROM public.organization_compliance_rule_sets ocrs
     WHERE ocrs.organization_id = p_organization_id
       AND ocrs.valid_from <= p_on_date
       AND (ocrs.valid_to IS NULL OR p_on_date <= ocrs.valid_to)
     LIMIT 1;

    IF v_rule_set_id IS NULL THEN
        RAISE EXCEPTION 'No compliance rule set configured for organization % on %',
            p_organization_id, p_on_date
            USING ERRCODE = 'P0002';
    END IF;

    SELECT jsonb_object_agg(
               r.rule_id,
               jsonb_build_object(
                   'enabled',  r.enabled,
                   'tier',     r.tier,
                   'params',   r.params,
                   'citation', r.citation
               )
           )
      INTO v_rules
      FROM public.compliance_rule_set_rules r
     WHERE r.rule_set_id = v_rule_set_id;

    IF v_rules IS NULL THEN
        RAISE EXCEPTION 'Compliance rule set % has no rules configured', v_rule_set_id
            USING ERRCODE = 'P0002';
    END IF;

    PERFORM set_config('compliance.rs_org',  p_organization_id::text, true);
    PERFORM set_config('compliance.rs_from', v_valid_from::text, true);
    PERFORM set_config('compliance.rs_to',   COALESCE(v_valid_to::text, ''), true);
    PERFORM set_config('compliance.rs_json', v_rules::text, true);

    RETURN v_rules;
END;
$$;

REVOKE ALL ON FUNCTION internal.compliance_rule_set_for(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_set_for(uuid, date) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.compliance_rule_enabled(
    p_rules   jsonb,
    p_rule_id text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_entry jsonb;
BEGIN
    IF p_rules IS NULL OR NOT (p_rules ? p_rule_id) THEN
        RAISE EXCEPTION 'Compliance rule set is missing rule %', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    v_entry := p_rules -> p_rule_id;
    IF NOT (v_entry ? 'enabled') OR (v_entry ->> 'enabled') IS NULL THEN
        RAISE EXCEPTION 'Compliance rule % is missing enabled flag', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    RETURN (v_entry ->> 'enabled')::boolean;
END;
$$;

CREATE OR REPLACE FUNCTION internal.compliance_rule_tier(
    p_rules   jsonb,
    p_rule_id text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_tier text;
BEGIN
    IF p_rules IS NULL OR NOT (p_rules ? p_rule_id) THEN
        RAISE EXCEPTION 'Compliance rule set is missing rule %', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    v_tier := p_rules -> p_rule_id ->> 'tier';
    IF v_tier IS NULL OR v_tier NOT IN ('BLOCKING', 'WARNING') THEN
        RAISE EXCEPTION 'Compliance rule % has missing or invalid tier', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    RETURN v_tier;
END;
$$;

CREATE OR REPLACE FUNCTION internal.compliance_rule_citation(
    p_rules   jsonb,
    p_rule_id text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_entry jsonb;
BEGIN
    IF p_rules IS NULL OR NOT (p_rules ? p_rule_id) THEN
        RAISE EXCEPTION 'Compliance rule set is missing rule %', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    v_entry := p_rules -> p_rule_id;
    IF NOT (v_entry ? 'citation') OR (v_entry ->> 'citation') IS NULL THEN
        RAISE EXCEPTION 'Compliance rule % is missing citation', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    RETURN v_entry ->> 'citation';
END;
$$;

CREATE OR REPLACE FUNCTION internal.compliance_rule_param_int(
    p_rules   jsonb,
    p_rule_id text,
    p_key     text
)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_val text;
BEGIN
    IF p_rules IS NULL OR NOT (p_rules ? p_rule_id) THEN
        RAISE EXCEPTION 'Compliance rule set is missing rule %', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    IF NOT ((p_rules -> p_rule_id -> 'params') ? p_key) THEN
        RAISE EXCEPTION 'Compliance rule % is missing parameter %', p_rule_id, p_key
            USING ERRCODE = 'P0002';
    END IF;
    v_val := p_rules -> p_rule_id -> 'params' ->> p_key;
    IF v_val IS NULL THEN
        RAISE EXCEPTION 'Compliance rule % has NULL parameter %', p_rule_id, p_key
            USING ERRCODE = 'P0002';
    END IF;
    RETURN v_val::integer;
END;
$$;

CREATE OR REPLACE FUNCTION internal.compliance_rule_param_num(
    p_rules   jsonb,
    p_rule_id text,
    p_key     text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_val text;
BEGIN
    IF p_rules IS NULL OR NOT (p_rules ? p_rule_id) THEN
        RAISE EXCEPTION 'Compliance rule set is missing rule %', p_rule_id
            USING ERRCODE = 'P0002';
    END IF;
    IF NOT ((p_rules -> p_rule_id -> 'params') ? p_key) THEN
        RAISE EXCEPTION 'Compliance rule % is missing parameter %', p_rule_id, p_key
            USING ERRCODE = 'P0002';
    END IF;
    v_val := p_rules -> p_rule_id -> 'params' ->> p_key;
    IF v_val IS NULL THEN
        RAISE EXCEPTION 'Compliance rule % has NULL parameter %', p_rule_id, p_key
            USING ERRCODE = 'P0002';
    END IF;
    RETURN v_val::numeric;
END;
$$;

REVOKE ALL ON FUNCTION internal.compliance_rule_enabled(jsonb, text)          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_rule_tier(jsonb, text)             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_rule_citation(jsonb, text)         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_rule_param_int(jsonb, text, text)  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_rule_param_num(jsonb, text, text)  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION internal.compliance_rule_enabled(jsonb, text)          TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_tier(jsonb, text)             TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_citation(jsonb, text)         TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_param_int(jsonb, text, text)  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_param_num(jsonb, text, text)  TO authenticated, service_role;

-- Public guarded RPC for the app context loader (returns metadata + resolved rules).
CREATE OR REPLACE FUNCTION public.get_compliance_rule_set(
    p_organization_id uuid,
    p_on_date         date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_meta  record;
    v_rules jsonb;
BEGIN
    IF p_organization_id IS NULL OR p_on_date IS NULL THEN
        RAISE EXCEPTION 'organization_id and on_date are required'
            USING ERRCODE = '22023';
    END IF;

    -- Rule sets are agreement and statute text, not tenant data: any signed-in
    -- user may read the set governing a shift they are shown.
    IF NOT public.sm_request_is_system() AND auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Not authorised to read compliance rule sets'
            USING ERRCODE = '42501';
    END IF;

    SELECT rs.id, rs.code, rs.name, rs.instrument, rs.jurisdiction,
           ocrs.valid_from, ocrs.valid_to
      INTO v_meta
      FROM public.organization_compliance_rule_sets ocrs
      JOIN public.compliance_rule_sets rs ON rs.id = ocrs.rule_set_id
     WHERE ocrs.organization_id = p_organization_id
       AND ocrs.valid_from <= p_on_date
       AND (ocrs.valid_to IS NULL OR p_on_date <= ocrs.valid_to)
     LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No compliance rule set configured for organization % on %',
            p_organization_id, p_on_date
            USING ERRCODE = 'P0002';
    END IF;

    SELECT jsonb_object_agg(
               r.rule_id,
               jsonb_build_object(
                   'enabled',  r.enabled,
                   'tier',     r.tier,
                   'params',   r.params,
                   'citation', r.citation
               )
           )
      INTO v_rules
      FROM public.compliance_rule_set_rules r
     WHERE r.rule_set_id = v_meta.id;

    IF v_rules IS NULL THEN
        RAISE EXCEPTION 'Compliance rule set % has no rules configured', v_meta.id
            USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object(
        'id',           v_meta.id,
        'code',         v_meta.code,
        'name',         v_meta.name,
        'instrument',   v_meta.instrument,
        'jurisdiction', v_meta.jurisdiction,
        'valid_from',   v_meta.valid_from,
        'valid_to',     v_meta.valid_to,
        'rules',        v_rules
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_compliance_rule_set(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_compliance_rule_set(uuid, date) TO authenticated, service_role;

-- ── 5. Seed: ICC Sydney EA 2025 (generated from ICC_SEED) ────────────────────

-- BEGIN GENERATED ICC_SEED (do not edit by hand — run scripts/gen-compliance-seed.mjs)

INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction)
SELECT
    '10000000-0000-4000-8000-000000000001'::uuid,
    'icc_sydney_ea_2025',
    'ICC Sydney Enterprise Agreement 2025',
    'ICC Sydney Enterprise Agreement 2025',
    CASE WHEN EXISTS (SELECT 1 FROM public.jurisdictions j WHERE j.code = 'AU-NSW')
         THEN 'AU-NSW' ELSE NULL END
ON CONFLICT (code) DO UPDATE SET
    name         = EXCLUDED.name,
    instrument   = EXCLUDED.instrument,
    jurisdiction = COALESCE(EXCLUDED.jurisdiction, public.compliance_rule_sets.jurisdiction);

INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
VALUES
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_VALID_RANGE', true, 'BLOCKING', '{}'::jsonb, ''),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_BREAK_EXCEEDS_SHIFT', true, 'BLOCKING', '{}'::jsonb, ''),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_MAX_DURATION', true, 'BLOCKING', '{"max_minutes":720,"security_max_minutes":720}'::jsonb, 'ICC EBA cl 35.1(d)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_SPREAD_GUARDRAIL', true, 'WARNING', '{"max_spread_minutes":720}'::jsonb, 'ICC Sydney scheduling guideline'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_FT_MIN_DAY', true, 'BLOCKING', '{"min_minutes":456}'::jsonb, 'ICC EBA cl 35.1(c)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_MIN_ENGAGEMENT', true, 'BLOCKING', '{"casual_event_security_minutes":240,"standard_minutes":180,"sunday_minutes":240,"training_minutes":120}'::jsonb, 'ICC EBA cl 12.4(c)/12.5(c)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_MIN_ENGAGEMENT_PH', true, 'BLOCKING', '{"min_minutes":240}'::jsonb, 'ICC EBA cl 56.2'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_BREAK_WINDOW', true, 'BLOCKING', '{"increment_minutes":15}'::jsonb, 'ICC EBA cl 36.1'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_MEAL_BREAK', true, 'BLOCKING', '{"min_minutes":30,"threshold_minutes":300}'::jsonb, 'ICC EBA cl 36.1'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_MEAL_BREAK_CEILING', true, 'BLOCKING', '{"ft_security_max_minutes":30,"max_minutes":60}'::jsonb, 'ICC EBA cl 36.1'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_MEAL_BREAK_TIMING', true, 'WARNING', '{"latest_minutes":300}'::jsonb, 'ICC EBA cl 36.2'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_SECURITY_PAID_BREAK', true, 'BLOCKING', '{}'::jsonb, 'ICC EBA Sch 3 §3.2(a) / §5.3(a)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_REST_PAUSE_INCREMENT', true, 'BLOCKING', '{"increment_minutes":15}'::jsonb, 'ICC EBA cl 37.1 / cl 37.2'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_REST_PAUSE_1', true, 'BLOCKING', '{"duration_minutes":15,"threshold_minutes":240}'::jsonb, 'ICC EBA cl 37.1'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'SHAPE_REST_PAUSE_2', true, 'BLOCKING', '{"threshold_minutes":480,"total_duration_minutes":30}'::jsonb, 'ICC EBA cl 37.2'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_NO_OVERLAP', true, 'BLOCKING', '{}'::jsonb, ''),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_LEAVE_CONFLICT', true, 'BLOCKING', '{}'::jsonb, 'ICC EBA Part E'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_QUALIFICATIONS', true, 'BLOCKING', '{}'::jsonb, 'ICC EBA cl 66 / cl 67'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_QUALIFICATION_EXPIRED', true, 'BLOCKING', '{}'::jsonb, 'ICC EBA cl 66 / cl 67'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_EMPLOYMENT_TARGET', true, 'BLOCKING', '{}'::jsonb, ''),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_MIN_REST_GAP', true, 'BLOCKING', '{"agreement_min_minutes":480,"min_minutes":600,"multi_hire_min_minutes":480}'::jsonb, 'ICC EBA cl 40.1'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_MAX_DAILY_HOURS', true, 'BLOCKING', '{"max_minutes":720,"security_max_minutes":720}'::jsonb, 'ICC EBA cl 35.1(d)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_SPLIT_SHIFT_SPREAD', true, 'BLOCKING', '{"max_spread_minutes":720}'::jsonb, 'ICC EBA cl 39.2'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_CASUAL_SECURITY_SPREAD', true, 'BLOCKING', '{"max_spread_minutes":720}'::jsonb, 'ICC EBA Sch 3 §5.3(g)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_CASUAL_SECURITY_ENGAGEMENT', true, 'BLOCKING', '{"min_minutes":180}'::jsonb, 'ICC EBA Sch 3 §5.3(g)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_SPLIT_SHIFT', true, 'WARNING', '{"max_gap_minutes":180}'::jsonb, 'ICC EBA cl 39.4'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_MULTI_HIRE_ELIGIBILITY', true, 'WARNING', '{}'::jsonb, 'ICC EBA cl 13.1(f)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_MAX_DAILY_ENGAGEMENTS', true, 'BLOCKING', '{"max_engagements":2}'::jsonb, 'ICC EBA cl 35.4(f)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_DAILY_MEAL_BREAK', true, 'BLOCKING', '{"min_minutes":30,"threshold_minutes":300}'::jsonb, 'ICC EBA cl 36.1'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_20_IN_28', true, 'BLOCKING', '{"max_workdays":20,"window_days":28}'::jsonb, 'ICC EBA cl 35.1(e)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_STREAK_LIMIT', true, 'BLOCKING', '{"max_consecutive_days":10}'::jsonb, 'ICC EBA cl 35.3(g)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_STUDENT_VISA_LIMIT', true, 'BLOCKING', '{"max_hours":48,"window_days":14}'::jsonb, 'Migration Act 1958 (Cth), visa condition 8105'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_ORD_HOURS_AVG', true, 'BLOCKING', '{"cycle_weeks":4,"security_cycle_weeks":8,"security_weekly_limit_hours":42,"weekly_limit_hours":38}'::jsonb, 'ICC EBA cl 35'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_ORD_HOURS_CONTRACTED', true, 'WARNING', '{"window_days":7}'::jsonb, 'ICC EBA cl 12.3(d)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_ORD_HOURS_PEAK', true, 'WARNING', '{"peak_window_days":[7,14,21]}'::jsonb, 'ICC EBA cl 35.1(a)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_FT_DAYS_OFF', true, 'WARNING', '{"enforce":false,"min_observable_window_days":14,"pair_length_days":2}'::jsonb, 'ICC EBA cl 35.1(e)'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'V8_AVAILABILITY_CONFLICT', true, 'WARNING', '{}'::jsonb, 'Roster preferences'),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'FT_ONE_SHIFT_PER_DAY', true, 'BLOCKING', '{"max_shifts":1}'::jsonb, 'ICC EBA cl 39.1')
ON CONFLICT (rule_set_id, rule_id) DO UPDATE SET
    enabled  = EXCLUDED.enabled,
    tier     = EXCLUDED.tier,
    params   = EXCLUDED.params,
    citation = EXCLUDED.citation;

INSERT INTO public.organization_compliance_rule_sets (id, organization_id, rule_set_id, valid_from, valid_to)
SELECT v.id, v.organization_id, v.rule_set_id, v.valid_from, v.valid_to
FROM (VALUES
    ('10000000-0000-4000-8000-000000000101'::uuid, '00000000-0000-0000-0000-000000000001'::uuid, '10000000-0000-4000-8000-000000000001'::uuid, DATE '2024-01-01', NULL::date), -- ICCSYD
    ('10000000-0000-4000-8000-000000000102'::uuid, 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid, '10000000-0000-4000-8000-000000000001'::uuid, DATE '2024-01-01', NULL::date) -- BCEC
) AS v(id, organization_id, rule_set_id, valid_from, valid_to)
WHERE EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = v.organization_id)
ON CONFLICT DO NOTHING;

-- END GENERATED ICC_SEED
