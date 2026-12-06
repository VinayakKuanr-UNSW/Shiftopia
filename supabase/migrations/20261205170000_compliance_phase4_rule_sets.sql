-- =============================================================================
-- Compliance Phase 4, steps 3 and 5: the first other countries' Statute sets,
-- BCEC v2, and notice timed by the database's clock.
--
--   1. Jurisdictions VN and HK, and their employment types.
--   2. vn_labour_code_2019: Vietnam's Statute set, from 2021-01-01.
--   3. hk_employment_ordinance: Hong Kong's Statute set, from 2026-01-18.
--   4. bcec_uca_2009 version 2: v1 plus the three kinds Phase 3 deferred
--      (flag row #48 (a), (b), (d), (e)), superseding v1 for BCEC from
--      2026-12-07. Published sets are immutable: v1 is not edited, only its
--      mapping ends.
--   5. internal.compliance_check: a change's proposed_at only says "this is a
--      manager's change"; the time is now(), so a caller cannot backdate it.
--
-- Every number of law is listed, with the text it was checked against, in
-- docs/architecture/compliance-phase-4-law-sources.md. No organization sits in
-- VN or HK yet (Phase 4 decision D4), so 2 and 3 change no verdict today.
-- The parameters of the Phase 4 kinds equal the country-parity answer key
-- (src/modules/compliance/__tests__/country-parity/scenarios.json); a test
-- holds them together.
-- =============================================================================

-- ── 1. Jurisdictions and employment types ────────────────────────────────────

INSERT INTO public.jurisdictions (code, name, parent_code)
VALUES ('VN', 'Vietnam', NULL),
       ('HK', 'Hong Kong', NULL)
ON CONFLICT (code) DO NOTHING;

-- Vietnam: Labour Code 2019 Art 32 (part-time work); there is no casual basis.
-- Hong Kong: the Employment Ordinance has no employment bases; these map the
-- platform's codes so contract-scoped rules resolve.
INSERT INTO public.jurisdiction_employment_types (jurisdiction, local_code, display_name, rule_basis)
VALUES
    ('VN', 'Full-Time', 'Full-Time',  'FT'),
    ('VN', 'FT',        'Full-Time',  'FT'),
    ('VN', 'FULL_TIME', 'Full-Time',  'FT'),
    ('VN', 'Part-Time', 'Part-Time',  'PT'),
    ('VN', 'PT',        'Part-Time',  'PT'),
    ('VN', 'PART_TIME', 'Part-Time',  'PT'),
    ('HK', 'Full-Time', 'Full-Time',  'FT'),
    ('HK', 'FT',        'Full-Time',  'FT'),
    ('HK', 'FULL_TIME', 'Full-Time',  'FT'),
    ('HK', 'Part-Time', 'Part-Time',  'PT'),
    ('HK', 'PT',        'Part-Time',  'PT'),
    ('HK', 'PART_TIME', 'Part-Time',  'PT'),
    ('HK', 'Casual',    'Casual',     'CASUAL'),
    ('HK', 'CASUAL',    'Casual',     'CASUAL')
ON CONFLICT (jurisdiction, local_code) DO UPDATE
    SET display_name = EXCLUDED.display_name,
        rule_basis   = EXCLUDED.rule_basis;

DO $$
BEGIN
    PERFORM set_config('compliance.rule_set_lock', 'off', true);

    -- ── 2. Vietnam: Labour Code No. 45/2019/QH14 ─────────────────────────────
    -- Source: the verbatim text as reproduced on caselaw.vn (vbpl.vn could not
    -- be fetched); re-check against https://vbpl.vn before a Vietnamese tenant.
    INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, published_at)
    VALUES ('10000000-0000-4000-8000-000000000011'::uuid, 'vn_labour_code_2019', 'Vietnam Labour Code 2019',
            'Labour Code No. 45/2019/QH14', 'VN', 'statute', 'published', 1, now())
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
    VALUES
        -- Art 105(1): 8 hours a day, 48 a week. Art 107(2)(a): consent.
        -- Art 107(2)(b): 50% of normal daily hours; 12 hours a day in all; 40 hours a month.
        -- Art 107(2)(c): 200 hours a year. Monday weeks: Art 111 lets the employer fix them (default).
        ('10000000-0000-4000-8000-000000000011'::uuid, 'V8_OVERTIME_CAP', true, 'BLOCKING',
         '{"normal_daily_minutes":480,"normal_weekly_minutes":2880,"max_daily_overtime_minutes":240,"max_daily_total_minutes":720,"max_monthly_overtime_minutes":2400,"max_annual_overtime_minutes":12000,"week_start_dow":1,"requires_consent":true}'::jsonb,
         'Labour Code 2019 Art 105(1), 107(2)'),
        -- Art 106: night is 22:00 to 06:00. Art 109(1): 45 continuous minutes for night work of 6 hours or more.
        ('10000000-0000-4000-8000-000000000011'::uuid, 'V8_NIGHT_MEAL_BREAK', true, 'BLOCKING',
         '{"threshold_minutes":360,"min_minutes":45,"night_start_minute":1320,"night_end_minute":360,"night_share_percent":50}'::jsonb,
         'Labour Code 2019 Art 106, 109(1)'),
        -- Art 111(1): at least 24 consecutive hours of rest every week.
        ('10000000-0000-4000-8000-000000000011'::uuid, 'V8_WEEKLY_REST', true, 'BLOCKING',
         '{"min_rest_minutes":1440,"rolling_window":false,"week_start_dow":1,"continuous_contract_only":false,"consent_waivable":false}'::jsonb,
         'Labour Code 2019 Art 111(1)'),
        -- Art 110: at least 12 hours off before the next shift. No shorter variant.
        ('10000000-0000-4000-8000-000000000011'::uuid, 'V8_MIN_REST_GAP', true, 'BLOCKING',
         '{"min_minutes":720,"agreement_min_minutes":720,"multi_hire_min_minutes":720}'::jsonb,
         'Labour Code 2019 Art 110'),
        -- Art 109(1): 30 continuous minutes when working 6 hours or more.
        ('10000000-0000-4000-8000-000000000011'::uuid, 'SHAPE_MEAL_BREAK', true, 'BLOCKING',
         '{"threshold_minutes":360,"min_minutes":30}'::jsonb,
         'Labour Code 2019 Art 109(1)'),
        ('10000000-0000-4000-8000-000000000011'::uuid, 'V8_DAILY_MEAL_BREAK', true, 'BLOCKING',
         '{"threshold_minutes":360,"min_minutes":30}'::jsonb,
         'Labour Code 2019 Art 109(1)')
    ON CONFLICT (rule_set_id, rule_id) DO NOTHING;

    INSERT INTO public.jurisdiction_statute_rule_sets (id, jurisdiction, rule_set_id, valid_from, valid_to)
    VALUES ('10000000-0000-4000-8000-000000000211'::uuid, 'VN', '10000000-0000-4000-8000-000000000011'::uuid, DATE '2021-01-01', NULL::date)
    ON CONFLICT DO NOTHING;

    -- ── 3. Hong Kong: Employment Ordinance (Cap. 57) ─────────────────────────
    -- First Schedule para 2A: Employment (Amendment) Ordinance 2025 (Ord. No. 27
    -- of 2025), https://www.legco.gov.hk (gazetted text); applies to weeks from
    -- 18 January 2026 (Labour Department, https://www.labour.gov.hk).
    -- s 17, s 18: Labour Department, A Concise Guide to the Employment Ordinance.
    INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, published_at)
    VALUES ('10000000-0000-4000-8000-000000000012'::uuid, 'hk_employment_ordinance', 'Hong Kong Employment Ordinance',
            'Employment Ordinance (Cap. 57)', 'HK', 'statute', 'published', 1, now())
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
    VALUES
        -- Para 2A: 17 hours in the week, or 68 across it and the 3 before. Sunday weeks (inferred; flagged).
        ('10000000-0000-4000-8000-000000000012'::uuid, 'V8_CONTINUOUS_CONTRACT', true, 'WARNING',
         '{"weekly_minutes":1020,"four_week_minutes":4080,"week_start_dow":0}'::jsonb,
         'Employment Ordinance (Cap. 57) First Schedule para 2A'),
        -- s 17: one rest day of 24 hours in every period of 7 days, under a continuous contract.
        -- s 18: the employee may choose to work it.
        ('10000000-0000-4000-8000-000000000012'::uuid, 'V8_WEEKLY_REST', true, 'BLOCKING',
         '{"min_rest_minutes":1440,"rolling_window":true,"week_start_dow":0,"continuous_contract_only":true,"consent_waivable":true}'::jsonb,
         'Employment Ordinance (Cap. 57) s 17, s 18')
    ON CONFLICT (rule_set_id, rule_id) DO NOTHING;

    INSERT INTO public.jurisdiction_statute_rule_sets (id, jurisdiction, rule_set_id, valid_from, valid_to)
    VALUES ('10000000-0000-4000-8000-000000000212'::uuid, 'HK', '10000000-0000-4000-8000-000000000012'::uuid, DATE '2026-01-18', NULL::date)
    ON CONFLICT DO NOTHING;

    -- ── 4. BCEC v2 ───────────────────────────────────────────────────────────
    -- Source: docs/agreements/bcec-union-collective-agreement-2009-AC327781.pdf.
    INSERT INTO public.compliance_rule_sets (id, code, name, instrument, jurisdiction, layer, status, version, supersedes, published_at)
    SELECT '10000000-0000-4000-8000-000000000003'::uuid, v1.code, v1.name, v1.instrument, v1.jurisdiction,
           'agreement', 'published', 2, v1.id, now()
      FROM public.compliance_rule_sets v1
     WHERE v1.id = '10000000-0000-4000-8000-000000000002'::uuid
    ON CONFLICT (id) DO NOTHING;

    -- v1's rows, except the streak cap the by-basis kind replaces: cl 4.2
    -- (part-time) sets no consecutive-day limit, and cl 4.3(6) / 4A(2) let a
    -- flexible part-timer or casual agree to days past 10.
    INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation, citation_variants)
    SELECT '10000000-0000-4000-8000-000000000003'::uuid, r.rule_id,
           CASE WHEN r.rule_id = 'V8_STREAK_LIMIT' THEN false ELSE r.enabled END,
           r.tier, r.params,
           CASE WHEN r.rule_id = 'V8_STREAK_LIMIT'
                THEN 'Replaced by V8_CONSECUTIVE_DAYS (BCEC UCA 2009 cl 4.1(2), 4.3(6), 4A(2))'
                ELSE r.citation END,
           r.citation_variants
      FROM public.compliance_rule_set_rules r
     WHERE r.rule_set_id = '10000000-0000-4000-8000-000000000002'::uuid
    ON CONFLICT (rule_set_id, rule_id) DO NOTHING;

    INSERT INTO public.compliance_rule_set_rules (rule_set_id, rule_id, enabled, tier, params, citation)
    VALUES
        -- cl 4.1(2): full-time, at most 5 days in a Monday-to-Sunday week, up to 10 consecutive by agreement.
        -- cl 4.3(6), 4A(2): flexible part-time and casual, 10 consecutive days; one more by agreement
        -- after under 80 hours in the previous 10 days; never more than 21; at most 6 times a year.
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_CONSECUTIVE_DAYS', true, 'BLOCKING',
         '{"week_start_dow":1,"ft_week_max_days":5,"ft_agreed_max_days":10,"flexible_max_days":10,"casual_max_days":10,"extension_max_prior_minutes":4800,"extension_absolute_max_days":21,"extension_max_per_year":6}'::jsonb,
         'BCEC UCA 2009 cl 4.1(2), 4.3(6), 4A(2)'),
        -- cl 4.8(2)-(4): 6 days for permanent staff, 2 days for flexible part-time, 2 hours for
        -- casuals; 24 hours in an emergency for permanent and flexible part-time staff.
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_ROSTER_CHANGE_NOTICE', true, 'BLOCKING',
         '{"permanent_minutes":8640,"flexible_minutes":2880,"casual_minutes":120,"emergency_minutes":1440}'::jsonb,
         'BCEC UCA 2009 cl 4.8(2)-(4)'),
        -- cl 4.13(1)-(5): 52 weekend days in the year from 1 July; past that the employee chooses.
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_WEEKEND_DAYS_CAP', true, 'BLOCKING',
         '{"max_days":52,"period_start_month":7,"period_start_day":1,"consent_waivable":true}'::jsonb,
         'BCEC UCA 2009 cl 4.13(1)-(5)'),
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_OVERTIME_CAP', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009'),
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_WEEKLY_REST', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009'),
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_CONTINUOUS_CONTRACT', false, 'WARNING', '{}'::jsonb, 'Not in BCEC UCA 2009'),
        ('10000000-0000-4000-8000-000000000003'::uuid, 'V8_NIGHT_MEAL_BREAK', false, 'BLOCKING', '{}'::jsonb, 'Not in BCEC UCA 2009')
    ON CONFLICT (rule_set_id, rule_id) DO NOTHING;

    -- v1 governs BCEC to 2026-12-06; v2 from Monday 2026-12-07 (a week start, as cl 4.1(2) counts).
    IF EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid) THEN
        UPDATE public.organization_compliance_rule_sets
           SET valid_to = DATE '2026-12-06'
         WHERE organization_id = 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid
           AND layer = 'agreement'
           AND rule_set_id = '10000000-0000-4000-8000-000000000002'::uuid
           AND valid_to IS NULL;
        INSERT INTO public.organization_compliance_rule_sets (id, organization_id, rule_set_id, layer, valid_from, valid_to)
        VALUES ('10000000-0000-4000-8000-000000000302'::uuid, 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid,
                '10000000-0000-4000-8000-000000000003'::uuid, 'agreement', DATE '2026-12-07', NULL::date)
        ON CONFLICT DO NOTHING;
    END IF;
END $$;

-- ── 5. internal.compliance_check: notice is timed by now() ───────────────────

CREATE OR REPLACE FUNCTION internal.compliance_check(p_stage text, p_changes jsonb)
 RETURNS TABLE(is_compliant boolean, rule_id text, rule_name text, tier text, summary text, details text, payload jsonb, layer text, decided_by text, citation text, shift_id uuid, employee_id uuid)
 LANGUAGE plpgsql
 VOLATILE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
#variable_conflict use_column
DECLARE
    v_policy      jsonb := internal.compliance_stage_policy(p_stage);
    v_all         boolean;
    v_wanted      text[];
    v_tiers       text[];
    v_change      jsonb;
    v_shift_id    uuid;
    v_employee    uuid;
    v_org         uuid;
    v_date        date;
    v_contract_id uuid;
    v_sub_dept    uuid;
    v_role        uuid;
    v_target_type text;
    v_set         jsonb;
    v_hit         record;
BEGIN
    IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) = 0 THEN
        RAISE EXCEPTION 'compliance_check needs a non-empty array of changes' USING ERRCODE = '22023';
    END IF;

    v_all    := v_policy -> 'rules' = '"all"'::jsonb;
    v_wanted := CASE WHEN v_all THEN NULL
                     ELSE ARRAY(SELECT jsonb_array_elements_text(v_policy -> 'rules')) END;
    v_tiers  := ARRAY(SELECT jsonb_array_elements_text(v_policy -> 'tiers'));

    FOR v_change IN SELECT e FROM jsonb_array_elements(p_changes) AS e LOOP
        IF jsonb_typeof(v_change) IS DISTINCT FROM 'object' OR NULLIF(v_change ->> 'employee_id', '') IS NULL THEN
            RAISE EXCEPTION 'Each compliance change needs an employee_id' USING ERRCODE = '22023';
        END IF;

        v_shift_id    := (v_change ->> 'shift_id')::uuid;
        v_employee    := (v_change ->> 'employee_id')::uuid;
        v_date        := (v_change ->> 'shift_date')::date;
        v_contract_id := (v_change ->> 'user_contract_id')::uuid;
        v_org         := NULL;
        v_sub_dept    := NULL;
        v_role        := (v_change ->> 'role_id')::uuid;
        v_target_type := NULL;
        v_set         := NULL;

        IF v_shift_id IS NOT NULL THEN
            SELECT s.organization_id, COALESCE(v_date, s.shift_date),
                   COALESCE(v_contract_id, s.user_contract_id),
                   s.sub_department_id, COALESCE(v_role, s.role_id), s.target_employment_type
              INTO v_org, v_date, v_contract_id, v_sub_dept, v_role, v_target_type
              FROM public.shifts s WHERE s.id = v_shift_id;
        END IF;
        v_org := COALESCE(v_org, (v_change ->> 'organization_id')::uuid);

        -- The request's own facts for internal.eba_check_assignment: whether
        -- this is a manager's change (timed now(), whatever the caller sent)
        -- and whether it is an emergency (notice rules).
        PERFORM set_config('compliance.request',
            jsonb_build_object('proposed_at', CASE WHEN NULLIF(v_change ->> 'proposed_at', '') IS NOT NULL THEN now() END,
                               'emergency', COALESCE((v_change ->> 'emergency')::boolean, false))::text, true);

        FOR v_hit IN
            SELECT c.*
              FROM internal.eba_check_assignment(
                       v_shift_id, v_employee,
                       (v_change ->> 'shift_date')::date,
                       (v_change ->> 'start_time')::time,
                       (v_change ->> 'end_time')::time,
                       (v_change ->> 'unpaid_break_minutes')::integer,
                       (v_change ->> 'role_id')::uuid) c
        LOOP
            IF v_hit.rule_id IS NOT NULL THEN
                CONTINUE WHEN NOT (v_all OR v_hit.rule_id = ANY (v_wanted));
                CONTINUE WHEN NOT (v_hit.tier = ANY (v_tiers));
                IF v_set IS NULL THEN
                    IF v_contract_id IS NULL AND v_date IS NOT NULL THEN
                        SELECT uc.id, COALESCE(v_org, uc.organization_id)
                          INTO v_contract_id, v_org
                          FROM hr.user_contracts uc
                         WHERE uc.user_id = v_employee
                           AND uc.start_date <= v_date
                           AND (uc.end_date IS NULL OR uc.end_date >= v_date)
                           AND (v_sub_dept IS NULL OR uc.sub_department_id = v_sub_dept OR uc.sub_department_id IS NULL)
                         ORDER BY (public.fn_normalize_employment_type(uc.employment_status::text) IS NOT DISTINCT FROM v_target_type) DESC,
                                  (uc.role_id IS NOT DISTINCT FROM v_role) DESC,
                                  (uc.sub_department_id IS NOT DISTINCT FROM v_sub_dept) DESC,
                                  uc.remuneration_level DESC NULLS LAST,
                                  uc.id
                         LIMIT 1;
                    END IF;
                    IF v_org IS NULL OR v_date IS NULL THEN
                        RAISE EXCEPTION 'A compliance change without shift_id needs organization_id and shift_date'
                            USING ERRCODE = '22023';
                    END IF;
                    v_set := internal.compliance_rules_for_shift(v_org, v_contract_id, v_date);
                END IF;
            END IF;

            is_compliant := v_hit.is_compliant;
            rule_id      := v_hit.rule_id;
            rule_name    := v_hit.rule_name;
            tier         := v_hit.tier;
            summary      := v_hit.summary;
            details      := v_hit.details;
            payload      := v_hit.payload;
            layer        := CASE WHEN v_hit.rule_id IS NULL THEN NULL ELSE v_set -> v_hit.rule_id ->> 'layer' END;
            decided_by   := CASE WHEN v_hit.rule_id IS NULL THEN NULL ELSE v_set -> v_hit.rule_id ->> 'decided_by' END;
            citation     := CASE WHEN v_hit.rule_id IS NULL THEN NULL
                                 ELSE internal.compliance_rule_citation(v_set, v_hit.rule_id) END;
            shift_id     := v_shift_id;
            employee_id  := v_employee;
            RETURN NEXT;
        END LOOP;
        PERFORM set_config('compliance.request', '', true);
    END LOOP;
END;
$function$;
