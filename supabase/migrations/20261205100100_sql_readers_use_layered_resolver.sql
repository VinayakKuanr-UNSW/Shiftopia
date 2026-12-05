-- ============================================================================
-- Compliance Module Phase 3 — Step 2b: Switch SQL readers to compliance_rules_for_shift
-- ============================================================================
-- Part of docs/architecture/compliance-module-phase-3-plan.md (Step 2).
-- Switches every SQL compliance reader from internal.compliance_rule_set_for to
-- internal.compliance_rules_for_shift(org, contract_id, date) and adds
-- decided_by to compliance_check.
--
-- Live base function definitions verified 2026-12-05 (pg_get_functiondef md5):
--   internal.eba_evaluate(jsonb, jsonb, jsonb)                  b36c2ef5e4ea4cc0b43cbb1606be1323
--   internal.eba_check_assignment(uuid,uuid,date,time,time,int,uuid) c4b909e0bfd0c35792258c586f4c95c0
--   internal.compliance_check(text, jsonb)                      a390fb18cb5339b56ddc19341cb380fd
--   public.compliance_check(text, jsonb)                        5468a03f9dc34c33b584bfb1763791c0
--   public.fn_shift_shape_day_typed_guard()                     fe0a60a47e799011d2bc36df0a40b9aa
--   public.fn_shift_shape_guard()                               6e56eee95d71487efce6f09e992d8b32
--   public.apply_template_to_date_range_v2(uuid,date,date,uuid,text,uuid,uuid) 7ed723dc5e9e5e17a896f224f1521a09
--   public.fn_shift_ft_one_per_day()                            baed8b93475b748ac186ca529164f04b
-- ============================================================================

-- ── 8. Switch every SQL reader from compliance_rule_set_for to _for_shift ────

-- 8a. internal.eba_evaluate (from live md5 b36c2ef5e4ea4cc0b43cbb1606be1323)
CREATE OR REPLACE FUNCTION internal.eba_evaluate(p_facts jsonb, p_shifts jsonb, p_params jsonb DEFAULT NULL::jsonb)
 RETURNS TABLE(is_compliant boolean, rule_id text, rule_name text, tier text, summary text, details text, payload jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_type      text    := COALESCE(NULLIF(p_facts->>'contract_type', ''), 'CASUAL');
    v_security  boolean := COALESCE((p_facts->>'is_security')::boolean, false);
    v_rest_8h   boolean := COALESCE((p_facts->>'rest_gap_8h')::boolean, false);
    v_visa      boolean := COALESCE((p_facts->>'student_visa')::boolean, false);
    v_anchor    date    := COALESCE(NULLIF(p_facts->>'cycle_anchor', '')::date, DATE '2024-01-01');
    v_ft_sec    boolean;
    v_weeks     integer;
    v_weekly    numeric;
    v_cand      record;
    v_day       record;
    v_win       record;
    v_mins      integer;
    v_cycle_start date;
    v_cycle_hours numeric;
    -- The rule set, and the numbers this function reads from it.
    v_rules        jsonb;
    v_rest_req     integer;
    v_rest_multi   integer;
    v_daily_max    integer;
    v_max_eng      integer;
    v_split_spread integer;
    v_split_gap    integer;
    v_sec_spread   integer;
    v_sec_eng      integer;
    v_meal_thr     integer;
    v_meal_min     integer;
    v_max_days     integer;
    v_days_window  integer;
    v_streak       integer;
    v_visa_hours   numeric;
    v_visa_window  integer;
BEGIN
    SELECT * INTO v_cand FROM internal.eba_shifts(p_shifts) s WHERE s.is_candidate ORDER BY s.start_dt LIMIT 1;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    v_rules := COALESCE(p_params,
                        internal.compliance_rules_for_shift(
                            NULLIF(p_facts->>'organization_id', '')::uuid,
                            NULLIF(p_facts->>'contract_id', '')::uuid,
                            v_cand.shift_date));

    -- Phase 2 reads parameters and citations only; Step 3 removes this refusal.
    PERFORM internal.compliance_require_rules(v_rules,
        ARRAY['V8_NO_OVERLAP', 'V8_MIN_REST_GAP', 'V8_MAX_DAILY_HOURS', 'V8_MAX_DAILY_ENGAGEMENTS',
              'V8_SPLIT_SHIFT_SPREAD', 'V8_CASUAL_SECURITY_SPREAD', 'V8_CASUAL_SECURITY_ENGAGEMENT',
              'V8_DAILY_MEAL_BREAK', 'V8_20_IN_28', 'V8_STREAK_LIMIT', 'V8_STUDENT_VISA_LIMIT', 'V8_ORD_HOURS_AVG'],
        ARRAY['V8_SPLIT_SHIFT']);

    v_rest_req     := internal.compliance_rule_param_int(v_rules, 'V8_MIN_REST_GAP',
                                                         CASE WHEN v_rest_8h THEN 'agreement_min_minutes' ELSE 'min_minutes' END);
    v_rest_multi   := internal.compliance_rule_param_int(v_rules, 'V8_MIN_REST_GAP', 'multi_hire_min_minutes');
    v_daily_max    := internal.compliance_rule_param_int(v_rules, 'V8_MAX_DAILY_HOURS',
                                                         CASE WHEN v_security THEN 'security_max_minutes' ELSE 'max_minutes' END);
    v_max_eng      := internal.compliance_rule_param_int(v_rules, 'V8_MAX_DAILY_ENGAGEMENTS', 'max_engagements');
    v_split_spread := internal.compliance_rule_param_int(v_rules, 'V8_SPLIT_SHIFT_SPREAD', 'max_spread_minutes');
    v_split_gap    := internal.compliance_rule_param_int(v_rules, 'V8_SPLIT_SHIFT', 'max_gap_minutes');
    v_sec_spread   := internal.compliance_rule_param_int(v_rules, 'V8_CASUAL_SECURITY_SPREAD', 'max_spread_minutes');
    v_sec_eng      := internal.compliance_rule_param_int(v_rules, 'V8_CASUAL_SECURITY_ENGAGEMENT', 'min_minutes');
    v_meal_thr     := internal.compliance_rule_param_int(v_rules, 'V8_DAILY_MEAL_BREAK', 'threshold_minutes');
    v_meal_min     := internal.compliance_rule_param_int(v_rules, 'V8_DAILY_MEAL_BREAK', 'min_minutes');
    v_max_days     := internal.compliance_rule_param_int(v_rules, 'V8_20_IN_28', 'max_workdays');
    v_days_window  := internal.compliance_rule_param_int(v_rules, 'V8_20_IN_28', 'window_days');
    v_streak       := internal.compliance_rule_param_int(v_rules, 'V8_STREAK_LIMIT', 'max_consecutive_days');
    v_visa_hours   := internal.compliance_rule_param_num(v_rules, 'V8_STUDENT_VISA_LIMIT', 'max_hours');
    v_visa_window  := internal.compliance_rule_param_int(v_rules, 'V8_STUDENT_VISA_LIMIT', 'window_days');

    -- V8_NO_OVERLAP
    RETURN QUERY
    SELECT false, 'V8_NO_OVERLAP'::text, 'No Overlap'::text, 'BLOCKING'::text,
           'Shift overlaps with an existing shift'::text,
           format('This shift overlaps with an existing shift on %s (%s–%s). One person cannot work two shifts at once.',
                  to_char(o.shift_date, 'YYYY-MM-DD'), to_char(o.start_time, 'HH24:MI'), to_char(o.end_time, 'HH24:MI')),
           jsonb_build_object('overlapping_shift_id', o.id, 'date', o.shift_date)
      FROM internal.eba_shifts(p_shifts) o
     WHERE NOT o.is_candidate
       AND o.start_dt < v_cand.end_dt
       AND v_cand.start_dt < o.end_dt;

    -- V8_MIN_REST_GAP
    RETURN QUERY
    WITH o AS (
        SELECT s.*,
               LEAD(s.start_dt)      OVER w AS n_start,
               LEAD(s.shift_date)    OVER w AS n_date,
               LEAD(s.is_multi_hire) OVER w AS n_multi,
               LEAD(s.is_candidate)  OVER w AS n_cand,
               LEAD(s.is_salaried)   OVER w AS n_salaried
          FROM internal.eba_shifts(p_shifts) s
        WINDOW w AS (ORDER BY s.start_dt, s.id)
    ), g AS (
        SELECT o.shift_date AS a_date, o.n_date AS b_date,
               (EXTRACT(EPOCH FROM (o.n_start - o.end_dt)) / 60)::integer AS gap,
               CASE WHEN o.is_multi_hire OR o.n_multi THEN LEAST(v_rest_req, v_rest_multi) ELSE v_rest_req END AS req,
               (o.is_multi_hire OR o.n_multi) AS multi,
               (o.is_salaried AND o.n_salaried) AS advisory
          FROM o
         WHERE o.n_start IS NOT NULL
           AND o.n_date <> o.shift_date
           AND (o.is_candidate OR o.n_cand)
    )
    SELECT g.advisory, 'V8_MIN_REST_GAP'::text, 'Minimum Rest Gap'::text,
           CASE WHEN g.advisory THEN 'WARNING' ELSE 'BLOCKING' END,
           format('%sInsufficient rest between days (%sh)', CASE WHEN g.advisory THEN 'Advisory: ' ELSE '' END, round(g.gap / 60.0, 1)),
           format('Only %sh rest between the shift on %s and the shift on %s. Minimum required is %sh%s (%s).%s',
                  round(g.gap / 60.0, 1), to_char(g.a_date, 'YYYY-MM-DD'), to_char(g.b_date, 'YYYY-MM-DD'),
                  trim_scale(round(g.req / 60.0, 2)),
                  CASE WHEN g.multi THEN ' (multi-hire engagement)'
                       WHEN v_rest_8h THEN ' (rest gap agreement)' ELSE '' END,
                  internal.compliance_rule_citation(v_rules, 'V8_MIN_REST_GAP'),
                  CASE WHEN g.advisory THEN ' Salaried staff are outside the agreement; rest gap is advisory.' ELSE '' END),
           jsonb_build_object('gap_minutes', g.gap, 'required_minutes', g.req, 'date_a', g.a_date, 'date_b', g.b_date)
      FROM g
     WHERE g.gap >= 0 AND g.gap < g.req;

    -- V8_MAX_DAILY_HOURS
    SELECT COALESCE(SUM(s.worked_minutes), 0) INTO v_mins
      FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date = v_cand.shift_date;
    IF v_mins > v_daily_max THEN
        RETURN QUERY SELECT false, 'V8_MAX_DAILY_HOURS'::text, 'Maximum Daily Hours'::text, 'BLOCKING'::text,
            format('Exceeds %sh daily limit', trim_scale(round(v_daily_max / 60.0, 2))),
            format('Employee worked %sh on %s, exceeding the %sh cap (%s).', round(v_mins / 60.0, 1),
                   to_char(v_cand.shift_date, 'YYYY-MM-DD'), trim_scale(round(v_daily_max / 60.0, 2)),
                   internal.compliance_rule_citation(v_rules, 'V8_MAX_DAILY_HOURS')),
            jsonb_build_object('total_minutes', v_mins, 'limit_minutes', v_daily_max, 'date', v_cand.shift_date);
    END IF;

    -- V8_MAX_DAILY_ENGAGEMENTS
    IF v_type = 'CASUAL' AND NOT v_cand.is_training THEN
        SELECT COUNT(*) INTO v_mins
          FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date = v_cand.shift_date AND NOT s.is_training;
        IF v_mins > v_max_eng THEN
            RETURN QUERY SELECT false, 'V8_MAX_DAILY_ENGAGEMENTS'::text, 'Maximum Daily Engagements (Casual)'::text, 'BLOCKING'::text,
                format('Casual exceeds %s engagements on %s (%s)', v_max_eng, to_char(v_cand.shift_date, 'YYYY-MM-DD'), v_mins),
                format('A casual Team Member may work no more than %s separate engagements on any one day (%s). This roster places %s non-training shifts on %s.',
                       v_max_eng, internal.compliance_rule_citation(v_rules, 'V8_MAX_DAILY_ENGAGEMENTS'),
                       v_mins, to_char(v_cand.shift_date, 'YYYY-MM-DD')),
                jsonb_build_object('engagement_count', v_mins, 'max_engagements', v_max_eng, 'date', v_cand.shift_date);
        END IF;
    END IF;

    -- Rules about a day worked in more than one part
    SELECT COUNT(*)                                                         AS n,
           (EXTRACT(EPOCH FROM (MAX(s.end_dt) - MIN(s.start_dt))) / 60)::integer AS gross,
           SUM(s.meal_break_minutes + s.paid_break_minutes)                  AS breaks,
           SUM(GREATEST(0, s.gross_minutes - s.meal_break_minutes))          AS worked,
           MAX(s.meal_break_minutes)                                         AS longest_meal,
           bool_and(s.is_salaried)                                           AS all_salaried,
           COUNT(*) FILTER (WHERE s.worked_minutes < v_sec_eng)              AS short_n
      INTO v_day
      FROM internal.eba_shifts(p_shifts) s
     WHERE s.shift_date = v_cand.shift_date;

    IF v_day.n >= 2 THEN
        IF v_type IN ('PART_TIME', 'FLEXI_PART_TIME') AND v_day.gross - v_day.breaks > v_split_spread THEN
            RETURN QUERY SELECT v_day.all_salaried, 'V8_SPLIT_SHIFT_SPREAD'::text, 'Split-Shift Spread'::text,
                CASE WHEN v_day.all_salaried THEN 'WARNING' ELSE 'BLOCKING' END,
                format('%sSplit-shift spread exceeds %sh (%sh net)', CASE WHEN v_day.all_salaried THEN 'Advisory: ' ELSE '' END,
                       trim_scale(round(v_split_spread / 60.0, 2)), round((v_day.gross - v_day.breaks) / 60.0, 1)),
                format('The engagements on %s span %s hours from first start to last end. Excluding %s minutes of meal and rest breaks that is %s hours of spread, over the %s-hour maximum for a split shift (%s).%s',
                       to_char(v_cand.shift_date, 'YYYY-MM-DD'), round(v_day.gross / 60.0, 1), v_day.breaks,
                       round((v_day.gross - v_day.breaks) / 60.0, 1), trim_scale(round(v_split_spread / 60.0, 2)),
                       internal.compliance_rule_citation(v_rules, 'V8_SPLIT_SHIFT_SPREAD'),
                       CASE WHEN v_day.all_salaried THEN ' Salaried staff are outside the agreement; spread limit is advisory.' ELSE '' END),
                jsonb_build_object('gross_spread_minutes', v_day.gross, 'net_spread_minutes', v_day.gross - v_day.breaks,
                                   'break_minutes', v_day.breaks, 'limit_minutes', v_split_spread, 'date', v_cand.shift_date);
        END IF;

        IF v_type IN ('PART_TIME', 'FLEXI_PART_TIME') THEN
            RETURN QUERY
            WITH o AS (
                SELECT s.*,
                       LEAD(s.start_dt)      OVER w AS n_start,
                       LEAD(s.shift_date)    OVER w AS n_date,
                       LEAD(s.is_multi_hire) OVER w AS n_multi,
                       LEAD(s.is_candidate)  OVER w AS n_cand,
                       LEAD(s.is_salaried)   OVER w AS n_salaried
                  FROM internal.eba_shifts(p_shifts) s
                WINDOW w AS (ORDER BY s.start_dt, s.id)
            )
            SELECT true, 'V8_SPLIT_SHIFT'::text, 'Split Shift'::text, 'WARNING'::text,
                   format('Split shift gap exceeds %s hours (%sh)', trim_scale(round(v_split_gap / 60.0, 2)), round(g.gap / 60.0, 1)),
                   format('Where a day is worked in two parts, the gap between them should not exceed %s hours (%s). The gap on %s is %s hours.',
                          trim_scale(round(v_split_gap / 60.0, 2)), internal.compliance_rule_citation(v_rules, 'V8_SPLIT_SHIFT'),
                          to_char(o.shift_date, 'YYYY-MM-DD'), round(g.gap / 60.0, 1)),
                   jsonb_build_object('gap_minutes', g.gap, 'max_gap_minutes', v_split_gap, 'date', o.shift_date)
              FROM o
             CROSS JOIN LATERAL (SELECT (EXTRACT(EPOCH FROM (o.n_start - o.end_dt)) / 60)::integer AS gap) g
             WHERE o.n_start IS NOT NULL
               AND o.n_date = o.shift_date
               AND o.shift_date = v_cand.shift_date
               AND (o.is_candidate OR o.n_cand)
               AND NOT (o.is_multi_hire OR o.n_multi)
               AND NOT (o.is_salaried AND o.n_salaried)
               AND g.gap > v_split_gap;
        END IF;

        IF v_type = 'CASUAL' AND v_security THEN
            IF v_day.gross > v_sec_spread THEN
                RETURN QUERY SELECT false, 'V8_CASUAL_SECURITY_SPREAD'::text, 'Casual Security Daily Spread'::text, 'BLOCKING'::text,
                    format('Security spread exceeds %sh (%sh)', trim_scale(round(v_sec_spread / 60.0, 2)), round(v_day.gross / 60.0, 1)),
                    format('A casual Event Security Team Member working two shifts in one day may span no more than %s hours gross (%s). The engagements on %s span %s hours.',
                           trim_scale(round(v_sec_spread / 60.0, 2)), internal.compliance_rule_citation(v_rules, 'V8_CASUAL_SECURITY_SPREAD'),
                           to_char(v_cand.shift_date, 'YYYY-MM-DD'), round(v_day.gross / 60.0, 1)),
                    jsonb_build_object('gross_spread_minutes', v_day.gross, 'limit_minutes', v_sec_spread, 'date', v_cand.shift_date);
            END IF;
            IF v_day.short_n > 0 THEN
                RETURN QUERY SELECT false, 'V8_CASUAL_SECURITY_ENGAGEMENT'::text, 'Casual Security Two-Shift Engagement'::text, 'BLOCKING'::text,
                    format('Each engagement must be at least %sh when working two shifts', trim_scale(round(v_sec_eng / 60.0, 2))),
                    format('Where a casual Event Security Team Member works two shifts in one day, each engagement must be no less than %s hours (%s). %s engagement(s) on %s fall short.',
                           trim_scale(round(v_sec_eng / 60.0, 2)), internal.compliance_rule_citation(v_rules, 'V8_CASUAL_SECURITY_ENGAGEMENT'),
                           v_day.short_n, to_char(v_cand.shift_date, 'YYYY-MM-DD')),
                    jsonb_build_object('required_minutes', v_sec_eng, 'short_shifts_count', v_day.short_n, 'date', v_cand.shift_date);
            END IF;
        END IF;

        IF v_day.worked > v_meal_thr THEN
            SELECT GREATEST(COALESCE(v_day.longest_meal, 0), COALESCE(MAX(gaps.gap), 0)) INTO v_mins
              FROM (SELECT (EXTRACT(EPOCH FROM (s.start_dt - LAG(s.end_dt) OVER (ORDER BY s.start_dt, s.id))) / 60)::integer AS gap
                      FROM internal.eba_shifts(p_shifts) s
                     WHERE s.shift_date = v_cand.shift_date) gaps;
            IF v_mins < v_meal_min THEN
                RETURN QUERY SELECT false, 'V8_DAILY_MEAL_BREAK'::text, 'Daily Meal Break'::text, 'BLOCKING'::text,
                    format('%sh worked on %s with no meal break', round(v_day.worked / 60.0, 1), to_char(v_cand.shift_date, 'YYYY-MM-DD')),
                    format('A Team Member who works more than %s hours on any one day is entitled to a %s meal break of not less than %s minutes (%s). The %s engagements on %s total %s hours worked, and the longest break interval is %s minutes.',
                           trim_scale(round(v_meal_thr / 60.0, 2)),
                           CASE WHEN v_security THEN 'paid' ELSE 'unpaid' END,
                           v_meal_min,
                           internal.compliance_rule_citation(v_rules,
                               CASE WHEN v_security THEN 'SHAPE_SECURITY_PAID_BREAK' ELSE 'V8_DAILY_MEAL_BREAK' END),
                           v_day.n, to_char(v_cand.shift_date, 'YYYY-MM-DD'), round(v_day.worked / 60.0, 1), v_mins),
                    jsonb_build_object('worked_minutes', v_day.worked, 'longest_break_minutes', v_mins,
                                       'required_break_minutes', v_meal_min, 'date', v_cand.shift_date);
            END IF;
        END IF;
    END IF;

    -- V8_20_IN_28
    FOR v_win IN
        WITH days AS (
            SELECT DISTINCT v.d
              FROM internal.eba_shifts(p_shifts) s
             CROSS JOIN LATERAL (VALUES (s.shift_date),
                                        (CASE WHEN s.end_time <= s.start_time AND s.end_time <> TIME '00:00'
                                              THEN s.shift_date + 1 END)) v(d)
             WHERE v.d IS NOT NULL
        ), cand AS (
            SELECT v.d FROM (VALUES (v_cand.shift_date),
                                    (CASE WHEN v_cand.end_time <= v_cand.start_time AND v_cand.end_time <> TIME '00:00'
                                          THEN v_cand.shift_date + 1 END)) v(d)
             WHERE v.d IS NOT NULL
        )
        SELECT w.w_end - (v_days_window - 1) AS w_start, w.w_end,
               (SELECT COUNT(*) FROM days WHERE days.d BETWEEN w.w_end - (v_days_window - 1) AND w.w_end) AS worked
          FROM (SELECT g::date AS w_end FROM generate_series(v_cand.shift_date, v_cand.shift_date + v_days_window, interval '1 day') g) w
         WHERE EXISTS (SELECT 1 FROM cand WHERE cand.d BETWEEN w.w_end - (v_days_window - 1) AND w.w_end)
         ORDER BY 3 DESC, w.w_end
         LIMIT 1
    LOOP
        IF v_win.worked > v_max_days THEN
            RETURN QUERY SELECT false, 'V8_20_IN_28'::text, format('%s Days in %s Limit', v_max_days, v_days_window), 'BLOCKING'::text,
                format('Worked %s days in %s-day window', v_win.worked, v_days_window),
                format('Employee worked %s days between %s and %s. Max allowed is %s days (%s).',
                       v_win.worked, to_char(v_win.w_start, 'YYYY-MM-DD'), to_char(v_win.w_end, 'YYYY-MM-DD'),
                       v_max_days, internal.compliance_rule_citation(v_rules, 'V8_20_IN_28')),
                jsonb_build_object('window_worked', v_win.worked, 'limit', v_max_days, 'window_start', v_win.w_start, 'window_end', v_win.w_end);
        END IF;
    END LOOP;

    -- V8_STREAK_LIMIT
    IF v_type = 'FLEXI_PART_TIME' THEN
        FOR v_win IN
            WITH days AS (
                SELECT DISTINCT v.d
                  FROM internal.eba_shifts(p_shifts) s
                 CROSS JOIN LATERAL (VALUES (s.shift_date),
                                            (CASE WHEN s.end_time <= s.start_time AND s.end_time <> TIME '00:00'
                                                  THEN s.shift_date + 1 END)) v(d)
                 WHERE v.d IS NOT NULL
            ), runs AS (
                SELECT MIN(r.d) AS r_start, MAX(r.d) AS r_end, COUNT(*) AS len
                  FROM (SELECT days.d, days.d - (ROW_NUMBER() OVER (ORDER BY days.d))::integer AS grp FROM days) r
                 GROUP BY r.grp
            )
            SELECT * FROM runs
             WHERE v_cand.shift_date BETWEEN runs.r_start AND runs.r_end
               AND runs.len > v_streak
        LOOP
            RETURN QUERY SELECT false, 'V8_STREAK_LIMIT'::text, 'Maximum Consecutive Days'::text, 'BLOCKING'::text,
                format('%s consecutive working days', v_win.len),
                format('Employee worked %s days in a row (from %s to %s). Limit for Flexi-PT is %s days (%s).',
                       v_win.len, to_char(v_win.r_start, 'YYYY-MM-DD'), to_char(v_win.r_end, 'YYYY-MM-DD'),
                       v_streak, internal.compliance_rule_citation(v_rules, 'V8_STREAK_LIMIT')),
                jsonb_build_object('streak_length', v_win.len, 'limit', v_streak, 'streak_start', v_win.r_start, 'streak_end', v_win.r_end);
        END LOOP;
    END IF;

    -- V8_STUDENT_VISA_LIMIT
    IF v_visa THEN
        FOR v_win IN
            SELECT w.w_end - (v_visa_window - 1) AS w_start, w.w_end, SUM(s.worked_minutes) / 60.0 AS hours
              FROM (SELECT g::date AS w_end FROM generate_series(v_cand.shift_date, v_cand.shift_date + (v_visa_window - 1), interval '1 day') g) w
              JOIN internal.eba_shifts(p_shifts) s ON s.shift_date BETWEEN w.w_end - (v_visa_window - 1) AND w.w_end
             GROUP BY w.w_end
            HAVING SUM(s.worked_minutes) / 60.0 > v_visa_hours
             ORDER BY 3 DESC, w.w_end
             LIMIT 1
        LOOP
            RETURN QUERY SELECT false, 'V8_STUDENT_VISA_LIMIT'::text, format('Student Visa %sh Limit', trim_scale(v_visa_hours)), 'BLOCKING'::text,
                format('Exceeds %sh visa limit (%sh)', trim_scale(v_visa_hours), round(v_win.hours, 1)),
                format('Employee has worked %sh in the %s-day window from %s to %s, exceeding the %s-hour student visa limit (%s).',
                       round(v_win.hours, 1), v_visa_window, to_char(v_win.w_start, 'YYYY-MM-DD'), to_char(v_win.w_end, 'YYYY-MM-DD'),
                       trim_scale(v_visa_hours), internal.compliance_rule_citation(v_rules, 'V8_STUDENT_VISA_LIMIT')),
                jsonb_build_object('total_hours', v_win.hours, 'limit', v_visa_hours, 'window_start', v_win.w_start, 'window_end', v_win.w_end);
        END LOOP;
    END IF;

    -- V8_ORD_HOURS_AVG
    v_ft_sec := v_security AND v_type = 'FULL_TIME';
    v_weeks  := CASE WHEN v_ft_sec THEN internal.compliance_rule_param_int(v_rules, 'V8_ORD_HOURS_AVG', 'security_cycle_weeks')
                     ELSE COALESCE(NULLIF(p_facts->>'cycle_weeks', '')::integer,
                                   internal.compliance_rule_param_int(v_rules, 'V8_ORD_HOURS_AVG', 'cycle_weeks')) END;
    v_weekly := internal.compliance_rule_param_num(v_rules, 'V8_ORD_HOURS_AVG',
                                                   CASE WHEN v_ft_sec THEN 'security_weekly_limit_hours' ELSE 'weekly_limit_hours' END);
    v_cycle_start := v_anchor + (floor((v_cand.shift_date - v_anchor)::numeric / (v_weeks * 7))::integer * v_weeks * 7);

    SELECT COALESCE(SUM(s.worked_minutes), 0) / 60.0 INTO v_cycle_hours
      FROM internal.eba_shifts(p_shifts) s
     WHERE s.shift_date BETWEEN v_cycle_start AND v_cycle_start + v_weeks * 7 - 1;

    IF v_cycle_hours > v_weeks * v_weekly THEN
        RETURN QUERY SELECT false, 'V8_ORD_HOURS_AVG'::text, 'Ordinary Hours Averaging'::text, 'BLOCKING'::text,
            format('Exceeds %sh over the %s-week cycle', trim_scale(v_weeks * v_weekly), v_weeks),
            format('Employee worked %sh in the %s-day window from %s to %s — an average of %sh/week, over the %sh/week ordinary-hours ceiling (%s).',
                   round(v_cycle_hours, 1), v_weeks * 7, to_char(v_cycle_start, 'YYYY-MM-DD'),
                   to_char(v_cycle_start + v_weeks * 7 - 1, 'YYYY-MM-DD'), round(v_cycle_hours / v_weeks, 1), trim_scale(v_weekly),
                   internal.compliance_rule_citation(v_rules, 'V8_ORD_HOURS_AVG')),
            jsonb_build_object('total_hours', v_cycle_hours, 'limit', v_weeks * v_weekly, 'average', v_cycle_hours / v_weeks,
                               'window_days', v_weeks * 7, 'cycle_start', v_cycle_start, 'cycle_end', v_cycle_start + v_weeks * 7 - 1);
    END IF;
END;
$function$;

-- 8b. internal.eba_check_assignment (from live md5 c4b909e0bfd0c35792258c586f4c95c0)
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
    v_status       text;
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

    -- Per-shift layered resolution: Statute ∘ Agreement(contract or org default) ∘ Policy.
    v_rules := internal.compliance_rules_for_shift(
        COALESCE(v_shift.organization_id, v_contract.organization_id),
        v_contract.id,
        v_date
    );

    v_status := COALESCE(v_contract.employment_status::text,
                         (SELECT p.employment_type::text FROM public.profiles p WHERE p.id = p_employee_id));
    v_type := CASE WHEN lower(COALESCE(v_status, '')) LIKE 'flexible%' THEN 'FLEXI_PART_TIME'
                   WHEN lower(COALESCE(v_status, '')) LIKE 'full%'     THEN 'FULL_TIME'
                   WHEN lower(COALESCE(v_status, '')) LIKE 'part%'     THEN 'PART_TIME'
                   ELSE 'CASUAL' END;

    v_security := EXISTS (SELECT 1 FROM public.roles r WHERE r.id = v_role AND public.role_name_is_security(r.name))
               OR EXISTS (SELECT 1 FROM hr.user_contracts uc JOIN public.roles r ON r.id = uc.role_id
                           WHERE uc.user_id = p_employee_id AND uc.status = 'Active' AND public.role_name_is_security(r.name));

    SELECT COUNT(*) > 0 AND bool_and(COALESCE(uc.pay_basis = 'salary', false)) INTO v_all_salaried
      FROM hr.user_contracts uc WHERE uc.user_id = p_employee_id AND uc.status = 'Active';
    v_all_salaried := COALESCE(v_all_salaried, false);

    v_facts := jsonb_build_object(
        'organization_id', COALESCE(v_shift.organization_id, v_contract.organization_id),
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

-- 8c. internal.compliance_check & public.compliance_check (adds decided_by; reads merged layer)
DROP FUNCTION public.compliance_check(text, jsonb);
DROP FUNCTION internal.compliance_check(text, jsonb);

CREATE FUNCTION internal.compliance_check(p_stage text, p_changes jsonb)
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
    END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION internal.compliance_check(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.compliance_check(text, jsonb) TO service_role;

CREATE FUNCTION public.compliance_check(p_stage text, p_changes jsonb)
 RETURNS TABLE(is_compliant boolean, rule_id text, rule_name text, tier text, summary text, details text, payload jsonb, layer text, decided_by text, citation text, shift_id uuid, employee_id uuid)
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_employee text;
BEGIN
    IF jsonb_typeof(p_changes) = 'array' AND NOT public.sm_request_is_system() THEN
        FOR v_employee IN SELECT e ->> 'employee_id' FROM jsonb_array_elements(p_changes) AS e LOOP
            IF v_employee IS NOT NULL AND v_employee <> ''
               AND NOT public.can_view_employee_schedule(v_employee::uuid) THEN
                RAISE EXCEPTION 'Not authorised to check this employee' USING ERRCODE = '42501';
            END IF;
        END LOOP;
    END IF;
    RETURN QUERY SELECT * FROM internal.compliance_check(p_stage, p_changes);
END;
$function$;

REVOKE ALL ON FUNCTION public.compliance_check(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_check(text, jsonb) TO authenticated, service_role;

-- 8d. public.fn_shift_shape_day_typed_guard (from live md5 fe0a60a47e799011d2bc36df0a40b9aa)
CREATE OR REPLACE FUNCTION public.fn_shift_shape_day_typed_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_breach text;
BEGIN
    IF COALESCE(NEW.is_cancelled, false) THEN
        RETURN NEW;
    END IF;

    v_breach := public.shift_day_typed_shortfall(
        NEW.shift_date,
        NEW.start_time,
        NEW.end_time,
        NEW.unpaid_break_minutes,
        NEW.target_employment_type,
        NEW.target_requires_flexible,
        NEW.is_training,
        NEW.role_id,
        public.organization_jurisdiction(NEW.organization_id),
        internal.compliance_rules_for_shift(NEW.organization_id, NEW.user_contract_id, NEW.shift_date)
    );

    IF v_breach IS NOT NULL THEN
        RAISE EXCEPTION '%', v_breach USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

-- 8e. public.fn_shift_shape_guard (from live md5 6e56eee95d71487efce6f09e992d8b32)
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
        ARRAY['SHAPE_FT_MIN_DAY', 'SHAPE_MAX_DURATION', 'SHAPE_MIN_ENGAGEMENT', 'SHAPE_MIN_ENGAGEMENT_PH',
              'SHAPE_REST_PAUSE_INCREMENT', 'SHAPE_REST_PAUSE_1', 'SHAPE_REST_PAUSE_2']);

    v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSE_INCREMENT', 'increment_minutes');
    IF COALESCE(NEW.paid_break_minutes, 0) % v_limit <> 0 THEN
        RAISE EXCEPTION 'Paid rest pauses are rostered in %-minute increments (%); this shift has % minutes.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_REST_PAUSE_INCREMENT'), COALESCE(NEW.paid_break_minutes, 0)
            USING ERRCODE = '23514',
                  CONSTRAINT = CASE WHEN v_table = 'template_shifts' THEN 'template_shifts_rest_pause_increment'
                                    ELSE 'shifts_shape_rest_pause_increment' END;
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

    v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_FT_MIN_DAY', 'min_minutes');
    IF NEW.target_employment_type = 'FT' AND v_net < v_limit THEN
        RAISE EXCEPTION 'A full-time shift must be at least % minutes of net working time (%); this one provides %.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_FT_MIN_DAY'), v_net
            USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_ft_min_day';
    END IF;

    v_limit := GREATEST(internal.compliance_rule_param_int(v_rules, 'SHAPE_MAX_DURATION', 'max_minutes'),
                        internal.compliance_rule_param_int(v_rules, 'SHAPE_MAX_DURATION', 'security_max_minutes'));
    IF v_net > v_limit THEN
        RAISE EXCEPTION 'A shift may be at most % minutes of net working time (%); this one provides %.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MAX_DURATION'), v_net
            USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_max_duration';
    END IF;

    v_limit := LEAST(internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'standard_minutes'),
                     internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'sunday_minutes'),
                     internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'training_minutes'),
                     internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT_PH', 'min_minutes'));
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

    IF v_net >= internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSE_1', 'threshold_minutes') THEN
        v_limit := CASE WHEN v_net >= internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSE_2', 'threshold_minutes')
                        THEN internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSE_2', 'total_duration_minutes')
                        ELSE internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSE_1', 'duration_minutes') END;
        IF COALESCE(NEW.paid_break_minutes, 0) < v_limit THEN
            RAISE EXCEPTION 'A shift of % minutes needs % minutes of paid rest pause (%); this one has %.',
                v_net, v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_REST_PAUSE_1'), COALESCE(NEW.paid_break_minutes, 0)
                USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_rest_pause';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_shift_shape_guard() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_shift_shape_guard() TO authenticated, service_role;

-- 8f. public.apply_template_to_date_range_v2 (from live md5 7ed723dc5e9e5e17a896f224f1521a09)
CREATE OR REPLACE FUNCTION public.apply_template_to_date_range_v2(p_template_id uuid, p_start_date date, p_end_date date, p_user_id uuid, p_source text DEFAULT 'roster_modal'::text, p_target_department_id uuid DEFAULT NULL::uuid, p_target_sub_department_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_template record;
    v_curr_date date;
    v_batch_id uuid;
    v_total_shifts integer := 0;
    v_shifts_skipped integer := 0;
    v_tg record;
    v_tsg record;
    v_ts record;
    v_breach_window text;
    v_subgroup_id uuid;
    v_archived boolean;
    v_tz text;
    v_shift_start_timestamp timestamptz;
    v_shift_end_timestamp timestamptz;
    v_dept_id uuid;
    v_sub_dept_id uuid;
    v_dow integer;
    v_new_shift_id uuid;
    v_breach text;
    v_shifts_skipped_unlawful integer := 0;
    v_unlawful jsonb := '[]'::jsonb;
    v_rules jsonb;
BEGIN
  PERFORM public.sm_require_template_apply(p_template_id, p_target_department_id, p_target_sub_department_id);
  IF NOT public.sm_request_is_system() THEN
    p_user_id := auth.uid();
  END IF;
    SELECT * INTO v_template FROM roster_templates WHERE id = p_template_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Template not found');
    END IF;

    v_dept_id := COALESCE(p_target_department_id, v_template.department_id);
    v_sub_dept_id := COALESCE(p_target_sub_department_id, v_template.sub_department_id);
    v_tz := public.organization_timezone(v_template.organization_id);

    INSERT INTO roster_template_batches (
        template_id, applied_at, applied_by, start_date, end_date, source
    )
    VALUES (
        p_template_id, now(), p_user_id, p_start_date, p_end_date, p_source
    )
    RETURNING id INTO v_batch_id;

    PERFORM set_config('app.audit.via_gateway', '1', true);

    FOR v_curr_date IN (SELECT generate_series(p_start_date, p_end_date, '1 day'::interval)::date) LOOP

        v_dow := (EXTRACT(DOW FROM v_curr_date))::integer;

        PERFORM pg_advisory_xact_lock(hashtextextended(
            'template_apply:' || v_curr_date::text || ':' || v_dept_id::text || ':' || COALESCE(v_sub_dept_id::text, ''), 0));


        FOR v_tg IN (SELECT * FROM template_groups WHERE template_id = p_template_id) LOOP

            FOR v_tsg IN (SELECT * FROM template_subgroups WHERE group_id = v_tg.id) LOOP
                v_subgroup_id := CASE
                    WHEN v_sub_dept_id = v_template.sub_department_id AND v_tsg.subgroup_id IS NOT NULL
                        THEN v_tsg.subgroup_id
                    ELSE internal.resolve_shift_subgroup(
                        v_template.organization_id, v_sub_dept_id, v_tg.group_id,
                        coalesce((SELECT x.name FROM public.shift_subgroups x WHERE x.id = v_tsg.subgroup_id), v_tsg.name))
                END;
                SELECT (x.archived_at IS NOT NULL OR g.archived_at IS NOT NULL) INTO v_archived
                  FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
                 WHERE x.id = v_subgroup_id;

                FOR v_ts IN (SELECT * FROM template_shifts WHERE subgroup_id = v_tsg.id) LOOP
                    IF v_ts.day_of_week IS NULL OR v_ts.day_of_week = v_dow THEN

                        IF NOT EXISTS (
                            SELECT 1 FROM shifts
                            WHERE sub_department_id = v_sub_dept_id
                              AND shift_date = v_curr_date
                              AND template_instance_id = v_ts.id
                        ) THEN
                            v_shift_start_timestamp := (v_curr_date || ' ' || v_ts.start_time)::timestamp AT TIME ZONE v_tz;
                            v_shift_end_timestamp := (v_curr_date || ' ' || v_ts.end_time)::timestamp AT TIME ZONE v_tz;

                            IF v_ts.end_time < v_ts.start_time THEN
                                v_shift_end_timestamp := v_shift_end_timestamp + interval '1 day';
                            END IF;

                            IF v_shift_start_timestamp <= now() THEN
                                v_shifts_skipped := v_shifts_skipped + 1;
                                CONTINUE;
                            END IF;

                            IF v_subgroup_id IS NULL OR v_archived THEN
                                v_shifts_skipped_unlawful := v_shifts_skipped_unlawful + 1;
                                v_unlawful := v_unlawful || jsonb_build_object(
                                    'date', v_curr_date, 'template_shift_id', v_ts.id,
                                    'group', v_tg.name, 'sub_group', v_tsg.name,
                                    'role_id', v_ts.role_id, 'start_time', v_ts.start_time,
                                    'end_time', v_ts.end_time,
                                    'breach', CASE WHEN v_subgroup_id IS NULL
                                                   THEN 'SUBGROUP_NOT_IN_SUB_DEPARTMENT'
                                                   ELSE 'SUBGROUP_ARCHIVED' END);
                                CONTINUE;
                            END IF;
                            v_rules := internal.compliance_rules_for_shift(v_template.organization_id, NULL::uuid, v_curr_date);
                            v_breach_window := public.shift_break_window_breach(
                                v_ts.start_time, v_ts.end_time, COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.break_start, v_ts.break_end, v_ts.unpaid_breaks, v_rules);
                            v_breach := public.shift_day_typed_shortfall(
                                v_curr_date,
                                v_ts.start_time,
                                v_ts.end_time,
                                COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.target_employment_type,
                                v_ts.target_requires_flexible,
                                false,
                                v_ts.role_id,
                                public.organization_jurisdiction(v_template.organization_id),
                                v_rules
                            );
                            v_breach := COALESCE(v_breach_window, v_breach);
                            IF v_breach IS NOT NULL THEN
                                v_shifts_skipped_unlawful := v_shifts_skipped_unlawful + 1;
                                v_unlawful := v_unlawful || jsonb_build_object(
                                    'date',              v_curr_date,
                                    'template_shift_id', v_ts.id,
                                    'group',             v_tg.name,
                                    'sub_group',         v_tsg.name,
                                    'role_id',           v_ts.role_id,
                                    'start_time',        v_ts.start_time,
                                    'end_time',          v_ts.end_time,
                                    'breach',            v_breach
                                );
                                CONTINUE;
                            END IF;

                            INSERT INTO shifts (
                                organization_id, department_id, sub_department_id,
                                role_id, shift_date, start_time, end_time,
                                start_at, end_at,
                                paid_break_minutes, unpaid_break_minutes, break_start, break_end, unpaid_breaks,
                                template_id, template_instance_id, is_from_template,
                                template_batch_id,
                                subgroup_id,
                                lifecycle_status, notes,
                                created_by_user_id,
                                required_skills,
                                required_licenses,
                                event_ids
                            )
                            VALUES (
                                v_template.organization_id, v_dept_id, v_sub_dept_id,
                                v_ts.role_id, v_curr_date, v_ts.start_time, v_ts.end_time,
                                v_shift_start_timestamp, v_shift_end_timestamp,
                                COALESCE(v_ts.paid_break_minutes, 0), COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.break_start, v_ts.break_end, COALESCE(v_ts.unpaid_breaks, '[]'::jsonb),
                                p_template_id, v_ts.id, true,
                                v_batch_id,
                                v_subgroup_id,
                                'Draft', v_ts.notes,
                                p_user_id,
                                to_jsonb(v_ts.required_skills),
                                to_jsonb(v_ts.required_licenses),
                                '[]'::jsonb
                            )
                            RETURNING id INTO v_new_shift_id;

                            INSERT INTO public.shift_events (
                                shift_id, employee_id, actor_id, event_type, metadata, actor_role, domain
                            ) VALUES (
                                v_new_shift_id,
                                NULL,
                                p_user_id,
                                'OP_APPLIED'::public.shift_event_type,
                                jsonb_build_object(
                                    'op', 'create',
                                    'domain', 'lifecycle',
                                    'from_state', NULL,
                                    'to_state', 'S1',
                                    'source', 'apply_template_to_date_range_v2',
                                    'creation_source', 'template'
                                ),
                                CASE WHEN p_user_id IS NULL THEN 'system' ELSE 'manager' END,
                                'lifecycle'
                            );

                            v_total_shifts := v_total_shifts + 1;
                        END IF;
                    END IF;
                END LOOP;
            END LOOP;
        END LOOP;
    END LOOP;

    PERFORM set_config('app.audit.via_gateway', '0', true);

    UPDATE roster_templates
    SET
        status = 'published',
        updated_at = NOW(),
        last_used_at = NOW(),
        is_active = true
    WHERE id = p_template_id;

    RETURN jsonb_build_object(
        'success', true,
        'shifts_created', v_total_shifts,
        'shifts_skipped', v_shifts_skipped,
        'shifts_skipped_unlawful', v_shifts_skipped_unlawful,
        'unlawful_instances', v_unlawful,
        'batch_id', v_batch_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_template_to_date_range_v2(uuid, date, date, uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_template_to_date_range_v2(uuid, date, date, uuid, text, uuid, uuid) TO authenticated, service_role;

-- 8g. public.fn_shift_ft_one_per_day (from live md5 baed8b93475b748ac186ca529164f04b)
CREATE OR REPLACE FUNCTION public.fn_shift_ft_one_per_day()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_rules       jsonb;
    v_max         integer;
    v_count       integer;
    v_other_start time;
    v_other_end   time;
BEGIN
    IF NEW.target_employment_type IS DISTINCT FROM 'FT'
       OR NEW.assigned_employee_id IS NULL
       OR COALESCE(NEW.is_cancelled, false) THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE'
       AND OLD.assigned_employee_id   IS NOT DISTINCT FROM NEW.assigned_employee_id
       AND OLD.shift_date             IS NOT DISTINCT FROM NEW.shift_date
       AND OLD.target_employment_type IS NOT DISTINCT FROM NEW.target_employment_type
       AND OLD.user_contract_id       IS NOT DISTINCT FROM NEW.user_contract_id THEN
        RETURN NEW;
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtextextended('ft_one_per_day:' || NEW.assigned_employee_id::text || ':' || NEW.shift_date::text, 0));

    SELECT count(*) INTO v_count
      FROM public.shifts s
     WHERE s.assigned_employee_id = NEW.assigned_employee_id
       AND s.shift_date = NEW.shift_date
       AND s.id <> NEW.id
       AND NOT COALESCE(s.is_cancelled, false);

    IF v_count = 0 THEN
        RETURN NEW;
    END IF;

    v_rules := internal.compliance_rules_for_shift(NEW.organization_id, NEW.user_contract_id, NEW.shift_date);
    PERFORM internal.compliance_require_rules(v_rules, ARRAY['FT_ONE_SHIFT_PER_DAY']);
    v_max := internal.compliance_rule_param_int(v_rules, 'FT_ONE_SHIFT_PER_DAY', 'max_shifts');

    IF v_count >= v_max THEN
        SELECT s.start_time, s.end_time
          INTO v_other_start, v_other_end
          FROM public.shifts s
         WHERE s.assigned_employee_id = NEW.assigned_employee_id
           AND s.shift_date = NEW.shift_date
           AND s.id <> NEW.id
           AND NOT COALESCE(s.is_cancelled, false)
         ORDER BY s.start_time
         LIMIT 1;
        RAISE EXCEPTION 'Already rostered on %: % – %. A full-time employee works at most % shift(s) a day; a split shift is not permitted (%). Edit that shift instead.',
            to_char(NEW.shift_date, 'Dy DD Mon'),
            to_char(v_other_start, 'HH24:MI'),
            to_char(v_other_end, 'HH24:MI'),
            v_max,
            internal.compliance_rule_citation(v_rules, 'FT_ONE_SHIFT_PER_DAY')
            USING ERRCODE = 'check_violation', HINT = 'FT_ONE_SHIFT_PER_DAY';
    END IF;

    RETURN NEW;
END;
$function$;
