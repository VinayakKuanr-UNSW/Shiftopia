-- Compliance Phase 4, step 2: the new rule kinds in the database.
--
--   1. internal.compliance_registered_rules: seven new kinds. Every merged set
--      now carries them; a set that does not mention one gets it disabled, so
--      ICC's and BCEC v1's verdicts do not move.
--   2. internal.compliance_param_strictness, regenerated from
--      RULE_PARAM_STRICTNESS, with the new 'equal' direction for anchors.
--   3. compliance_merge_param_value / compliance_is_weaker_param honour 'equal'.
--   4. internal.compliance_evaluate_extended: the kinds' evaluator, mirroring
--      the TS rules file by file.
--   5. internal.eba_check_assignment: consents as facts (ICC's 8h rest-gap
--      agreement now read from them), the request's proposed_at / emergency /
--      venue timezone, a history window widened only for a kind the set enables,
--      and the extended evaluator's hits.
--   6. internal.compliance_check: passes each change's proposed_at / emergency.
--
-- Law behind every seeded number: docs/architecture/compliance-phase-4-law-sources.md.

-- ── 1. Registered rules ───────────────────────────────────────────────────────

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
        "V8_AVAILABILITY_CONFLICT": "WARNING", "FT_ONE_SHIFT_PER_DAY": "BLOCKING",
        "V8_OVERTIME_CAP": "BLOCKING", "V8_WEEKLY_REST": "BLOCKING",
        "V8_CONTINUOUS_CONTRACT": "WARNING", "V8_NIGHT_MEAL_BREAK": "BLOCKING",
        "V8_WEEKEND_DAYS_CAP": "BLOCKING", "V8_ROSTER_CHANGE_NOTICE": "BLOCKING",
        "V8_CONSECUTIVE_DAYS": "BLOCKING"
    }'::jsonb;
$function$;

-- ── 2. Strictness ─────────────────────────────────────────────────────────────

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

-- ── 3. Anchors in the merge ───────────────────────────────────────────────────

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
    -- An anchor (week start, period start): the layers must agree.
    IF v_dir = 'equal' THEN
        IF p_a IS DISTINCT FROM p_b THEN
            RAISE EXCEPTION 'Layers disagree on %.% (% vs %); it is an anchor, not a threshold', p_rule_id, p_key, p_a, p_b USING ERRCODE = '22023';
        END IF;
        RETURN p_a;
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
    -- A differing anchor would make every later merge raise: refuse it when written.
    IF v_dir = 'equal' THEN RETURN p_baseline IS DISTINCT FROM p_candidate; END IF;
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

-- ── 4. The evaluator ──────────────────────────────────────────────────────────

-- ── The Phase 4 kinds' evaluator ──────────────────────────────────────────────
-- Pure in its arguments, like internal.eba_evaluate. Mirrors, rule for rule:
--   V8_OVERTIME_CAP          src/modules/compliance/v8/rules/overtime-cap.ts
--   V8_WEEKLY_REST,
--   V8_CONTINUOUS_CONTRACT   src/modules/compliance/v8/rules/weekly-rest.ts
--   V8_NIGHT_MEAL_BREAK      src/modules/compliance/v8/rules/night-meal-break.ts
--   V8_WEEKEND_DAYS_CAP,
--   V8_ROSTER_CHANGE_NOTICE,
--   V8_CONSECUTIVE_DAYS      src/modules/compliance/v8/rules/bcec-rules.ts
-- A rule the set does not hold, or holds disabled, is silent. Facts it reads:
-- contract_type, consents, proposed_at, emergency, timezone.

CREATE OR REPLACE FUNCTION internal.compliance_rule_on(p_rules jsonb, p_rule_id text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog'
AS $function$
    SELECT COALESCE(p_rules ? p_rule_id AND (p_rules -> p_rule_id ->> 'enabled')::boolean, false);
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_week_start(p_date date, p_dow integer)
RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog'
AS $function$
    SELECT p_date - ((EXTRACT(dow FROM p_date)::integer - p_dow + 7) % 7);
$function$;

-- The 468 test for the week starting p_ws (weekCounts in weekly-rest.ts).
CREATE OR REPLACE FUNCTION internal.compliance_week_counts(
    p_shifts jsonb, p_ws date, p_weekly integer, p_four integer, p_with_candidates boolean
)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
    SELECT COALESCE(SUM(s.worked_minutes) FILTER (WHERE s.shift_date BETWEEN p_ws AND p_ws + 6), 0) >= p_weekly
        OR COALESCE(SUM(s.worked_minutes) FILTER (WHERE s.shift_date BETWEEN p_ws - 21 AND p_ws + 6), 0) >= p_four
      FROM internal.eba_shifts(p_shifts) s
     WHERE p_with_candidates OR NOT s.is_candidate;
$function$;

-- The longest stretch in [p_from, p_to) with no shift in it, in minutes (longestRest).
CREATE OR REPLACE FUNCTION internal.compliance_longest_rest(p_shifts jsonb, p_from timestamp, p_to timestamp)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog'
AS $function$
    WITH sp AS (
        SELECT s.start_dt AS a, s.end_dt AS b,
               MAX(LEAST(s.end_dt, p_to)) OVER (ORDER BY s.start_dt, s.end_dt
                                                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_end
          FROM internal.eba_shifts(p_shifts) s
         WHERE s.end_dt > p_from AND s.start_dt < p_to
    )
    SELECT GREATEST(
               COALESCE((SELECT MAX(EXTRACT(EPOCH FROM (GREATEST(sp.a, p_from) - GREATEST(p_from, COALESCE(sp.prev_end, p_from)))) / 60) FROM sp), 0),
               EXTRACT(EPOCH FROM (p_to - GREATEST(p_from, COALESCE((SELECT MAX(LEAST(sp.b, p_to)) FROM sp), p_from)))) / 60
           )::integer;
$function$;

CREATE OR REPLACE FUNCTION internal.compliance_evaluate_extended(
    p_facts  jsonb,
    p_shifts jsonb,
    p_rules  jsonb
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
    v_type     text  := COALESCE(NULLIF(p_facts ->> 'contract_type', ''), 'CASUAL');
    v_consents jsonb := COALESCE(p_facts -> 'consents', '[]'::jsonb);
    v_p        jsonb;
    v_q        jsonb;
    v_tier     text;
    v_c        record;
    v_r        record;
    v_ws       date;
    v_from     date;
    v_to       date;
    v_n        integer;
    v_m        integer;
    v_len      integer;
    v_req      integer;
    v_ot       jsonb;
    v_done     boolean;
    v_first    date;
    v_last     date;
    v_extra    date;
    v_gained   jsonb;
    v_lost     jsonb;
BEGIN
    -- ── V8_NIGHT_MEAL_BREAK ──────────────────────────────────────────────────
    IF internal.compliance_rule_on(p_rules, 'V8_NIGHT_MEAL_BREAK') THEN
        v_p := p_rules -> 'V8_NIGHT_MEAL_BREAK' -> 'params';
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_NIGHT_MEAL_BREAK');
        FOR v_c IN
            SELECT s.id, s.shift_date, s.gross_minutes AS len, s.meal_break_minutes AS brk, n.night
              FROM internal.eba_shifts(p_shifts) s
             CROSS JOIN LATERAL (
                 SELECT SUM(GREATEST(0,
                            LEAST(sm + s.gross_minutes, d * 1440 + (v_p ->> 'night_start_minute')::int + wl)
                          - GREATEST(sm, d * 1440 + (v_p ->> 'night_start_minute')::int)))::integer AS night
                   FROM (SELECT (EXTRACT(hour FROM s.start_time) * 60 + EXTRACT(minute FROM s.start_time))::int AS sm,
                                ((v_p ->> 'night_end_minute')::int - (v_p ->> 'night_start_minute')::int + 1440) % 1440 AS wl) k,
                        unnest(ARRAY[-1, 0, 1]) AS d
             ) n
             WHERE s.is_candidate
               AND s.gross_minutes >= (v_p ->> 'threshold_minutes')::int
               AND n.night * 100 >= (v_p ->> 'night_share_percent')::int * s.gross_minutes
               AND s.meal_break_minutes < (v_p ->> 'min_minutes')::int
             ORDER BY s.start_dt
             LIMIT 1
        LOOP
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_NIGHT_MEAL_BREAK'::text, 'Night Meal Break'::text, v_tier,
                format('Night shift needs a %s-minute break', v_p ->> 'min_minutes'),
                format('The %s-minute shift on %s is night work (%s minutes at night) and has %s minutes of break; at least %s are required.',
                       v_c.len, v_c.shift_date, v_c.night, v_c.brk, v_p ->> 'min_minutes'),
                jsonb_build_object('length_minutes', v_c.len, 'night_minutes', v_c.night, 'break_minutes', v_c.brk);
        END LOOP;
    END IF;

    -- ── V8_ROSTER_CHANGE_NOTICE (only with proposed_at and timezone) ─────────
    IF internal.compliance_rule_on(p_rules, 'V8_ROSTER_CHANGE_NOTICE')
       AND NULLIF(p_facts ->> 'proposed_at', '') IS NOT NULL AND NULLIF(p_facts ->> 'timezone', '') IS NOT NULL THEN
        v_p := p_rules -> 'V8_ROSTER_CHANGE_NOTICE' -> 'params';
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_ROSTER_CHANGE_NOTICE');
        v_req := CASE
                   WHEN v_type = 'CASUAL' THEN (v_p ->> 'casual_minutes')::int
                   WHEN v_type = 'FLEXI_PART_TIME' THEN
                        CASE WHEN COALESCE((p_facts ->> 'emergency')::boolean, false)
                             THEN LEAST((v_p ->> 'flexible_minutes')::int, (v_p ->> 'emergency_minutes')::int)
                             ELSE (v_p ->> 'flexible_minutes')::int END
                   ELSE CASE WHEN COALESCE((p_facts ->> 'emergency')::boolean, false)
                             THEN LEAST((v_p ->> 'permanent_minutes')::int, (v_p ->> 'emergency_minutes')::int)
                             ELSE (v_p ->> 'permanent_minutes')::int END
                 END;
        FOR v_c IN
            SELECT s.id, s.shift_date,
                   floor(EXTRACT(EPOCH FROM (((s.shift_date + s.start_time) AT TIME ZONE (p_facts ->> 'timezone'))
                                             - (p_facts ->> 'proposed_at')::timestamptz)) / 60)::integer AS lead
              FROM internal.eba_shifts(p_shifts) s
             WHERE s.is_candidate
             ORDER BY s.start_dt
        LOOP
            CONTINUE WHEN v_c.lead >= v_req;
            CONTINUE WHEN internal.compliance_consent_covers(v_consents, 'short_notice_change', v_c.shift_date,
                                                             CASE WHEN v_c.id IS NULL THEN NULL ELSE ARRAY[v_c.id] END);
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_ROSTER_CHANGE_NOTICE'::text, 'Roster Change Notice'::text, v_tier,
                format('Needs %s minutes'' notice (%s given)', v_req, GREATEST(0, v_c.lead)),
                format('The shift on %s starts %s minutes after this change; this employee''s roster can change on %s minutes'' notice unless they agree to less.',
                       v_c.shift_date, GREATEST(0, v_c.lead), v_req),
                jsonb_build_object('lead_minutes', v_c.lead, 'required_minutes', v_req);
            EXIT;
        END LOOP;
    END IF;

    -- ── V8_OVERTIME_CAP ──────────────────────────────────────────────────────
    IF internal.compliance_rule_on(p_rules, 'V8_OVERTIME_CAP') THEN
        v_p := p_rules -> 'V8_OVERTIME_CAP' -> 'params';
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_OVERTIME_CAP');
        WITH days AS (
            SELECT s.shift_date AS d, SUM(s.worked_minutes)::int AS m,
                   array_agg(s.id) FILTER (WHERE s.id IS NOT NULL) AS ids
              FROM internal.eba_shifts(p_shifts) s GROUP BY s.shift_date
        ), wk AS (
            SELECT days.*, internal.compliance_week_start(days.d, (v_p ->> 'week_start_dow')::int) AS ws FROM days
        ), wsum AS (
            SELECT wk.ws, GREATEST(0, SUM(LEAST(wk.m, (v_p ->> 'normal_daily_minutes')::int)) - (v_p ->> 'normal_weekly_minutes')::int) AS excess,
                   MAX(wk.d) AS last_d
              FROM wk GROUP BY wk.ws
        )
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'd', wk.d, 'm', wk.m, 'ws', wk.ws, 'ids', to_jsonb(wk.ids),
                   'ot', GREATEST(0, wk.m - (v_p ->> 'normal_daily_minutes')::int)
                         + CASE WHEN wk.d = wsum.last_d THEN wsum.excess ELSE 0 END)), '[]'::jsonb)
          INTO v_ot
          FROM wk JOIN wsum ON wsum.ws = wk.ws;

        v_done := false;
        FOR v_c IN SELECT DISTINCT s.shift_date FROM internal.eba_shifts(p_shifts) s WHERE s.is_candidate ORDER BY 1 LOOP
            EXIT WHEN v_done;
            v_ws := internal.compliance_week_start(v_c.shift_date, (v_p ->> 'week_start_dow')::int);

            IF (v_p ->> 'requires_consent')::boolean THEN
                SELECT (o ->> 'd')::date AS d, (o ->> 'ot')::int AS ot INTO v_r
                  FROM jsonb_array_elements(v_ot) o
                 WHERE (o ->> 'ws')::date = v_ws AND (o ->> 'ot')::int > 0
                   AND NOT internal.compliance_consent_covers(v_consents, 'overtime', (o ->> 'd')::date,
                           ARRAY(SELECT jsonb_array_elements_text(COALESCE(NULLIF(o -> 'ids', 'null'::jsonb), '[]'::jsonb))::uuid))
                 ORDER BY 1 LIMIT 1;
                IF FOUND THEN
                    RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_OVERTIME_CAP'::text, 'Overtime Cap'::text, v_tier,
                        'Overtime without the employee''s consent'::text,
                        format('%s includes %s minutes of overtime, and the employee has not consented to overtime on that date.', v_r.d, v_r.ot),
                        jsonb_build_object('reason', 'consent', 'date', v_r.d, 'overtime_minutes', v_r.ot);
                    v_done := true;
                    CONTINUE;
                END IF;
            END IF;

            SELECT (o ->> 'd')::date AS d, (o ->> 'm')::int AS m INTO v_r
              FROM jsonb_array_elements(v_ot) o
             WHERE (o ->> 'ws')::date = v_ws
               AND ((o ->> 'm')::int - (v_p ->> 'normal_daily_minutes')::int > (v_p ->> 'max_daily_overtime_minutes')::int
                    OR (o ->> 'm')::int > (v_p ->> 'max_daily_total_minutes')::int)
             ORDER BY 1 LIMIT 1;
            IF FOUND THEN
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_OVERTIME_CAP'::text, 'Overtime Cap'::text, v_tier,
                    'Exceeds the daily overtime cap'::text,
                    format('%s has %s minutes worked: at most %s minutes of overtime past a %s-minute day, and %s minutes in all.',
                           v_r.d, v_r.m, v_p ->> 'max_daily_overtime_minutes', v_p ->> 'normal_daily_minutes', v_p ->> 'max_daily_total_minutes'),
                    jsonb_build_object('reason', 'daily', 'date', v_r.d, 'worked_minutes', v_r.m);
                v_done := true;
                CONTINUE;
            END IF;

            SELECT COALESCE(SUM((o ->> 'ot')::int), 0) INTO v_n FROM jsonb_array_elements(v_ot) o
             WHERE date_trunc('month', (o ->> 'd')::date) = date_trunc('month', v_c.shift_date);
            IF v_n > (v_p ->> 'max_monthly_overtime_minutes')::int THEN
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_OVERTIME_CAP'::text, 'Overtime Cap'::text, v_tier,
                    format('Exceeds the monthly overtime cap (%s of %s minutes)', v_n, v_p ->> 'max_monthly_overtime_minutes'),
                    format('Overtime in %s would total %s minutes, over the %s-minute monthly cap.',
                           to_char(v_c.shift_date, 'YYYY-MM'), v_n, v_p ->> 'max_monthly_overtime_minutes'),
                    jsonb_build_object('reason', 'month', 'period', to_char(v_c.shift_date, 'YYYY-MM'), 'overtime_minutes', v_n);
                v_done := true;
                CONTINUE;
            END IF;

            SELECT COALESCE(SUM((o ->> 'ot')::int), 0) INTO v_n FROM jsonb_array_elements(v_ot) o
             WHERE date_trunc('year', (o ->> 'd')::date) = date_trunc('year', v_c.shift_date);
            IF v_n > (v_p ->> 'max_annual_overtime_minutes')::int THEN
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_OVERTIME_CAP'::text, 'Overtime Cap'::text, v_tier,
                    format('Exceeds the annual overtime cap (%s of %s minutes)', v_n, v_p ->> 'max_annual_overtime_minutes'),
                    format('Overtime in %s would total %s minutes, over the %s-minute annual cap.',
                           to_char(v_c.shift_date, 'YYYY'), v_n, v_p ->> 'max_annual_overtime_minutes'),
                    jsonb_build_object('reason', 'year', 'period', to_char(v_c.shift_date, 'YYYY'), 'overtime_minutes', v_n);
                v_done := true;
            END IF;
        END LOOP;
    END IF;

    -- ── V8_WEEKLY_REST ───────────────────────────────────────────────────────
    IF internal.compliance_rule_on(p_rules, 'V8_WEEKLY_REST') THEN
        v_p := p_rules -> 'V8_WEEKLY_REST' -> 'params';
        v_q := CASE WHEN internal.compliance_rule_on(p_rules, 'V8_CONTINUOUS_CONTRACT')
                    THEN p_rules -> 'V8_CONTINUOUS_CONTRACT' -> 'params' END;
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_WEEKLY_REST');
        v_done := false;
        FOR v_c IN
            SELECT s.shift_date, array_agg(s.id) FILTER (WHERE s.id IS NOT NULL) AS ids
              FROM internal.eba_shifts(p_shifts) s
             WHERE s.shift_date IN (SELECT c.shift_date FROM internal.eba_shifts(p_shifts) c WHERE c.is_candidate)
             GROUP BY s.shift_date ORDER BY 1
        LOOP
            EXIT WHEN v_done;
            -- Without the status rule enabled, status cannot be known: the rule applies.
            IF (v_p ->> 'continuous_contract_only')::boolean AND v_q IS NOT NULL THEN
                v_ws := internal.compliance_week_start(v_c.shift_date, (v_q ->> 'week_start_dow')::int);
                CONTINUE WHEN NOT (SELECT bool_and(internal.compliance_week_counts(
                                        p_shifts, v_ws - back, (v_q ->> 'weekly_minutes')::int, (v_q ->> 'four_week_minutes')::int, true))
                                     FROM unnest(ARRAY[0, 7, 14, 21]) AS back);
            END IF;
            CONTINUE WHEN (v_p ->> 'consent_waivable')::boolean
                      AND internal.compliance_consent_covers(v_consents, 'work_on_rest_day', v_c.shift_date, v_c.ids);

            FOR v_r IN
                SELECT w.ws, internal.compliance_longest_rest(p_shifts, w.ws::timestamp, (w.ws + 7)::timestamp) AS rest
                  FROM (SELECT CASE WHEN (v_p ->> 'rolling_window')::boolean THEN v_c.shift_date - back
                                    ELSE internal.compliance_week_start(v_c.shift_date, (v_p ->> 'week_start_dow')::int) END AS ws
                          FROM unnest(CASE WHEN (v_p ->> 'rolling_window')::boolean THEN ARRAY[6, 5, 4, 3, 2, 1, 0] ELSE ARRAY[0] END) AS back) w
                 ORDER BY w.ws
            LOOP
                CONTINUE WHEN v_r.rest >= (v_p ->> 'min_rest_minutes')::int;
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_WEEKLY_REST'::text, 'Weekly Rest'::text, v_tier,
                    'No full weekly rest'::text,
                    format('The 7 days from %s have at most %s minutes in a row without work; at least %s are required.',
                           v_r.ws, v_r.rest, v_p ->> 'min_rest_minutes'),
                    jsonb_build_object('window_start', v_r.ws, 'longest_rest_minutes', v_r.rest,
                                       'required_minutes', (v_p ->> 'min_rest_minutes')::int);
                v_done := true;
                EXIT;
            END LOOP;
        END LOOP;
    END IF;

    -- ── V8_CONTINUOUS_CONTRACT (WARNING when weeks start or stop counting) ───
    IF internal.compliance_rule_on(p_rules, 'V8_CONTINUOUS_CONTRACT') THEN
        v_q := p_rules -> 'V8_CONTINUOUS_CONTRACT' -> 'params';
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_CONTINUOUS_CONTRACT');
        WITH weeks AS (
            SELECT DISTINCT internal.compliance_week_start(s.shift_date, (v_q ->> 'week_start_dow')::int) + ahead AS ws
              FROM internal.eba_shifts(p_shifts) s, unnest(ARRAY[0, 7, 14, 21]) AS ahead
             WHERE s.is_candidate
        ), flips AS (
            SELECT w.ws,
                   internal.compliance_week_counts(p_shifts, w.ws, (v_q ->> 'weekly_minutes')::int, (v_q ->> 'four_week_minutes')::int, false) AS was,
                   internal.compliance_week_counts(p_shifts, w.ws, (v_q ->> 'weekly_minutes')::int, (v_q ->> 'four_week_minutes')::int, true) AS now
              FROM weeks w
        )
        SELECT COALESCE(jsonb_agg(to_jsonb(f.ws) ORDER BY f.ws) FILTER (WHERE f.now AND NOT f.was), '[]'::jsonb),
               COALESCE(jsonb_agg(to_jsonb(f.ws) ORDER BY f.ws) FILTER (WHERE f.was AND NOT f.now), '[]'::jsonb)
          INTO v_gained, v_lost
          FROM flips f;
        IF jsonb_array_length(v_gained) + jsonb_array_length(v_lost) > 0 THEN
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONTINUOUS_CONTRACT'::text, 'Continuous Contract Status'::text, v_tier,
                'Changes which weeks count toward continuous-contract status'::text,
                btrim(concat_ws(' ',
                    CASE WHEN jsonb_array_length(v_gained) > 0 THEN format('Weeks from %s would start counting.',
                         (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(v_gained) x)) END,
                    CASE WHEN jsonb_array_length(v_lost) > 0 THEN format('Weeks from %s would stop counting.',
                         (SELECT string_agg(x, ', ') FROM jsonb_array_elements_text(v_lost) x)) END)),
                jsonb_build_object('gained', v_gained, 'lost', v_lost);
        END IF;
    END IF;

    -- ── V8_WEEKEND_DAYS_CAP ──────────────────────────────────────────────────
    IF internal.compliance_rule_on(p_rules, 'V8_WEEKEND_DAYS_CAP') THEN
        v_p := p_rules -> 'V8_WEEKEND_DAYS_CAP' -> 'params';
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_WEEKEND_DAYS_CAP');
        FOR v_c IN
            SELECT s.shift_date, array_agg(s.id) FILTER (WHERE s.id IS NOT NULL) AS ids
              FROM internal.eba_shifts(p_shifts) s
             WHERE EXTRACT(dow FROM s.shift_date) IN (0, 6)
               AND s.shift_date IN (SELECT c.shift_date FROM internal.eba_shifts(p_shifts) c WHERE c.is_candidate)
             GROUP BY s.shift_date ORDER BY 1
        LOOP
            v_from := make_date(EXTRACT(year FROM v_c.shift_date)::int, (v_p ->> 'period_start_month')::int, (v_p ->> 'period_start_day')::int);
            IF v_from > v_c.shift_date THEN v_from := (v_from - interval '1 year')::date; END IF;
            v_to := (v_from + interval '1 year')::date - 1;
            SELECT COUNT(DISTINCT s.shift_date) INTO v_n FROM internal.eba_shifts(p_shifts) s
             WHERE s.shift_date BETWEEN v_from AND v_to AND EXTRACT(dow FROM s.shift_date) IN (0, 6);
            CONTINUE WHEN v_n <= (v_p ->> 'max_days')::int;
            CONTINUE WHEN (v_p ->> 'consent_waivable')::boolean
                      AND internal.compliance_consent_covers(v_consents, 'weekend_over_cap', v_c.shift_date, v_c.ids);
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_WEEKEND_DAYS_CAP'::text, 'Weekend Days Cap'::text, v_tier,
                format('Over %s weekend days in the year (%s)', v_p ->> 'max_days', v_n),
                format('%s weekend days are rostered between %s and %s; past %s, working a weekend day is the employee''s choice.',
                       v_n, v_from, v_to, v_p ->> 'max_days'),
                jsonb_build_object('period_start', v_from, 'period_end', v_to, 'weekend_days', v_n, 'limit', (v_p ->> 'max_days')::int);
            EXIT;
        END LOOP;
    END IF;

    -- ── V8_CONSECUTIVE_DAYS ──────────────────────────────────────────────────
    IF internal.compliance_rule_on(p_rules, 'V8_CONSECUTIVE_DAYS') AND v_type <> 'PART_TIME' THEN
        v_p := p_rules -> 'V8_CONSECUTIVE_DAYS' -> 'params';
        v_tier := internal.compliance_rule_tier(p_rules, 'V8_CONSECUTIVE_DAYS');
        v_m := CASE WHEN v_type = 'FLEXI_PART_TIME' THEN (v_p ->> 'flexible_max_days')::int ELSE (v_p ->> 'casual_max_days')::int END;
        v_done := false;
        FOR v_c IN
            WITH d AS (SELECT DISTINCT s.shift_date AS d FROM internal.eba_shifts(p_shifts) s),
                 g AS (SELECT d.d, d.d - (ROW_NUMBER() OVER (ORDER BY d.d))::int AS grp FROM d),
                 runs AS (SELECT MIN(g.d) AS first_d, MAX(g.d) AS last_d FROM g GROUP BY g.grp)
            SELECT c.shift_date, runs.first_d, runs.last_d, (runs.last_d - runs.first_d + 1) AS len
              FROM (SELECT DISTINCT s.shift_date FROM internal.eba_shifts(p_shifts) s WHERE s.is_candidate) c
              JOIN runs ON c.shift_date BETWEEN runs.first_d AND runs.last_d
             ORDER BY c.shift_date
        LOOP
            EXIT WHEN v_done;
            v_first := v_c.first_d; v_last := v_c.last_d; v_len := v_c.len;

            IF v_type = 'FULL_TIME' THEN
                v_ws := internal.compliance_week_start(v_c.shift_date, (v_p ->> 'week_start_dow')::int);
                SELECT COUNT(DISTINCT s.shift_date) INTO v_n FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date BETWEEN v_ws AND v_ws + 6;
                IF v_n > (v_p ->> 'ft_week_max_days')::int
                   AND NOT internal.compliance_consent_covers(v_consents, 'extra_consecutive_day', v_c.shift_date,
                           ARRAY(SELECT s.id FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date = v_c.shift_date AND s.id IS NOT NULL)) THEN
                    RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONSECUTIVE_DAYS'::text, 'Consecutive Days by Basis'::text, v_tier,
                        format('Over %s days in the week', v_p ->> 'ft_week_max_days'),
                        format('The week from %s has %s worked days; more than %s needs the employee''s agreement.', v_ws, v_n, v_p ->> 'ft_week_max_days'),
                        jsonb_build_object('reason', 'week', 'week_start', v_ws, 'days', v_n);
                    v_done := true; CONTINUE;
                END IF;
                IF v_len > (v_p ->> 'ft_agreed_max_days')::int THEN
                    RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONSECUTIVE_DAYS'::text, 'Consecutive Days by Basis'::text, v_tier,
                        format('Over %s consecutive days', v_p ->> 'ft_agreed_max_days'),
                        format('%s consecutive days from %s to %s; at most %s even by agreement.', v_len, v_first, v_last, v_p ->> 'ft_agreed_max_days'),
                        jsonb_build_object('reason', 'streak', 'first', v_first, 'last', v_last, 'days', v_len);
                    v_done := true;
                END IF;
                CONTINUE;
            END IF;

            CONTINUE WHEN v_len <= v_m;
            IF v_len > (v_p ->> 'extension_absolute_max_days')::int THEN
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONSECUTIVE_DAYS'::text, 'Consecutive Days by Basis'::text, v_tier,
                    format('Over %s consecutive days', v_p ->> 'extension_absolute_max_days'),
                    format('%s consecutive days from %s to %s; never more than %s.', v_len, v_first, v_last, v_p ->> 'extension_absolute_max_days'),
                    jsonb_build_object('reason', 'absolute', 'first', v_first, 'last', v_last, 'days', v_len);
                v_done := true; CONTINUE;
            END IF;
            FOR i IN v_m .. v_len - 1 LOOP
                v_extra := v_first + i;
                IF NOT internal.compliance_consent_covers(v_consents, 'extra_consecutive_day', v_extra,
                         ARRAY(SELECT s.id FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date = v_extra AND s.id IS NOT NULL)) THEN
                    RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONSECUTIVE_DAYS'::text, 'Consecutive Days by Basis'::text, v_tier,
                        format('Over %s consecutive days without agreement', v_m),
                        format('%s is day %s in a row; days past %s need the employee''s agreement.', v_extra, i + 1, v_m),
                        jsonb_build_object('reason', 'consent', 'date', v_extra);
                    v_done := true; EXIT;
                END IF;
                SELECT COALESCE(SUM(s.worked_minutes), 0) INTO v_n FROM internal.eba_shifts(p_shifts) s
                 WHERE s.shift_date BETWEEN v_extra - 10 AND v_extra - 1;
                IF v_n >= (v_p ->> 'extension_max_prior_minutes')::int THEN
                    RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONSECUTIVE_DAYS'::text, 'Consecutive Days by Basis'::text, v_tier,
                        'Too many hours before an extra day'::text,
                        format('The 10 days before %s hold %s minutes; an extra day needs fewer than %s.', v_extra, v_n, v_p ->> 'extension_max_prior_minutes'),
                        jsonb_build_object('reason', 'prior_minutes', 'date', v_extra, 'prior_minutes', v_n);
                    v_done := true; EXIT;
                END IF;
            END LOOP;
            CONTINUE WHEN v_done;

            WITH d AS (SELECT DISTINCT s.shift_date AS d FROM internal.eba_shifts(p_shifts) s),
                 g AS (SELECT d.d, d.d - (ROW_NUMBER() OVER (ORDER BY d.d))::int AS grp FROM d),
                 runs AS (SELECT MIN(g.d) AS first_d, MAX(g.d) AS last_d FROM g GROUP BY g.grp)
            SELECT COUNT(*) INTO v_n FROM runs
             WHERE runs.last_d - runs.first_d + 1 > v_m AND runs.last_d <= v_last AND v_last - runs.last_d < 365;
            IF v_n > (v_p ->> 'extension_max_per_year')::int THEN
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CONSECUTIVE_DAYS'::text, 'Consecutive Days by Basis'::text, v_tier,
                    format('Over %s extended runs in a year', v_p ->> 'extension_max_per_year'),
                    format('%s runs past %s days end in the 365 days to %s; at most %s.', v_n, v_m, v_last, v_p ->> 'extension_max_per_year'),
                    jsonb_build_object('reason', 'occasions', 'occasions', v_n);
                v_done := true;
            END IF;
        END LOOP;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION internal.compliance_rule_on(jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_week_start(date, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_week_counts(jsonb, date, integer, integer, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_longest_rest(jsonb, timestamp, timestamp) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.compliance_evaluate_extended(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.compliance_rule_on(jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_week_start(date, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_week_counts(jsonb, date, integer, integer, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_longest_rest(jsonb, timestamp, timestamp) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION internal.compliance_evaluate_extended(jsonb, jsonb, jsonb) TO service_role;

-- ── 5. The engine entry point ─────────────────────────────────────────────────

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
    v_consents     jsonb;
    v_request      jsonb;
    v_timezone     text;
    v_from         date;
    v_to           date;
    v_wide         jsonb;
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
    v_consents := internal.compliance_consent_facts(p_employee_id, v_org);
    v_request  := COALESCE(NULLIF(current_setting('compliance.request', true), '')::jsonb, '{}'::jsonb);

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

-- ── 6. The front door ─────────────────────────────────────────────────────────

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

        -- The request's own facts for internal.eba_check_assignment: when the
        -- change is made and whether it is an emergency (notice rules).
        PERFORM set_config('compliance.request',
            jsonb_build_object('proposed_at', NULLIF(v_change ->> 'proposed_at', ''),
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
