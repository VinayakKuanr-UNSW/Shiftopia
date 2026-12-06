-- =============================================================================
-- Compliance Module Phase 4 — Step 6: Completion Stage (Q5 / D3)
-- =============================================================================
-- Adds stage 'completion' to internal.compliance_stage_policy and
-- internal.compliance_check, and teaches internal.eba_check_assignment to read
-- actual worked times (manual billables → timesheets clock_in/clock_out &
-- timesheet_breaks → scheduled fallback) for past/worked shifts and rostered
-- times for future shifts when running at stage 'completion'.
--
-- D3: At the completion stage nothing ever blocks. Every hit is reported with
-- tier = 'WARNING' and is_compliant = true so timesheet review surfaces
-- compliance warnings without stopping the employee from being paid.
--
-- Rewritten functions (live pg_get_functiondef md5 prior to this migration):
--   internal.compliance_stage_policy : 68a72abd3eda2010bab6a9a951336619
--   internal.compliance_check        : acf541cda3fc43a2e5b4469095732bcf
--   internal.eba_check_assignment    : 9939d86e6d0739d291813f22ad553528
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. internal.compliance_stage_policy — add 'completion' stage (D3 warn-only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.compliance_stage_policy(p_stage text)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog, public
AS $function$
DECLARE
    v_policy jsonb;
BEGIN
    -- rules: "all" (every rule the engine evaluates) or a list of rule ids.
    -- tiers: the tiers a stage reports.
    -- downgrade_to: when set, every hit is reported at that tier and never blocks (D3).
    v_policy := CASE p_stage
        WHEN 'create_assigned' THEN '{"rules": "all", "tiers": ["BLOCKING", "WARNING"]}'::jsonb
        WHEN 'publish' THEN '{"rules": "all", "tiers": ["BLOCKING", "WARNING"]}'::jsonb
        WHEN 'bid_place' THEN '{"rules": ["V8_LEAVE_CONFLICT", "V8_NO_OVERLAP", "V8_QUALIFICATIONS", "V8_QUALIFICATION_EXPIRED", "V8_EMPLOYMENT_TARGET"], "tiers": ["BLOCKING"]}'::jsonb
        WHEN 'commit' THEN '{"rules": "all", "tiers": ["BLOCKING"]}'::jsonb
        WHEN 'completion' THEN '{"rules": "all", "tiers": ["BLOCKING", "WARNING"], "downgrade_to": "WARNING"}'::jsonb
    END;
    IF v_policy IS NULL THEN
        RAISE EXCEPTION 'Compliance stage % does not run in the database', COALESCE(p_stage, '(null)')
            USING ERRCODE = '22023';
    END IF;
    RETURN v_policy;
END;
$function$;

REVOKE ALL ON FUNCTION internal.compliance_stage_policy(text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. internal.compliance_check — pass use_actuals & apply downgrade_to (D3)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.compliance_check(
    p_stage   text,
    p_changes jsonb
)
RETURNS TABLE(
    is_compliant boolean,
    rule_id      text,
    rule_name    text,
    tier         text,
    summary      text,
    details      text,
    payload      jsonb,
    layer        text,
    decided_by   text,
    citation     text,
    shift_id     uuid,
    employee_id  uuid
)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
#variable_conflict use_column
DECLARE
    v_policy      jsonb := internal.compliance_stage_policy(p_stage);
    v_all         boolean;
    v_wanted      text[];
    v_tiers       text[];
    v_downgrade   text;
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

    v_all       := v_policy -> 'rules' = '"all"'::jsonb;
    v_wanted    := CASE WHEN v_all THEN NULL
                        ELSE ARRAY(SELECT jsonb_array_elements_text(v_policy -> 'rules')) END;
    v_tiers     := ARRAY(SELECT jsonb_array_elements_text(v_policy -> 'tiers'));
    v_downgrade := v_policy ->> 'downgrade_to';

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
        -- this is a manager's change (timed now(), whatever the caller sent),
        -- whether it is an emergency (notice rules), and whether to read
        -- actual worked times (completion stage).
        PERFORM set_config('compliance.request',
            jsonb_build_object(
                'proposed_at', CASE WHEN NULLIF(v_change ->> 'proposed_at', '') IS NOT NULL THEN now() END,
                'emergency',   COALESCE((v_change ->> 'emergency')::boolean, false),
                'use_actuals', (p_stage = 'completion')
            )::text, true);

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

            -- D3: downgrade_to (stage 'completion') turns every hit into a non-blocking WARNING.
            is_compliant := CASE WHEN v_downgrade IS NOT NULL THEN true ELSE v_hit.is_compliant END;
            rule_id      := v_hit.rule_id;
            rule_name    := v_hit.rule_name;
            tier         := CASE
                                WHEN v_hit.rule_id IS NULL THEN NULL
                                WHEN v_downgrade IS NOT NULL THEN v_downgrade
                                ELSE v_hit.tier
                            END;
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

REVOKE ALL ON FUNCTION internal.compliance_check(text, jsonb) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. internal.eba_check_assignment — actuals for past/worked shifts at completion
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.eba_check_assignment(
    p_shift_id          uuid,
    p_employee_id       uuid,
    p_shift_date        date    DEFAULT NULL::date,
    p_start_time        time    DEFAULT NULL::time without time zone,
    p_end_time          time    DEFAULT NULL::time without time zone,
    p_unpaid_break_mins integer DEFAULT NULL::integer,
    p_role_id           uuid    DEFAULT NULL::uuid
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
SET search_path = pg_catalog, public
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
    v_consents     jsonb;
    v_request      jsonb;
    v_timezone     text;
    v_from         date;
    v_to           date;
    v_wide         jsonb;
    v_use_actuals  boolean := false;
    v_cand_actual  record;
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

    SELECT o.jurisdiction, o.timezone INTO v_jurisdiction, v_timezone
      FROM public.organizations o
     WHERE o.id = v_org;

    -- Phase 4: consents and the request's own facts (internal.compliance_check sets
    -- compliance.request; other callers leave it unset, so notice rules stay silent).
    v_consents    := internal.compliance_consent_facts(p_employee_id, v_org);
    v_request     := COALESCE(NULLIF(current_setting('compliance.request', true), '')::jsonb, '{}'::jsonb);
    v_use_actuals := COALESCE((v_request ->> 'use_actuals')::boolean, false);

    -- At stage 'completion', resolve the candidate shift's actual worked times
    -- (manual billables → timesheets clock_in/clock_out & completed breaks → scheduled)
    -- unless the caller already supplied explicit actual times.
    IF v_use_actuals AND p_shift_id IS NOT NULL THEN
        SELECT
            (COALESCE(ts.is_no_show, false)
                OR COALESCE(b.status::text = 'no_show', false)
                OR COALESCE(v_shift.assignment_outcome = 'no_show', false))
                AND ts.clock_in IS NULL AND ts.clock_out IS NULL
                AND b.billable_start IS NULL AND b.billable_end IS NULL AS is_no_show,
            COALESCE(
                b.billable_start,
                (ts.clock_in AT TIME ZONE COALESCE(v_shift.timezone, v_timezone, 'UTC'))::time,
                v_shift.start_time
            ) AS actual_start,
            COALESCE(
                b.billable_end,
                (ts.clock_out AT TIME ZONE COALESCE(v_shift.timezone, v_timezone, 'UTC'))::time,
                v_shift.end_time
            ) AS actual_end,
            CASE
                WHEN COALESCE(b.unpaid_break_is_manual, false) AND b.unpaid_break_minutes IS NOT NULL THEN b.unpaid_break_minutes
                WHEN EXISTS (SELECT 1 FROM public.timesheet_breaks tb WHERE tb.shift_id = p_shift_id AND tb.break_end IS NOT NULL) THEN
                    (SELECT COALESCE(SUM(COALESCE(tb.duration_minutes, GREATEST(0, ROUND(EXTRACT(EPOCH FROM (tb.break_end - tb.break_start)) / 60.0)::int))), 0)
                       FROM public.timesheet_breaks tb
                      WHERE tb.shift_id = p_shift_id AND tb.break_end IS NOT NULL)
                ELSE COALESCE(b.unpaid_break_minutes, v_shift.unpaid_break_minutes, 0)
            END AS actual_unpaid
          INTO v_cand_actual
          FROM (SELECT 1) _one
          LEFT JOIN public.timesheets ts ON ts.shift_id = p_shift_id
          LEFT JOIN public.billables  b  ON b.shift_id  = p_shift_id;

        IF v_cand_actual.is_no_show AND p_start_time IS NULL AND p_end_time IS NULL THEN
            RETURN QUERY SELECT true, NULL::text, NULL::text, NULL::text, 'No-show (not worked)'::text, 'Shift was not worked; no completion checks apply.'::text, '{}'::jsonb;
            RETURN;
        END IF;

        IF p_start_time IS NULL AND v_cand_actual.actual_start IS NOT NULL THEN
            v_start := v_cand_actual.actual_start;
        END IF;
        IF p_end_time IS NULL AND v_cand_actual.actual_end IS NOT NULL THEN
            v_end := v_cand_actual.actual_end;
        END IF;
        IF p_unpaid_break_mins IS NULL AND v_cand_actual.actual_unpaid IS NOT NULL THEN
            v_unpaid := v_cand_actual.actual_unpaid;
        END IF;
    END IF;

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
        -- ICC cl 40.2's written agreement, now a consent (20261205160000).
        'rest_gap_8h',   internal.compliance_consent_covers(v_consents, 'shorter_rest_gap', v_date,
                                                            CASE WHEN p_shift_id IS NULL THEN NULL ELSE ARRAY[p_shift_id] END),
        'student_visa',  EXISTS (SELECT 1 FROM public.employee_licenses el
                                  WHERE el.employee_id = p_employee_id
                                    AND el.license_type = 'WorkRights'
                                    AND el.has_restricted_work_limit
                                    AND (el.expiration_date IS NULL OR el.expiration_date >= v_date)),
        'cycle_weeks',   v_contract.ordinary_hours_cycle_weeks,
        'cycle_anchor',  v_contract.ordinary_hours_cycle_anchor,
        'consents',      v_consents,
        'proposed_at',   v_request ->> 'proposed_at',
        'emergency',     COALESCE((v_request ->> 'emergency')::boolean, false),
        'timezone',      v_timezone);

    -- The history window: 56 days either side, widened only for a Phase 4 kind
    -- the set enables (calendar year, weekend period, a year of streaks). ICC
    -- enables none, so its window is unchanged.
    v_from := v_date - 56;
    v_to   := v_date + 56;
    IF internal.compliance_rule_on(v_rules, 'V8_OVERTIME_CAP') THEN
        v_from := LEAST(v_from, date_trunc('year', v_date)::date);
        v_to   := GREATEST(v_to, (date_trunc('year', v_date) + interval '1 year')::date - 1);
    END IF;
    IF internal.compliance_rule_on(v_rules, 'V8_WEEKEND_DAYS_CAP') THEN
        v_from := LEAST(v_from, v_date - 366);
        v_to   := GREATEST(v_to, v_date + 366);
    END IF;
    IF internal.compliance_rule_on(v_rules, 'V8_CONSECUTIVE_DAYS') THEN
        v_from := LEAST(v_from, v_date - 400);
    END IF;

    IF v_use_actuals THEN
        -- Completion stage (Q5): count actual worked hours for past/worked shifts
        -- and rostered hours for future shifts. Skip unworked no-shows.
        SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_wide FROM (
            SELECT s.id,
                   s.shift_date,
                   CASE
                       WHEN s.shift_date <= v_date OR b.billable_start IS NOT NULL OR ts.clock_in IS NOT NULL THEN
                           COALESCE(
                               b.billable_start,
                               (ts.clock_in AT TIME ZONE COALESCE(s.timezone, v_timezone, 'UTC'))::time,
                               s.start_time
                           )
                       ELSE s.start_time
                   END AS start_time,
                   CASE
                       WHEN s.shift_date <= v_date OR b.billable_end IS NOT NULL OR ts.clock_out IS NOT NULL THEN
                           COALESCE(
                               b.billable_end,
                               (ts.clock_out AT TIME ZONE COALESCE(s.timezone, v_timezone, 'UTC'))::time,
                               s.end_time
                           )
                       ELSE s.end_time
                   END AS end_time,
                   CASE
                       WHEN s.shift_date <= v_date OR b.id IS NOT NULL OR ts.id IS NOT NULL THEN
                           CASE
                               WHEN COALESCE(b.unpaid_break_is_manual, false) AND b.unpaid_break_minutes IS NOT NULL THEN b.unpaid_break_minutes
                               WHEN EXISTS (SELECT 1 FROM public.timesheet_breaks tb WHERE tb.shift_id = s.id AND tb.break_end IS NOT NULL) THEN
                                   (SELECT COALESCE(SUM(COALESCE(tb.duration_minutes, GREATEST(0, ROUND(EXTRACT(EPOCH FROM (tb.break_end - tb.break_start)) / 60.0)::int))), 0)
                                      FROM public.timesheet_breaks tb
                                     WHERE tb.shift_id = s.id AND tb.break_end IS NOT NULL)
                               ELSE COALESCE(b.unpaid_break_minutes, s.unpaid_break_minutes, 0)
                           END
                       ELSE s.unpaid_break_minutes
                   END AS unpaid_break_minutes,
                   COALESCE(b.paid_break_minutes, s.paid_break_minutes, 0) AS paid_break_minutes,
                   CASE
                       WHEN s.shift_date <= v_date OR b.id IS NOT NULL OR ts.id IS NOT NULL THEN
                           CASE
                               WHEN COALESCE(b.unpaid_break_is_manual, false) AND b.unpaid_break_minutes IS NOT NULL THEN b.unpaid_break_minutes
                               WHEN EXISTS (SELECT 1 FROM public.timesheet_breaks tb WHERE tb.shift_id = s.id AND tb.break_end IS NOT NULL) THEN
                                   (SELECT COALESCE(SUM(COALESCE(tb.duration_minutes, GREATEST(0, ROUND(EXTRACT(EPOCH FROM (tb.break_end - tb.break_start)) / 60.0)::int))), 0)
                                      FROM public.timesheet_breaks tb
                                     WHERE tb.shift_id = s.id AND tb.break_end IS NOT NULL)
                               ELSE COALESCE(b.unpaid_break_minutes, public.shift_breaks_total_minutes(s.unpaid_breaks, s.break_start, s.break_end, s.unpaid_break_minutes))
                           END
                       ELSE public.shift_breaks_total_minutes(s.unpaid_breaks, s.break_start, s.break_end, s.unpaid_break_minutes)
                   END AS meal_break_minutes,
                   COALESCE(s.is_training, false) AS is_training,
                   COALESCE(uc.engagement_kind = 'multi_hire', false) AS is_multi_hire,
                   COALESCE(uc.pay_basis = 'salary', v_all_salaried) AS is_salaried,
                   false AS is_candidate
              FROM public.shifts s
              LEFT JOIN hr.user_contracts uc ON uc.id = s.user_contract_id AND uc.user_id = p_employee_id
              LEFT JOIN public.timesheets ts ON ts.shift_id = s.id
              LEFT JOIN public.billables  b  ON b.shift_id  = s.id
             WHERE s.assigned_employee_id = p_employee_id
               AND s.id IS DISTINCT FROM p_shift_id
               AND NOT COALESCE(s.is_cancelled, false)
               AND s.lifecycle_status <> 'Cancelled'
               AND s.shift_date BETWEEN v_from AND v_to
               AND NOT (
                   (COALESCE(ts.is_no_show, false)
                       OR COALESCE(b.status::text = 'no_show', false)
                       OR COALESCE(s.assignment_outcome = 'no_show', false))
                   AND ts.clock_in IS NULL
                   AND ts.clock_out IS NULL
                   AND b.billable_start IS NULL
                   AND b.billable_end IS NULL
               )
            UNION ALL
            SELECT p_shift_id, v_date, v_start, v_end, v_unpaid, COALESCE(v_shift.paid_break_minutes, 0),
                   v_unpaid,
                   COALESCE(v_shift.is_training, false),
                   COALESCE(v_contract.engagement_kind = 'multi_hire', false),
                   COALESCE(v_contract.pay_basis = 'salary', v_all_salaried),
                   true
        ) x;
    ELSE
        SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_wide FROM (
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
               AND s.shift_date BETWEEN v_from AND v_to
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
    END IF;

    -- internal.eba_evaluate keeps exactly the window it always saw.
    SELECT COALESCE(jsonb_agg(e), '[]'::jsonb) INTO v_shifts
      FROM jsonb_array_elements(v_wide) e
     WHERE (e ->> 'shift_date')::date BETWEEN v_date - 56 AND v_date + 56;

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

    RETURN QUERY SELECT * FROM internal.compliance_evaluate_extended(v_facts, v_wide, v_rules);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n;

    IF v_rows = 0 THEN
        RETURN QUERY SELECT true, NULL::text, NULL::text, NULL::text, 'Passed'::text, 'All EBA compliance checks passed.'::text, '{}'::jsonb;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION internal.eba_check_assignment(uuid, uuid, date, time, time, integer, uuid) FROM PUBLIC, anon, authenticated;
