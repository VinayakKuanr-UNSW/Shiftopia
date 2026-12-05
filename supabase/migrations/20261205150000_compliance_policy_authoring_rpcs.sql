-- =============================================================================
-- Compliance Module Phase 3 — Step 7: Policy Rule Set Authoring RPCs
-- =============================================================================
-- Adds guarded SECURITY DEFINER RPCs for the Compliance Rule Sets UI:
--   1. public.list_org_compliance_rule_sets(p_organization_id, p_on_date)
--        Read-only inventory of Statute, Agreement, and Policy rule sets for an
--        organization (draft Policy sets visible to org Administrators only).
--   2. public.create_policy_rule_set_draft(p_organization_id, p_name, p_from_rule_set_id)
--        Admin-only creation of a new draft Policy rule set (cloning the latest
--        published Policy set or seeding defaults).
--   3. public.upsert_policy_rule_set_rule(p_rule_set_id, p_rule_id, p_enabled, p_tier, p_params, p_citation)
--        Admin-only rule edit on a draft Policy rule set; enforces platform
--        invariants and policy-editable toggle/tier guards.
--   4. public.remove_policy_rule_set_rule(p_rule_set_id, p_rule_id)
--        Admin-only removal of a rule override from a draft Policy rule set.
--   5. public.discard_policy_rule_set_draft(p_rule_set_id)
--        Admin-only deletion of an unpublished draft Policy rule set.
--
-- Publishing continues to go through public.publish_compliance_rule_set
-- (added in 20261205100000), which already enforces is_org_admin,
-- policy-editable rules, stricter-than-Statute validation, immutability, and
-- superseding open-ended organization_compliance_rule_sets mappings.
--
-- No direct table write grants are added. Every RPC revokes PUBLIC/anon and
-- grants EXECUTE to authenticated and service_role only.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. list_org_compliance_rule_sets
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_org_compliance_rule_sets(
    p_organization_id uuid,
    p_on_date         date DEFAULT CURRENT_DATE
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_is_system   boolean := public.sm_request_is_system();
    v_is_admin    boolean;
    v_org_name    text;
    v_jur         text;
    v_lineage     text[];
    v_date        date := COALESCE(p_on_date, CURRENT_DATE);
    v_statute     jsonb;
    v_agreement   jsonb;
    v_policy      jsonb;
BEGIN
    IF p_organization_id IS NULL THEN
        RAISE EXCEPTION 'organization_id is required' USING ERRCODE = '22023';
    END IF;

    IF NOT v_is_system AND NOT public.is_org_member(p_organization_id) THEN
        RAISE EXCEPTION 'Access denied: not a member of organization %', p_organization_id
            USING ERRCODE = '42501';
    END IF;

    SELECT o.name, o.jurisdiction
      INTO v_org_name, v_jur
      FROM public.organizations o
     WHERE o.id = p_organization_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Organization % not found', p_organization_id
            USING ERRCODE = 'P0002';
    END IF;

    v_is_admin := v_is_system OR public.is_org_admin(p_organization_id);
    v_lineage  := CASE WHEN v_jur IS NOT NULL THEN public.jurisdiction_lineage(v_jur) ELSE NULL END;

    -- Statute sets along the organization's jurisdiction lineage (read-only)
    SELECT COALESCE(jsonb_agg(item ORDER BY depth DESC, valid_from DESC, version DESC), '[]'::jsonb)
      INTO v_statute
      FROM (
          SELECT lin.depth,
                 js.valid_from,
                 rs.version,
                 jsonb_build_object(
                     'id', rs.id,
                     'code', rs.code,
                     'name', rs.name,
                     'instrument', rs.instrument,
                     'jurisdiction', rs.jurisdiction,
                     'layer', rs.layer,
                     'status', rs.status,
                     'version', rs.version,
                     'supersedes', rs.supersedes,
                     'published_at', rs.published_at,
                     'valid_from', js.valid_from,
                     'valid_to', js.valid_to,
                     'in_force', (js.valid_from <= v_date AND (js.valid_to IS NULL OR v_date <= js.valid_to)),
                     'scope', 'jurisdiction',
                     'rules', COALESCE((
                         SELECT jsonb_agg(
                             jsonb_build_object(
                                 'rule_id', r.rule_id,
                                 'enabled', r.enabled,
                                 'tier', r.tier,
                                 'params', r.params,
                                 'citation', r.citation,
                                 'citation_variants', r.citation_variants
                             ) ORDER BY r.rule_id
                         )
                         FROM public.compliance_rule_set_rules r
                         WHERE r.rule_set_id = rs.id
                     ), '[]'::jsonb)
                 ) AS item
            FROM unnest(COALESCE(v_lineage, ARRAY[]::text[])) WITH ORDINALITY AS lin(code, depth)
            JOIN public.jurisdiction_statute_rule_sets js
              ON js.jurisdiction = lin.code
            JOIN public.compliance_rule_sets rs
              ON rs.id = js.rule_set_id
             AND rs.layer = 'statute'
             AND rs.status = 'published'
      ) s;

    -- Agreement sets mapped to the organization (org default + contract-pinned, read-only)
    SELECT COALESCE(jsonb_agg(item ORDER BY scope_rank ASC, valid_from DESC NULLS LAST, version DESC), '[]'::jsonb)
      INTO v_agreement
      FROM (
          SELECT 1 AS scope_rank,
                 ocrs.valid_from,
                 rs.version,
                 jsonb_build_object(
                     'id', rs.id,
                     'code', rs.code,
                     'name', rs.name,
                     'instrument', rs.instrument,
                     'jurisdiction', rs.jurisdiction,
                     'layer', rs.layer,
                     'status', rs.status,
                     'version', rs.version,
                     'supersedes', rs.supersedes,
                     'published_at', rs.published_at,
                     'valid_from', ocrs.valid_from,
                     'valid_to', ocrs.valid_to,
                     'in_force', (ocrs.valid_from <= v_date AND (ocrs.valid_to IS NULL OR v_date <= ocrs.valid_to)),
                     'scope', 'organization',
                     'rules', COALESCE((
                         SELECT jsonb_agg(
                             jsonb_build_object(
                                 'rule_id', r.rule_id,
                                 'enabled', r.enabled,
                                 'tier', r.tier,
                                 'params', r.params,
                                 'citation', r.citation,
                                 'citation_variants', r.citation_variants
                             ) ORDER BY r.rule_id
                         )
                         FROM public.compliance_rule_set_rules r
                         WHERE r.rule_set_id = rs.id
                     ), '[]'::jsonb)
                 ) AS item
            FROM public.organization_compliance_rule_sets ocrs
            JOIN public.compliance_rule_sets rs
              ON rs.id = ocrs.rule_set_id
             AND rs.layer = 'agreement'
             AND rs.status = 'published'
           WHERE ocrs.organization_id = p_organization_id
             AND ocrs.layer = 'agreement'

          UNION ALL

          SELECT 2 AS scope_rank,
                 NULL::date AS valid_from,
                 rs.version,
                 jsonb_build_object(
                     'id', rs.id,
                     'code', rs.code,
                     'name', rs.name,
                     'instrument', rs.instrument,
                     'jurisdiction', rs.jurisdiction,
                     'layer', rs.layer,
                     'status', rs.status,
                     'version', rs.version,
                     'supersedes', rs.supersedes,
                     'published_at', rs.published_at,
                     'valid_from', NULL,
                     'valid_to', NULL,
                     'in_force', true,
                     'scope', 'contract',
                     'rules', COALESCE((
                         SELECT jsonb_agg(
                             jsonb_build_object(
                                 'rule_id', r.rule_id,
                                 'enabled', r.enabled,
                                 'tier', r.tier,
                                 'params', r.params,
                                 'citation', r.citation,
                                 'citation_variants', r.citation_variants
                             ) ORDER BY r.rule_id
                         )
                         FROM public.compliance_rule_set_rules r
                         WHERE r.rule_set_id = rs.id
                     ), '[]'::jsonb)
                 ) AS item
            FROM (
                SELECT DISTINCT uc.agreement_rule_set_id
                  FROM hr.user_contracts uc
                 WHERE uc.organization_id = p_organization_id
                   AND uc.agreement_rule_set_id IS NOT NULL
                   AND NOT EXISTS (
                       SELECT 1
                         FROM public.organization_compliance_rule_sets ocrs
                        WHERE ocrs.organization_id = p_organization_id
                          AND ocrs.layer = 'agreement'
                          AND ocrs.rule_set_id = uc.agreement_rule_set_id
                   )
            ) pinned
            JOIN public.compliance_rule_sets rs
              ON rs.id = pinned.agreement_rule_set_id
             AND rs.layer = 'agreement'
             AND rs.status = 'published'
      ) a;

    -- Policy sets for the organization (published for all members; drafts for org admins only)
    SELECT COALESCE(jsonb_agg(item ORDER BY status_rank ASC, version DESC, valid_from DESC NULLS LAST), '[]'::jsonb)
      INTO v_policy
      FROM (
          SELECT CASE WHEN rs.status = 'draft' THEN 0 ELSE 1 END AS status_rank,
                 rs.version,
                 ocrs.valid_from,
                 jsonb_build_object(
                     'id', rs.id,
                     'code', rs.code,
                     'name', rs.name,
                     'instrument', rs.instrument,
                     'jurisdiction', rs.jurisdiction,
                     'layer', rs.layer,
                     'status', rs.status,
                     'version', rs.version,
                     'supersedes', rs.supersedes,
                     'published_at', rs.published_at,
                     'valid_from', ocrs.valid_from,
                     'valid_to', ocrs.valid_to,
                     'in_force', (
                         rs.status = 'published'
                         AND ocrs.id IS NOT NULL
                         AND ocrs.valid_from <= v_date
                         AND (ocrs.valid_to IS NULL OR v_date <= ocrs.valid_to)
                     ),
                     'scope', 'organization',
                     'rules', COALESCE((
                         SELECT jsonb_agg(
                             jsonb_build_object(
                                 'rule_id', r.rule_id,
                                 'enabled', r.enabled,
                                 'tier', r.tier,
                                 'params', r.params,
                                 'citation', r.citation,
                                 'citation_variants', r.citation_variants
                             ) ORDER BY r.rule_id
                         )
                         FROM public.compliance_rule_set_rules r
                         WHERE r.rule_set_id = rs.id
                     ), '[]'::jsonb)
                 ) AS item
            FROM public.compliance_rule_sets rs
            LEFT JOIN public.organization_compliance_rule_sets ocrs
              ON ocrs.rule_set_id = rs.id
             AND ocrs.organization_id = p_organization_id
             AND ocrs.layer = 'policy'
           WHERE rs.layer = 'policy'
             AND rs.organization_id = p_organization_id
             AND (rs.status = 'published' OR v_is_admin)
      ) p;

    RETURN jsonb_build_object(
        'organization_id', p_organization_id,
        'organization_name', v_org_name,
        'jurisdiction', v_jur,
        'as_of_date', v_date,
        'is_admin', v_is_admin,
        'policy_editable_rule_ids', COALESCE((
            SELECT jsonb_agg(k ORDER BY k)
              FROM jsonb_object_keys(internal.compliance_registered_rules()) AS k
             WHERE internal.compliance_policy_editable_rule(k)
        ), '[]'::jsonb),
        'platform_invariant_rule_ids', to_jsonb(internal.compliance_platform_invariant_rules()),
        'statute_sets', v_statute,
        'agreement_sets', v_agreement,
        'policy_sets', v_policy
    );
END;
$$;

REVOKE ALL ON FUNCTION public.list_org_compliance_rule_sets(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_org_compliance_rule_sets(uuid, date) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. create_policy_rule_set_draft
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_policy_rule_set_draft(
    p_organization_id  uuid,
    p_name             text DEFAULT NULL,
    p_from_rule_set_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_org          record;
    v_source       public.compliance_rule_sets;
    v_has_source   boolean := false;
    v_code         text;
    v_name         text;
    v_next_version integer;
    v_new_id       uuid;
BEGIN
    IF p_organization_id IS NULL THEN
        RAISE EXCEPTION 'organization_id is required' USING ERRCODE = '22023';
    END IF;

    IF NOT public.sm_request_is_system() AND NOT public.is_org_admin(p_organization_id) THEN
        RAISE EXCEPTION 'Only an organization Administrator may create a policy rule set draft'
            USING ERRCODE = '42501';
    END IF;

    SELECT o.id, o.name, o.jurisdiction
      INTO v_org
      FROM public.organizations o
     WHERE o.id = p_organization_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Organization % not found', p_organization_id
            USING ERRCODE = 'P0002';
    END IF;

    IF p_from_rule_set_id IS NOT NULL THEN
        SELECT * INTO v_source
          FROM public.compliance_rule_sets rs
         WHERE rs.id = p_from_rule_set_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Source compliance rule set % not found', p_from_rule_set_id
                USING ERRCODE = 'P0002';
        END IF;
        IF v_source.layer <> 'policy' OR v_source.organization_id IS DISTINCT FROM p_organization_id THEN
            RAISE EXCEPTION 'Source rule set must be a policy set belonging to the same organization'
                USING ERRCODE = '42501';
        END IF;
        v_has_source := true;
    ELSE
        SELECT * INTO v_source
          FROM public.compliance_rule_sets rs
         WHERE rs.organization_id = p_organization_id
           AND rs.layer = 'policy'
           AND rs.status = 'published'
         ORDER BY rs.version DESC, rs.published_at DESC
         LIMIT 1;
        IF FOUND THEN
            v_has_source := true;
        END IF;
    END IF;

    IF v_has_source THEN
        v_code := v_source.code;
        v_name := COALESCE(NULLIF(btrim(p_name), ''), v_source.name);
    ELSE
        v_code := trim(both '_' from lower(regexp_replace(v_org.name, '[^a-zA-Z0-9]+', '_', 'g'))) || '_policy';
        IF v_code = '_policy' THEN
            v_code := 'org_' || replace(p_organization_id::text, '-', '_') || '_policy';
        END IF;
        v_name := COALESCE(NULLIF(btrim(p_name), ''), v_org.name || ' Scheduling Policy');
    END IF;

    SELECT COALESCE(MAX(rs.version), 0) + 1
      INTO v_next_version
      FROM public.compliance_rule_sets rs
     WHERE rs.code = v_code;

    INSERT INTO public.compliance_rule_sets (
        code, name, instrument, jurisdiction,
        layer, status, version, supersedes, organization_id
    )
    VALUES (
        v_code,
        v_name,
        v_name,
        v_org.jurisdiction,
        'policy',
        'draft',
        v_next_version,
        CASE WHEN v_has_source AND v_source.status = 'published' THEN v_source.id
             WHEN v_has_source THEN v_source.supersedes
             ELSE NULL END,
        p_organization_id
    )
    RETURNING id INTO v_new_id;

    IF v_has_source THEN
        INSERT INTO public.compliance_rule_set_rules (
            rule_set_id, rule_id, enabled, tier, params, citation, citation_variants
        )
        SELECT v_new_id, r.rule_id, r.enabled, r.tier, r.params, r.citation, r.citation_variants
          FROM public.compliance_rule_set_rules r
         WHERE r.rule_set_id = v_source.id;
    ELSE
        INSERT INTO public.compliance_rule_set_rules (
            rule_set_id, rule_id, enabled, tier, params, citation
        )
        VALUES
            (v_new_id, 'SHAPE_SPREAD_GUARDRAIL', true, 'WARNING', '{"max_spread_minutes": 720}'::jsonb, 'Venue scheduling guideline'),
            (v_new_id, 'V8_AVAILABILITY_CONFLICT', true, 'WARNING', '{}'::jsonb, 'Roster preferences');
    END IF;

    RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_policy_rule_set_draft(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_policy_rule_set_draft(uuid, text, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. upsert_policy_rule_set_rule
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_policy_rule_set_rule(
    p_rule_set_id uuid,
    p_rule_id     text,
    p_enabled     boolean,
    p_tier        text,
    p_params      jsonb DEFAULT '{}'::jsonb,
    p_citation    text  DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_rs          public.compliance_rule_sets;
    v_reg         jsonb := internal.compliance_registered_rules();
    v_invariants  text[] := internal.compliance_platform_invariant_rules();
    v_params      jsonb := COALESCE(p_params, '{}'::jsonb);
    v_citation    text  := COALESCE(btrim(p_citation), '');
    v_key         text;
    v_val         jsonb;
    v_expected    text;
BEGIN
    SELECT * INTO v_rs
      FROM public.compliance_rule_sets
     WHERE id = p_rule_set_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Compliance rule set % not found', p_rule_set_id
            USING ERRCODE = 'P0002';
    END IF;

    IF v_rs.layer <> 'policy' THEN
        RAISE EXCEPTION 'Only Policy rule sets may be edited by organization administrators'
            USING ERRCODE = '42501';
    END IF;

    IF NOT public.sm_request_is_system() AND NOT public.is_org_admin(v_rs.organization_id) THEN
        RAISE EXCEPTION 'Only an organization Administrator may edit policy rule sets'
            USING ERRCODE = '42501';
    END IF;

    IF v_rs.status <> 'draft' THEN
        RAISE EXCEPTION 'Compliance rule set % (v%) is published and immutable; create a new draft instead',
            v_rs.code, v_rs.version
            USING ERRCODE = '55000';
    END IF;

    IF p_rule_id IS NULL OR NOT (v_reg ? p_rule_id) THEN
        RAISE EXCEPTION 'Unknown compliance rule id: %', COALESCE(p_rule_id, '<null>')
            USING ERRCODE = '22023';
    END IF;

    IF p_rule_id = ANY (v_invariants) THEN
        RAISE EXCEPTION 'Platform invariant rule % cannot be modified by a Policy rule set', p_rule_id
            USING ERRCODE = '42501';
    END IF;

    IF p_enabled IS NULL THEN
        RAISE EXCEPTION 'enabled flag is required' USING ERRCODE = '22023';
    END IF;

    IF p_tier IS NULL OR p_tier NOT IN ('BLOCKING', 'WARNING') THEN
        RAISE EXCEPTION 'tier must be BLOCKING or WARNING (got %)', COALESCE(p_tier, '<null>')
            USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(v_params) <> 'object' THEN
        RAISE EXCEPTION 'params must be a JSON object' USING ERRCODE = '22023';
    END IF;

    -- A bad parameter must be refused here, not discovered later: the engines
    -- read keys by name and the layer merge refuses mismatched types, so a typo
    -- published in a Policy set would make every check for the organization fail.
    -- Unknown keys raise inside compliance_param_strictness; a value must have
    -- the JSON type the same key has in the published sets.
    FOR v_key, v_val IN SELECT key, value FROM jsonb_each(v_params) LOOP
        BEGIN
            PERFORM internal.compliance_param_strictness(p_rule_id, v_key);
        EXCEPTION WHEN SQLSTATE 'P0002' THEN
            RAISE EXCEPTION 'Rule % has no parameter %', p_rule_id, v_key USING ERRCODE = '22023';
        END;
        SELECT jsonb_typeof(r.params -> v_key) INTO v_expected
          FROM public.compliance_rule_set_rules r
          JOIN public.compliance_rule_sets rs ON rs.id = r.rule_set_id AND rs.status = 'published'
         WHERE r.rule_id = p_rule_id AND r.params ? v_key
         LIMIT 1;
        IF jsonb_typeof(v_val) = 'null' OR (v_expected IS NOT NULL AND jsonb_typeof(v_val) <> v_expected) THEN
            RAISE EXCEPTION 'Parameter %.% must be a JSON % (got %)',
                p_rule_id, v_key, COALESCE(v_expected, 'value'), jsonb_typeof(v_val)
                USING ERRCODE = '22023';
        END IF;
    END LOOP;

    IF NOT internal.compliance_policy_editable_rule(p_rule_id) THEN
        IF NOT p_enabled THEN
            RAISE EXCEPTION 'Policy rule set cannot disable non-policy rule %', p_rule_id
                USING ERRCODE = '42501';
        END IF;
        IF p_tier <> (v_reg ->> p_rule_id) THEN
            RAISE EXCEPTION 'Policy rule set cannot retier non-policy rule % (registry tier is %)',
                p_rule_id, (v_reg ->> p_rule_id)
                USING ERRCODE = '42501';
        END IF;
    END IF;

    INSERT INTO public.compliance_rule_set_rules (
        rule_set_id, rule_id, enabled, tier, params, citation
    )
    VALUES (
        v_rs.id, p_rule_id, p_enabled, p_tier, v_params, v_citation
    )
    ON CONFLICT (rule_set_id, rule_id) DO UPDATE SET
        enabled  = EXCLUDED.enabled,
        tier     = EXCLUDED.tier,
        params   = EXCLUDED.params,
        citation = EXCLUDED.citation;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_policy_rule_set_rule(uuid, text, boolean, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_policy_rule_set_rule(uuid, text, boolean, text, jsonb, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. remove_policy_rule_set_rule
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_policy_rule_set_rule(
    p_rule_set_id uuid,
    p_rule_id     text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_rs public.compliance_rule_sets;
BEGIN
    SELECT * INTO v_rs
      FROM public.compliance_rule_sets
     WHERE id = p_rule_set_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Compliance rule set % not found', p_rule_set_id
            USING ERRCODE = 'P0002';
    END IF;

    IF v_rs.layer <> 'policy' THEN
        RAISE EXCEPTION 'Only Policy rule sets may be edited by organization administrators'
            USING ERRCODE = '42501';
    END IF;

    IF NOT public.sm_request_is_system() AND NOT public.is_org_admin(v_rs.organization_id) THEN
        RAISE EXCEPTION 'Only an organization Administrator may edit policy rule sets'
            USING ERRCODE = '42501';
    END IF;

    IF v_rs.status <> 'draft' THEN
        RAISE EXCEPTION 'Compliance rule set % (v%) is published and immutable; create a new draft instead',
            v_rs.code, v_rs.version
            USING ERRCODE = '55000';
    END IF;

    DELETE FROM public.compliance_rule_set_rules
     WHERE rule_set_id = v_rs.id
       AND rule_id = p_rule_id;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_policy_rule_set_rule(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_policy_rule_set_rule(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. discard_policy_rule_set_draft
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.discard_policy_rule_set_draft(
    p_rule_set_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_rs public.compliance_rule_sets;
BEGIN
    SELECT * INTO v_rs
      FROM public.compliance_rule_sets
     WHERE id = p_rule_set_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Compliance rule set % not found', p_rule_set_id
            USING ERRCODE = 'P0002';
    END IF;

    IF v_rs.layer <> 'policy' THEN
        RAISE EXCEPTION 'Only Policy rule sets may be discarded by organization administrators'
            USING ERRCODE = '42501';
    END IF;

    IF NOT public.sm_request_is_system() AND NOT public.is_org_admin(v_rs.organization_id) THEN
        RAISE EXCEPTION 'Only an organization Administrator may discard policy rule set drafts'
            USING ERRCODE = '42501';
    END IF;

    IF v_rs.status <> 'draft' THEN
        RAISE EXCEPTION 'Compliance rule set % (v%) is published and cannot be discarded',
            v_rs.code, v_rs.version
            USING ERRCODE = '55000';
    END IF;

    DELETE FROM public.compliance_rule_sets
     WHERE id = v_rs.id;
END;
$$;

REVOKE ALL ON FUNCTION public.discard_policy_rule_set_draft(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discard_policy_rule_set_draft(uuid) TO authenticated, service_role;
