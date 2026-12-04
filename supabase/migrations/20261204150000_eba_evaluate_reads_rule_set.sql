-- Compliance Phase 2, step 3: the SQL core reads the organization's rule set.
--
-- internal.eba_evaluate took every threshold as a literal (600 / 480 rest,
-- 720 daily, 2 engagements, 180 floors, 720 spreads, 180 split gap, 300 / 30
-- meal, 20 in 28, streak 10, 48h in 14 days, 38 / 42 weekly over 4 / 8 weeks)
-- and named ICC's clauses in its messages. It now reads them from p_params,
-- the rule set in the shape internal.compliance_rule_set_for returns, and its
-- messages cite the set.
--
-- p_params NULL resolves the set inside the function from
-- p_facts->>'organization_id' and the candidate's date. It never means "use
-- literals": no organization, no mapping, or a missing rule or key raises.
--
-- internal.eba_check_assignment resolves the set for the shift's organization
-- (else the governing contract's) on the shift's date and passes it on.
--
-- Like the TS config builders, a set that disables one of these rules or
-- changes its tier is refused: no engine honours either until Phase 3.
--
-- Base definitions: live pg_get_functiondef on 2026-12-04,
--   internal.eba_evaluate(jsonb,jsonb)               md5 9fc1d47c…
--   internal.eba_check_assignment(uuid,uuid,date,…)  md5 9779c230…
-- The only changes are the parameter reads, the citations, the set guard and
-- (in eba_check_assignment) the resolution. Verdicts under ICC's set are
-- unchanged: the 47-scenario parity key passes before and after.
--
-- The two-argument eba_evaluate is dropped, not overloaded: a three-argument
-- version with a default beside it would make every two-argument call
-- ambiguous. Its only caller is internal.eba_check_assignment (replaced below).
--
-- Requires 20261204140000_compliance_rule_sets.sql.

-- Every SQL engine refuses a rule set it cannot honour yet: one whose rules it
-- reads are absent, disabled, or on another tier. One pass finds the first such
-- rule; the per-rule helpers then raise the precise error for it.
CREATE OR REPLACE FUNCTION internal.compliance_require_rules(
    p_rules    jsonb,
    p_blocking text[],
    p_warning  text[] DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_rule text;
BEGIN
    SELECT g.id INTO v_rule
      FROM unnest(p_blocking || p_warning) WITH ORDINALITY g(id, n)
     WHERE (p_rules -> g.id ->> 'enabled') IS DISTINCT FROM 'true'
        OR (p_rules -> g.id ->> 'tier')
           IS DISTINCT FROM (CASE WHEN g.id = ANY (p_warning) THEN 'WARNING' ELSE 'BLOCKING' END)
     ORDER BY g.n
     LIMIT 1;

    IF v_rule IS NULL THEN
        RETURN;
    END IF;
    IF NOT internal.compliance_rule_enabled(p_rules, v_rule) THEN
        RAISE EXCEPTION 'Compliance rule set disables %; disabling a rule is not supported yet', v_rule
            USING ERRCODE = '0A000';
    END IF;
    PERFORM internal.compliance_rule_tier(p_rules, v_rule);
    RAISE EXCEPTION 'Compliance rule set changes the tier of %; changing a rule''s tier is not supported yet', v_rule
        USING ERRCODE = '0A000';
END;
$$;

REVOKE ALL ON FUNCTION internal.compliance_require_rules(jsonb, text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_require_rules(jsonb, text[], text[]) TO authenticated, service_role;

DROP FUNCTION internal.eba_evaluate(jsonb, jsonb);

CREATE FUNCTION internal.eba_evaluate(p_facts jsonb, p_shifts jsonb, p_params jsonb DEFAULT NULL)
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
                        internal.compliance_rule_set_for(NULLIF(p_facts->>'organization_id', '')::uuid, v_cand.shift_date));

    -- Phase 2 reads parameters and citations only; refuse what it cannot honour.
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

    -- V8_MIN_REST_GAP — cross-day pairs only; the reduced break by written
    -- agreement, or the multi-hire minimum when either side is multi-hire.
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

    -- V8_MAX_DAILY_HOURS — net of the unpaid meal break, keyed on start date.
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

    -- V8_MAX_DAILY_ENGAGEMENTS — casual only; training is exempt.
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

    -- ── Rules about a day worked in more than one part ──────────────────────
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
        -- V8_SPLIT_SHIFT_SPREAD — PT/flexi, spread EXCLUDING meal and rest breaks.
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

        -- V8_SPLIT_SHIFT (WARNING) — the gap between the parts.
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

        -- V8_CASUAL_SECURITY_SPREAD / _ENGAGEMENT — spread GROSS, each part at least the floor.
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

        -- V8_DAILY_MEAL_BREAK — per DAY: more than the threshold worked needs one
        -- unbroken interval of the minimum, inside an engagement or between two.
        -- Security's break is paid; the set cites that under SHAPE_SECURITY_PAID_BREAK.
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

    -- V8_20_IN_28 — at most N workdays in any window; an overnight shift works
    -- its finishing day too.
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

    -- V8_STREAK_LIMIT — flexible part-time, at most N consecutive days.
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

    -- V8_STUDENT_VISA_LIMIT — hours per rolling window.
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

    -- V8_ORD_HOURS_AVG — the declared, anchored cycle (the contract's
    -- cycle_weeks fact overrides the set's); full-time security run the set's
    -- security cycle and weekly limit.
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

-- DROP + CREATE resets the ACL to Supabase's defaults; restore the live one
-- (postgres, service_role).
REVOKE ALL ON FUNCTION internal.eba_evaluate(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.eba_evaluate(jsonb, jsonb, jsonb) TO service_role;

-- internal.eba_check_assignment: the live definition, resolving the set and
-- passing it on. CREATE OR REPLACE keeps its ACL (postgres, service_role).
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

    -- The rule set in force for the shift's organization on its date (else the
    -- governing contract's organization, for a shift not yet saved). Raises when
    -- there is none: a missing rule set is never replaced by literals.
    v_rules := internal.compliance_rule_set_for(COALESCE(v_shift.organization_id, v_contract.organization_id), v_date);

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
