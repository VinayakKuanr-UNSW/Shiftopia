-- =============================================================================
-- Compliance Rule Consolidation (45 -> 41 registered rules: 12 SHAPE, 29 LABOUR)
-- =============================================================================
-- Consolidates four redundant/fragmented rules into their natural owners while
-- preserving full EBA clause coverage, citation variants, and engine parity:
--   1. SHAPE_REST_PAUSE_INCREMENT + SHAPE_REST_PAUSE_1 + SHAPE_REST_PAUSE_2
--      -> SHAPE_REST_PAUSES  (ICC EBA cl 37.1 / cl 37.2; BCEC UCA 2009 cl 4.7(1))
--   2. SHAPE_MIN_ENGAGEMENT_PH -> absorbed into SHAPE_MIN_ENGAGEMENT
--      (adds public_holiday_minutes param + citation_variants.public_holiday)
--   3. V8_QUALIFICATION_EXPIRED -> absorbed into V8_QUALIFICATIONS
--      (preserves expired summary/details and expiration_date payload key)
--
-- Updates the 7 SQL functions referencing these rule IDs and migrates existing
-- compliance_rule_set_rules rows in-place (with compliance.rule_set_lock='off'
-- scoped locally to the migration transaction).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Registered rule table (41 rules: 12 SHAPE + 29 LABOUR)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.compliance_registered_rules()
RETURNS jsonb
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT '{
        "SHAPE_VALID_RANGE": "BLOCKING", "SHAPE_BREAK_EXCEEDS_SHIFT": "BLOCKING",
        "SHAPE_MAX_DURATION": "BLOCKING", "SHAPE_SPREAD_GUARDRAIL": "WARNING",
        "SHAPE_FT_MIN_DAY": "BLOCKING", "SHAPE_MIN_ENGAGEMENT": "BLOCKING",
        "SHAPE_BREAK_WINDOW": "BLOCKING",
        "SHAPE_MEAL_BREAK": "BLOCKING", "SHAPE_MEAL_BREAK_CEILING": "BLOCKING",
        "SHAPE_MEAL_BREAK_TIMING": "WARNING", "SHAPE_SECURITY_PAID_BREAK": "BLOCKING",
        "SHAPE_REST_PAUSES": "BLOCKING", "V8_NO_OVERLAP": "BLOCKING",
        "V8_LEAVE_CONFLICT": "BLOCKING", "V8_QUALIFICATIONS": "BLOCKING",
        "V8_EMPLOYMENT_TARGET": "BLOCKING",
        "V8_MIN_REST_GAP": "BLOCKING", "V8_MAX_DAILY_HOURS": "BLOCKING",
        "V8_SPLIT_SHIFT_SPREAD": "BLOCKING", "V8_CASUAL_SECURITY_SPREAD": "BLOCKING",
        "V8_CASUAL_SECURITY_ENGAGEMENT": "BLOCKING", "V8_SPLIT_SHIFT": "WARNING",
        "V8_MULTI_HIRE_ELIGIBILITY": "WARNING", "V8_MAX_DAILY_ENGAGEMENTS": "BLOCKING",
        "V8_DAILY_MEAL_BREAK": "BLOCKING", "V8_20_IN_28": "BLOCKING",
        "V8_STREAK_LIMIT": "BLOCKING", "V8_STUDENT_VISA_LIMIT": "BLOCKING",
        "V8_ORD_HOURS_AVG": "BLOCKING", "V8_ORD_HOURS_CONTRACTED": "WARNING",
        "V8_ORD_HOURS_PEAK": "WARNING", "V8_FT_DAYS_OFF": "WARNING",
        "V8_AVAILABILITY_CONFLICT": "WARNING", "FT_ONE_SHIFT_PER_DAY": "BLOCKING",
        "V8_OVERTIME_CAP": "BLOCKING", "V8_WEEKLY_REST": "BLOCKING",
        "V8_CONTINUOUS_CONTRACT": "WARNING", "V8_NIGHT_MEAL_BREAK": "BLOCKING",
        "V8_WEEKEND_DAYS_CAP": "BLOCKING", "V8_ROSTER_CHANGE_NOTICE": "BLOCKING",
        "V8_CONSECUTIVE_DAYS": "BLOCKING"
    }'::jsonb;
$function$;

-- -----------------------------------------------------------------------------
-- 2. Platform invariant rules (6 invariants)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.compliance_platform_invariant_rules()
RETURNS text[]
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT ARRAY[
        'SHAPE_VALID_RANGE', 'SHAPE_BREAK_EXCEEDS_SHIFT',
        'V8_NO_OVERLAP', 'V8_LEAVE_CONFLICT',
        'V8_QUALIFICATIONS', 'V8_EMPLOYMENT_TARGET'
    ]::text[];
$function$;

-- -----------------------------------------------------------------------------
-- 3. Parameter strictness directions (generated from param-schemas.ts)
-- -----------------------------------------------------------------------------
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
        WHEN 'SHAPE_MIN_ENGAGEMENT:public_holiday_minutes' THEN 'higher'
        WHEN 'SHAPE_MIN_ENGAGEMENT:training_minutes' THEN 'higher'
        WHEN 'SHAPE_REST_PAUSES:increment_minutes' THEN 'higher'
        WHEN 'SHAPE_REST_PAUSES:tier1_threshold_minutes' THEN 'lower'
        WHEN 'SHAPE_REST_PAUSES:tier1_duration_minutes' THEN 'higher'
        WHEN 'SHAPE_REST_PAUSES:tier2_threshold_minutes' THEN 'lower'
        WHEN 'SHAPE_REST_PAUSES:tier2_total_minutes' THEN 'higher'
        WHEN 'SHAPE_SPREAD_GUARDRAIL:max_spread_minutes' THEN 'lower'
        WHEN 'V8_20_IN_28:max_workdays' THEN 'lower'
        WHEN 'V8_20_IN_28:window_days' THEN 'higher'
        WHEN 'V8_CASUAL_SECURITY_ENGAGEMENT:min_minutes' THEN 'higher'
        WHEN 'V8_CASUAL_SECURITY_SPREAD:max_spread_minutes' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:week_start_dow' THEN 'equal'
        WHEN 'V8_CONSECUTIVE_DAYS:ft_week_max_days' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:ft_agreed_max_days' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:flexible_max_days' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:casual_max_days' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:extension_max_prior_minutes' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:extension_absolute_max_days' THEN 'lower'
        WHEN 'V8_CONSECUTIVE_DAYS:extension_max_per_year' THEN 'lower'
        WHEN 'V8_CONTINUOUS_CONTRACT:weekly_minutes' THEN 'equal'
        WHEN 'V8_CONTINUOUS_CONTRACT:four_week_minutes' THEN 'equal'
        WHEN 'V8_CONTINUOUS_CONTRACT:week_start_dow' THEN 'equal'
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
        WHEN 'V8_NIGHT_MEAL_BREAK:threshold_minutes' THEN 'lower'
        WHEN 'V8_NIGHT_MEAL_BREAK:min_minutes' THEN 'higher'
        WHEN 'V8_NIGHT_MEAL_BREAK:night_start_minute' THEN 'equal'
        WHEN 'V8_NIGHT_MEAL_BREAK:night_end_minute' THEN 'equal'
        WHEN 'V8_NIGHT_MEAL_BREAK:night_share_percent' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:cycle_weeks' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:weekly_limit_hours' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:security_cycle_weeks' THEN 'lower'
        WHEN 'V8_ORD_HOURS_AVG:security_weekly_limit_hours' THEN 'lower'
        WHEN 'V8_ORD_HOURS_CONTRACTED:window_days' THEN 'lower'
        WHEN 'V8_ORD_HOURS_PEAK:peak_window_days' THEN 'higher'
        WHEN 'V8_OVERTIME_CAP:normal_daily_minutes' THEN 'lower'
        WHEN 'V8_OVERTIME_CAP:normal_weekly_minutes' THEN 'lower'
        WHEN 'V8_OVERTIME_CAP:max_daily_overtime_minutes' THEN 'lower'
        WHEN 'V8_OVERTIME_CAP:max_daily_total_minutes' THEN 'lower'
        WHEN 'V8_OVERTIME_CAP:max_monthly_overtime_minutes' THEN 'lower'
        WHEN 'V8_OVERTIME_CAP:max_annual_overtime_minutes' THEN 'lower'
        WHEN 'V8_OVERTIME_CAP:week_start_dow' THEN 'equal'
        WHEN 'V8_OVERTIME_CAP:requires_consent' THEN 'higher'
        WHEN 'V8_ROSTER_CHANGE_NOTICE:permanent_minutes' THEN 'higher'
        WHEN 'V8_ROSTER_CHANGE_NOTICE:flexible_minutes' THEN 'higher'
        WHEN 'V8_ROSTER_CHANGE_NOTICE:casual_minutes' THEN 'higher'
        WHEN 'V8_ROSTER_CHANGE_NOTICE:emergency_minutes' THEN 'higher'
        WHEN 'V8_SPLIT_SHIFT:max_gap_minutes' THEN 'lower'
        WHEN 'V8_SPLIT_SHIFT_SPREAD:max_spread_minutes' THEN 'lower'
        WHEN 'V8_STREAK_LIMIT:max_consecutive_days' THEN 'lower'
        WHEN 'V8_STUDENT_VISA_LIMIT:max_hours' THEN 'lower'
        WHEN 'V8_STUDENT_VISA_LIMIT:window_days' THEN 'higher'
        WHEN 'V8_WEEKEND_DAYS_CAP:max_days' THEN 'lower'
        WHEN 'V8_WEEKEND_DAYS_CAP:period_start_month' THEN 'equal'
        WHEN 'V8_WEEKEND_DAYS_CAP:period_start_day' THEN 'equal'
        WHEN 'V8_WEEKEND_DAYS_CAP:consent_waivable' THEN 'lower'
        WHEN 'V8_WEEKLY_REST:min_rest_minutes' THEN 'higher'
        WHEN 'V8_WEEKLY_REST:rolling_window' THEN 'higher'
        WHEN 'V8_WEEKLY_REST:week_start_dow' THEN 'equal'
        WHEN 'V8_WEEKLY_REST:continuous_contract_only' THEN 'lower'
        WHEN 'V8_WEEKLY_REST:consent_waivable' THEN 'lower'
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

-- -----------------------------------------------------------------------------
-- 4. Database stage policy (bid_place drops retired V8_QUALIFICATION_EXPIRED)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.compliance_stage_policy(p_stage text)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'pg_catalog', 'public'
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
        WHEN 'bid_place' THEN '{"rules": ["V8_LEAVE_CONFLICT", "V8_NO_OVERLAP", "V8_QUALIFICATIONS", "V8_EMPLOYMENT_TARGET"], "tiers": ["BLOCKING"]}'::jsonb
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

-- -----------------------------------------------------------------------------
-- 5. Assignment evaluator (expired skills/licenses emit V8_QUALIFICATIONS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.eba_check_assignment(p_shift_id uuid, p_employee_id uuid, p_shift_date date DEFAULT NULL::date, p_start_time time without time zone DEFAULT NULL::time without time zone, p_end_time time without time zone DEFAULT NULL::time without time zone, p_unpaid_break_mins integer DEFAULT NULL::integer, p_role_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(is_compliant boolean, rule_id text, rule_name text, tier text, summary text, details text, payload jsonb)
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
                RETURN QUERY SELECT false, 'V8_QUALIFICATIONS'::text, 'Qualifications'::text, 'BLOCKING'::text,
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
                RETURN QUERY SELECT false, 'V8_QUALIFICATIONS'::text, 'Qualifications'::text, 'BLOCKING'::text,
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

-- -----------------------------------------------------------------------------
-- 6. Row-level shape backstop (reads consolidated SHAPE_MIN_ENGAGEMENT & SHAPE_REST_PAUSES)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_shift_shape_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_table       text := TG_TABLE_NAME;
    v_org         uuid;
    v_contract_id uuid := NULL;
    v_date        date;
    v_rules       jsonb;
    v_breach      text;
    v_net         integer;
    v_limit       integer;
    v_eng_blocks  boolean;
    v_rp_blocks   boolean;
BEGIN
    IF v_table = 'template_shifts' THEN
        IF TG_OP = 'UPDATE'
           AND (NEW.start_time, NEW.end_time, NEW.unpaid_break_minutes, NEW.paid_break_minutes,
                NEW.break_start, NEW.break_end, NEW.unpaid_breaks)
               IS NOT DISTINCT FROM
               (OLD.start_time, OLD.end_time, OLD.unpaid_break_minutes, OLD.paid_break_minutes,
                OLD.break_start, OLD.break_end, OLD.unpaid_breaks) THEN
            RETURN NEW;
        END IF;
        SELECT rt.organization_id INTO v_org
          FROM public.template_subgroups sg
          JOIN public.template_groups g    ON g.id = sg.group_id
          JOIN public.roster_templates rt  ON rt.id = g.template_id
         WHERE sg.id = NEW.subgroup_id;
        v_date := CURRENT_DATE;
    ELSE
        IF TG_OP = 'UPDATE'
           AND (NEW.start_time, NEW.end_time, NEW.unpaid_break_minutes, NEW.paid_break_minutes,
                NEW.break_start, NEW.break_end, NEW.unpaid_breaks, NEW.target_employment_type,
                NEW.target_requires_flexible, NEW.shift_date, NEW.organization_id, NEW.user_contract_id)
               IS NOT DISTINCT FROM
               (OLD.start_time, OLD.end_time, OLD.unpaid_break_minutes, OLD.paid_break_minutes,
                OLD.break_start, OLD.break_end, OLD.unpaid_breaks, OLD.target_employment_type,
                OLD.target_requires_flexible, OLD.shift_date, OLD.organization_id, OLD.user_contract_id) THEN
            RETURN NEW;
        END IF;
        v_org         := NEW.organization_id;
        v_contract_id := NEW.user_contract_id;
        v_date        := NEW.shift_date;
    END IF;

    v_rules := internal.compliance_rules_for_shift(v_org, v_contract_id, v_date);
    PERFORM internal.compliance_require_rules(v_rules,
        ARRAY['SHAPE_FT_MIN_DAY', 'SHAPE_MAX_DURATION', 'SHAPE_MIN_ENGAGEMENT', 'SHAPE_REST_PAUSES']);

    v_rp_blocks := internal.compliance_rule_blocks(v_rules, 'SHAPE_REST_PAUSES');
    IF v_rp_blocks THEN
        v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSES', 'increment_minutes');
        IF v_limit > 0 AND COALESCE(NEW.paid_break_minutes, 0) % v_limit <> 0 THEN
            RAISE EXCEPTION 'Paid rest pauses are rostered in %-minute increments (%); this shift has % minutes.',
                v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_REST_PAUSES'), COALESCE(NEW.paid_break_minutes, 0)
                USING ERRCODE = '23514',
                      CONSTRAINT = CASE WHEN v_table = 'template_shifts' THEN 'template_shifts_rest_pause_increment'
                                        ELSE 'shifts_shape_rest_pause_increment' END;
        END IF;
    END IF;

    v_breach := public.shift_break_window_breach(NEW.start_time, NEW.end_time, NEW.unpaid_break_minutes,
                                                 NEW.break_start, NEW.break_end, NEW.unpaid_breaks, v_rules);
    IF v_breach IS NOT NULL THEN
        RAISE EXCEPTION '%', v_breach
            USING ERRCODE = '23514',
                  CONSTRAINT = CASE WHEN v_table = 'template_shifts' THEN 'template_shifts_break_window'
                                    ELSE 'shifts_shape_break_window' END;
    END IF;

    IF v_table = 'template_shifts' OR NEW.start_time IS NULL OR NEW.end_time IS NULL THEN
        RETURN NEW;
    END IF;

    v_net := public.shift_net_minutes(NEW.start_time, NEW.end_time, COALESCE(NEW.unpaid_break_minutes, 0));

    IF internal.compliance_rule_blocks(v_rules, 'SHAPE_FT_MIN_DAY') THEN
        v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_FT_MIN_DAY', 'min_minutes');
        IF NEW.target_employment_type = 'FT' AND v_net < v_limit THEN
            RAISE EXCEPTION 'A full-time shift must be at least % minutes of net working time (%); this one provides %.',
                v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_FT_MIN_DAY'), v_net
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_ft_min_day';
        END IF;
    END IF;

    IF internal.compliance_rule_blocks(v_rules, 'SHAPE_MAX_DURATION') THEN
        v_limit := GREATEST(internal.compliance_rule_param_int(v_rules, 'SHAPE_MAX_DURATION', 'max_minutes'),
                            internal.compliance_rule_param_int(v_rules, 'SHAPE_MAX_DURATION', 'security_max_minutes'));
        IF v_net > v_limit THEN
            RAISE EXCEPTION 'A shift may be at most % minutes of net working time (%); this one provides %.',
                v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MAX_DURATION'), v_net
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_max_duration';
        END IF;
    END IF;

    v_eng_blocks := internal.compliance_rule_blocks(v_rules, 'SHAPE_MIN_ENGAGEMENT');
    IF v_eng_blocks THEN
        v_limit := LEAST(internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'standard_minutes'),
                         internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'sunday_minutes'),
                         internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'public_holiday_minutes'),
                         internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'training_minutes'));
        IF NEW.target_employment_type <> 'FT' AND v_net < v_limit THEN
            RAISE EXCEPTION 'A shift must be at least % minutes of net working time (%); this one provides %.',
                v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MIN_ENGAGEMENT'), v_net
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_min_engagement_floor';
        END IF;

        v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'standard_minutes');
        IF NEW.target_employment_type = 'PT' AND NOT NEW.target_requires_flexible AND v_net < v_limit THEN
            RAISE EXCEPTION 'A part-time engagement must be at least % minutes of net working time (%); this one provides %.',
                v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MIN_ENGAGEMENT'), v_net
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_pt_min_engagement';
        END IF;
    END IF;

    IF v_rp_blocks AND v_net >= internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSES', 'tier2_threshold_minutes') THEN
        v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSES', 'tier2_total_minutes');
        IF COALESCE(NEW.paid_break_minutes, 0) < v_limit THEN
            RAISE EXCEPTION 'A shift of % minutes needs % minutes of paid rest pause (%); this one has %.',
                v_net, v_limit, internal.compliance_rule_citation_variant(v_rules, 'SHAPE_REST_PAUSES', 'tier2'), COALESCE(NEW.paid_break_minutes, 0)
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_rest_pause';
        END IF;
    ELSIF v_rp_blocks AND v_net >= internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSES', 'tier1_threshold_minutes') THEN
        v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSES', 'tier1_duration_minutes');
        IF COALESCE(NEW.paid_break_minutes, 0) < v_limit THEN
            RAISE EXCEPTION 'A shift of % minutes needs % minutes of paid rest pause (%); this one has %.',
                v_net, v_limit, internal.compliance_rule_citation_variant(v_rules, 'SHAPE_REST_PAUSES', 'tier1'), COALESCE(NEW.paid_break_minutes, 0)
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_rest_pause';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 7. Day-typed shape backstop (reads consolidated SHAPE_MIN_ENGAGEMENT)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.shift_day_typed_shortfall(p_shift_date date, p_start_time time without time zone, p_end_time time without time zone, p_unpaid_break_minutes integer, p_target_employment_type text, p_target_requires_flexible boolean, p_is_training boolean, p_role_id uuid, p_jurisdiction text, p_rules jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_is_security boolean;
    v_sec_paid    boolean;
    v_net         integer;
    v_is_ph       boolean;
    v_is_sunday   boolean;
    v_horizon     date;
    v_eng_blocks  boolean;
    v_ph_min      integer;
    v_sunday_min  integer;
BEGIN
    IF p_shift_date IS NULL OR p_start_time IS NULL OR p_end_time IS NULL THEN
        RETURN NULL;
    END IF;

    IF p_target_employment_type = 'FT' THEN
        RETURN NULL;
    END IF;

    PERFORM internal.compliance_require_rules(p_rules, ARRAY['SHAPE_MIN_ENGAGEMENT']);
    v_eng_blocks := internal.compliance_rule_blocks(p_rules, 'SHAPE_MIN_ENGAGEMENT');

    IF NOT v_eng_blocks THEN
        RETURN NULL;
    END IF;

    v_ph_min     := internal.compliance_rule_param_int(p_rules, 'SHAPE_MIN_ENGAGEMENT', 'public_holiday_minutes');
    v_sunday_min := internal.compliance_rule_param_int(p_rules, 'SHAPE_MIN_ENGAGEMENT', 'sunday_minutes');

    v_is_ph := EXISTS (
        SELECT 1 FROM public.public_holidays ph
        WHERE ph.holiday_date = p_shift_date AND ph.jurisdiction = ANY (public.jurisdiction_lineage(p_jurisdiction))
    );

    IF NOT v_is_ph THEN
        v_horizon := public.public_holiday_calendar_horizon(p_jurisdiction);
        IF v_horizon IS NULL OR p_shift_date > v_horizon THEN
            RAISE EXCEPTION
                'The % public holiday calendar only reaches %, so a shift on % cannot be classified. Extend public_holidays before rostering past the horizon — treating an uncovered date as "not a public holiday" would silently stop enforcing % past the calendar horizon.',
                p_jurisdiction, COALESCE(v_horizon::text, '(empty)'), p_shift_date,
                internal.compliance_rule_citation_variant(p_rules, 'SHAPE_MIN_ENGAGEMENT', 'public_holiday')
                USING ERRCODE = '23514';
        END IF;
    END IF;

    v_is_sunday := EXTRACT(DOW FROM p_shift_date) = 0;

    IF NOT v_is_ph AND NOT v_is_sunday THEN
        RETURN NULL;
    END IF;

    v_is_security := public.shift_is_security_role(p_role_id);
    v_sec_paid    := v_is_security AND (NOT (p_rules ? 'SHAPE_SECURITY_PAID_BREAK') OR internal.compliance_rule_enabled(p_rules, 'SHAPE_SECURITY_PAID_BREAK'));
    v_net := public.shift_net_minutes(
        p_start_time,
        p_end_time,
        CASE WHEN v_sec_paid THEN 0 ELSE COALESCE(p_unpaid_break_minutes, 0) END
    );

    IF v_is_ph AND v_net < v_ph_min THEN
        RETURN format(
            'SHAPE_MIN_ENGAGEMENT: a shift on a public holiday must be at least %s hours (%s); this one provides %s minutes of net working time.',
            trim_scale(round(v_ph_min / 60.0, 2)),
            internal.compliance_rule_citation_variant(p_rules, 'SHAPE_MIN_ENGAGEMENT', 'public_holiday'),
            v_net
        );
    END IF;

    IF NOT v_is_ph
       AND v_is_sunday
       AND NOT (p_target_employment_type = 'PT' AND NOT COALESCE(p_target_requires_flexible, false))
       AND NOT COALESCE(p_is_training, false)
       AND v_net < v_sunday_min
    THEN
        RETURN format(
            'SHAPE_MIN_ENGAGEMENT: a Sunday engagement must be at least %s hours (%s); this one provides %s minutes of net working time.',
            trim_scale(round(v_sunday_min / 60.0, 2)),
            internal.compliance_rule_citation(p_rules, 'SHAPE_MIN_ENGAGEMENT'),
            v_net
        );
    END IF;

    RETURN NULL;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 8. Migrate compliance_rule_set_rules rows in-place (idempotent)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    PERFORM set_config('compliance.rule_set_lock', 'off', true);

    -- 8a. Absorb SHAPE_MIN_ENGAGEMENT_PH into SHAPE_MIN_ENGAGEMENT.
    UPDATE public.compliance_rule_set_rules eng
       SET enabled = eng.enabled OR ph.enabled,
           tier    = CASE WHEN eng.tier = 'BLOCKING' OR ph.tier = 'BLOCKING' THEN 'BLOCKING' ELSE 'WARNING' END,
           params  = CASE
                         WHEN eng.enabled OR ph.enabled THEN
                             eng.params || jsonb_build_object(
                                 'public_holiday_minutes',
                                 COALESCE((ph.params ->> 'min_minutes')::integer, (eng.params ->> 'standard_minutes')::integer)
                             )
                         ELSE eng.params
                     END,
           citation_variants = CASE
                                   WHEN NULLIF(ph.citation, '') IS NOT NULL
                                        AND ph.citation IS DISTINCT FROM eng.citation THEN
                                       COALESCE(eng.citation_variants, '{}'::jsonb)
                                       || jsonb_build_object('public_holiday', ph.citation)
                                   ELSE eng.citation_variants
                               END
      FROM public.compliance_rule_set_rules ph
     WHERE ph.rule_set_id = eng.rule_set_id
       AND eng.rule_id = 'SHAPE_MIN_ENGAGEMENT'
       AND ph.rule_id  = 'SHAPE_MIN_ENGAGEMENT_PH';

    DELETE FROM public.compliance_rule_set_rules
     WHERE rule_id = 'SHAPE_MIN_ENGAGEMENT_PH';

    -- 8b. Consolidate SHAPE_REST_PAUSE_INCREMENT / _1 / _2 into SHAPE_REST_PAUSES.
    INSERT INTO public.compliance_rule_set_rules (
        rule_set_id, rule_id, enabled, tier, params, citation, citation_variants
    )
    SELECT
        rs.rule_set_id,
        'SHAPE_REST_PAUSES' AS rule_id,
        COALESCE(inc.enabled, false) OR COALESCE(rp1.enabled, false) OR COALESCE(rp2.enabled, false) AS enabled,
        CASE
            WHEN 'BLOCKING' IN (inc.tier, rp1.tier, rp2.tier) THEN 'BLOCKING'
            ELSE 'WARNING'
        END AS tier,
        CASE
            WHEN COALESCE(inc.enabled, false) OR COALESCE(rp1.enabled, false) OR COALESCE(rp2.enabled, false) THEN
                jsonb_build_object(
                    'increment_minutes',       (inc.params ->> 'increment_minutes')::integer,
                    'tier1_threshold_minutes', (rp1.params ->> 'threshold_minutes')::integer,
                    'tier1_duration_minutes',  (rp1.params ->> 'duration_minutes')::integer,
                    'tier2_threshold_minutes', (rp2.params ->> 'threshold_minutes')::integer,
                    'tier2_total_minutes',     (rp2.params ->> 'total_duration_minutes')::integer
                )
            ELSE '{}'::jsonb
        END AS params,
        COALESCE(NULLIF(inc.citation, ''), NULLIF(rp1.citation, ''), NULLIF(rp2.citation, ''), '') AS citation,
        CASE
            WHEN (NULLIF(rp1.citation, '') IS NOT NULL AND rp1.citation IS DISTINCT FROM inc.citation)
              OR (NULLIF(rp2.citation, '') IS NOT NULL AND rp2.citation IS DISTINCT FROM inc.citation) THEN
                NULLIF(
                    jsonb_strip_nulls(jsonb_build_object(
                        'tier1', NULLIF(rp1.citation, ''),
                        'tier2', NULLIF(rp2.citation, '')
                    )),
                    '{}'::jsonb
                )
            ELSE NULL
        END AS citation_variants
      FROM (
          SELECT DISTINCT rule_set_id
            FROM public.compliance_rule_set_rules
           WHERE rule_id IN ('SHAPE_REST_PAUSE_INCREMENT', 'SHAPE_REST_PAUSE_1', 'SHAPE_REST_PAUSE_2')
      ) rs
      LEFT JOIN public.compliance_rule_set_rules inc
        ON inc.rule_set_id = rs.rule_set_id AND inc.rule_id = 'SHAPE_REST_PAUSE_INCREMENT'
      LEFT JOIN public.compliance_rule_set_rules rp1
        ON rp1.rule_set_id = rs.rule_set_id AND rp1.rule_id = 'SHAPE_REST_PAUSE_1'
      LEFT JOIN public.compliance_rule_set_rules rp2
        ON rp2.rule_set_id = rs.rule_set_id AND rp2.rule_id = 'SHAPE_REST_PAUSE_2'
    ON CONFLICT (rule_set_id, rule_id) DO UPDATE SET
        enabled           = EXCLUDED.enabled,
        tier              = EXCLUDED.tier,
        params            = EXCLUDED.params,
        citation          = EXCLUDED.citation,
        citation_variants = EXCLUDED.citation_variants;

    DELETE FROM public.compliance_rule_set_rules
     WHERE rule_id IN ('SHAPE_REST_PAUSE_INCREMENT', 'SHAPE_REST_PAUSE_1', 'SHAPE_REST_PAUSE_2');

    -- 8c. Absorb V8_QUALIFICATION_EXPIRED into V8_QUALIFICATIONS.
    UPDATE public.compliance_rule_set_rules q
       SET citation = COALESCE(NULLIF(q.citation, ''), exp.citation)
      FROM public.compliance_rule_set_rules exp
     WHERE exp.rule_set_id = q.rule_set_id
       AND q.rule_id   = 'V8_QUALIFICATIONS'
       AND exp.rule_id = 'V8_QUALIFICATION_EXPIRED'
       AND COALESCE(q.citation, '') = ''
       AND COALESCE(exp.citation, '') <> '';

    DELETE FROM public.compliance_rule_set_rules
     WHERE rule_id = 'V8_QUALIFICATION_EXPIRED';

    PERFORM set_config('compliance.rule_set_lock', 'on', true);
END;
$$;

-- Preserve least-privilege function grants (rls_guard check #5).
REVOKE ALL ON FUNCTION public.fn_shift_shape_guard() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_shift_shape_guard() TO authenticated, service_role;
REVOKE ALL ON FUNCTION internal.compliance_stage_policy(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.compliance_stage_policy(text) TO service_role;
REVOKE ALL ON FUNCTION internal.eba_check_assignment(uuid, uuid, date, time, time, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.eba_check_assignment(uuid, uuid, date, time, time, integer, uuid) TO service_role;

