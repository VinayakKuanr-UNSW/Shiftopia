-- Compliance Phase 2, step 4: the shape backstop reads the organization's rule set.
--
-- CHECK constraints cannot read a table, so the ICC-valued ones on `shifts`
-- and `template_shifts` move into one BEFORE trigger, public.fn_shift_shape_guard,
-- which resolves the set for the row's organization and date. The two
-- predicates behind the backstop take the set as an argument:
--   public.shift_break_window_breach  (meal break threshold, length, increments)
--   public.shift_day_typed_shortfall  (Sunday and public-holiday floors)
-- and their callers (fn_shift_shape_day_typed_guard,
-- apply_template_to_date_range_v2) pass it.
--
-- DELIBERATELY WEAKER THAN THE APPLICATION LAYER, as the CHECKs were. A
-- backstop that refuses a shift the application accepts is an outage, so this
-- is a port, not a strengthening: every predicate is the CHECK's, with its
-- number read from the set.
--
-- WHAT IT DOES NOT CARRY, AND WHY: the row-level guard does not resolve the
-- role or the calendar, as the CHECKs could not. Where the application's
-- answer depends on them it takes the loosest value the set allows:
--   max duration   GREATEST(max_minutes, security_max_minutes)
--   floor          LEAST(standard, Sunday, training, public-holiday minimums)
--   meal ceiling   GREATEST(max_minutes, ft_security_max_minutes)
--   unpaid total   0 is accepted against any window (security's break is paid)
-- The Sunday and public-holiday minimums stay in the day-typed trigger, which
-- does read the calendar and the role.
--
-- Kept as CHECKs (platform invariants, no number in them):
--   shifts_shape_valid_range, shifts_shape_break_within_shift.
--
-- Differences from the CHECKs, both deliberate:
--   - An UPDATE that changes none of the shape columns is not re-checked. A
--     CHECK re-checks every row it touches; under a constant set that changes
--     nothing, and under a changed set it would refuse a status change on a
--     shift built under the old one.
--   - Triggers do not run under session_replication_role = replica; CHECKs do.
--     Seed loads and replica-mode fixtures skip these rules (plan, Risks).
-- The trigger raises SQLSTATE 23514 with the old constraint name, so a caller
-- that reads either sees what it saw before.
--
-- A template has no date: its rows answer to the set in force today, and each
-- shift stamped from it answers to the set on its own date.
--
-- Requires 20261204140000_compliance_rule_sets.sql and
-- 20261204150000_eba_evaluate_reads_rule_set.sql (compliance_require_rules).

ALTER TABLE public.shifts
    DROP CONSTRAINT shifts_shape_ft_min_day,
    DROP CONSTRAINT shifts_shape_max_duration,
    DROP CONSTRAINT shifts_shape_min_engagement_floor,
    DROP CONSTRAINT shifts_shape_pt_min_engagement,
    DROP CONSTRAINT shifts_shape_rest_pause,
    DROP CONSTRAINT shifts_shape_rest_pause_increment,
    DROP CONSTRAINT shifts_shape_break_window;

ALTER TABLE public.template_shifts
    DROP CONSTRAINT template_shifts_break_window,
    DROP CONSTRAINT template_shifts_rest_pause_increment;

-- ── The meal-break window ───────────────────────────────────────────────────
-- Live definitions (2026-12-04): the five-argument wrapper (md5 44fe5101…) and
-- the six-argument body (md5 f482f8dd…). Both are replaced by one function that
-- takes the set; their only callers were the two CHECKs dropped above and
-- apply_template_to_date_range_v2 (replaced below).

DROP FUNCTION public.shift_break_window_breach(time, time, integer, time, time);
DROP FUNCTION public.shift_break_window_breach(time, time, integer, time, time, jsonb);

CREATE FUNCTION public.shift_break_window_breach(
    p_start_time    time,
    p_end_time      time,
    p_unpaid_break  integer,
    p_break_start   time,
    p_break_end     time,
    p_unpaid_breaks jsonb,
    p_rules         jsonb
)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_gross     integer;
  v_breaks    jsonb;
  v_elem      jsonb;
  v_s_txt     text;
  v_e_txt     text;
  v_b_start   time;
  v_b_end     time;
  v_dur       integer;
  v_from      integer;
  v_to        integer;
  v_prev_to   integer := 0;
  v_total_dur integer := 0;
  v_threshold integer;
  v_min       integer;
  v_max       integer;
  v_step      integer;
  v_cite      text;
BEGIN
  IF p_start_time IS NULL OR p_end_time IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM internal.compliance_require_rules(p_rules,
      ARRAY['SHAPE_MEAL_BREAK', 'SHAPE_MEAL_BREAK_CEILING', 'SHAPE_BREAK_WINDOW']);
  v_threshold := internal.compliance_rule_param_int(p_rules, 'SHAPE_MEAL_BREAK', 'threshold_minutes');
  v_min       := internal.compliance_rule_param_int(p_rules, 'SHAPE_MEAL_BREAK', 'min_minutes');
  -- Role-blind: the longer of the two ceilings (FT security's is the shorter).
  v_max       := GREATEST(internal.compliance_rule_param_int(p_rules, 'SHAPE_MEAL_BREAK_CEILING', 'max_minutes'),
                          internal.compliance_rule_param_int(p_rules, 'SHAPE_MEAL_BREAK_CEILING', 'ft_security_max_minutes'));
  v_step      := internal.compliance_rule_param_int(p_rules, 'SHAPE_BREAK_WINDOW', 'increment_minutes');
  v_cite      := internal.compliance_rule_citation(p_rules, 'SHAPE_MEAL_BREAK');

  v_gross := public.shift_net_minutes(p_start_time, p_end_time, 0);

  IF p_unpaid_breaks IS NOT NULL
     AND jsonb_typeof(p_unpaid_breaks) = 'array'
     AND jsonb_array_length(p_unpaid_breaks) > 0 THEN
    v_breaks := p_unpaid_breaks;
  ELSIF (p_break_start IS NULL) <> (p_break_end IS NULL) THEN
    RETURN 'A meal break needs both a start and an end time.';
  ELSIF p_break_start IS NOT NULL AND p_break_end IS NOT NULL THEN
    v_breaks := jsonb_build_array(
      jsonb_build_object(
        'start', to_char(p_break_start, 'HH24:MI'),
        'end',   to_char(p_break_end, 'HH24:MI')
      )
    );
  ELSE
    v_breaks := '[]'::jsonb;
  END IF;

  IF jsonb_array_length(v_breaks) = 0 THEN
    IF COALESCE(p_unpaid_break, 0) > 0 THEN
      RETURN 'An unpaid break needs its start and end time — pay depends on when it is taken.';
    END IF;
    IF v_gross > v_threshold THEN
      RETURN format('A shift longer than %s hours needs a meal break of %s to %s minutes, with its start and end time (%s).',
                    trim_scale(round(v_threshold / 60.0, 2)), v_min, v_max, v_cite);
    END IF;
    RETURN NULL;
  END IF;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_breaks)
  LOOP
    v_s_txt := NULLIF(btrim(COALESCE(v_elem->>'start', '')), '');
    v_e_txt := NULLIF(btrim(COALESCE(v_elem->>'end', '')), '');
    IF v_s_txt IS NULL OR v_e_txt IS NULL THEN
      RETURN 'A meal break needs both a start and an end time.';
    END IF;

    BEGIN
      v_b_start := v_s_txt::time;
      v_b_end   := v_e_txt::time;
    EXCEPTION WHEN OTHERS THEN
      RETURN 'Invalid break time format.';
    END;

    v_dur  := public.shift_minutes_after_start(v_b_start, v_b_end);
    v_from := public.shift_minutes_after_start(p_start_time, v_b_start);
    v_to   := public.shift_minutes_after_start(p_start_time, v_b_end);

    IF v_dur <= 0 OR v_from <= 0 OR (v_from + v_dur) <> v_to OR v_to >= v_gross THEN
      RETURN 'The meal break must start after the shift starts and end before it finishes.';
    END IF;

    IF v_from <= v_prev_to THEN
      RETURN 'Multiple unpaid breaks must be in chronological order and cannot overlap or touch.';
    END IF;

    IF v_dur NOT BETWEEN v_min AND v_max THEN
      RETURN format('A meal break must be %s to %s minutes long (%s).', v_min, v_max, v_cite);
    END IF;

    IF (v_dur % v_step) <> 0 THEN
      RETURN format('Unpaid break duration must be in %s-minute increments.', v_step);
    END IF;

    v_prev_to   := v_to;
    v_total_dur := v_total_dur + v_dur;
  END LOOP;

  IF COALESCE(p_unpaid_break, 0) NOT IN (0, v_total_dur) THEN
    RETURN 'The unpaid break must equal the meal-break window total, or be 0 where the meal break is paid.';
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.shift_break_window_breach(time, time, integer, time, time, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shift_break_window_breach(time, time, integer, time, time, jsonb, jsonb) TO authenticated, service_role;

-- ── The Sunday and public-holiday floors ────────────────────────────────────
-- Live definition (2026-12-04, md5 8d7bfb9e…). Only the two 240s, their
-- citations and the set argument change.

DROP FUNCTION public.shift_day_typed_shortfall(date, time, time, integer, text, boolean, boolean, uuid, text);

CREATE FUNCTION public.shift_day_typed_shortfall(p_shift_date date, p_start_time time without time zone, p_end_time time without time zone, p_unpaid_break_minutes integer, p_target_employment_type text, p_target_requires_flexible boolean, p_is_training boolean, p_role_id uuid, p_jurisdiction text, p_rules jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_is_security boolean;
    v_net         integer;
    v_is_ph       boolean;
    v_is_sunday   boolean;
    v_horizon     date;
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
    v_ph_min     := internal.compliance_rule_param_int(p_rules, 'SHAPE_MIN_ENGAGEMENT_PH', 'min_minutes');
    v_sunday_min := internal.compliance_rule_param_int(p_rules, 'SHAPE_MIN_ENGAGEMENT', 'sunday_minutes');

    v_is_ph := EXISTS (
        SELECT 1 FROM public.public_holidays ph
        WHERE ph.holiday_date = p_shift_date AND ph.jurisdiction = ANY (public.jurisdiction_lineage(p_jurisdiction))
    );

    IF NOT v_is_ph THEN
        v_horizon := public.public_holiday_calendar_horizon(p_jurisdiction);
        IF v_horizon IS NULL OR p_shift_date > v_horizon THEN
            RAISE EXCEPTION
                'The % public holiday calendar only reaches %, so a shift on % cannot be classified. Extend public_holidays before rostering past the horizon — treating an uncovered date as "not a public holiday" is how cl 56.2 silently stopped applying to an entire year once before.',
                p_jurisdiction, COALESCE(v_horizon::text, '(empty)'), p_shift_date
                USING ERRCODE = '23514';
        END IF;
    END IF;

    v_is_sunday := EXTRACT(DOW FROM p_shift_date) = 0;

    IF NOT v_is_ph AND NOT v_is_sunday THEN
        RETURN NULL;
    END IF;

    v_is_security := public.shift_is_security_role(p_role_id);
    v_net := public.shift_net_minutes(
        p_start_time,
        p_end_time,
        CASE WHEN v_is_security THEN 0 ELSE COALESCE(p_unpaid_break_minutes, 0) END
    );

    IF v_is_ph AND v_net < v_ph_min THEN
        RETURN format(
            'SHAPE_MIN_ENGAGEMENT_PH: a shift on a public holiday must be at least %s hours (%s); this one provides %s minutes of net working time.',
            trim_scale(round(v_ph_min / 60.0, 2)), internal.compliance_rule_citation(p_rules, 'SHAPE_MIN_ENGAGEMENT_PH'), v_net
        );
    END IF;

    IF v_is_sunday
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

REVOKE ALL ON FUNCTION public.shift_day_typed_shortfall(date, time, time, integer, text, boolean, boolean, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shift_day_typed_shortfall(date, time, time, integer, text, boolean, boolean, uuid, text, jsonb) TO authenticated, service_role;

-- Live definition (2026-12-04, md5 265cb6b4…); now passes the set. The
-- trigger and its column list are unchanged.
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
        internal.compliance_rule_set_for(NEW.organization_id, NEW.shift_date)
    );

    IF v_breach IS NOT NULL THEN
        RAISE EXCEPTION '%', v_breach USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$function$;

-- ── The row-level guard that replaces the CHECKs ────────────────────────────
-- SECURITY DEFINER: a template row's organization is three RLS-protected
-- tables away, like the other template trigger functions. A trigger function
-- cannot be called as an RPC; EXECUTE is still revoked from PUBLIC and anon.
CREATE FUNCTION public.fn_shift_shape_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_table  text := TG_TABLE_NAME;
    v_org    uuid;
    v_date   date;
    v_rules  jsonb;
    v_breach text;
    v_net    integer;
    v_limit  integer;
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
                NEW.target_requires_flexible, NEW.shift_date, NEW.organization_id)
               IS NOT DISTINCT FROM
               (OLD.start_time, OLD.end_time, OLD.unpaid_break_minutes, OLD.paid_break_minutes,
                OLD.break_start, OLD.break_end, OLD.unpaid_breaks, OLD.target_employment_type,
                OLD.target_requires_flexible, OLD.shift_date, OLD.organization_id) THEN
            RETURN NEW;
        END IF;
        v_org  := NEW.organization_id;
        v_date := NEW.shift_date;
    END IF;

    v_rules := internal.compliance_rule_set_for(v_org, v_date);
    PERFORM internal.compliance_require_rules(v_rules,
        ARRAY['SHAPE_FT_MIN_DAY', 'SHAPE_MAX_DURATION', 'SHAPE_MIN_ENGAGEMENT', 'SHAPE_MIN_ENGAGEMENT_PH',
              'SHAPE_REST_PAUSE_INCREMENT', 'SHAPE_REST_PAUSE_1', 'SHAPE_REST_PAUSE_2']);

    -- was <table>_rest_pause_increment
    v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_REST_PAUSE_INCREMENT', 'increment_minutes');
    IF COALESCE(NEW.paid_break_minutes, 0) % v_limit <> 0 THEN
        RAISE EXCEPTION 'Paid rest pauses are rostered in %-minute increments (%); this shift has % minutes.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_REST_PAUSE_INCREMENT'), COALESCE(NEW.paid_break_minutes, 0)
            USING ERRCODE = '23514',
                  CONSTRAINT = CASE WHEN v_table = 'template_shifts' THEN 'template_shifts_rest_pause_increment'
                                    ELSE 'shifts_shape_rest_pause_increment' END;
    END IF;

    -- was <table>_break_window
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

    -- was shifts_shape_ft_min_day
    v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_FT_MIN_DAY', 'min_minutes');
    IF NEW.target_employment_type = 'FT' AND v_net < v_limit THEN
        RAISE EXCEPTION 'A full-time shift must be at least % minutes of net working time (%); this one provides %.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_FT_MIN_DAY'), v_net
            USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_ft_min_day';
    END IF;

    -- was shifts_shape_max_duration; role-blind, so the longer of the two caps.
    v_limit := GREATEST(internal.compliance_rule_param_int(v_rules, 'SHAPE_MAX_DURATION', 'max_minutes'),
                        internal.compliance_rule_param_int(v_rules, 'SHAPE_MAX_DURATION', 'security_max_minutes'));
    IF v_net > v_limit THEN
        RAISE EXCEPTION 'A shift may be at most % minutes of net working time (%); this one provides %.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MAX_DURATION'), v_net
            USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_max_duration';
    END IF;

    -- was shifts_shape_min_engagement_floor; date- and training-blind, so the
    -- shortest minimum any non-full-time shift can have.
    v_limit := LEAST(internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'standard_minutes'),
                     internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'sunday_minutes'),
                     internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'training_minutes'),
                     internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT_PH', 'min_minutes'));
    IF NEW.target_employment_type <> 'FT' AND v_net < v_limit THEN
        RAISE EXCEPTION 'A shift must be at least % minutes of net working time (%); this one provides %.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MIN_ENGAGEMENT'), v_net
            USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_min_engagement_floor';
    END IF;

    -- was shifts_shape_pt_min_engagement: plain part-time needs neither the
    -- calendar nor the training flag, so it is carried exactly.
    v_limit := internal.compliance_rule_param_int(v_rules, 'SHAPE_MIN_ENGAGEMENT', 'standard_minutes');
    IF NEW.target_employment_type = 'PT' AND NOT NEW.target_requires_flexible AND v_net < v_limit THEN
        RAISE EXCEPTION 'A part-time engagement must be at least % minutes of net working time (%); this one provides %.',
            v_limit, internal.compliance_rule_citation(v_rules, 'SHAPE_MIN_ENGAGEMENT'), v_net
            USING ERRCODE = '23514', CONSTRAINT = 'shifts_shape_pt_min_engagement';
    END IF;

    -- was shifts_shape_rest_pause: one pause from the first threshold, the
    -- combined total from the second.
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

-- Named to fire after every BEFORE trigger that fills in shape columns
-- (trg_00_sync_unpaid_breaks, trg_shift_employment_target_1_resolve, …):
-- row-level BEFORE triggers fire in name order, and the CHECKs saw the final row.
CREATE TRIGGER trg_zz_shift_shape_guard
    BEFORE INSERT OR UPDATE ON public.shifts
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_shape_guard();

CREATE TRIGGER trg_zz_template_shift_shape_guard
    BEFORE INSERT OR UPDATE ON public.template_shifts
    FOR EACH ROW EXECUTE FUNCTION public.fn_shift_shape_guard();

-- ── Template apply ──────────────────────────────────────────────────────────
-- Live definition (2026-12-04, md5 30dd1ab2…); resolves the set per date and
-- passes it to the two predicates. CREATE OR REPLACE keeps its ACL.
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
                -- The template's own sub-department: the list subgroup it holds.
                -- Another one: that sub-department's subgroup of the same (current)
                -- name, or NULL when its list has none (only an Administrator adds).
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
                            -- The set in force for the template's organization on this date.
                            v_rules := internal.compliance_rule_set_for(v_template.organization_id, v_curr_date);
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
