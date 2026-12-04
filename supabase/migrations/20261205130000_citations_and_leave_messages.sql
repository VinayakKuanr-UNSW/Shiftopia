-- =============================================================================
-- Compliance Module Phase 3 — Step 4: Per-branch Citations & Leave Messages
-- =============================================================================
-- Closes Phase 2 flags #34 and #46:
--   1. Flag #34: `internal.eba_evaluate` uses `internal.compliance_rule_citation_variant`
--      so branch-specific clauses (e.g. full-time security ordinary hours
--      averaging, security meal breaks, written-agreement/multi-hire rest gap,
--      security daily cap) cite the branch's clause from `citation_variants`
--      rather than the general rule citation.
--   2. `public.shift_day_typed_shortfall` replaces its remaining hardcoded
--      `cl 56.2` horizon error literal with `compliance_rule_citation`.
--   3. Flag #46: `internal.trg_toil_leave_guard` and
--      `public.enforce_leave_type_eligibility` remove hardcoded `ICC EBA`
--      clause text from their exception messages/hints.
--
-- Rewritten live functions (base `pg_get_functiondef` md5 captured 2026-12-05
-- from project srfozdlphoempdattvtx):
--   - internal.eba_evaluate                 def_md5=c9619ea873177bbceaa05e3c4baa2e0c  src_md5=61b7639438a105abbc67f1a19dfb523d
--   - public.shift_day_typed_shortfall      def_md5=07a7979406d216f6ccc852d7c313ad8b  src_md5=576a1ef7fadf5607196c49690b2f1fce
--   - internal.trg_toil_leave_guard         def_md5=3b8ac86579b19091b070536eecba26b4  src_md5=4ab3d27f6f400d49e430bf5fe508101e
--   - public.enforce_leave_type_eligibility def_md5=0d4ceafabb7fc3ff73959412489d9f8f  src_md5=f3f5ed5916e8566f22ebc9b484e4d64f
-- =============================================================================

CREATE OR REPLACE FUNCTION internal.eba_evaluate(
    p_facts  jsonb,
    p_shifts jsonb,
    p_params jsonb DEFAULT NULL::jsonb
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
    v_type      text    := COALESCE(NULLIF(p_facts->>'contract_type', ''), 'CASUAL');
    v_security  boolean := COALESCE((p_facts->>'is_security')::boolean, false);
    v_rest_8h   boolean := COALESCE((p_facts->>'rest_gap_8h')::boolean, false);
    v_visa      boolean := COALESCE((p_facts->>'student_visa')::boolean, false);
    v_anchor    date    := COALESCE(NULLIF(p_facts->>'cycle_anchor', '')::date, DATE '2024-01-01');
    v_ft_sec    boolean;
    v_sec_paid  boolean;
    v_weeks     integer;
    v_weekly    numeric;
    v_cand      record;
    v_day       record;
    v_win       record;
    v_mins      integer;
    v_cycle_start date;
    v_cycle_hours numeric;
    -- The rule set, and per-rule parameters / tiers.
    v_rules        jsonb;
    v_tier         text;
    v_rest_req     integer;
    v_rest_multi   integer;
    v_daily_max    integer;
    v_max_eng      integer;
    v_split_spread integer;
    v_split_gap    integer;
    v_sec_spread   integer;
    v_sec_eng      integer := 0;
    v_meal_thr     integer;
    v_meal_min     integer;
    v_max_days     integer;
    v_days_window  integer;
    v_streak       integer;
    v_visa_hours   numeric;
    v_visa_window  integer;
    v_en_sec_eng   boolean;
    v_en_meal      boolean;
    v_en_split_spr boolean;
    v_en_split_gap boolean;
    v_en_sec_spr   boolean;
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

    PERFORM internal.compliance_require_rules(v_rules,
        ARRAY['V8_NO_OVERLAP', 'V8_MIN_REST_GAP', 'V8_MAX_DAILY_HOURS', 'V8_MAX_DAILY_ENGAGEMENTS',
              'V8_SPLIT_SHIFT_SPREAD', 'V8_CASUAL_SECURITY_SPREAD', 'V8_CASUAL_SECURITY_ENGAGEMENT',
              'V8_DAILY_MEAL_BREAK', 'V8_20_IN_28', 'V8_STREAK_LIMIT', 'V8_STUDENT_VISA_LIMIT', 'V8_ORD_HOURS_AVG'],
        ARRAY['V8_SPLIT_SHIFT']);

    v_sec_paid := v_security AND (NOT (v_rules ? 'SHAPE_SECURITY_PAID_BREAK') OR internal.compliance_rule_enabled(v_rules, 'SHAPE_SECURITY_PAID_BREAK'));

    -- V8_NO_OVERLAP
    IF internal.compliance_rule_enabled(v_rules, 'V8_NO_OVERLAP') THEN
        v_tier := internal.compliance_rule_tier(v_rules, 'V8_NO_OVERLAP');
        RETURN QUERY
        SELECT (v_tier <> 'BLOCKING'), 'V8_NO_OVERLAP'::text, 'No Overlap'::text, v_tier,
               'Shift overlaps with an existing shift'::text,
               format('This shift overlaps with an existing shift on %s (%s–%s). One person cannot work two shifts at once.',
                      to_char(o.shift_date, 'YYYY-MM-DD'), to_char(o.start_time, 'HH24:MI'), to_char(o.end_time, 'HH24:MI')),
               jsonb_build_object('overlapping_shift_id', o.id, 'date', o.shift_date)
          FROM internal.eba_shifts(p_shifts) o
         WHERE NOT o.is_candidate
           AND o.start_dt < v_cand.end_dt
           AND v_cand.start_dt < o.end_dt;
    END IF;

    -- V8_MIN_REST_GAP
    IF internal.compliance_rule_enabled(v_rules, 'V8_MIN_REST_GAP') THEN
        v_tier       := internal.compliance_rule_tier(v_rules, 'V8_MIN_REST_GAP');
        v_rest_req   := internal.compliance_rule_param_int(v_rules, 'V8_MIN_REST_GAP',
                                                           CASE WHEN v_rest_8h THEN 'agreement_min_minutes' ELSE 'min_minutes' END);
        v_rest_multi := internal.compliance_rule_param_int(v_rules, 'V8_MIN_REST_GAP', 'multi_hire_min_minutes');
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
        SELECT (g.advisory OR v_tier <> 'BLOCKING'), 'V8_MIN_REST_GAP'::text, 'Minimum Rest Gap'::text,
               CASE WHEN g.advisory THEN 'WARNING' ELSE v_tier END,
               format('%sInsufficient rest between days (%sh)', CASE WHEN g.advisory THEN 'Advisory: ' ELSE '' END, round(g.gap / 60.0, 1)),
               format('Only %sh rest between the shift on %s and the shift on %s. Minimum required is %sh%s (%s).%s',
                      round(g.gap / 60.0, 1), to_char(g.a_date, 'YYYY-MM-DD'), to_char(g.b_date, 'YYYY-MM-DD'),
                      trim_scale(round(g.req / 60.0, 2)),
                      CASE WHEN g.multi THEN ' (multi-hire engagement)'
                           WHEN v_rest_8h THEN ' (rest gap agreement)' ELSE '' END,
                      internal.compliance_rule_citation_variant(
                          v_rules, 'V8_MIN_REST_GAP',
                          CASE WHEN g.multi THEN 'multi_hire'
                               WHEN v_rest_8h THEN 'agreement'
                               ELSE NULL END),
                      CASE WHEN g.advisory THEN ' Salaried staff are outside the agreement; rest gap is advisory.' ELSE '' END),
               jsonb_build_object('gap_minutes', g.gap, 'required_minutes', g.req, 'date_a', g.a_date, 'date_b', g.b_date)
          FROM g
         WHERE g.gap >= 0 AND g.gap < g.req;
    END IF;

    -- V8_MAX_DAILY_HOURS
    IF internal.compliance_rule_enabled(v_rules, 'V8_MAX_DAILY_HOURS') THEN
        v_tier      := internal.compliance_rule_tier(v_rules, 'V8_MAX_DAILY_HOURS');
        v_daily_max := internal.compliance_rule_param_int(v_rules, 'V8_MAX_DAILY_HOURS',
                                                          CASE WHEN v_security THEN 'security_max_minutes' ELSE 'max_minutes' END);
        SELECT COALESCE(SUM(s.worked_minutes), 0) INTO v_mins
          FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date = v_cand.shift_date;
        IF v_mins > v_daily_max THEN
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_MAX_DAILY_HOURS'::text, 'Maximum Daily Hours'::text, v_tier,
                format('Exceeds %sh daily limit', trim_scale(round(v_daily_max / 60.0, 2))),
                format('Employee worked %sh on %s, exceeding the %sh cap (%s).', round(v_mins / 60.0, 1),
                       to_char(v_cand.shift_date, 'YYYY-MM-DD'), trim_scale(round(v_daily_max / 60.0, 2)),
                       internal.compliance_rule_citation_variant(
                           v_rules, 'V8_MAX_DAILY_HOURS',
                           CASE WHEN v_security THEN 'security' ELSE NULL END)),
                jsonb_build_object('total_minutes', v_mins, 'limit_minutes', v_daily_max, 'date', v_cand.shift_date);
        END IF;
    END IF;

    -- V8_MAX_DAILY_ENGAGEMENTS
    IF internal.compliance_rule_enabled(v_rules, 'V8_MAX_DAILY_ENGAGEMENTS') AND v_type = 'CASUAL' AND NOT v_cand.is_training THEN
        v_tier    := internal.compliance_rule_tier(v_rules, 'V8_MAX_DAILY_ENGAGEMENTS');
        v_max_eng := internal.compliance_rule_param_int(v_rules, 'V8_MAX_DAILY_ENGAGEMENTS', 'max_engagements');
        SELECT COUNT(*) INTO v_mins
          FROM internal.eba_shifts(p_shifts) s WHERE s.shift_date = v_cand.shift_date AND NOT s.is_training;
        IF v_mins > v_max_eng THEN
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_MAX_DAILY_ENGAGEMENTS'::text, 'Maximum Daily Engagements (Casual)'::text, v_tier,
                format('Casual exceeds %s engagements on %s (%s)', v_max_eng, to_char(v_cand.shift_date, 'YYYY-MM-DD'), v_mins),
                format('A casual Team Member may work no more than %s separate engagements on any one day (%s). This roster places %s non-training shifts on %s.',
                       v_max_eng, internal.compliance_rule_citation(v_rules, 'V8_MAX_DAILY_ENGAGEMENTS'),
                       v_mins, to_char(v_cand.shift_date, 'YYYY-MM-DD')),
                jsonb_build_object('engagement_count', v_mins, 'max_engagements', v_max_eng, 'date', v_cand.shift_date);
        END IF;
    END IF;

    -- Rules about a day worked in more than one part
    v_en_split_spr := internal.compliance_rule_enabled(v_rules, 'V8_SPLIT_SHIFT_SPREAD');
    v_en_split_gap := internal.compliance_rule_enabled(v_rules, 'V8_SPLIT_SHIFT');
    v_en_sec_spr   := internal.compliance_rule_enabled(v_rules, 'V8_CASUAL_SECURITY_SPREAD');
    v_en_sec_eng   := internal.compliance_rule_enabled(v_rules, 'V8_CASUAL_SECURITY_ENGAGEMENT');
    v_en_meal      := internal.compliance_rule_enabled(v_rules, 'V8_DAILY_MEAL_BREAK');

    IF v_en_sec_eng THEN
        v_sec_eng := internal.compliance_rule_param_int(v_rules, 'V8_CASUAL_SECURITY_ENGAGEMENT', 'min_minutes');
    END IF;

    IF v_en_split_spr OR v_en_split_gap OR v_en_sec_spr OR v_en_sec_eng OR v_en_meal THEN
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
            IF v_en_split_spr AND v_type IN ('PART_TIME', 'FLEXI_PART_TIME') THEN
                v_split_spread := internal.compliance_rule_param_int(v_rules, 'V8_SPLIT_SHIFT_SPREAD', 'max_spread_minutes');
                v_tier         := internal.compliance_rule_tier(v_rules, 'V8_SPLIT_SHIFT_SPREAD');
                IF v_day.gross - v_day.breaks > v_split_spread THEN
                    RETURN QUERY SELECT (v_day.all_salaried OR v_tier <> 'BLOCKING'), 'V8_SPLIT_SHIFT_SPREAD'::text, 'Split-Shift Spread'::text,
                        CASE WHEN v_day.all_salaried THEN 'WARNING' ELSE v_tier END,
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
            END IF;

            IF v_en_split_gap AND v_type IN ('PART_TIME', 'FLEXI_PART_TIME') THEN
                v_split_gap := internal.compliance_rule_param_int(v_rules, 'V8_SPLIT_SHIFT', 'max_gap_minutes');
                v_tier      := internal.compliance_rule_tier(v_rules, 'V8_SPLIT_SHIFT');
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
                SELECT (v_tier <> 'BLOCKING'), 'V8_SPLIT_SHIFT'::text, 'Split Shift'::text, v_tier,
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
                IF v_en_sec_spr THEN
                    v_sec_spread := internal.compliance_rule_param_int(v_rules, 'V8_CASUAL_SECURITY_SPREAD', 'max_spread_minutes');
                    v_tier       := internal.compliance_rule_tier(v_rules, 'V8_CASUAL_SECURITY_SPREAD');
                    IF v_day.gross > v_sec_spread THEN
                        RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CASUAL_SECURITY_SPREAD'::text, 'Casual Security Daily Spread'::text, v_tier,
                            format('Security spread exceeds %sh (%sh)', trim_scale(round(v_sec_spread / 60.0, 2)), round(v_day.gross / 60.0, 1)),
                            format('A casual Event Security Team Member working two shifts in one day may span no more than %s hours gross (%s). The engagements on %s span %s hours.',
                                   trim_scale(round(v_sec_spread / 60.0, 2)), internal.compliance_rule_citation(v_rules, 'V8_CASUAL_SECURITY_SPREAD'),
                                   to_char(v_cand.shift_date, 'YYYY-MM-DD'), round(v_day.gross / 60.0, 1)),
                            jsonb_build_object('gross_spread_minutes', v_day.gross, 'limit_minutes', v_sec_spread, 'date', v_cand.shift_date);
                    END IF;
                END IF;
                IF v_en_sec_eng AND v_day.short_n > 0 THEN
                    v_tier := internal.compliance_rule_tier(v_rules, 'V8_CASUAL_SECURITY_ENGAGEMENT');
                    RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_CASUAL_SECURITY_ENGAGEMENT'::text, 'Casual Security Two-Shift Engagement'::text, v_tier,
                        format('Each engagement must be at least %sh when working two shifts', trim_scale(round(v_sec_eng / 60.0, 2))),
                        format('Where a casual Event Security Team Member works two shifts in one day, each engagement must be no less than %s hours (%s). %s engagement(s) on %s fall short.',
                               trim_scale(round(v_sec_eng / 60.0, 2)), internal.compliance_rule_citation(v_rules, 'V8_CASUAL_SECURITY_ENGAGEMENT'),
                               v_day.short_n, to_char(v_cand.shift_date, 'YYYY-MM-DD')),
                        jsonb_build_object('required_minutes', v_sec_eng, 'short_shifts_count', v_day.short_n, 'date', v_cand.shift_date);
                END IF;
            END IF;

            IF v_en_meal THEN
                v_meal_thr := internal.compliance_rule_param_int(v_rules, 'V8_DAILY_MEAL_BREAK', 'threshold_minutes');
                v_meal_min := internal.compliance_rule_param_int(v_rules, 'V8_DAILY_MEAL_BREAK', 'min_minutes');
                v_tier     := internal.compliance_rule_tier(v_rules, 'V8_DAILY_MEAL_BREAK');
                IF v_day.worked > v_meal_thr THEN
                    SELECT GREATEST(COALESCE(v_day.longest_meal, 0), COALESCE(MAX(gaps.gap), 0)) INTO v_mins
                      FROM (SELECT (EXTRACT(EPOCH FROM (s.start_dt - LAG(s.end_dt) OVER (ORDER BY s.start_dt, s.id))) / 60)::integer AS gap
                              FROM internal.eba_shifts(p_shifts) s
                             WHERE s.shift_date = v_cand.shift_date) gaps;
                    IF v_mins < v_meal_min THEN
                        RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_DAILY_MEAL_BREAK'::text, 'Daily Meal Break'::text, v_tier,
                            format('%sh worked on %s with no meal break', round(v_day.worked / 60.0, 1), to_char(v_cand.shift_date, 'YYYY-MM-DD')),
                            format('A Team Member who works more than %s hours on any one day is entitled to a %s meal break of not less than %s minutes (%s). The %s engagements on %s total %s hours worked, and the longest break interval is %s minutes.',
                                   trim_scale(round(v_meal_thr / 60.0, 2)),
                                   CASE WHEN v_sec_paid THEN 'paid' ELSE 'unpaid' END,
                                   v_meal_min,
                                   internal.compliance_rule_citation_variant(
                                       v_rules, 'V8_DAILY_MEAL_BREAK',
                                       CASE WHEN v_security AND v_type = 'FULL_TIME' THEN 'ft_security'
                                            WHEN v_security THEN 'security'
                                            ELSE NULL END),
                                   v_day.n, to_char(v_cand.shift_date, 'YYYY-MM-DD'), round(v_day.worked / 60.0, 1), v_mins),
                            jsonb_build_object('worked_minutes', v_day.worked, 'longest_break_minutes', v_mins,
                                               'required_break_minutes', v_meal_min, 'date', v_cand.shift_date);
                    END IF;
                END IF;
            END IF;
        END IF;
    END IF;

    -- V8_20_IN_28
    IF internal.compliance_rule_enabled(v_rules, 'V8_20_IN_28') THEN
        v_max_days    := internal.compliance_rule_param_int(v_rules, 'V8_20_IN_28', 'max_workdays');
        v_days_window := internal.compliance_rule_param_int(v_rules, 'V8_20_IN_28', 'window_days');
        v_tier        := internal.compliance_rule_tier(v_rules, 'V8_20_IN_28');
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
                RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_20_IN_28'::text, format('%s Days in %s Limit', v_max_days, v_days_window), v_tier,
                    format('Worked %s days in %s-day window', v_win.worked, v_days_window),
                    format('Employee worked %s days between %s and %s. Max allowed is %s days (%s).',
                           v_win.worked, to_char(v_win.w_start, 'YYYY-MM-DD'), to_char(v_win.w_end, 'YYYY-MM-DD'),
                           v_max_days, internal.compliance_rule_citation(v_rules, 'V8_20_IN_28')),
                    jsonb_build_object('window_worked', v_win.worked, 'limit', v_max_days, 'window_start', v_win.w_start, 'window_end', v_win.w_end);
            END IF;
        END LOOP;
    END IF;

    -- V8_STREAK_LIMIT
    IF internal.compliance_rule_enabled(v_rules, 'V8_STREAK_LIMIT') AND v_type = 'FLEXI_PART_TIME' THEN
        v_streak := internal.compliance_rule_param_int(v_rules, 'V8_STREAK_LIMIT', 'max_consecutive_days');
        v_tier   := internal.compliance_rule_tier(v_rules, 'V8_STREAK_LIMIT');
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
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_STREAK_LIMIT'::text, 'Maximum Consecutive Days'::text, v_tier,
                format('%s consecutive working days', v_win.len),
                format('Employee worked %s days in a row (from %s to %s). Limit for Flexi-PT is %s days (%s).',
                       v_win.len, to_char(v_win.r_start, 'YYYY-MM-DD'), to_char(v_win.r_end, 'YYYY-MM-DD'),
                       v_streak, internal.compliance_rule_citation(v_rules, 'V8_STREAK_LIMIT')),
                jsonb_build_object('streak_length', v_win.len, 'limit', v_streak, 'streak_start', v_win.r_start, 'streak_end', v_win.r_end);
        END LOOP;
    END IF;

    -- V8_STUDENT_VISA_LIMIT
    IF internal.compliance_rule_enabled(v_rules, 'V8_STUDENT_VISA_LIMIT') AND v_visa THEN
        v_visa_hours  := internal.compliance_rule_param_num(v_rules, 'V8_STUDENT_VISA_LIMIT', 'max_hours');
        v_visa_window := internal.compliance_rule_param_int(v_rules, 'V8_STUDENT_VISA_LIMIT', 'window_days');
        v_tier        := internal.compliance_rule_tier(v_rules, 'V8_STUDENT_VISA_LIMIT');
        FOR v_win IN
            SELECT w.w_end - (v_visa_window - 1) AS w_start, w.w_end, SUM(s.worked_minutes) / 60.0 AS hours
              FROM (SELECT g::date AS w_end FROM generate_series(v_cand.shift_date, v_cand.shift_date + (v_visa_window - 1), interval '1 day') g) w
              JOIN internal.eba_shifts(p_shifts) s ON s.shift_date BETWEEN w.w_end - (v_visa_window - 1) AND w.w_end
             GROUP BY w.w_end
            HAVING SUM(s.worked_minutes) / 60.0 > v_visa_hours
             ORDER BY 3 DESC, w.w_end
             LIMIT 1
        LOOP
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_STUDENT_VISA_LIMIT'::text, format('Student Visa %sh Limit', trim_scale(v_visa_hours)), v_tier,
                format('Exceeds %sh visa limit (%sh)', trim_scale(v_visa_hours), round(v_win.hours, 1)),
                format('Employee has worked %sh in the %s-day window from %s to %s, exceeding the %s-hour student visa limit (%s).',
                       round(v_win.hours, 1), v_visa_window, to_char(v_win.w_start, 'YYYY-MM-DD'), to_char(v_win.w_end, 'YYYY-MM-DD'),
                       trim_scale(v_visa_hours), internal.compliance_rule_citation(v_rules, 'V8_STUDENT_VISA_LIMIT')),
                jsonb_build_object('total_hours', v_win.hours, 'limit', v_visa_hours, 'window_start', v_win.w_start, 'window_end', v_win.w_end);
        END LOOP;
    END IF;

    -- V8_ORD_HOURS_AVG
    IF internal.compliance_rule_enabled(v_rules, 'V8_ORD_HOURS_AVG') THEN
        v_tier   := internal.compliance_rule_tier(v_rules, 'V8_ORD_HOURS_AVG');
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
            RETURN QUERY SELECT (v_tier <> 'BLOCKING'), 'V8_ORD_HOURS_AVG'::text, 'Ordinary Hours Averaging'::text, v_tier,
                format('Exceeds %sh over the %s-week cycle', trim_scale(v_weeks * v_weekly), v_weeks),
                format('Employee worked %sh in the %s-day window from %s to %s — an average of %sh/week, over the %sh/week ordinary-hours ceiling (%s).',
                       round(v_cycle_hours, 1), v_weeks * 7, to_char(v_cycle_start, 'YYYY-MM-DD'),
                       to_char(v_cycle_start + v_weeks * 7 - 1, 'YYYY-MM-DD'), round(v_cycle_hours / v_weeks, 1), trim_scale(v_weekly),
                       internal.compliance_rule_citation_variant(
                           v_rules, 'V8_ORD_HOURS_AVG',
                           CASE WHEN v_ft_sec THEN 'security' ELSE NULL END)),
                jsonb_build_object('total_hours', v_cycle_hours, 'limit', v_weeks * v_weekly, 'average', v_cycle_hours / v_weeks,
                                   'window_days', v_weeks * 7, 'cycle_start', v_cycle_start, 'cycle_end', v_cycle_start + v_weeks * 7 - 1);
        END IF;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.shift_day_typed_shortfall(
    p_shift_date               date,
    p_start_time               time without time zone,
    p_end_time                 time without time zone,
    p_unpaid_break_minutes     integer,
    p_target_employment_type   text,
    p_target_requires_flexible boolean,
    p_is_training              boolean,
    p_role_id                  uuid,
    p_jurisdiction             text,
    p_rules                    jsonb
)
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
    v_ph_blocks   boolean;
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

    PERFORM internal.compliance_require_rules(p_rules, ARRAY['SHAPE_MIN_ENGAGEMENT', 'SHAPE_MIN_ENGAGEMENT_PH']);
    v_ph_blocks  := internal.compliance_rule_blocks(p_rules, 'SHAPE_MIN_ENGAGEMENT_PH');
    v_eng_blocks := internal.compliance_rule_blocks(p_rules, 'SHAPE_MIN_ENGAGEMENT');

    IF NOT v_ph_blocks AND NOT v_eng_blocks THEN
        RETURN NULL;
    END IF;

    IF v_ph_blocks THEN
        v_ph_min := internal.compliance_rule_param_int(p_rules, 'SHAPE_MIN_ENGAGEMENT_PH', 'min_minutes');
    END IF;
    IF v_eng_blocks THEN
        v_sunday_min := internal.compliance_rule_param_int(p_rules, 'SHAPE_MIN_ENGAGEMENT', 'sunday_minutes');
    END IF;

    v_is_ph := EXISTS (
        SELECT 1 FROM public.public_holidays ph
        WHERE ph.holiday_date = p_shift_date AND ph.jurisdiction = ANY (public.jurisdiction_lineage(p_jurisdiction))
    );

    IF v_ph_blocks AND NOT v_is_ph THEN
        v_horizon := public.public_holiday_calendar_horizon(p_jurisdiction);
        IF v_horizon IS NULL OR p_shift_date > v_horizon THEN
            RAISE EXCEPTION
                'The % public holiday calendar only reaches %, so a shift on % cannot be classified. Extend public_holidays before rostering past the horizon — treating an uncovered date as "not a public holiday" would silently stop enforcing % past the calendar horizon.',
                p_jurisdiction, COALESCE(v_horizon::text, '(empty)'), p_shift_date,
                internal.compliance_rule_citation(p_rules, 'SHAPE_MIN_ENGAGEMENT_PH')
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

    IF v_ph_blocks AND v_is_ph AND v_net < v_ph_min THEN
        RETURN format(
            'SHAPE_MIN_ENGAGEMENT_PH: a shift on a public holiday must be at least %s hours (%s); this one provides %s minutes of net working time.',
            trim_scale(round(v_ph_min / 60.0, 2)), internal.compliance_rule_citation(p_rules, 'SHAPE_MIN_ENGAGEMENT_PH'), v_net
        );
    END IF;

    IF v_eng_blocks
       AND v_is_sunday
       AND NOT (p_target_employment_type = 'PT' AND NOT COALESCE(p_target_requires_flexible, false))
       AND NOT COALESCE(p_is_training, false)
       AND v_net < v_sunday_min
    THEN
        RETURN format(
            'SHAPE_MIN_ENGAGEMENT: a Sunday engagement must be at least %s hours (%s); this one provides %s minutes of net working time.',
            trim_scale(round(v_sunday_min / 60.0, 2)), internal.compliance_rule_citation(p_rules, 'SHAPE_MIN_ENGAGEMENT'), v_net
        );
    END IF;

    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION internal.trg_toil_leave_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
    v_minutes integer;
    v_start   date;
    v_balance integer;
    v_held    integer;
BEGIN
    IF NEW.leave_type IS DISTINCT FROM 'toil' OR NEW.status NOT IN ('pending', 'approved') THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND OLD.leave_type = NEW.leave_type
       AND OLD.status = NEW.status
       AND OLD.requested_hours IS NOT DISTINCT FROM NEW.requested_hours
       AND OLD.start_date IS NOT DISTINCT FROM NEW.start_date THEN
        RETURN NEW;
    END IF;

    v_minutes := round(coalesce(NEW.requested_hours, 0) * 60)::integer;
    IF v_minutes <= 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = 'Enter how many hours of time in lieu to take.';
    END IF;

    v_start := (NEW.start_date AT TIME ZONE 'UTC')::date;
    PERFORM internal.toil_lock(NEW.employee_id);

    IF internal.toil_active_eligible_contract(NEW.employee_id, v_start) IS NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = 'Time in lieu is only available on a salaried full-time or part-time contract.',
            HINT    = 'Overtime on an award or enterprise-agreement contract is paid rather than taken as time off in lieu.';
    END IF;

    v_balance := internal.toil_balance(NEW.employee_id);
    IF NEW.status = 'approved' THEN
        -- Whatever this request already drew (hours edited after approval) is
        -- back in the pool for the check.
        v_balance := v_balance - coalesce(
            (SELECT sum(tl.minutes) FROM public.toil_ledger tl WHERE tl.leave_request_id = NEW.id), 0);
        IF v_minutes > v_balance THEN
            RAISE EXCEPTION USING
                ERRCODE = 'check_violation',
                MESSAGE = format('Only %s of time in lieu is left; %s is requested. Time in lieu cannot be taken before it is earned.',
                                 internal.toil_fmt(greatest(v_balance, 0)), internal.toil_fmt(v_minutes));
        END IF;
    ELSE
        v_held := internal.toil_held(NEW.employee_id, NEW.id);
        IF v_minutes > v_balance - v_held THEN
            RAISE EXCEPTION USING
                ERRCODE = 'check_violation',
                MESSAGE = format('Only %s of time in lieu is available (%s balance, %s held by other requests); %s is requested.',
                                 internal.toil_fmt(greatest(v_balance - v_held, 0)), internal.toil_fmt(v_balance),
                                 internal.toil_fmt(v_held), internal.toil_fmt(v_minutes));
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_leave_type_eligibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'hr'
AS $function$
DECLARE
  v_all_casual boolean;
BEGIN
  IF NEW.status NOT IN ('pending', 'approved') THEN
    RETURN NEW;
  END IF;

  IF NEW.leave_type NOT IN ('annual', 'personal', 'parental', 'supporting_carer',
                            'jury_duty', 'religious_cultural', 'gender_affirmation', 'unpaid') THEN
    RETURN NEW;
  END IF;

  SELECT bool_and(lower(coalesce(uc.employment_status::text, '')) LIKE '%casual%')
    INTO v_all_casual
  FROM hr.user_contracts uc
  WHERE uc.user_id = NEW.employee_id
    AND uc.status = 'Active';

  IF coalesce(v_all_casual, false) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = format('%s leave is not available to casual Team Members.', NEW.leave_type),
      HINT    = 'Casuals may take FDV, unpaid carer''s, unpaid compassionate, community service or long service leave.';
  END IF;

  RETURN NEW;
END;
$function$;
