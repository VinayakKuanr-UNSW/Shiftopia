-- Venue time everywhere: the last hardcoded 'Australia/Sydney' in SQL goes
-- (docs/architecture/multi-organization.md §10, V7 → §12).
--
-- Why: 20261128002929_venue_timezones made a shift's zone its organization's and
-- "today" the venue's date, but deferred the functions below (V7). With a venue
-- outside Sydney's zone (BCEC Brisbane; the test fixture's Perth) they read the
-- venue's wall clock as Sydney's: a template applied in Perth at 9 am skipped that
-- morning's 10 am shift as already started; roster-day and fairness "today" were
-- Sydney's; TOIL snapped a Perth punch to a Sydney minute.
--
-- What changes:
--   1. shifts.timezone is NOT NULL (every row already has its organization's zone).
--      The column default stays, for replica-mode test inserts only; so every
--      COALESCE(timezone, 'Australia/Sydney') fallback (~37, in 21 functions and
--      v_shift_assignment_episodes) is dead and becomes the shift's own zone.
--   2. TOIL: toil_snap_minute_of_day / toil_billable_net_minutes take the shift's
--      zone; toil_today(employee) is the employee's venue date. Old signatures dropped.
--   3. "Today" = organization_today(org): add/delete/rename_roster_subgroup_*,
--      preview_template_application; apply_template_to_date_range_v2 reads template
--      times in the venue's zone; recompute_casual_fairness defaults to the venue's
--      date; run_casual_fairness_nightly prunes by each venue's date.
--   4. sm_create_shift no longer sends a zone (the trigger sets the organization's).
--
-- Functions regenerated from LIVE pg_get_functiondef with exact replacements
-- (build script kept with the agent's scratch files); existing grants are kept by
-- CREATE OR REPLACE. No price changes: pricing functions are untouched.


-- ── 1. A shift always has a zone ────────────────────────────────────────────
-- Every row has one (trg_01_shift_timezone_from_organization). The default stays,
-- for trigger-less (replica-mode) test inserts only.
ALTER TABLE public.shifts ALTER COLUMN timezone SET NOT NULL;

-- ── 2. TOIL: the shift's zone for its wall clock, the employee's venue for today ─
CREATE OR REPLACE FUNCTION internal.toil_snap_minute_of_day(p_ts timestamp with time zone, p_timezone text)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
    SELECT CASE WHEN p_ts IS NULL THEN NULL ELSE
        ((extract(hour FROM l)::integer * 60
          + (round((extract(minute FROM l)::numeric
                    + floor(extract(second FROM l))::numeric / 60) / 15) * 15)::integer) % 1440)
    END
    FROM (SELECT p_ts AT TIME ZONE p_timezone AS l) x;
$function$
;

CREATE OR REPLACE FUNCTION internal.toil_billable_net_minutes(p_manual_start time without time zone, p_manual_end time without time zone, p_actual_start timestamp with time zone, p_actual_end timestamp with time zone, p_shift_date date, p_sched_start time without time zone, p_sched_end time without time zone, p_ts_unpaid_break integer, p_shift_unpaid_break integer, p_timezone text, p_now timestamp with time zone DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'internal'
AS $function$
DECLARE
    v_finished    boolean;
    v_sched_start timestamptz;
    v_sched_end   timestamptz;
    v_start       integer;
    v_end         integer;
    v_diff        integer;
BEGIN
    -- `isShiftFinished`: a clock-out always means finished; otherwise once the
    -- scheduled end has passed (an end at/before the start is the next day).
    -- The schedule is the venue's wall clock: p_timezone is the shift's zone.
    IF p_actual_end IS NOT NULL THEN
        v_finished := true;
    ELSIF p_sched_end IS NULL OR p_shift_date IS NULL THEN
        v_finished := false;
    ELSE
        v_sched_start := (p_shift_date + coalesce(p_sched_start, time '00:00')) AT TIME ZONE p_timezone;
        v_sched_end   := (p_shift_date + p_sched_end) AT TIME ZONE p_timezone;
        IF v_sched_end <= v_sched_start THEN
            v_sched_end := v_sched_end + interval '1 day';
        END IF;
        v_finished := p_now >= v_sched_end;
    END IF;

    v_start := CASE
        WHEN p_manual_start IS NOT NULL
            THEN extract(hour FROM p_manual_start)::integer * 60 + extract(minute FROM p_manual_start)::integer
        WHEN v_finished THEN internal.toil_snap_minute_of_day(p_actual_start, p_timezone)
    END;
    v_end := CASE
        WHEN p_manual_end IS NOT NULL
            THEN extract(hour FROM p_manual_end)::integer * 60 + extract(minute FROM p_manual_end)::integer
        WHEN v_finished THEN internal.toil_snap_minute_of_day(p_actual_end, p_timezone)
    END;
    IF v_start IS NULL OR v_end IS NULL THEN
        RETURN NULL;
    END IF;

    -- Midnight crossing from the sign of the RESOLVED times, never a stored flag.
    v_diff := v_end - v_start;
    IF v_diff < 0 THEN
        v_diff := v_diff + 1440;
    END IF;
    RETURN greatest(0, v_diff - coalesce(p_ts_unpaid_break, p_shift_unpaid_break, 0));
END;
$function$
;

CREATE OR REPLACE FUNCTION internal.toil_today(p_employee uuid)
 RETURNS date
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
    -- The employee's venue date: the zone of their current contract's organization
    -- (else their latest). NULL for someone with no contract, who has no TOIL.
    SELECT (now() AT TIME ZONE public.organization_timezone(uc.organization_id))::date
      FROM hr.user_contracts uc
     WHERE uc.user_id = p_employee
     ORDER BY (uc.status = 'Active') DESC, uc.start_date DESC NULLS LAST, uc.id
     LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION internal.toil_snap_minute_of_day(timestamp with time zone, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION internal.toil_billable_net_minutes(time without time zone, time without time zone, timestamp with time zone, timestamp with time zone, date, time without time zone, time without time zone, integer, integer, text, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION internal.toil_today(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.toil_eligible_work(p_employee uuid, p_from date, p_to date)
 RETURNS TABLE(shift_id uuid, timesheet_id uuid, user_contract_id uuid, shift_date date, net_minutes integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
    SELECT s.id, b.id, s.user_contract_id, s.shift_date,
           internal.toil_billable_net_minutes(
               b.billable_start, b.billable_end, t.clock_in, t.clock_out,
               s.shift_date, s.start_time, s.end_time,
               COALESCE(b.unpaid_break_minutes, 0), 0, s.timezone)
      FROM public.shifts s
      JOIN public.billables b ON b.shift_id = s.id
      LEFT JOIN public.timesheets t ON t.shift_id = s.id
     WHERE s.assigned_employee_id = p_employee
       AND s.shift_date BETWEEN p_from AND p_to
       AND NOT s.is_cancelled
       AND b.status = 'approved'
       AND s.user_contract_id IS NOT NULL
       AND internal.toil_contract_eligible(s.user_contract_id, s.shift_date);
$function$
;

CREATE OR REPLACE FUNCTION public.fn_billable_defaults_and_lengths()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'hr', 'internal'
AS $function$
DECLARE
  v_shift            public.shifts%ROWTYPE;
  v_ts_id            uuid;
  v_clock_in         timestamptz;
  v_clock_out        timestamptz;
  v_meal_is_paid     boolean := false;
  v_completed_breaks integer := 0;
  v_actual_break_sum integer := NULL;
  v_gross            integer;
  v_net              integer;
BEGIN
  SELECT * INTO v_shift FROM public.shifts WHERE id = NEW.shift_id;
  IF FOUND THEN
    NEW.organization_id := COALESCE(NEW.organization_id, v_shift.organization_id);
    NEW.employee_id     := COALESCE(NEW.employee_id, v_shift.assigned_employee_id);
    IF TG_OP = 'INSERT' THEN
      NEW.paid_break_minutes := COALESCE(NEW.paid_break_minutes, v_shift.paid_break_minutes, 0);
    END IF;
    v_meal_is_paid := EXISTS (
      SELECT 1 FROM hr.roles r
      WHERE r.id = v_shift.role_id
        AND public.role_name_is_security(r.name)
    );
  END IF;

  SELECT t.id, t.clock_in, t.clock_out
    INTO v_ts_id, v_clock_in, v_clock_out
    FROM public.timesheets t
   WHERE t.shift_id = NEW.shift_id;

  IF NEW.timesheet_id IS NULL AND v_ts_id IS NOT NULL THEN
    NEW.timesheet_id := v_ts_id;
  END IF;

  IF v_ts_id IS NOT NULL THEN
    SELECT COUNT(*)::integer, SUM(tb.duration_minutes)::integer
      INTO v_completed_breaks, v_actual_break_sum
      FROM public.timesheet_breaks tb
     WHERE tb.timesheet_id = v_ts_id
       AND tb.break_end IS NOT NULL;
  END IF;

  IF NEW.break_start IS NOT NULL AND NEW.break_end IS NOT NULL THEN
    NEW.unpaid_break_is_manual := true;
    NEW.unpaid_break_minutes := CASE
      WHEN v_meal_is_paid THEN 0
      ELSE public.shift_minutes_after_start(NEW.break_start, NEW.break_end)
    END;

    IF NEW.billable_start IS NOT NULL AND NEW.billable_end IS NOT NULL THEN
      IF public.shift_minutes_after_start(NEW.billable_start, NEW.break_start)
           + public.shift_minutes_after_start(NEW.break_start, NEW.break_end)
           <> public.shift_minutes_after_start(NEW.billable_start, NEW.break_end)
         OR public.shift_minutes_after_start(NEW.billable_start, NEW.break_end)
           > public.shift_net_minutes(NEW.billable_start, NEW.billable_end, 0) THEN
        RAISE EXCEPTION 'Meal break must fall within the billable window (% to %)', NEW.billable_start, NEW.billable_end
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSIF TG_OP = 'INSERT' AND NEW.unpaid_break_minutes IS NOT NULL THEN
    NEW.unpaid_break_is_manual := true;
  ELSIF TG_OP = 'UPDATE'
        AND NEW.unpaid_break_minutes IS DISTINCT FROM OLD.unpaid_break_minutes
        AND NEW.unpaid_break_minutes IS NOT NULL
        AND NOT (OLD.unpaid_break_is_manual = true AND NEW.unpaid_break_is_manual = false) THEN
    NEW.unpaid_break_is_manual := true;
  ELSIF NOT COALESCE(NEW.unpaid_break_is_manual, false) THEN
    IF v_completed_breaks > 0 THEN
      NEW.unpaid_break_minutes := CASE WHEN v_meal_is_paid THEN 0 ELSE v_actual_break_sum END;
    ELSE
      NEW.unpaid_break_minutes := NULL;
    END IF;
  END IF;

  IF NEW.status = 'no_show'::public.timesheet_status
     AND NEW.billable_start IS NULL
     AND NEW.billable_end IS NULL THEN
    NEW.gross_length_minutes := 0;
    NEW.net_length_minutes   := 0;
    NEW.hours_source         := 'no_show';
  ELSIF v_shift.id IS NOT NULL THEN
    v_gross := internal.toil_billable_net_minutes(
      NEW.billable_start, NEW.billable_end,
      v_clock_in, v_clock_out,
      v_shift.shift_date, v_shift.start_time, v_shift.end_time,
      0, 0, v_shift.timezone
    );
    v_net := internal.toil_billable_net_minutes(
      NEW.billable_start, NEW.billable_end,
      v_clock_in, v_clock_out,
      v_shift.shift_date, v_shift.start_time, v_shift.end_time,
      COALESCE(NEW.unpaid_break_minutes, 0), 0, v_shift.timezone
    );
    NEW.gross_length_minutes := v_gross;
    NEW.net_length_minutes   := v_net;
    IF v_net IS NOT NULL THEN
      NEW.hours_source := CASE
        WHEN NEW.billable_start IS NOT NULL OR NEW.billable_end IS NOT NULL THEN 'adjusted'
        ELSE 'actual'
      END;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_toil_balances(p_employee_ids uuid[])
 RETURNS TABLE(employee_id uuid, eligible boolean, balance_minutes integer, held_minutes integer, earned_minutes integer, taken_minutes integer, paid_out_minutes integer, next_expiry_date date, next_expiry_minutes integer, has_history boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
#variable_conflict use_column
DECLARE
    v_today date;
    e       uuid;
BEGIN
    FOREACH e IN ARRAY coalesce(p_employee_ids, '{}'::uuid[]) LOOP
        CONTINUE WHEN e IS NULL OR NOT internal.toil_can_view(e);
        employee_id := e;
        v_today := internal.toil_today(e);
        eligible := internal.toil_active_eligible_contract(e, v_today) IS NOT NULL;
        SELECT coalesce(sum(tl.minutes), 0)::integer,
               coalesce(sum(tl.minutes) FILTER (WHERE tl.entry_type IN ('accrual', 'weekly_topup')
                                                   OR (tl.entry_type = 'adjustment' AND tl.minutes > 0)), 0)::integer,
               coalesce(-sum(tl.minutes) FILTER (WHERE tl.entry_type IN ('taken', 'taken_reversal')), 0)::integer,
               coalesce(-sum(tl.minutes) FILTER (WHERE tl.entry_type IN ('payout', 'expiry_payout', 'termination_payout')), 0)::integer,
               count(*) > 0
          INTO balance_minutes, earned_minutes, taken_minutes, paid_out_minutes, has_history
          FROM public.toil_ledger tl
         WHERE tl.employee_id = e;
        held_minutes := internal.toil_held(e, NULL);
        next_expiry_date := NULL;
        next_expiry_minutes := NULL;
        SELECT l.expires_on, sum(l.remaining)::integer
          INTO next_expiry_date, next_expiry_minutes
          FROM internal.toil_lots(e) l
         WHERE l.remaining > 0
         GROUP BY l.expires_on
         ORDER BY l.expires_on
         LIMIT 1;
        RETURN NEXT;
    END LOOP;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.toil_adjust(p_employee uuid, p_minutes integer, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
    v_today    date := internal.toil_today(p_employee);
    v_balance  integer;
    v_contract uuid;
    v_id       uuid;
BEGIN
    IF NOT internal.toil_can_manage(p_employee) THEN
        RAISE EXCEPTION 'Not authorised to adjust this person''s time in lieu' USING ERRCODE = '42501';
    END IF;
    IF p_minutes IS NULL OR p_minutes = 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'Enter the hours to add or remove.';
    END IF;
    IF length(btrim(coalesce(p_reason, ''))) = 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'Say why the balance is being adjusted.';
    END IF;

    PERFORM internal.toil_lock(p_employee);
    v_balance := internal.toil_balance(p_employee);
    IF v_balance + p_minutes < 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format('That would take the balance below zero (it is %s).', internal.toil_fmt(v_balance));
    END IF;

    v_contract := coalesce(internal.toil_active_eligible_contract(p_employee, v_today),
                           internal.toil_ledger_contract(p_employee));
    IF v_contract IS NULL THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = 'Time in lieu applies only to a salaried full-time or part-time contract.';
    END IF;

    INSERT INTO public.toil_ledger (employee_id, user_contract_id, entry_type, minutes, effective_date, reason)
    VALUES (p_employee, v_contract, 'adjustment', p_minutes, v_today, btrim(p_reason))
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.toil_process_expiries()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
    v_today    date;
    v_written  integer := 0;
    v_balance  integer;
    v_expired  integer;
    v_contract uuid;
    e          uuid;
BEGIN
    FOR e IN SELECT DISTINCT tl.employee_id FROM public.toil_ledger tl LOOP
        PERFORM internal.toil_lock(e);
        v_today := internal.toil_today(e);
        v_balance := internal.toil_balance(e);
        CONTINUE WHEN v_balance <= 0;

        IF internal.toil_active_eligible_contract(e, v_today) IS NULL THEN
            v_contract := internal.toil_ledger_contract(e);
            INSERT INTO public.toil_ledger (employee_id, user_contract_id, entry_type, minutes, effective_date, reason)
            VALUES (e, v_contract, 'termination_payout', -v_balance, v_today,
                    'No current salaried contract — remaining balance paid out');
            v_written := v_written + 1;
            CONTINUE;
        END IF;

        SELECT coalesce(sum(l.remaining), 0)::integer INTO v_expired
          FROM internal.toil_lots(e) l
         WHERE l.expires_on <= v_today;
        IF v_expired > 0 THEN
            INSERT INTO public.toil_ledger (employee_id, user_contract_id, entry_type, minutes, effective_date, reason)
            VALUES (e, coalesce(internal.toil_active_eligible_contract(e, v_today), internal.toil_ledger_contract(e)),
                    'expiry_payout', -v_expired, v_today, 'Not taken within 6 months — paid out');
            v_written := v_written + 1;
        END IF;
    END LOOP;
    RETURN v_written;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.toil_request_payout(p_employee uuid, p_minutes integer, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'internal'
AS $function$
DECLARE
    v_self     boolean := (auth.uid() IS NOT NULL AND auth.uid() = p_employee);
    v_today    date := internal.toil_today(p_employee);
    v_balance  integer;
    v_held     integer;
    v_contract uuid;
    v_id       uuid;
BEGIN
    IF NOT (v_self OR internal.toil_can_manage(p_employee)) THEN
        RAISE EXCEPTION 'Not authorised to pay out this person''s time in lieu' USING ERRCODE = '42501';
    END IF;
    IF p_minutes IS NULL OR p_minutes <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'Enter how many hours to pay out.';
    END IF;

    PERFORM internal.toil_lock(p_employee);
    v_balance := internal.toil_balance(p_employee);
    v_held := internal.toil_held(p_employee, NULL);
    IF p_minutes > v_balance - v_held THEN
        RAISE EXCEPTION USING
            ERRCODE = 'check_violation',
            MESSAGE = format('Only %s can be paid out (%s balance, %s held by pending requests).',
                             internal.toil_fmt(greatest(v_balance - v_held, 0)),
                             internal.toil_fmt(v_balance), internal.toil_fmt(v_held));
    END IF;

    v_contract := coalesce(internal.toil_active_eligible_contract(p_employee, v_today),
                           internal.toil_ledger_contract(p_employee));
    IF v_contract IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'check_violation', MESSAGE = 'There is no time in lieu on record to pay out.';
    END IF;

    INSERT INTO public.toil_ledger (employee_id, user_contract_id, entry_type, minutes, effective_date, reason)
    VALUES (p_employee, v_contract, 'payout', -p_minutes, v_today,
            coalesce(nullif(btrim(p_note), ''),
                     CASE WHEN v_self THEN 'Paid out at the employee''s request' ELSE 'Paid out by a manager' END))
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$function$
;

DROP FUNCTION internal.toil_billable_net_minutes(time without time zone, time without time zone, timestamp with time zone, timestamp with time zone, date, time without time zone, time without time zone, integer, integer, timestamp with time zone);
DROP FUNCTION internal.toil_snap_minute_of_day(timestamp with time zone);
DROP FUNCTION internal.toil_today();

-- ── 3. "Today" is the venue's date ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.add_roster_subgroup_range(p_org_id uuid, p_dept_id uuid, p_sub_dept_id uuid, p_group_external_id text, p_name text, p_start_date date, p_end_date date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_current_date DATE;
    v_roster_id UUID;
    v_roster_group_id UUID;
    v_group_name TEXT;
    v_sort_order INT;
    -- Roster days are the venue's calendar days (organization_today), not the
    -- session's (UTC) CURRENT_DATE.
    v_today DATE;
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_scope('roster.edit', p_org_id, p_dept_id, p_sub_dept_id);
    v_today := public.organization_today(p_org_id);
    -- A day per date in the range is created: refuse a backwards or unbounded one.
    IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
        RAISE EXCEPTION 'The date range is empty or backwards (% to %).', p_start_date, p_end_date
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_end_date - p_start_date + 1 > 366 THEN
        RAISE EXCEPTION 'A sub-group can be added to at most 366 days at once (asked for %).', p_end_date - p_start_date + 1
            USING ERRCODE = 'invalid_parameter_value';
    END IF;
    -- Determine group name and sort order based on external_id
    CASE p_group_external_id
        WHEN 'convention_centre' THEN
            v_group_name := 'Convention Centre';
            v_sort_order := 0;
        WHEN 'exhibition_centre' THEN
            v_group_name := 'Exhibition Centre';
            v_sort_order := 1;
        WHEN 'theatre' THEN
            v_group_name := 'Theatre';
            v_sort_order := 2;
        WHEN 'the_cutaway' THEN
            v_group_name := 'The Cutaway';
            v_sort_order := 3;
        WHEN 'office' THEN
            v_group_name := 'Office';
            v_sort_order := 4;
        ELSE
            RAISE EXCEPTION 'Invalid group external_id: %', p_group_external_id;
    END CASE;

    -- Iterate through dates
    v_current_date := p_start_date;
    WHILE v_current_date <= p_end_date LOOP
        
        -- STRICT LOCK: Skip past dates
        IF v_current_date < v_today THEN
            v_current_date := v_current_date + 1;
            CONTINUE;
        END IF;

        -- 1. Ensure Roster Exists (Idempotent & Scoped)
        IF p_sub_dept_id IS NULL THEN
            SELECT id INTO v_roster_id FROM public.rosters 
            WHERE organization_id = p_org_id 
              AND department_id = p_dept_id
              AND sub_department_id IS NULL
              AND start_date = v_current_date
            LIMIT 1;
        ELSE
            SELECT id INTO v_roster_id FROM public.rosters 
            WHERE organization_id = p_org_id 
              AND department_id = p_dept_id
              AND sub_department_id = p_sub_dept_id
              AND start_date = v_current_date
            LIMIT 1;
        END IF;

        IF v_roster_id IS NULL THEN
            INSERT INTO public.rosters (
                organization_id,
                department_id,
                sub_department_id,
                start_date,
                end_date,
                status,
                is_locked
            ) VALUES (
                p_org_id,
                p_dept_id,
                p_sub_dept_id,
                v_current_date,
                v_current_date,
                'draft',
                false
            )
            RETURNING id INTO v_roster_id;
        END IF;

        -- 2. Ensure Group Exists (Idempotent)
        SELECT id INTO v_roster_group_id 
        FROM public.roster_groups
        WHERE roster_id = v_roster_id AND (external_id = p_group_external_id OR name = v_group_name);

        IF v_roster_group_id IS NULL THEN
            INSERT INTO public.roster_groups (
                roster_id,
                name,
                external_id,
                sort_order
            ) VALUES (
                v_roster_id,
                v_group_name,
                p_group_external_id,
                v_sort_order
            )
            RETURNING id INTO v_roster_group_id;
        END IF;

        -- 3. Ensure Subgroup Exists (Idempotent; the name is case-insensitive)
        IF NOT EXISTS (
            SELECT 1 FROM public.roster_subgroups 
            WHERE roster_group_id = v_roster_group_id AND lower(name) = lower(btrim(p_name))
        ) THEN
            INSERT INTO public.roster_subgroups (
                roster_group_id,
                name,
                sort_order
            ) VALUES (
                v_roster_group_id,
                p_name,
                999 -- Default sort order for ad-hoc subgroups
            );
        END IF;

        v_current_date := v_current_date + 1;
    END LOOP;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.delete_roster_subgroup_v2(p_org_id uuid, p_dept_id uuid, p_sub_dept_id uuid, p_group_external_id text, p_name text, p_start_date date, p_end_date date, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_from           date;
    v_day            record;
    v_n_delete       integer;
    v_n_assigned     integer;
    v_n_published    integer;
    v_n_keep         integer;
    v_days           integer := 0;
    v_days_kept      integer := 0;
    v_shifts_deleted integer := 0;
    v_assigned       integer := 0;
    v_published      integer := 0;
    v_shifts_kept    integer := 0;
    v_past_days      integer := 0;
    v_past_shifts    integer := 0;
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_scope('roster.edit', p_org_id, p_dept_id, p_sub_dept_id);
  PERFORM public.sm_require_scope('shift.delete', p_org_id, p_dept_id, p_sub_dept_id);

    IF p_sub_dept_id IS NULL THEN
        RAISE EXCEPTION 'Choose one sub-department: a sub-group belongs to one team''s roster.'
            USING ERRCODE = 'invalid_parameter_value', HINT = 'SUB_DEPARTMENT_REQUIRED';
    END IF;
    IF p_group_external_id = 'office' THEN
        RAISE EXCEPTION 'Office has one fixed sub-group, Administration, and it cannot be deleted.'
            USING ERRCODE = 'check_violation', HINT = 'OFFICE_SUBGROUP_FIXED';
    END IF;
    IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
        RAISE EXCEPTION 'The date range is empty.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Days before today are history: their shifts and their sub-group stay.
    v_from := GREATEST(p_start_date, public.organization_today(p_org_id));

    SELECT count(DISTINCT rs.id), count(s.id)
      INTO v_past_days, v_past_shifts
      FROM public.rosters r
      JOIN public.roster_groups rg     ON rg.roster_id = r.id AND rg.external_id = p_group_external_id
      JOIN public.roster_subgroups rs  ON rs.roster_group_id = rg.id AND lower(rs.name) = lower(btrim(p_name))
      LEFT JOIN public.shifts s        ON s.roster_subgroup_id = rs.id
     WHERE r.organization_id = p_org_id
       AND r.department_id = p_dept_id
       AND r.sub_department_id = p_sub_dept_id
       AND r.start_date >= p_start_date
       AND r.start_date < v_from;

    FOR v_day IN
        SELECT rs.id AS subgroup_id
          FROM public.rosters r
          JOIN public.roster_groups rg    ON rg.roster_id = r.id AND rg.external_id = p_group_external_id
          JOIN public.roster_subgroups rs ON rs.roster_group_id = rg.id AND lower(rs.name) = lower(btrim(p_name))
         WHERE r.organization_id = p_org_id
           AND r.department_id = p_dept_id
           AND r.sub_department_id = p_sub_dept_id
           AND r.start_date BETWEEN v_from AND p_end_date
         ORDER BY r.start_date
    LOOP
        -- _shift_delete_refusal is sm_delete_shift's rule: worked or started shifts stay.
        SELECT count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NULL),
               count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NULL AND s.assigned_employee_id IS NOT NULL),
               count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NULL AND s.lifecycle_status = 'Published'),
               count(*) FILTER (WHERE public._shift_delete_refusal(s) IS NOT NULL)
          INTO v_n_delete, v_n_assigned, v_n_published, v_n_keep
          FROM public.shifts s
         WHERE s.roster_subgroup_id = v_day.subgroup_id;

        v_days           := v_days + 1;
        v_shifts_deleted := v_shifts_deleted + v_n_delete;
        v_assigned       := v_assigned + v_n_assigned;
        v_published      := v_published + v_n_published;
        v_shifts_kept    := v_shifts_kept + v_n_keep;
        IF v_n_keep > 0 THEN
            v_days_kept := v_days_kept + 1;
        END IF;

        IF NOT p_dry_run THEN
            DELETE FROM public.shifts s
             WHERE s.roster_subgroup_id = v_day.subgroup_id
               AND public._shift_delete_refusal(s) IS NULL;

            -- A day that keeps a started shift keeps its sub-group.
            DELETE FROM public.roster_subgroups rs
             WHERE rs.id = v_day.subgroup_id
               AND NOT EXISTS (SELECT 1 FROM public.shifts s WHERE s.roster_subgroup_id = rs.id);
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success',        true,
        'dry_run',        p_dry_run,
        'from_date',      v_from,
        'to_date',        p_end_date,
        'days',           v_days,
        'shifts_deleted', v_shifts_deleted,
        'assigned',       v_assigned,
        'published',      v_published,
        'shifts_kept',    v_shifts_kept,
        'days_kept',      v_days_kept,
        'past_days',      v_past_days,
        'past_shifts',    v_past_shifts
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.rename_roster_subgroup_v2(p_org_id uuid, p_dept_id uuid, p_sub_dept_id uuid, p_group_external_id text, p_old_name text, p_new_name text, p_start_date date, p_end_date date, p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_from      date;
    v_new       text := btrim(p_new_name);
    v_ids       uuid[];
    v_conflicts date[];
    v_shifts    integer;
    v_past_days integer;
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_scope('roster.edit', p_org_id, p_dept_id, p_sub_dept_id);

    IF p_sub_dept_id IS NULL THEN
        RAISE EXCEPTION 'Choose one sub-department: a sub-group belongs to one team''s roster.'
            USING ERRCODE = 'invalid_parameter_value', HINT = 'SUB_DEPARTMENT_REQUIRED';
    END IF;
    IF p_group_external_id = 'office' THEN
        RAISE EXCEPTION 'Office has one fixed sub-group, Administration, and it cannot be renamed.'
            USING ERRCODE = 'check_violation', HINT = 'OFFICE_SUBGROUP_FIXED';
    END IF;
    IF v_new IS NULL OR v_new = '' THEN
        RAISE EXCEPTION 'A sub-group needs a name.'
            USING ERRCODE = 'invalid_parameter_value', HINT = 'SUBGROUP_NAME_REQUIRED';
    END IF;
    IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
        RAISE EXCEPTION 'The date range is empty.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    -- Days before today keep the name they were worked under.
    v_from := GREATEST(p_start_date, public.organization_today(p_org_id));

    SELECT array_agg(rs.id ORDER BY r.start_date)
      INTO v_ids
      FROM public.rosters r
      JOIN public.roster_groups rg    ON rg.roster_id = r.id AND rg.external_id = p_group_external_id
      JOIN public.roster_subgroups rs ON rs.roster_group_id = rg.id AND lower(rs.name) = lower(btrim(p_old_name))
     WHERE r.organization_id = p_org_id
       AND r.department_id = p_dept_id
       AND r.sub_department_id = p_sub_dept_id
       AND r.start_date BETWEEN v_from AND p_end_date;
    v_ids := COALESCE(v_ids, '{}');

    -- Days where another sub-group in the same group already has the new name.
    -- (A change of case only is not a clash with itself.)
    SELECT array_agg(DISTINCT r.start_date ORDER BY r.start_date)
      INTO v_conflicts
      FROM public.roster_subgroups mine
      JOIN public.roster_subgroups other ON other.roster_group_id = mine.roster_group_id
                                        AND other.id <> mine.id
                                        AND lower(other.name) = lower(v_new)
      JOIN public.roster_groups rg ON rg.id = mine.roster_group_id
      JOIN public.rosters r        ON r.id = rg.roster_id
     WHERE mine.id = ANY (v_ids);
    v_conflicts := COALESCE(v_conflicts, '{}');

    SELECT count(*) INTO v_shifts FROM public.shifts WHERE roster_subgroup_id = ANY (v_ids);

    SELECT count(DISTINCT rs.id)
      INTO v_past_days
      FROM public.rosters r
      JOIN public.roster_groups rg    ON rg.roster_id = r.id AND rg.external_id = p_group_external_id
      JOIN public.roster_subgroups rs ON rs.roster_group_id = rg.id AND lower(rs.name) = lower(btrim(p_old_name))
     WHERE r.organization_id = p_org_id
       AND r.department_id = p_dept_id
       AND r.sub_department_id = p_sub_dept_id
       AND r.start_date >= p_start_date
       AND r.start_date < v_from;

    IF NOT p_dry_run THEN
        IF cardinality(v_conflicts) > 0 THEN
            RAISE EXCEPTION 'This group already has a sub-group called "%" on %. Pick another name.',
                v_new, to_char(v_conflicts[1], 'Dy FMDD Mon')
                USING ERRCODE = 'unique_violation', HINT = 'SUBGROUP_NAME_TAKEN';
        END IF;

        UPDATE public.roster_subgroups SET name = v_new, updated_at = now() WHERE id = ANY (v_ids);
    END IF;

    RETURN jsonb_build_object(
        'success',   true,
        'dry_run',   p_dry_run,
        'from_date', v_from,
        'to_date',   p_end_date,
        'days',      cardinality(v_ids),
        'shifts',    v_shifts,
        'past_days', v_past_days,
        'conflicts', to_jsonb(v_conflicts)
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_template_application(p_template_id uuid, p_start_date date, p_end_date date, p_target_department_id uuid DEFAULT NULL::uuid, p_target_sub_department_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- Read-only. Mirrors apply_template_to_date_range_v2's matching (target scope,
-- day_of_week NULL = every day, one instance per template shift per day) so the
-- confirmation shows what the apply will meet. It does not predict the shifts the
-- apply will hold back as starting in the past or as breaching a day-typed rule;
-- the apply reports those itself.
DECLARE
    v_template record;
    v_dept     uuid;
    v_sub      uuid;
    v_from     date;
    v_existing jsonb;
    v_manual   integer;
    v_would    integer;
    v_already  integer;
    v_dupes    integer;
BEGIN
  -- authz guard: the same check the apply itself makes
  PERFORM public.sm_require_template_apply(p_template_id, p_target_department_id, p_target_sub_department_id);

    SELECT * INTO v_template FROM public.roster_templates WHERE id = p_template_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Template not found');
    END IF;
    IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
        RAISE EXCEPTION 'The date range is empty.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_dept := COALESCE(p_target_department_id, v_template.department_id);
    v_sub  := COALESCE(p_target_sub_department_id, v_template.sub_department_id);
    v_from := GREATEST(p_start_date, public.organization_today(v_template.organization_id));

    -- What is already on those days, by the template it came from.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'template_id',      e.template_id,
               'name',             COALESCE(rt.name, 'A deleted template'),
               'shifts',           e.n,
               'first_date',       e.first_date,
               'last_date',        e.last_date,
               'is_this_template', e.template_id = p_template_id
           ) ORDER BY e.first_date, rt.name), '[]'::jsonb)
      INTO v_existing
      FROM (SELECT s.template_id, count(*) AS n, min(s.shift_date) AS first_date, max(s.shift_date) AS last_date
              FROM public.shifts s
             WHERE s.department_id = v_dept
               AND s.sub_department_id IS NOT DISTINCT FROM v_sub
               AND s.shift_date BETWEEN v_from AND p_end_date
               AND NOT COALESCE(s.is_cancelled, false)
               AND s.template_id IS NOT NULL
             GROUP BY s.template_id) e
      LEFT JOIN public.roster_templates rt ON rt.id = e.template_id;

    SELECT count(*) INTO v_manual
      FROM public.shifts s
     WHERE s.department_id = v_dept
       AND s.sub_department_id IS NOT DISTINCT FROM v_sub
       AND s.shift_date BETWEEN v_from AND p_end_date
       AND NOT COALESCE(s.is_cancelled, false)
       AND s.template_id IS NULL;

    -- What this template would add.
    WITH days AS (
        SELECT d::date AS day FROM generate_series(v_from, p_end_date, interval '1 day') d
    ),
    inst AS (
        SELECT dd.day, ts.id AS ts_id, ts.start_time, ts.end_time, ts.role_id,
               lower(replace(btrim(tg.name), ' ', '_')) AS group_type,
               tsg.name AS sub_name
          FROM public.template_groups tg
          JOIN public.template_subgroups tsg ON tsg.group_id = tg.id
          JOIN public.template_shifts ts     ON ts.subgroup_id = tsg.id
          CROSS JOIN days dd
         WHERE tg.template_id = p_template_id
           AND (ts.day_of_week IS NULL OR ts.day_of_week = EXTRACT(DOW FROM dd.day)::integer)
    ),
    judged AS (
        SELECT
            -- the apply skips an instance already on that day's roster
            EXISTS (SELECT 1 FROM public.shifts s
                     WHERE s.template_instance_id = i.ts_id
                       AND s.shift_date = i.day
                       AND s.department_id = v_dept
                       AND s.sub_department_id IS NOT DISTINCT FROM v_sub) AS already,
            -- an identical shift from somewhere else: same sub-group, times and role
            EXISTS (SELECT 1 FROM public.shifts s
                     JOIN public.roster_subgroups rs ON rs.id = s.roster_subgroup_id
                     JOIN public.roster_groups rg    ON rg.id = rs.roster_group_id
                     WHERE s.department_id = v_dept
                       AND s.sub_department_id IS NOT DISTINCT FROM v_sub
                       AND s.shift_date = i.day
                       AND NOT COALESCE(s.is_cancelled, false)
                       AND rg.external_id = i.group_type
                       AND lower(rs.name) = lower(btrim(i.sub_name))
                       AND s.start_time = i.start_time
                       AND s.end_time = i.end_time
                       AND s.role_id IS NOT DISTINCT FROM i.role_id
                       AND s.template_instance_id IS DISTINCT FROM i.ts_id) AS duplicate
          FROM inst i
    )
    SELECT count(*) FILTER (WHERE NOT already),
           count(*) FILTER (WHERE already),
           count(*) FILTER (WHERE NOT already AND duplicate)
      INTO v_would, v_already, v_dupes
      FROM judged;

    RETURN jsonb_build_object(
        'success',            true,
        'from_date',          v_from,
        'to_date',            p_end_date,
        'existing_templates', v_existing,
        'manual_shifts',      v_manual,
        'would_create',       v_would,
        'already_applied',    v_already,
        'duplicates',         v_dupes
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.apply_template_to_date_range_v2(p_template_id uuid, p_start_date date, p_end_date date, p_user_id uuid, p_source text DEFAULT 'roster_modal'::text, p_target_department_id uuid DEFAULT NULL::uuid, p_target_sub_department_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_template record;
    v_curr_date date;
    v_roster_id uuid;
    v_batch_id uuid;
    v_total_shifts integer := 0;
    v_shifts_skipped integer := 0;
    v_tg record;
    v_tsg record;
    v_ts record;
    v_breach_window text;
    v_rg_id uuid;
    v_rsg_id uuid;
    v_external_id text;
    v_shift_start_timestamp timestamptz;
    v_shift_end_timestamp timestamptz;
    v_dept_id uuid;
    v_sub_dept_id uuid;
    v_dow integer;
    v_new_shift_id uuid;
    v_breach text;
    v_shifts_skipped_unlawful integer := 0;
    v_unlawful jsonb := '[]'::jsonb;
    v_zone text;
BEGIN
  PERFORM public.sm_require_template_apply(p_template_id, p_target_department_id, p_target_sub_department_id);
  IF NOT public.sm_request_is_system() THEN
    p_user_id := auth.uid();
  END IF;
    SELECT * INTO v_template FROM roster_templates WHERE id = p_template_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Template not found');
    END IF;

    -- Template times are the venue's wall clock.
    v_zone := public.organization_timezone(v_template.organization_id);
    v_dept_id := COALESCE(p_target_department_id, v_template.department_id);
    v_sub_dept_id := COALESCE(p_target_sub_department_id, v_template.sub_department_id);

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

        SELECT id INTO v_roster_id
        FROM rosters
        WHERE start_date = v_curr_date
          AND department_id = v_dept_id
          AND sub_department_id IS NOT DISTINCT FROM v_sub_dept_id
        LIMIT 1;

        IF v_roster_id IS NULL THEN
            INSERT INTO rosters (
                start_date, end_date, template_id, organization_id,
                department_id, sub_department_id,
                description, status, is_locked, created_by
            )
            VALUES (
                v_curr_date, v_curr_date, p_template_id, v_template.organization_id,
                v_dept_id, v_sub_dept_id,
                v_template.description, 'draft', false, p_user_id
            )
            RETURNING id INTO v_roster_id;
        END IF;

        FOR v_tg IN (SELECT * FROM template_groups WHERE template_id = p_template_id) LOOP
            v_external_id := CASE LOWER(REPLACE(v_tg.name, ' ', '_'))
                WHEN 'convention_centre' THEN 'convention_centre'
                WHEN 'exhibition_centre' THEN 'exhibition_centre'
                WHEN 'theatre' THEN 'theatre'
                WHEN 'the_cutaway' THEN 'the_cutaway'
                WHEN 'office' THEN 'office'
                ELSE NULL
            END;

            IF v_external_id IS NULL THEN
                RAISE EXCEPTION 'apply_template: unknown template group "%" — cannot map to a roster group type', v_tg.name;
            END IF;

            SELECT id INTO v_rg_id FROM roster_groups WHERE roster_id = v_roster_id AND (external_id = v_external_id OR name = v_tg.name) LIMIT 1;

            IF v_rg_id IS NULL THEN
                INSERT INTO roster_groups (roster_id, name, external_id, sort_order)
                VALUES (v_roster_id, v_tg.name, v_external_id, v_tg.sort_order)
                RETURNING id INTO v_rg_id;
            END IF;

            FOR v_tsg IN (SELECT * FROM template_subgroups WHERE group_id = v_tg.id) LOOP
                SELECT id INTO v_rsg_id
                FROM roster_subgroups
                WHERE roster_group_id = v_rg_id AND lower(name) = lower(btrim(v_tsg.name));

                IF v_rsg_id IS NULL THEN
                    INSERT INTO roster_subgroups (roster_group_id, name, sort_order)
                    VALUES (v_rg_id, v_tsg.name, v_tsg.sort_order)
                    RETURNING id INTO v_rsg_id;
                END IF;

                FOR v_ts IN (SELECT * FROM template_shifts WHERE subgroup_id = v_tsg.id) LOOP
                    IF v_ts.day_of_week IS NULL OR v_ts.day_of_week = v_dow THEN

                        IF NOT EXISTS (
                            SELECT 1 FROM shifts
                            WHERE roster_id = v_roster_id
                              AND template_instance_id = v_ts.id
                        ) THEN
                            v_shift_start_timestamp := (v_curr_date || ' ' || v_ts.start_time)::timestamp AT TIME ZONE v_zone;
                            v_shift_end_timestamp := (v_curr_date || ' ' || v_ts.end_time)::timestamp AT TIME ZONE v_zone;

                            IF v_ts.end_time < v_ts.start_time THEN
                                v_shift_end_timestamp := v_shift_end_timestamp + interval '1 day';
                            END IF;

                            IF v_shift_start_timestamp <= now() THEN
                                v_shifts_skipped := v_shifts_skipped + 1;
                                CONTINUE;
                            END IF;

                            v_breach_window := public.shift_break_window_breach(
                                v_ts.start_time, v_ts.end_time, COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.break_start, v_ts.break_end, v_ts.unpaid_breaks);
                            v_breach := public.shift_day_typed_shortfall(
                                v_curr_date,
                                v_ts.start_time,
                                v_ts.end_time,
                                COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.target_employment_type,
                                v_ts.target_requires_flexible,
                                false,
                                v_ts.role_id,
                                public.organization_jurisdiction(v_template.organization_id)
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
                                roster_id, organization_id, department_id, sub_department_id,
                                role_id, shift_date, start_time, end_time,
                                start_at, end_at,
                                paid_break_minutes, unpaid_break_minutes, break_start, break_end, unpaid_breaks,
                                template_id, template_instance_id, is_from_template,
                                template_batch_id,
                                roster_subgroup_id,
                                lifecycle_status, notes,
                                created_by_user_id,
                                required_skills,
                                required_licenses,
                                event_ids
                            )
                            VALUES (
                                v_roster_id, v_template.organization_id, v_dept_id, v_sub_dept_id,
                                v_ts.role_id, v_curr_date, v_ts.start_time, v_ts.end_time,
                                v_shift_start_timestamp, v_shift_end_timestamp,
                                COALESCE(v_ts.paid_break_minutes, 0), COALESCE(v_ts.unpaid_break_minutes, 0),
                                v_ts.break_start, v_ts.break_end, COALESCE(v_ts.unpaid_breaks, '[]'::jsonb),
                                p_template_id, v_ts.id, true,
                                v_batch_id,
                                v_rsg_id,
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
        'batch_id', v_batch_id,
        'roster_id', v_roster_id
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.recompute_casual_fairness(p_org_id uuid, p_as_of date DEFAULT NULL::date, p_window_days integer DEFAULT 91, p_confidence_shifts integer DEFAULT 10)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_from         date;
    v_jurisdiction text;
    v_run          uuid := gen_random_uuid();
    v_rows         integer;
BEGIN
    IF p_window_days < 1 OR p_confidence_shifts < 1 THEN
        RAISE EXCEPTION 'recompute_casual_fairness: window and confidence must be at least 1';
    END IF;
    SELECT o.jurisdiction INTO v_jurisdiction FROM public.organizations o WHERE o.id = p_org_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'recompute_casual_fairness: unknown organization %', p_org_id;
    END IF;
    -- By default, as of the venue's today.
    p_as_of := COALESCE(p_as_of, public.organization_today(p_org_id));
    v_from  := GREATEST(p_as_of - (p_window_days - 1), public.casual_fairness_cutover());

    PERFORM pg_advisory_xact_lock(hashtext('casual_fairness:' || p_org_id::text));
    DELETE FROM public.casual_fairness_ledger WHERE organization_id = p_org_id;

    WITH work AS (
        SELECT b.id AS work_id, b.employee_id AS worker, b.shift_id,
               c.total, c.saturday, c.sunday, c.public_holiday, c.night,
               LEAST(billed.net, GREATEST(0,
                   EXTRACT(EPOCH FROM bt.t1) / 60 + CASE WHEN bt.t1 <= bt.t0 THEN 1440 ELSE 0 END
                 - EXTRACT(EPOCH FROM s.end_time) / 60
                 - CASE WHEN s.end_time <= s.start_time THEN 1440 ELSE 0 END)) AS overtime,
               EXISTS (SELECT 1 FROM public.fairness_opportunities o0
                        WHERE o0.shift_id = b.shift_id) AS snapshotted
          FROM public.billables b
          JOIN public.shifts s ON s.id = b.shift_id
         CROSS JOIN LATERAL (
               SELECT COALESCE(b.billable_start, s.start_time) AS t0,
                      COALESCE(b.billable_end,   s.end_time)   AS t1) bt
         CROSS JOIN LATERAL (
               SELECT GREATEST(0, COALESCE(b.net_length_minutes,
                          EXTRACT(EPOCH FROM bt.t1 - bt.t0) / 60
                            + CASE WHEN bt.t1 <= bt.t0 THEN 1440 ELSE 0 END
                            - COALESCE(b.unpaid_break_minutes, 0)))::numeric AS net) billed
         CROSS JOIN LATERAL public.fairness_category_minutes(
               s.shift_date, bt.t0, bt.t1, billed.net, v_jurisdiction) c
         WHERE b.organization_id = p_org_id
           AND b.status = 'approved'
           AND s.target_employment_type = 'Casual'
           AND s.lifecycle_status <> 'Cancelled'
           AND s.shift_date BETWEEN v_from AND p_as_of
    ), members AS (
        SELECT w.work_id, m.employee_id,
               (m.employee_id = w.worker
                OR COALESCE(o.extension_minutes, 0) >= w.overtime) AS in_overtime_pool
          FROM work w
         CROSS JOIN LATERAL (
               SELECT o2.employee_id FROM public.fairness_opportunities o2
                WHERE o2.shift_id = w.shift_id AND o2.is_available
               UNION
               SELECT w.worker) m
          LEFT JOIN public.fairness_opportunities o
                 ON o.shift_id = w.shift_id AND o.employee_id = m.employee_id
    ), pool_size AS (
        SELECT work_id,
               count(*) AS n,
               count(*) FILTER (WHERE in_overtime_pool) AS n_overtime
          FROM members
         GROUP BY work_id
    ), per_metric AS (
        SELECT w.work_id, w.worker, w.snapshotted, v.metric, v.minutes, v.is_overtime
          FROM work w
         CROSS JOIN LATERAL (VALUES
               ('total_hours',          w.total,           false),
               ('saturday_hours',       w.saturday,        false),
               ('sunday_hours',         w.sunday,          false),
               ('public_holiday_hours', w.public_holiday,  false),
               ('night_hours',          w.night,           false),
               ('overtime_hours',       w.overtime,        true)
         ) AS v(metric, minutes, is_overtime)
         WHERE v.minutes > 0
    ), shares AS (
        SELECT m.employee_id, p.metric,
               p.minutes / CASE WHEN p.is_overtime THEN z.n_overtime ELSE z.n END AS expected_min,
               0::numeric AS actual_min,
               CASE WHEN p.snapshotted THEN 1 ELSE 0 END AS opportunities
          FROM per_metric p
          JOIN members m   ON m.work_id = p.work_id AND (NOT p.is_overtime OR m.in_overtime_pool)
          JOIN pool_size z ON z.work_id = p.work_id
        UNION ALL
        SELECT p.worker, p.metric, 0, p.minutes, 0
          FROM per_metric p
    ), totals AS (
        SELECT employee_id, metric,
               round(sum(actual_min) / 60, 4)   AS actual_h,
               round(sum(expected_min) / 60, 4) AS expected_h,
               sum(opportunities)               AS opportunities
          FROM shares
         GROUP BY employee_id, metric
        HAVING sum(opportunities) > 0
    )
    INSERT INTO public.casual_fairness_ledger
        (organization_id, employee_id, metric, window_start, window_end,
         actual_hours, expected_hours, debt_hours, opportunity_count, confidence, run_id)
    SELECT p_org_id, employee_id, metric, v_from, p_as_of,
           actual_h, expected_h, actual_h - expected_h, opportunities,
           round(LEAST(1, opportunities::numeric / p_confidence_shifts), 3),
           v_run
      FROM totals;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN v_rows;
END $function$
;

CREATE OR REPLACE FUNCTION public.run_casual_fairness_nightly()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_org   uuid;
    v_rows  integer := 0;
BEGIN
    FOR v_org IN SELECT id FROM public.organizations WHERE COALESCE(is_active, true) LOOP
        BEGIN
            PERFORM public.capture_fairness_opportunities(v_org, public.organization_today(v_org), public.organization_today(v_org) + 7);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'casual fairness capture failed for organization %: %', v_org, SQLERRM;
        END;
        BEGIN
            v_rows := v_rows + public.recompute_casual_fairness(v_org, public.organization_today(v_org));
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'casual fairness recompute failed for organization %: %', v_org, SQLERRM;
        END;
    END LOOP;

    -- Each venue's own date (inactive organizations' rows too).
    DELETE FROM public.fairness_opportunities fo
     USING public.organizations o
     WHERE o.id = fo.organization_id
       AND fo.shift_date < (now() AT TIME ZONE o.timezone)::date - 182;
    RETURN v_rows;
END $function$
;

CREATE OR REPLACE FUNCTION public.sm_create_shift(p_shift_data jsonb, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_shift_id uuid;
    v_roster_id uuid;
    v_roster_subgroup_id uuid;
    v_shift_group_id uuid;
    v_sub_group_name text;
    v_creation_source text;
    v_assignment_source text;
    v_unpaid_breaks jsonb;
BEGIN
  PERFORM public.sm_require_shift_data_action(p_shift_data, 'shift.create');
  IF NOT public.sm_request_is_system() THEN
    p_user_id := auth.uid();
  END IF;
    v_roster_id          := (p_shift_data->>'roster_id')::uuid;
    v_roster_subgroup_id := (p_shift_data->>'roster_subgroup_id')::uuid;
    v_shift_group_id     := (p_shift_data->>'shift_group_id')::uuid;
    v_sub_group_name     := p_shift_data->>'sub_group_name';

    v_creation_source := COALESCE(
        p_shift_data->>'creation_source',
        CASE WHEN COALESCE((p_shift_data->>'is_from_template')::boolean, false) THEN 'template' ELSE 'manual' END
    );

    v_assignment_source := CASE
        WHEN (p_shift_data->>'assigned_employee_id') IS NOT NULL
        THEN COALESCE(p_shift_data->>'assignment_source', 'direct')
        ELSE NULL
    END;

    IF v_roster_id IS NULL THEN
        RAISE EXCEPTION 'Roster ID is required';
    END IF;

    IF v_roster_subgroup_id IS NULL AND v_shift_group_id IS NOT NULL AND v_sub_group_name IS NOT NULL THEN
        SELECT id INTO v_roster_subgroup_id
        FROM roster_subgroups
        WHERE roster_group_id = v_shift_group_id
          AND (LOWER(name) = LOWER(v_sub_group_name)
               OR LOWER(name) = LOWER(REPLACE(v_sub_group_name, '_', ' ')))
        LIMIT 1;

        IF v_roster_subgroup_id IS NULL THEN
            INSERT INTO public.roster_subgroups (
                roster_group_id,
                name,
                sort_order
            ) VALUES (
                v_shift_group_id,
                v_sub_group_name,
                999
            )
            RETURNING id INTO v_roster_subgroup_id;
        END IF;
    END IF;

    v_unpaid_breaks := CASE
        WHEN p_shift_data ? 'unpaid_breaks' AND jsonb_typeof(p_shift_data->'unpaid_breaks') = 'array'
        THEN p_shift_data->'unpaid_breaks'
        ELSE '[]'::jsonb
    END;

    PERFORM set_config('app.audit.via_gateway', '1', true);

    INSERT INTO shifts (
        roster_id, department_id, shift_date, start_time, end_time,
        organization_id, sub_department_id, display_order,
        shift_group_id, roster_subgroup_id, role_id,
        paid_break_minutes, unpaid_break_minutes, break_start, break_end, unpaid_breaks,
        assigned_employee_id, required_skills, required_licenses, event_ids, tags, notes,
        template_id, is_from_template, template_instance_id,
        lifecycle_status, created_by_user_id, creation_source,
        target_employment_type, target_requires_flexible, is_training,
        created_at, updated_at
    ) VALUES (
        v_roster_id,
        (p_shift_data->>'department_id')::uuid,
        (p_shift_data->>'shift_date')::date,
        (p_shift_data->>'start_time')::time,
        (p_shift_data->>'end_time')::time,
        (p_shift_data->>'organization_id')::uuid,
        (p_shift_data->>'sub_department_id')::uuid,
        COALESCE((p_shift_data->>'display_order')::integer, 0),
        v_shift_group_id,
        v_roster_subgroup_id,
        (p_shift_data->>'role_id')::uuid,
        COALESCE((p_shift_data->>'paid_break_minutes')::integer, 0),
        COALESCE((p_shift_data->>'unpaid_break_minutes')::integer, 0),
        NULLIF(p_shift_data->>'break_start', '')::time,
        NULLIF(p_shift_data->>'break_end', '')::time,
        v_unpaid_breaks,
        (p_shift_data->>'assigned_employee_id')::uuid,
        COALESCE(p_shift_data->'required_skills', '[]'::jsonb),
        COALESCE(p_shift_data->'required_licenses', '[]'::jsonb),
        COALESCE(p_shift_data->'event_ids', '[]'::jsonb),
        COALESCE(p_shift_data->'tags', '[]'::jsonb),
        p_shift_data->>'notes',
        (p_shift_data->>'template_id')::uuid,
        COALESCE((p_shift_data->>'is_from_template')::boolean, false),
        (p_shift_data->>'template_instance_id')::uuid,
        'Draft'::shift_lifecycle,
        p_user_id,
        v_creation_source,
        NULLIF(p_shift_data->>'target_employment_type', ''),
        COALESCE((p_shift_data->>'target_requires_flexible')::boolean, false),
        COALESCE((p_shift_data->>'is_training')::boolean, false),
        NOW(), NOW()
    )
    RETURNING id INTO v_shift_id;

    PERFORM set_config('app.audit.via_gateway', '0', true);

    INSERT INTO public.shift_events (
        shift_id, employee_id, actor_id, event_type, metadata, actor_role, domain
    ) VALUES (
        v_shift_id,
        (p_shift_data->>'assigned_employee_id')::uuid,
        p_user_id,
        'OP_APPLIED'::public.shift_event_type,
        jsonb_build_object(
            'op', 'create',
            'domain', 'lifecycle',
            'from_state', NULL,
            'to_state', CASE WHEN (p_shift_data->>'assigned_employee_id') IS NOT NULL THEN 'S2' ELSE 'S1' END,
            'source', 'sm_create_shift',
            'creation_source', v_creation_source,
            'assigned_employee_id', (p_shift_data->>'assigned_employee_id')::uuid,
            'assignment_source', v_assignment_source
        ),
        CASE WHEN p_user_id IS NULL THEN 'system' ELSE 'manager' END,
        'lifecycle'
    );

    RETURN v_shift_id;
END;
$function$
;

-- ── 4. No fallback zone: a shift's own zone ─────────────────────────────────
CREATE OR REPLACE FUNCTION public._apply_shift_op_write(p_shift_id uuid, p_op text, p_payload jsonb, p_actor uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'internal'
AS $function$
DECLARE
  v_cur            RECORD;
  v_winner         uuid;
  v_emp            uuid;
  v_swap           public.shift_swaps%ROWTYPE;
  v_edit_state     text;
  v_new_emp        uuid;
  v_do_assign      boolean := false;
  v_do_unassign    boolean := false;
  v_assign_src     text;
  v_breach_rule    text;
  v_breach_details text;
  v_offer_deadline timestamptz;
BEGIN
  SELECT * INTO v_cur FROM public.shifts WHERE id = p_shift_id;

  IF p_op = 'assign' THEN
    v_emp := NULLIF(p_payload->>'employee_id', '')::uuid;
    IF v_emp IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'MISSING_EMPLOYEE_ID');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_emp::text));

    SELECT rule_id, details INTO v_breach_rule, v_breach_details
      FROM internal.eba_check_assignment(p_shift_id, v_emp) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
     WHERE tier = 'BLOCKING'
     ORDER BY c.eba_ord
     LIMIT 1;

    IF v_breach_rule IS NOT NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
    END IF;

    UPDATE public.shifts SET
      assigned_employee_id = v_emp,
      assigned_at          = NOW(),
      assignment_status    = 'assigned'::public.shift_assignment_status,
      assignment_outcome   = CASE WHEN lifecycle_status = 'Published'
                                  THEN 'confirmed'::public.shift_assignment_outcome
                                  ELSE assignment_outcome END,
      bidding_status       = CASE WHEN lifecycle_status = 'Published'
                                  THEN 'not_on_bidding'::public.shift_bidding_status
                                  ELSE bidding_status END,
      last_modified_by     = p_actor,
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'unassign' THEN
    IF v_cur.assigned_employee_id IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'ALREADY_UNASSIGNED');
    END IF;

    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'none'::public.shift_fulfillment_status,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Unassigned via shift gateway'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'publish' THEN
    -- the same rules as sm_bulk_publish_shifts: nothing publishes once started,
    -- and full-time shifts are confirmed directly, never offered or bid on
    IF COALESCE(v_cur.start_at, (v_cur.shift_date::text || ' ' || v_cur.start_time::text)::timestamp AT TIME ZONE v_cur.timezone) <= now() THEN
      RETURN jsonb_build_object('applied', false, 'note', 'SHIFT_STARTED');
    END IF;
    IF v_cur.target_employment_type = 'FT' AND v_cur.assigned_employee_id IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'FT_NEEDS_ASSIGNEE');
    END IF;

    IF v_cur.assigned_employee_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_cur.assigned_employee_id::text));

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(p_shift_id, v_cur.assigned_employee_id) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;

      IF v_cur.target_employment_type = 'FT' THEN
        UPDATE public.shifts SET
          lifecycle_status   = 'Published'::public.shift_lifecycle,
          fulfillment_status = 'scheduled'::public.shift_fulfillment_status,
          assignment_outcome = 'confirmed'::public.shift_assignment_outcome,
          offer_expires_at   = NULL,
          bidding_status     = 'not_on_bidding'::public.shift_bidding_status,
          published_at       = NOW(),
          last_modified_by   = p_actor,
          updated_at         = NOW()
        WHERE id = p_shift_id;
        RETURN jsonb_build_object('applied', true);
      END IF;

      -- Standard S3 Offer flow for all assigned non-FT shifts.
      -- Expiry uses Tiered Formula B with guaranteed bidding reserves.
      v_offer_deadline := public.fn_calculate_offer_deadline(
        COALESCE(
          v_cur.start_at,
          (v_cur.shift_date::text || ' ' || v_cur.start_time::text)::timestamp AT TIME ZONE v_cur.timezone
        ),
        NOW()
      );

      INSERT INTO public.shift_offers (shift_id, employee_id, status, offer_expires_at)
      VALUES (p_shift_id, v_cur.assigned_employee_id, 'Pending', v_offer_deadline)
      ON CONFLICT (shift_id, employee_id) DO UPDATE
        SET offer_expires_at = EXCLUDED.offer_expires_at,
            status           = 'Pending',
            updated_at       = NOW();

      UPDATE public.shifts SET
        lifecycle_status       = 'Published'::public.shift_lifecycle,
        fulfillment_status     = 'offered'::public.shift_fulfillment_status,
        assignment_outcome     = NULL,
        offer_expires_at       = v_offer_deadline,
        bidding_status         = 'not_on_bidding'::public.shift_bidding_status,
        published_at           = NOW(),
        last_modified_by       = p_actor,
        updated_at             = NOW()
      WHERE id = p_shift_id;
    ELSE
      -- Unassigned shifts open for open bidding up to kickoff.
      UPDATE public.shifts SET
        lifecycle_status     = 'Published'::public.shift_lifecycle,
        fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
        bidding_status       = 'on_bidding'::public.shift_bidding_status,
        published_at         = NOW(),
        last_modified_by     = p_actor,
        updated_at           = NOW()
      WHERE id = p_shift_id;
    END IF;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'unpublish' THEN
    -- see sm_unpublish_shift: no unpublish once the shift has started
    IF COALESCE(v_cur.start_at, (v_cur.shift_date::text || ' ' || v_cur.start_time::text)::timestamp AT TIME ZONE v_cur.timezone) <= now() THEN
      RETURN jsonb_build_object('applied', false, 'note', 'SHIFT_STARTED');
    END IF;

    UPDATE public.shift_offers SET status = 'cancelled', updated_at = NOW()
    WHERE shift_id = p_shift_id AND status = 'pending';

    UPDATE public.shifts SET
      lifecycle_status     = 'Draft'::public.shift_lifecycle,
      fulfillment_status   = 'none'::public.shift_fulfillment_status,
      assignment_outcome   = NULL,
      bidding_status       = 'not_on_bidding'::public.shift_bidding_status,
      offer_expires_at     = NULL,
      published_at         = NULL,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Unpublished via shift gateway'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'accept_offer' THEN
    UPDATE public.shift_offers SET status = 'accepted', responded_at = NOW(), updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id = v_cur.assigned_employee_id AND status = 'pending';

    UPDATE public.shifts SET
      assignment_outcome = 'confirmed'::public.shift_assignment_outcome,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'reject_offer' THEN
    UPDATE public.shift_offers SET
      status = 'rejected', responded_at = NOW(),
      response_notes = p_payload->>'reason', updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id = v_cur.assigned_employee_id AND status = 'pending';

    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
      last_rejected_by     = v_cur.assigned_employee_id,
      bidding_status       = 'on_bidding'::public.shift_bidding_status,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Offer rejected by employee'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'expire_offer' THEN
    UPDATE public.shift_offers SET status = 'expired', updated_at = NOW()
    WHERE shift_id = p_shift_id AND status = 'pending';

    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'none'::public.shift_fulfillment_status,
      last_dropped_by      = v_cur.assigned_employee_id,
      bidding_status       = 'not_on_bidding'::public.shift_bidding_status,
      last_modified_by     = p_actor,
      last_modified_reason = 'Offer expired',
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'request_trade' THEN
    UPDATE public.shifts SET
      trading_status     = 'TradeRequested'::public.shift_trading,
      trade_requested_at = NOW(),
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'cancel_trade' THEN
    UPDATE public.shift_swaps SET
      status = 'CANCELLED'::public.swap_request_status,
      reason = COALESCE(p_payload->>'reason', 'Trade request cancelled'),
      status_changed_at = NOW(),
      updated_at = NOW()
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status IN ('OPEN', 'OFFER_SELECTED', 'MANAGER_PENDING');

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id IN (
      SELECT CASE WHEN requester_shift_id = p_shift_id THEN target_shift_id ELSE requester_shift_id END
      FROM public.shift_swaps
      WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
    ) AND id <> p_shift_id;

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'drop_shift' THEN
    -- Even if dropped minutes before start, shift is pushed to open bidding
    UPDATE public.shifts SET
      assigned_employee_id = NULL,
      assigned_at          = NULL,
      assignment_status    = 'unassigned'::public.shift_assignment_status,
      assignment_outcome   = NULL,
      fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
      last_dropped_by      = v_cur.assigned_employee_id,
      bidding_status       = 'on_bidding'::public.shift_bidding_status,
      last_modified_by     = p_actor,
      last_modified_reason = COALESCE(p_payload->>'reason', 'Dropped by employee'),
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'select_winner' THEN
    v_winner := COALESCE(NULLIF(p_payload->>'winner_id', ''), NULLIF(p_payload->>'employee_id', ''))::uuid;
    IF v_winner IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'MISSING_WINNER_ID');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_winner::text));

    SELECT rule_id, details INTO v_breach_rule, v_breach_details
      FROM internal.eba_check_assignment(p_shift_id, v_winner) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
     WHERE tier = 'BLOCKING'
     ORDER BY c.eba_ord
     LIMIT 1;

    IF v_breach_rule IS NOT NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
    END IF;

    UPDATE public.shift_bids SET status = 'accepted', updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id = v_winner;

    UPDATE public.shift_bids SET status = 'rejected', updated_at = NOW()
    WHERE shift_id = p_shift_id AND employee_id <> v_winner
      AND status = 'pending';

    UPDATE public.shifts SET
      assigned_employee_id = v_winner,
      assigned_at          = NOW(),
      assignment_status    = 'assigned'::public.shift_assignment_status,
      assignment_outcome   = 'confirmed'::public.shift_assignment_outcome,
      bidding_status       = 'not_on_bidding'::public.shift_bidding_status,
      fulfillment_status   = 'scheduled'::public.shift_fulfillment_status,
      last_modified_by     = p_actor,
      updated_at           = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'edit' THEN
    IF NOT (p_payload ?| ARRAY[
      'start_time','end_time','shift_date','paid_break_minutes',
      'unpaid_break_minutes','break_start','break_end','unpaid_breaks',
      'notes','role_id','sub_department_id',
      'display_order',
      'shift_group_id','shift_subgroup_id','timezone','is_training',
      'assigned_employee_id','required_skills','required_licenses','event_ids'
    ]) THEN
      RETURN jsonb_build_object('applied', false, 'note', 'NO_EDITABLE_FIELDS');
    END IF;

    IF p_payload ? 'assigned_employee_id' THEN
      v_edit_state := public.get_shift_fsm_state(
        v_cur.lifecycle_status, v_cur.assignment_status, v_cur.assignment_outcome,
        v_cur.trading_status, v_cur.is_cancelled, v_cur.bidding_status);
      v_new_emp := NULLIF(p_payload->>'assigned_employee_id', '')::uuid;

      IF v_new_emp IS NOT NULL
          AND v_new_emp IS DISTINCT FROM v_cur.assigned_employee_id
          AND public.fsm_op_is_legal(v_edit_state, 'assign') THEN
        v_do_assign  := true;
        v_assign_src := COALESCE(NULLIF(p_payload->>'assignment_source', ''), 'manual');
      ELSIF v_new_emp IS NULL
          AND v_cur.assigned_employee_id IS NOT NULL
          AND public.fsm_op_is_legal(v_edit_state, 'unassign') THEN
        v_do_unassign := true;
      END IF;
    END IF;

    IF v_do_assign THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_new_emp::text));

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(
          p_shift_id,
          v_new_emp,
          COALESCE(NULLIF(p_payload->>'shift_date','')::date, v_cur.shift_date),
          COALESCE(NULLIF(p_payload->>'start_time','')::time, v_cur.start_time),
          COALESCE(NULLIF(p_payload->>'end_time','')::time, v_cur.end_time),
          COALESCE((p_payload->>'unpaid_break_minutes')::int, v_cur.unpaid_break_minutes),
          COALESCE(NULLIF(p_payload->>'role_id','')::uuid, v_cur.role_id)
        ) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;
    ELSIF v_cur.assigned_employee_id IS NOT NULL AND NOT v_do_unassign AND (
      p_payload ? 'start_time' OR p_payload ? 'end_time' OR p_payload ? 'shift_date' OR
      p_payload ? 'role_id' OR p_payload ? 'unpaid_break_minutes' OR
      p_payload ? 'break_start' OR p_payload ? 'break_end' OR p_payload ? 'unpaid_breaks'
    ) THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_cur.assigned_employee_id::text));

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(
          p_shift_id,
          v_cur.assigned_employee_id,
          COALESCE(NULLIF(p_payload->>'shift_date','')::date, v_cur.shift_date),
          COALESCE(NULLIF(p_payload->>'start_time','')::time, v_cur.start_time),
          COALESCE(NULLIF(p_payload->>'end_time','')::time, v_cur.end_time),
          COALESCE((p_payload->>'unpaid_break_minutes')::int, v_cur.unpaid_break_minutes),
          COALESCE(NULLIF(p_payload->>'role_id','')::uuid, v_cur.role_id)
        ) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;
    END IF;

    UPDATE public.shifts SET
      start_time            = COALESCE(NULLIF(p_payload->>'start_time','')::time, start_time),
      end_time              = COALESCE(NULLIF(p_payload->>'end_time','')::time, end_time),
      shift_date            = COALESCE(NULLIF(p_payload->>'shift_date','')::date, shift_date),
      paid_break_minutes    = COALESCE((p_payload->>'paid_break_minutes')::int, paid_break_minutes),
      unpaid_break_minutes  = COALESCE((p_payload->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      break_start           = CASE WHEN p_payload ? 'break_start' THEN NULLIF(p_payload->>'break_start', '')::time ELSE break_start END,
      break_end             = CASE WHEN p_payload ? 'break_end' THEN NULLIF(p_payload->>'break_end', '')::time ELSE break_end END,
      unpaid_breaks         = CASE
                                WHEN p_payload ? 'unpaid_breaks' THEN
                                  CASE WHEN jsonb_typeof(p_payload->'unpaid_breaks') = 'array'
                                       THEN p_payload->'unpaid_breaks'
                                       ELSE '[]'::jsonb
                                  END
                                ELSE unpaid_breaks
                              END,
      notes                 = CASE WHEN p_payload ? 'notes' THEN p_payload->>'notes' ELSE notes END,
      role_id               = COALESCE(NULLIF(p_payload->>'role_id','')::uuid, role_id),
      sub_department_id     = COALESCE(NULLIF(p_payload->>'sub_department_id','')::uuid, sub_department_id),
      shift_group_id        = COALESCE(NULLIF(p_payload->>'shift_group_id','')::uuid, shift_group_id),
      roster_subgroup_id    = COALESCE(NULLIF(p_payload->>'shift_subgroup_id','')::uuid, roster_subgroup_id),
      display_order         = COALESCE((p_payload->>'display_order')::int, display_order),
      timezone              = COALESCE(NULLIF(p_payload->>'timezone',''), timezone),
      is_training           = COALESCE((p_payload->>'is_training')::boolean, is_training),
      required_skills       = CASE WHEN p_payload ? 'required_skills' THEN COALESCE(p_payload->'required_skills', '[]'::jsonb) ELSE required_skills END,
      required_licenses     = CASE WHEN p_payload ? 'required_licenses' THEN COALESCE(p_payload->'required_licenses', '[]'::jsonb) ELSE required_licenses END,
      event_ids             = CASE WHEN p_payload ? 'event_ids' THEN COALESCE(p_payload->'event_ids', '[]'::jsonb) ELSE event_ids END,
      assigned_employee_id  = CASE WHEN v_do_assign   THEN v_new_emp
                                   WHEN v_do_unassign THEN NULL
                                   ELSE assigned_employee_id END,
      assigned_at           = CASE WHEN v_do_assign   THEN NOW()
                                   WHEN v_do_unassign THEN NULL
                                   ELSE assigned_at END,
      assignment_status     = CASE WHEN v_do_assign   THEN 'assigned'::public.shift_assignment_status
                                   WHEN v_do_unassign THEN 'unassigned'::public.shift_assignment_status
                                   ELSE assignment_status END,
      assignment_outcome    = CASE WHEN v_do_unassign THEN NULL ELSE assignment_outcome END,
      fulfillment_status    = CASE WHEN v_do_unassign THEN 'none'::public.shift_fulfillment_status
                                   ELSE fulfillment_status END,
      last_modified_by      = p_actor,
      last_modified_reason  = COALESCE(p_payload->>'reason', last_modified_reason),
      updated_at            = NOW()
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'delete' THEN
    RETURN jsonb_build_object('applied', false, 'note', 'USE_SM_DELETE_SHIFT');

  ELSIF p_op = 'approve_trade' THEN
    IF COALESCE((p_payload->>'compliance_ok')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object('applied', false, 'note', 'COMPLIANCE_NOT_CONFIRMED');
    END IF;

    SELECT * INTO v_swap
    FROM public.shift_swaps
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status = 'MANAGER_PENDING'
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('applied', false, 'note', 'NO_MANAGER_PENDING_SWAP');
    END IF;

    IF v_swap.target_id IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'UNRESOLVED_SWAP_TARGET');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || LEAST(v_swap.requester_id, v_swap.target_id)::text));
    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || GREATEST(v_swap.requester_id, v_swap.target_id)::text));

    PERFORM public.sm_approve_peer_swap(
      v_swap.requester_shift_id, v_swap.target_shift_id,
      v_swap.requester_id, v_swap.target_id);

    UPDATE public.shift_swaps SET
      status            = 'APPROVED'::public.swap_request_status,
      manager_approved  = TRUE,
      approved_by       = p_actor,
      approved_at       = NOW(),
      status_changed_at = NOW(),
      updated_at        = NOW()
    WHERE id = v_swap.id;
    RETURN jsonb_build_object('applied', true);

  ELSIF p_op = 'reject_trade' THEN
    SELECT * INTO v_swap
    FROM public.shift_swaps
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status = 'MANAGER_PENDING'
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('applied', false, 'note', 'NO_MANAGER_PENDING_SWAP');
    END IF;

    UPDATE public.shift_swaps SET
      status            = 'REJECTED'::public.swap_request_status,
      reason            = COALESCE(NULLIF(p_payload->>'reason',''), 'Rejected by manager'),
      rejection_reason  = COALESCE(NULLIF(p_payload->>'reason',''), 'Rejected by manager'),
      status_changed_at = NOW(),
      updated_at        = NOW()
    WHERE id = v_swap.id AND status = 'MANAGER_PENDING';

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by   = p_actor,
      updated_at         = NOW()
    WHERE id IN (
      SELECT CASE WHEN requester_shift_id = p_shift_id THEN target_shift_id ELSE requester_shift_id END
      FROM public.shift_swaps
      WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
    ) AND id <> p_shift_id;

    UPDATE public.shifts SET
      trading_status     = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL
    WHERE id = p_shift_id;
    RETURN jsonb_build_object('applied', true);
  ELSE
    RETURN jsonb_build_object('applied', false, 'note', 'UNSUPPORTED_OP');
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.check_in_shift(p_shift_id uuid, p_lat double precision, p_lon double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_shift           public.shifts%ROWTYPE;
  v_ts_id           uuid;
  v_now             timestamptz := clock_timestamp();
  v_effective_start timestamptz;
  v_effective_end   timestamptz;
  v_distance_m      double precision := 0;
  v_min_distance_m  double precision;
  v_arrival_track   public.attendance_arrival_track;
  v_legacy_status   text;
  v_loc             RECORD;
  v_any_location    boolean := false;
  v_inside          boolean := false;
  v_earth_radius    CONSTANT double precision := 6371000;
  v_lat1_rad        double precision;
  v_lat2_rad        double precision;
  v_dlat            double precision;
  v_dlon            double precision;
  v_a               double precision;
  v_dist            double precision;
  v_org             public.organizations%ROWTYPE;
  v_from_state      text;
  v_to_state        text;
BEGIN
  PERFORM public.sm_require_assignee_or(p_shift_id, NULL, 'shift.edit');
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift not found');
  END IF;

  IF v_shift.assigned_employee_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift has no assigned employee');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.timesheets t
    WHERE t.shift_id = p_shift_id AND t.clock_in IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Already clocked in for this shift');
  END IF;

  IF v_shift.start_at IS NOT NULL THEN
    v_effective_start := v_shift.start_at;
  ELSE
    v_effective_start := (
      v_shift.shift_date::text || ' ' || v_shift.start_time::text || ' ' || v_shift.timezone
    )::timestamptz;
  END IF;

  IF v_shift.end_at IS NOT NULL THEN
    v_effective_end := v_shift.end_at;
  ELSE
    v_effective_end := (
      (v_shift.shift_date + v_shift.end_time)
      + CASE WHEN v_shift.end_time <= v_shift.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END
    ) AT TIME ZONE v_shift.timezone;
  END IF;

  -- Post-T_end Punch Gating: reject punch once shift has completed, ended, or marked No Show
  IF v_shift.lifecycle_status = 'Completed'
     OR v_now >= v_effective_end
     OR EXISTS (
       SELECT 1 FROM public.timesheets t WHERE t.shift_id = p_shift_id AND t.is_no_show = true
     ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'code',    'SHIFT_CLOSED_NO_SHOW',
      'error',   'Shift ended at scheduled completion time. Contact manager for manual review.'
    );
  END IF;

  IF v_now < v_effective_start - INTERVAL '1 hour' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Clock-in window not open yet');
  END IF;

  IF v_now > v_effective_start + INTERVAL '750 minutes' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error',   'Clock-in window has closed (more than 12.5 hours after shift start)'
    );
  END IF;

  IF p_lat IS NULL OR p_lon IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'GPS location is required to clock in');
  END IF;

  v_min_distance_m := NULL;
  v_inside := false;
  FOR v_loc IN
    SELECT lat, lng, radius_m
    FROM public.allowed_locations
    WHERE org_id = v_shift.organization_id AND is_active = true
  LOOP
    v_any_location := true;
    v_lat1_rad := radians(v_loc.lat);
    v_lat2_rad := radians(p_lat);
    v_dlat     := radians(p_lat - v_loc.lat);
    v_dlon     := radians(p_lon - v_loc.lng);
    v_a        := sin(v_dlat / 2)^2 + cos(v_lat1_rad) * cos(v_lat2_rad) * sin(v_dlon / 2)^2;
    v_dist     := v_earth_radius * 2 * atan2(sqrt(v_a), sqrt(1 - v_a));

    IF v_min_distance_m IS NULL OR v_dist < v_min_distance_m THEN
      v_min_distance_m := v_dist;
    END IF;
    IF v_dist <= v_loc.radius_m THEN
      v_inside     := true;
      v_distance_m := v_dist;
    END IF;
  END LOOP;

  IF v_any_location AND NOT v_inside THEN
    RETURN jsonb_build_object(
      'success',    false,
      'error',      'You are too far from any allowed location to clock in',
      'distance_m', round(COALESCE(v_min_distance_m, 0)::numeric, 1)
    );
  END IF;

  IF NOT v_any_location THEN
    SELECT * INTO v_org FROM public.organizations WHERE id = v_shift.organization_id;
    IF v_org.venue_lat IS NOT NULL AND v_org.venue_lon IS NOT NULL THEN
      v_lat1_rad := radians(v_org.venue_lat);
      v_lat2_rad := radians(p_lat);
      v_dlat     := radians(p_lat - v_org.venue_lat);
      v_dlon     := radians(p_lon - v_org.venue_lon);
      v_a        := sin(v_dlat / 2)^2 + cos(v_lat1_rad) * cos(v_lat2_rad) * sin(v_dlon / 2)^2;
      v_distance_m := v_earth_radius * 2 * atan2(sqrt(v_a), sqrt(1 - v_a));
      IF v_distance_m > 100 THEN
        RETURN jsonb_build_object(
          'success',    false,
          'error',      'You are too far from the venue to clock in',
          'distance_m', round(v_distance_m::numeric, 1)
        );
      END IF;
    END IF;
  END IF;

  IF v_now < v_effective_start - INTERVAL '7 minutes 30 seconds' THEN
    v_arrival_track := 'early_in';
  ELSIF v_now <= v_effective_start + INTERVAL '7 minutes 30 seconds' THEN
    v_arrival_track := 'on_time';
  ELSE
    v_arrival_track := 'late_in';
  END IF;

  v_legacy_status := CASE WHEN v_arrival_track = 'late_in' THEN 'late' ELSE 'checked_in' END;

  v_from_state := public.get_shift_fsm_state(
    v_shift.lifecycle_status, v_shift.assignment_status,
    v_shift.assignment_outcome, v_shift.trading_status,
    v_shift.is_cancelled, v_shift.bidding_status
  );

  INSERT INTO public.timesheets (
    shift_id,
    employee_id,
    organization_id,
    clock_in,
    arrival_track,
    source
  ) VALUES (
    p_shift_id,
    v_shift.assigned_employee_id,
    v_shift.organization_id,
    v_now,
    v_arrival_track,
    'mobile_gps'
  )
  ON CONFLICT (shift_id) DO UPDATE SET
    employee_id     = EXCLUDED.employee_id,
    organization_id = EXCLUDED.organization_id,
    clock_in        = EXCLUDED.clock_in,
    arrival_track   = EXCLUDED.arrival_track,
    source          = EXCLUDED.source,
    updated_at      = v_now
  WHERE public.timesheets.clock_in IS NULL
  RETURNING id INTO v_ts_id;

  IF v_ts_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Already clocked in for this shift');
  END IF;

  UPDATE public.shifts SET
    lifecycle_status = CASE
      WHEN lifecycle_status = 'Published'::public.shift_lifecycle THEN 'InProgress'::public.shift_lifecycle
      ELSE lifecycle_status
    END,
    trading_status = 'NoTrade'::public.shift_trading,
    updated_at = v_now
  WHERE id = p_shift_id;

  v_to_state := public.get_shift_fsm_state(
    CASE WHEN v_shift.lifecycle_status = 'Published'::public.shift_lifecycle THEN 'InProgress'::public.shift_lifecycle ELSE v_shift.lifecycle_status END,
    v_shift.assignment_status,
    v_shift.assignment_outcome,
    'NoTrade'::public.shift_trading,
    v_shift.is_cancelled,
    v_shift.bidding_status
  );

  INSERT INTO public.shift_events (
    shift_id, employee_id, actor_id, event_type, event_time, metadata, actor_role, domain
  ) VALUES (
    p_shift_id,
    v_shift.assigned_employee_id,
    auth.uid(),
    CASE WHEN v_arrival_track = 'late_in' THEN 'LATE_IN' ELSE 'CHECKED_IN' END::public.shift_event_type,
    v_now,
    jsonb_build_object(
      'from_state', v_from_state,
      'to_state', v_to_state,
      'arrival_track', v_arrival_track::text,
      'source', 'check_in_shift'
    ),
    'employee',
    'attendance'
  )
  ON CONFLICT (shift_id, employee_id, event_type, event_time) DO NOTHING;

  RETURN jsonb_build_object(
    'success',           true,
    'arrival_track',     v_arrival_track::text,
    'attendance_status', v_legacy_status,
    'clock_in',          v_now,
    'actual_start',      v_now,
    'distance_m',        round(v_distance_m::numeric, 1)
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_process_offer_expirations()
 RETURNS TABLE(res_shift_id uuid, from_state text, to_state text)
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_shift       RECORD;
    v_shift_start TIMESTAMPTZ;
BEGIN
    FOR v_shift IN
        SELECT s.*
        FROM public.shifts s
        WHERE s.lifecycle_status   = 'Published'
          AND s.assignment_status  = 'assigned'
          AND s.assignment_outcome IS NULL
          AND (
              (s.offer_expires_at IS NOT NULL AND s.offer_expires_at <= NOW())
              OR
              (
                COALESCE(
                    s.start_at,
                    (s.shift_date::TEXT || ' ' || s.start_time::TEXT)::TIMESTAMP
                        AT TIME ZONE s.timezone
                ) <= NOW()
              )
          )
        FOR UPDATE SKIP LOCKED
    LOOP
        v_shift_start := COALESCE(
            v_shift.start_at,
            (v_shift.shift_date::TEXT || ' ' || v_shift.start_time::TEXT)::TIMESTAMP
                AT TIME ZONE v_shift.timezone
        );

        UPDATE public.shift_offers
        SET
            status         = 'Expired',
            responded_at   = NOW(),
            response_notes = 'Auto-expired: deadline passed or shift started'
        WHERE shift_id = v_shift.id
          AND status   = 'Pending';

        IF v_shift_start <= NOW() THEN
            -- Still unanswered at kickoff: S3 -> S10 (A). The assignee stays: a
            -- started shift cannot change hands (tr_lock_past_shifts).
            UPDATE public.shifts
            SET
                lifecycle_status     = 'Cancelled',
                is_cancelled         = TRUE,
                cancelled_at         = NOW(),
                kickoff_cancel_code  = 'A',
                bidding_status       = 'not_on_bidding'::shift_bidding_status,
                fulfillment_status   = 'none'::shift_fulfillment_status,
                updated_at           = NOW(),
                last_modified_reason = 'Offer ignored until kickoff - cancelled (A)'
            WHERE id = v_shift.id;
            to_state := 'S10';
        ELSE
            -- Deadline passed: treated like a rejection, S3 -> S5 (B-D9). The
            -- employee who ignored it may not bid on it.
            UPDATE public.shifts
            SET
                assigned_employee_id = NULL,
                assigned_at          = NULL,
                assignment_status    = 'unassigned',
                assignment_outcome   = NULL,
                offer_expires_at     = NULL,
                bidding_status       = 'on_bidding'::shift_bidding_status,
                fulfillment_status   = 'bidding'::shift_fulfillment_status,
                last_rejected_by     = v_shift.assigned_employee_id,
                last_dropped_by      = NULL,
                updated_at           = NOW(),
                last_modified_reason = 'Offer not answered in time - opened for bidding'
            WHERE id = v_shift.id;
            to_state := 'S5';
        END IF;

        IF v_shift.assigned_employee_id IS NOT NULL THEN
            INSERT INTO public.shift_events (shift_id, employee_id, event_type, event_time, metadata)
            VALUES (
                v_shift.id,
                v_shift.assigned_employee_id,
                'IGNORED',
                COALESCE(v_shift.offer_expires_at, NOW()),
                jsonb_build_object(
                    'source', 'fn_process_offer_expirations',
                    'reason', 'offer_expired'
                )
            );
        END IF;

        res_shift_id := v_shift.id;
        from_state   := 'S3';
        RETURN NEXT;
    END LOOP;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_set_swap_expires_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_shift_start TIMESTAMPTZ;
BEGIN
    SELECT COALESCE(s.start_at,
        (s.shift_date::TEXT||' '||s.start_time::TEXT)::TIMESTAMP AT TIME ZONE s.timezone)
    INTO v_shift_start FROM public.shifts s WHERE s.id = NEW.requester_shift_id;
    IF v_shift_start IS NOT NULL THEN
        NEW.expires_at := v_shift_start;
    END IF;
    RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_shift_close_bids()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NEW.assigned_employee_id IS NOT NULL AND NEW.lifecycle_status = 'Published' AND NOT NEW.is_cancelled THEN
    -- filled: by a winner, or directly by a manager
    UPDATE public.shift_bids SET status = 'accepted', updated_at = now()
     WHERE shift_id = NEW.id AND employee_id = NEW.assigned_employee_id AND status = 'pending';
    UPDATE public.shift_bids SET status = 'rejected', updated_at = now()
     WHERE shift_id = NEW.id AND status = 'pending';
  ELSIF (NEW.is_cancelled OR NEW.lifecycle_status = 'Cancelled')
        AND COALESCE(NEW.start_at, (NEW.shift_date::text || ' ' || NEW.start_time::text)::timestamp
                                   AT TIME ZONE NEW.timezone) <= now() THEN
    -- reached its start with no winner
    UPDATE public.shift_bids SET status = 'expired', updated_at = now()
     WHERE shift_id = NEW.id AND status = 'pending';
  ELSE
    -- unpublished, or cancelled by a manager before start
    UPDATE public.shift_bids SET status = 'cancelled', updated_at = now()
     WHERE shift_id = NEW.id AND status = 'pending';
  END IF;
  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_shift_start_time(p_shift_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_shift RECORD;
    v_shift_start TIMESTAMPTZ;
BEGIN
    SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id;
    
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Shift not found';
    END IF;
    
    -- The shift's wall clock in its venue's zone.
    v_shift_start := (v_shift.shift_date || ' ' || v_shift.start_time)::TIMESTAMP 
        AT TIME ZONE v_shift.timezone;
    
    RETURN v_shift_start;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.is_shift_timesheet_reviewable(p_shift_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.shifts s
    LEFT JOIN public.timesheets t ON t.shift_id = s.id
    WHERE s.id = p_shift_id
      AND NOT s.is_cancelled
      AND s.lifecycle_status != 'Draft'::public.shift_lifecycle
      AND (
        t.clock_out IS NOT NULL
        OR t.is_no_show = true
        OR t.departure_track = 'missing'::public.attendance_departure_track
        OR s.assignment_outcome = 'no_show'::public.shift_assignment_outcome
        OR now() >= COALESCE(
          s.end_at,
          ((s.shift_date + s.end_time)
            + CASE WHEN s.end_time <= s.start_time THEN interval '1 day' ELSE interval '0' END
          ) AT TIME ZONE s.timezone
        )
      )
  );
$function$
;

CREATE OR REPLACE FUNCTION public.process_shift_timers()
 RETURNS TABLE(operation text, affected integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_count INT := 0;
    v_rec   RECORD;
    v_state TEXT;
    v_msg   TEXT;
BEGIN
    -- 1. Expire pending offers: S3 -> S5 at the 48h deadline, S3 -> S10 (A) at kickoff
    BEGIN
        FOR v_rec IN SELECT * FROM public.fn_process_offer_expirations() LOOP
            v_count := v_count + 1;
        END LOOP;
        IF v_count > 0 THEN operation := 'OFFER_EXPIRED'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('OFFER_EXPIRED', v_state, v_msg);
        operation := 'OFFER_EXPIRED_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 2. Expire unassigned bidding shifts at shift kickoff (TTS <= 0) -> S10 Cancelled
    BEGIN
        WITH timed_out AS (
            UPDATE public.shifts SET
                lifecycle_status     = 'Cancelled'::shift_lifecycle,
                is_cancelled         = TRUE,
                bidding_status       = 'not_on_bidding'::shift_bidding_status,
                fulfillment_status   = 'none'::shift_fulfillment_status,
                updated_at           = NOW(),
                cancelled_at         = NOW(),
                kickoff_cancel_code  = 'B',
                last_modified_reason = 'Bidding found no winner by kickoff (TTS=0) - cancelled (B)'
            WHERE lifecycle_status = 'Published'
              AND assignment_status = 'unassigned'
              AND (
                  (start_at IS NOT NULL AND start_at <= NOW())
                  OR
                  (start_at IS NULL AND
                   (shift_date::TEXT || ' ' || start_time::TEXT)::TIMESTAMP
                       AT TIME ZONE timezone
                   <= NOW())
              )
            RETURNING id
        )
        SELECT COUNT(*) INTO v_count FROM timed_out;
        IF v_count > 0 THEN operation := 'UNASSIGNED_KICKOFF_CANCELLED'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('UNASSIGNED_KICKOFF_CANCELLED', v_state, v_msg);
        operation := 'UNASSIGNED_KICKOFF_CANCELLED_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 2b. Drafts reaching kickoff (TTS <= 0) -> S10:
    --     Code C: Draft+Unassigned never published (S1)
    --     Code D: Draft+Assigned never published (S2)
    --     The assignee stays (a started shift cannot change hands).
    BEGIN
        WITH draft_cancelled AS (
            UPDATE public.shifts SET
                lifecycle_status     = 'Cancelled'::shift_lifecycle,
                is_cancelled         = TRUE,
                cancelled_at         = NOW(),
                kickoff_cancel_code  = CASE WHEN assigned_employee_id IS NULL THEN 'C' ELSE 'D' END,
                bidding_status       = 'not_on_bidding'::shift_bidding_status,
                fulfillment_status   = 'none'::shift_fulfillment_status,
                updated_at           = NOW(),
                last_modified_reason = CASE
                                           WHEN assigned_employee_id IS NULL THEN 'Draft+Unassigned never published'
                                           ELSE 'Draft+Assigned never published'
                                       END
            WHERE lifecycle_status = 'Draft'
              AND NOT is_cancelled
              AND COALESCE(start_at,
                    (shift_date::TEXT || ' ' || start_time::TEXT)::TIMESTAMP
                        AT TIME ZONE timezone)
                  BETWEEN TIMESTAMPTZ '2026-11-04 10:00:00+00' AND NOW()
            RETURNING id
        )
        SELECT COUNT(*) INTO v_count FROM draft_cancelled;
        IF v_count > 0 THEN operation := 'DRAFT_KICKOFF_CANCELLED'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('DRAFT_KICKOFF_CANCELLED', v_state, v_msg);
        operation := 'DRAFT_KICKOFF_CANCELLED_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 3. Expire in-flight swap requests S6/S7 -> S4 at kickoff (rs.start_at <= NOW()).
    --    Before auto-start, so a traded shift returns to S4 and then starts.
    BEGIN
        WITH expired_swaps AS (
            UPDATE public.shift_swaps sw SET
                status     = 'EXPIRED',
                updated_at = NOW()
            FROM public.shifts rs
            WHERE rs.id = sw.requester_shift_id
              AND sw.status IN ('OPEN', 'MANAGER_PENDING', 'OFFER_SELECTED')
              AND (
                  (sw.expires_at IS NOT NULL AND sw.expires_at <= NOW())
                  OR
                  (rs.start_at IS NOT NULL AND rs.start_at <= NOW())
                  OR
                  (rs.start_at IS NULL AND
                   (rs.shift_date::TEXT || ' ' || rs.start_time::TEXT)::TIMESTAMP
                       AT TIME ZONE rs.timezone
                   <= NOW())
              )
            RETURNING sw.id, sw.requester_shift_id, sw.target_shift_id
        ),
        expired_offers AS (
            UPDATE public.swap_offers so SET
                status     = 'EXPIRED',
                updated_at = NOW()
            FROM expired_swaps e
            WHERE so.swap_request_id = e.id
              AND so.status IN ('SUBMITTED', 'SELECTED')
            RETURNING so.id
        ),
        to_revert AS (
            SELECT DISTINCT ON (s.id)
                   s.id,
                   s.assigned_employee_id,
                   public.get_shift_fsm_state(s.lifecycle_status, s.assignment_status, s.assignment_outcome, s.trading_status, s.is_cancelled, s.bidding_status) AS from_state,
                   public.get_shift_fsm_state(s.lifecycle_status, s.assignment_status, s.assignment_outcome, 'NoTrade'::public.shift_trading, s.is_cancelled, s.bidding_status) AS to_state
            FROM public.shifts s
            JOIN expired_swaps e ON s.id IN (e.requester_shift_id, e.target_shift_id)
            WHERE s.trading_status IN ('TradeRequested', 'TradeAccepted')
        ),
        reverted AS (
            UPDATE public.shifts s SET
                trading_status       = 'NoTrade',
                trade_requested_at   = NULL,
                updated_at           = NOW(),
                last_modified_reason = 'Swap request expired: not concluded before kickoff — reverted to confirmed (S4)'
            FROM to_revert t
            WHERE s.id = t.id
            RETURNING s.id
        ),
        logged AS (
            INSERT INTO public.shift_events (shift_id, employee_id, event_type, event_time, metadata, actor_role, domain)
            SELECT t.id, t.assigned_employee_id, 'OP_APPLIED', NOW(),
                   jsonb_build_object('op', 'trade_expired', 'domain', 'trade',
                                      'from_state', t.from_state, 'to_state', t.to_state,
                                      'reason', 'Swap request expired: not concluded before kickoff — reverted to confirmed (S4)',
                                      'source', 'process_shift_timers'),
                   'system', 'trade'
            FROM to_revert t
            ON CONFLICT ON CONSTRAINT uniq_shift_event DO NOTHING
            RETURNING 1
        )
        SELECT COUNT(*) INTO v_count FROM expired_swaps;
        IF v_count > 0 THEN operation := 'SWAP_EXPIRED'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('SWAP_EXPIRED', v_state, v_msg);
        operation := 'SWAP_EXPIRED_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 3b. An offered shift reached its start while the request is still open:
    --     that offer lapses (hold released); the request stays open for others.
    BEGIN
        WITH lapsed AS (
            UPDATE public.swap_offers so SET
                status     = 'EXPIRED',
                updated_at = NOW()
            FROM public.shifts os, public.shift_swaps sw
            WHERE os.id = so.offered_shift_id
              AND sw.id = so.swap_request_id
              AND sw.status = 'OPEN'
              AND so.status = 'SUBMITTED'
              AND COALESCE(os.start_at,
                    (os.shift_date::TEXT || ' ' || os.start_time::TEXT)::TIMESTAMP
                        AT TIME ZONE os.timezone) <= NOW()
            RETURNING so.id
        )
        SELECT COUNT(*) INTO v_count FROM lapsed;
        IF v_count > 0 THEN operation := 'SWAP_OFFER_LAPSED'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('SWAP_OFFER_LAPSED', v_state, v_msg);
        operation := 'SWAP_OFFER_LAPSED_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 4. Auto-start S4 -> S8
    BEGIN
        WITH started AS (
            UPDATE public.shifts SET
                lifecycle_status     = 'InProgress',
                updated_at           = NOW(),
                last_modified_reason = 'Auto-started: scheduled start time reached'
            WHERE lifecycle_status = 'Published'
              AND assignment_outcome IN ('confirmed', 'emergency_assigned')
              AND (
                  (start_at IS NOT NULL AND start_at <= NOW())
                  OR
                  (start_at IS NULL AND
                   (shift_date::TEXT || ' ' || start_time::TEXT)::TIMESTAMP
                       AT TIME ZONE timezone
                   <= NOW())
              )
            RETURNING id
        )
        SELECT COUNT(*) INTO v_count FROM started;
        IF v_count > 0 THEN operation := 'AUTO_START'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('AUTO_START', v_state, v_msg);
        operation := 'AUTO_START_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 4b. Missing arrival at start + 0m (flips to on_time / late_in if employee punches in later)
    BEGIN
        WITH missing_in AS (
            INSERT INTO public.timesheets (
                shift_id,
                employee_id,
                organization_id,
                arrival_track,
                source
            )
            SELECT
                s.id,
                s.assigned_employee_id,
                s.organization_id,
                'missing'::public.attendance_arrival_track,
                'system_timer'
            FROM public.shifts s
            WHERE s.lifecycle_status = 'InProgress'
              AND s.assigned_employee_id IS NOT NULL
              AND NOT s.is_cancelled
              AND (
                  (s.start_at IS NOT NULL AND s.start_at <= NOW())
                  OR
                  (s.start_at IS NULL AND
                   (s.shift_date::TEXT || ' ' || s.start_time::TEXT)::TIMESTAMP
                       AT TIME ZONE s.timezone
                   <= NOW())
              )
              AND (
                  (s.end_at IS NOT NULL AND s.end_at > NOW())
                  OR
                  (s.end_at IS NULL AND
                   ((s.shift_date + s.end_time)
                     + CASE WHEN s.end_time <= s.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END)
                       AT TIME ZONE s.timezone
                   > NOW())
              )
              AND NOT EXISTS (
                  SELECT 1 FROM public.leave_requests lr
                  WHERE lr.employee_id = s.assigned_employee_id
                    AND lr.status = 'approved'
                    AND s.shift_date BETWEEN lr.start_date::date AND lr.end_date::date
              )
              AND NOT EXISTS (
                  SELECT 1 FROM public.timesheets t
                  WHERE t.shift_id = s.id AND t.arrival_track IS NOT NULL
              )
            ON CONFLICT (shift_id) DO UPDATE
              SET arrival_track = 'missing'::public.attendance_arrival_track,
                  updated_at    = NOW()
            WHERE public.timesheets.clock_in IS NULL
              AND public.timesheets.arrival_track IS NULL
            RETURNING shift_id
        )
        SELECT COUNT(*) INTO v_count FROM missing_in;
        IF v_count > 0 THEN operation := 'MISSING_ARRIVAL'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('MISSING_ARRIVAL', v_state, v_msg);
        operation := 'MISSING_ARRIVAL_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 5. Auto-complete S8 -> S9 (for shifts without an open punch)
    BEGIN
        WITH completed AS (
            UPDATE public.shifts s SET
                lifecycle_status     = 'Completed',
                updated_at           = NOW(),
                last_modified_reason = 'Auto-completed: scheduled end time reached'
            WHERE s.lifecycle_status = 'InProgress'
              AND (
                  (s.end_at IS NOT NULL AND s.end_at <= NOW())
                  OR
                  (s.end_at IS NULL AND
                   ((s.shift_date + s.end_time)
                     + CASE WHEN s.end_time <= s.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END)
                       AT TIME ZONE s.timezone
                   <= NOW())
              )
              AND NOT EXISTS (
                  SELECT 1 FROM public.timesheets t
                  WHERE t.shift_id = s.id
                    AND t.clock_in IS NOT NULL
                    AND t.clock_out IS NULL
              )
            RETURNING s.id
        )
        SELECT COUNT(*) INTO v_count FROM completed;
        IF v_count > 0 THEN operation := 'AUTO_COMPLETE'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('AUTO_COMPLETE', v_state, v_msg);
        operation := 'AUTO_COMPLETE_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 6. No-show at end + 0m: shift has ENDED and nobody clocked in (unless on approved leave).
    BEGIN
        WITH eligible_no_shows AS (
            SELECT
                s.id AS shift_id,
                s.assigned_employee_id AS employee_id,
                s.organization_id,
                public.get_shift_fsm_state(
                    s.lifecycle_status, s.assignment_status, s.assignment_outcome,
                    s.trading_status, s.is_cancelled, s.bidding_status
                ) AS from_state
            FROM public.shifts s
            LEFT JOIN public.timesheets t ON t.shift_id = s.id
            WHERE s.lifecycle_status IN ('InProgress', 'Completed')
              AND s.assigned_employee_id IS NOT NULL
              AND NOT s.is_cancelled
              AND t.clock_in IS NULL
              AND t.clock_out IS NULL
              AND COALESCE(t.is_no_show, false) = false
              AND (
                  (s.end_at IS NOT NULL AND s.end_at <= NOW())
                  OR
                  (s.end_at IS NULL AND
                   ((s.shift_date + s.end_time)
                     + CASE WHEN s.end_time <= s.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END)
                       AT TIME ZONE s.timezone
                   <= NOW())
              )
              AND NOT EXISTS (
                  SELECT 1 FROM public.leave_requests lr
                  WHERE lr.employee_id = s.assigned_employee_id
                    AND lr.status = 'approved'
                    AND s.shift_date BETWEEN lr.start_date::date AND lr.end_date::date
              )
        ),
        upserted_ts AS (
            INSERT INTO public.timesheets (
                shift_id,
                employee_id,
                organization_id,
                arrival_track,
                departure_track,
                source
            )
            SELECT
                e.shift_id,
                e.employee_id,
                e.organization_id,
                'missing'::public.attendance_arrival_track,
                'missing'::public.attendance_departure_track,
                'system_timer'
            FROM eligible_no_shows e
            ON CONFLICT (shift_id) DO UPDATE
              SET arrival_track   = 'missing'::public.attendance_arrival_track,
                  departure_track = 'missing'::public.attendance_departure_track,
                  updated_at      = NOW()
            WHERE public.timesheets.clock_in IS NULL
              AND public.timesheets.clock_out IS NULL
            RETURNING shift_id, employee_id
        ),
        updated_shifts AS (
            UPDATE public.shifts s SET
                lifecycle_status     = 'Completed',
                assignment_outcome   = 'no_show'::public.shift_assignment_outcome,
                updated_at           = NOW(),
                last_modified_reason = 'No-show: scheduled end time reached with no punch'
            FROM upserted_ts u
            WHERE s.id = u.shift_id
            RETURNING s.id
        ),
        upserted_billables AS (
            INSERT INTO public.billables (
                shift_id,
                employee_id,
                organization_id,
                timesheet_id,
                status,
                gross_length_minutes,
                net_length_minutes,
                unpaid_break_minutes,
                paid_break_minutes,
                hours_source
            )
            SELECT
                u.shift_id,
                u.employee_id,
                e.organization_id,
                ts.id,
                'no_show'::public.timesheet_status,
                0,
                0,
                0,
                0,
                'no_show'
            FROM upserted_ts u
            JOIN eligible_no_shows e ON e.shift_id = u.shift_id
            LEFT JOIN public.timesheets ts ON ts.shift_id = u.shift_id
            ON CONFLICT (shift_id) DO UPDATE
              SET status               = 'no_show'::public.timesheet_status,
                  gross_length_minutes = 0,
                  net_length_minutes   = 0,
                  unpaid_break_minutes = 0,
                  paid_break_minutes   = 0,
                  hours_source         = 'no_show',
                  updated_at           = NOW()
            WHERE public.billables.status IN ('draft'::public.timesheet_status, 'no_show'::public.timesheet_status)
            RETURNING id
        ),
        logged_no_shows AS (
            INSERT INTO public.shift_events (shift_id, employee_id, event_type, event_time, metadata)
            SELECT
                u.shift_id,
                u.employee_id,
                'NO_SHOW'::public.shift_event_type,
                NOW(),
                jsonb_build_object('from_state', e.from_state, 'to_state', 'S9', 'source', 'process_shift_timers')
            FROM upserted_ts u
            JOIN eligible_no_shows e ON e.shift_id = u.shift_id
            ON CONFLICT (shift_id, employee_id, event_type, event_time) DO NOTHING
            RETURNING 1
        )
        SELECT COUNT(*) INTO v_count FROM upserted_ts;
        IF v_count > 0 THEN operation := 'NO_SHOW'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('NO_SHOW', v_state, v_msg);
        operation := 'NO_SHOW_FAILED'; affected := 0; RETURN NEXT;
    END;
    v_count := 0;

    -- 7. Missing departure at end + 0m: clocked in, scheduled end reached, no clock-out yet.
    --    (Auto-clockout is intentionally retired: clock_out remains NULL until worker punches out
    --    or manager supplies billable_end on public.billables.)
    BEGIN
        WITH missing_out AS (
            UPDATE public.timesheets t SET
                departure_track = 'missing'::public.attendance_departure_track,
                updated_at      = NOW()
            FROM public.shifts s
            WHERE s.id = t.shift_id
              AND s.lifecycle_status IN ('InProgress', 'Completed')
              AND NOT s.is_cancelled
              AND t.clock_in IS NOT NULL
              AND t.clock_out IS NULL
              AND t.departure_track IS NULL
              AND (
                  (s.end_at IS NOT NULL AND s.end_at <= NOW())
                  OR
                  (s.end_at IS NULL AND
                   ((s.shift_date + s.end_time)
                     + CASE WHEN s.end_time <= s.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END)
                       AT TIME ZONE s.timezone
                   <= NOW())
              )
            RETURNING t.shift_id
        )
        SELECT COUNT(*) INTO v_count FROM missing_out;
        IF v_count > 0 THEN operation := 'MISSING_DEPARTURE'; affected := v_count; RETURN NEXT; END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
        PERFORM internal.record_timer_step_failure('MISSING_DEPARTURE', v_state, v_msg);
        operation := 'MISSING_DEPARTURE_FAILED'; affected := 0; RETURN NEXT;
    END;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.recalc_shift_utc_timestamps()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NEW.shift_date IS NOT NULL AND NEW.start_time IS NOT NULL AND NEW.end_time IS NOT NULL THEN
    -- Build the local wall-clock time first and convert once: adding '1 day'
    -- to a timestamptz happens in the session zone and is an hour out on DST nights.
    NEW.start_at := (NEW.shift_date + NEW.start_time)
                    AT TIME ZONE NEW.timezone;
    NEW.end_at := (NEW.shift_date + CASE WHEN NEW.end_time <= NEW.start_time THEN 1 ELSE 0 END + NEW.end_time)
                  AT TIME ZONE NEW.timezone;
  END IF;

  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_accept_trade(p_swap_id uuid, p_offer_id uuid, p_offerer_id uuid, p_offer_shift_id uuid DEFAULT NULL::uuid, p_compliance_snapshot jsonb DEFAULT NULL::jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller    uuid := auth.uid();
  v_swap      shift_swaps%ROWTYPE;
  v_offer     swap_offers%ROWTYPE;
  v_shift_ids uuid[];
  v_req       shifts%ROWTYPE;
  v_off       shifts%ROWTYPE;
  v_start_req timestamptz;
  v_start_off timestamptz;
BEGIN
  -- 1. Lock the swap row and verify it is still OPEN
  SELECT * INTO v_swap FROM shift_swaps WHERE id = p_swap_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Swap request not found', 'code', 'SWAP_NOT_FOUND');
  END IF;

  -- 1a. AUTHORIZATION (H2): only the swap's requester may accept an offer on it.
  IF v_caller IS NOT NULL
     AND v_caller <> v_swap.requester_id
     AND NOT public.can_act_on_shift('swap.approve', v_swap.requester_shift_id) THEN
    RETURN json_build_object('success', false, 'error', 'Not authorized to accept this swap', 'code', 'FORBIDDEN');
  END IF;

  IF v_swap.status <> 'OPEN' THEN
    RETURN json_build_object(
      'success', false,
      'error', format('Swap is no longer OPEN (current status: %s)', v_swap.status),
      'code', 'SWAP_NOT_OPEN'
    );
  END IF;

  -- 1b. OFFER INTEGRITY
  SELECT * INTO v_offer FROM swap_offers WHERE id = p_offer_id FOR UPDATE;
  IF NOT FOUND OR v_offer.swap_request_id <> p_swap_id THEN
    RETURN json_build_object('success', false, 'error', 'Offer does not belong to this swap', 'code', 'OFFER_MISMATCH');
  END IF;
  IF v_offer.offerer_id <> p_offerer_id THEN
    RETURN json_build_object('success', false, 'error', 'Offerer does not match the offer', 'code', 'OFFERER_MISMATCH');
  END IF;
  IF v_offer.status <> 'SUBMITTED' THEN
    RETURN json_build_object(
      'success', false,
      'error', format('Offer is not selectable (status: %s)', v_offer.status),
      'code', 'OFFER_NOT_SUBMITTED'
    );
  END IF;

  -- 1c. COMPLIANCE GUARD
  IF p_compliance_snapshot IS NULL
     OR COALESCE((p_compliance_snapshot->>'feasible')::boolean, false) = false THEN
    RETURN json_build_object('success', false, 'error', 'Compliance snapshot missing or not feasible', 'code', 'COMPLIANCE_REQUIRED');
  END IF;

  -- 1d. BOTH SHIFTS STILL TRADEABLE: the offered shift is read from the offer
  -- row (never trusted from the client), still B's and confirmed; neither has
  -- started. Review expires at whichever start comes first (D7).
  SELECT * INTO v_req FROM shifts WHERE id = v_swap.requester_shift_id;
  SELECT * INTO v_off FROM shifts WHERE id = v_offer.offered_shift_id FOR UPDATE;
  IF v_off.assigned_employee_id IS DISTINCT FROM v_offer.offerer_id
     OR public.get_shift_fsm_state(v_off.lifecycle_status, v_off.assignment_status,
          v_off.assignment_outcome, v_off.trading_status, v_off.is_cancelled) <> 'S4' THEN
    RETURN json_build_object('success', false, 'error', 'The offered shift is no longer available', 'code', 'OFFER_STALE');
  END IF;
  v_start_req := COALESCE(v_req.start_at, (v_req.shift_date::text || ' ' || v_req.start_time::text)::timestamp
                                          AT TIME ZONE v_req.timezone);
  v_start_off := COALESCE(v_off.start_at, (v_off.shift_date::text || ' ' || v_off.start_time::text)::timestamp
                                          AT TIME ZONE v_off.timezone);
  IF LEAST(v_start_req, v_start_off) <= now() THEN
    RETURN json_build_object('success', false, 'error', 'Time locked: a shift has already started', 'code', 'TIME_LOCKED');
  END IF;

  -- 2. Move swap to MANAGER_PENDING
  UPDATE shift_swaps
  SET
    status          = 'MANAGER_PENDING',
    target_id       = p_offerer_id,
    target_shift_id = v_offer.offered_shift_id,
    expires_at      = LEAST(v_start_req, v_start_off),
    updated_at      = NOW()
  WHERE id = p_swap_id;

  -- 3. Mark chosen offer as SELECTED
  UPDATE swap_offers
  SET status              = 'SELECTED',
      compliance_snapshot = p_compliance_snapshot
  WHERE id = p_offer_id;

  -- 4. Reject all other outstanding offers for this swap
  UPDATE swap_offers
  SET status = 'REJECTED'
  WHERE swap_request_id = p_swap_id
    AND id <> p_offer_id
    AND status = 'SUBMITTED';

  -- 5. Lock both shifts to TradeAccepted
  v_shift_ids := ARRAY[v_swap.requester_shift_id, v_offer.offered_shift_id];
  UPDATE shifts
  SET trading_status = 'TradeAccepted'
  WHERE id = ANY(v_shift_ids)
    AND id IS NOT NULL;

  RETURN json_build_object('success', true);

EXCEPTION WHEN OTHERS THEN
  RETURN json_build_object('success', false, 'error', SQLERRM, 'code', SQLSTATE);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_approve_peer_swap(p_requester_shift_id uuid, p_offered_shift_id uuid, p_requester_id uuid, p_offerer_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_requester_shift shifts%ROWTYPE;
  v_offered_shift shifts%ROWTYPE;
  v_batch uuid := gen_random_uuid();
  v_performer_name text;
  v_performer_role text; 
BEGIN
  SELECT * INTO v_requester_shift FROM shifts WHERE id = p_requester_shift_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Requester shift not found';
  END IF;

  IF p_offered_shift_id IS NOT NULL THEN
    SELECT * INTO v_offered_shift FROM shifts WHERE id = p_offered_shift_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Offered shift not found';
    END IF;
  END IF;

  -- D1: a trade is pre-start only. The expiry sweep normally ends it at the
  -- earlier start; this closes the window before the next sweep runs.
  IF COALESCE(v_requester_shift.start_at, (v_requester_shift.shift_date::text || ' ' || v_requester_shift.start_time::text)::timestamp
                AT TIME ZONE v_requester_shift.timezone) <= now()
     OR (p_offered_shift_id IS NOT NULL
         AND COALESCE(v_offered_shift.start_at, (v_offered_shift.shift_date::text || ' ' || v_offered_shift.start_time::text)::timestamp
                AT TIME ZONE v_offered_shift.timezone) <= now()) THEN
    RAISE EXCEPTION 'TIME_LOCKED: a shift in this trade has already started' USING ERRCODE = 'check_violation';
  END IF;

  SELECT 
    COALESCE(full_name, first_name || ' ' || last_name, 'Unknown User'),
    COALESCE(legacy_system_role::text, 'manager') 
  INTO v_performer_name, v_performer_role
  FROM profiles
  WHERE id = auth.uid();

  v_performer_name := COALESCE(v_performer_name, 'Unknown User');
  v_performer_role := COALESCE(v_performer_role, 'manager');
  
  IF v_performer_role NOT IN ('admin', 'manager', 'team_lead', 'team_member') THEN
      v_performer_role := 'manager';
  END IF;

  UPDATE shifts 
  SET assigned_employee_id = p_offerer_id,
      assignment_outcome = 'confirmed',
      updated_at = NOW(),
      trade_requested_at = NULL,
      trading_status = 'NoTrade'
  WHERE id = p_requester_shift_id;

  IF p_offered_shift_id IS NOT NULL THEN
    UPDATE shifts 
    SET assigned_employee_id = p_requester_id,
        assignment_outcome = 'confirmed',
        updated_at = NOW(),
        trade_requested_at = NULL,
        trading_status = 'NoTrade'
    WHERE id = p_offered_shift_id;
  END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_clock_out_shift(p_shift_id uuid, p_user_id uuid, p_lat double precision DEFAULT NULL::double precision, p_lon double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'hr'
AS $function$
DECLARE
  v_shift           public.shifts%ROWTYPE;
  v_ts              public.timesheets%ROWTYPE;
  v_org             public.organizations%ROWTYPE;
  v_now             timestamptz := clock_timestamp();
  v_effective_end   timestamptz;
  v_departure_track public.attendance_departure_track;
  v_distance_m      double precision := 0;
  v_min_distance_m  double precision;
  v_loc             RECORD;
  v_any_location    boolean := false;
  v_inside          boolean := false;
  v_gross_minutes   numeric;
  v_break_minutes   integer;
  v_meal_is_paid    boolean := false;
  v_net_minutes     numeric;
  v_early_out       boolean;
  v_earth_radius    CONSTANT double precision := 6371000;
  v_lat1_rad        double precision;
  v_lat2_rad        double precision;
  v_dlat            double precision;
  v_dlon            double precision;
  v_a               double precision;
  v_dist            double precision;
  v_from_state      text;
  v_to_state        text;
BEGIN
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift not found');
  END IF;

  IF p_user_id IS DISTINCT FROM auth.uid() AND NOT public.can_act_on_shift('timesheet.approve', p_shift_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authorized to clock out on behalf of this employee');
  END IF;
  IF v_shift.assigned_employee_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift is not assigned to this employee');
  END IF;

  SELECT * INTO v_ts FROM public.timesheets WHERE shift_id = p_shift_id FOR UPDATE;
  IF NOT FOUND OR v_ts.clock_in IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Must clock in before clocking out');
  END IF;

  IF v_ts.clock_out IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Already clocked out');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.timesheet_breaks tb
    WHERE tb.timesheet_id = v_ts.id
      AND tb.break_end IS NULL
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error',   'You must end your active unpaid break before clocking out'
    );
  END IF;

  IF p_lat IS NULL OR p_lon IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Location required to clock out');
  END IF;

  v_min_distance_m := NULL;
  v_inside := false;
  FOR v_loc IN
    SELECT lat, lng, radius_m
    FROM public.allowed_locations
    WHERE org_id = v_shift.organization_id AND is_active = true
  LOOP
    v_any_location := true;
    v_lat1_rad := radians(v_loc.lat);
    v_lat2_rad := radians(p_lat);
    v_dlat     := radians(p_lat - v_loc.lat);
    v_dlon     := radians(p_lon - v_loc.lng);
    v_a        := sin(v_dlat / 2)^2 + cos(v_lat1_rad) * cos(v_lat2_rad) * sin(v_dlon / 2)^2;
    v_dist     := v_earth_radius * 2 * atan2(sqrt(v_a), sqrt(1 - v_a));

    IF v_min_distance_m IS NULL OR v_dist < v_min_distance_m THEN
      v_min_distance_m := v_dist;
    END IF;
    IF v_dist <= v_loc.radius_m THEN
      v_inside     := true;
      v_distance_m := v_dist;
    END IF;
  END LOOP;

  IF v_any_location AND NOT v_inside THEN
    RETURN jsonb_build_object(
      'success',    false,
      'error',      'You are too far from any allowed location to clock out',
      'distance_m', round(COALESCE(v_min_distance_m, 0)::numeric, 1)
    );
  END IF;

  IF NOT v_any_location THEN
    SELECT * INTO v_org FROM public.organizations WHERE id = v_shift.organization_id;
    IF FOUND AND v_org.venue_lat IS NOT NULL AND v_org.venue_lon IS NOT NULL THEN
      v_lat1_rad := radians(v_org.venue_lat);
      v_lat2_rad := radians(p_lat);
      v_dlat     := radians(p_lat - v_org.venue_lat);
      v_dlon     := radians(p_lon - v_org.venue_lon);
      v_a        := sin(v_dlat / 2)^2 + cos(v_lat1_rad) * cos(v_lat2_rad) * sin(v_dlon / 2)^2;
      v_distance_m := v_earth_radius * 2 * atan2(sqrt(v_a), sqrt(1 - v_a));
      IF v_distance_m > 100 THEN
        RETURN jsonb_build_object(
          'success',    false,
          'error',      'You are too far from the venue to clock out',
          'distance_m', round(v_distance_m::numeric, 1)
        );
      END IF;
    END IF;
  END IF;

  IF v_shift.end_at IS NOT NULL THEN
    v_effective_end := v_shift.end_at;
  ELSE
    v_effective_end := (
      (v_shift.shift_date + v_shift.end_time)
      + CASE WHEN v_shift.end_time <= v_shift.start_time THEN INTERVAL '1 day' ELSE INTERVAL '0' END
    ) AT TIME ZONE v_shift.timezone;
  END IF;

  IF v_now < v_effective_end - INTERVAL '7 minutes 30 seconds' THEN
    v_departure_track := 'early_out';
  ELSIF v_now <= v_effective_end + INTERVAL '7 minutes 30 seconds' THEN
    v_departure_track := 'on_time';
  ELSE
    v_departure_track := 'late_out';
  END IF;

  v_early_out := (v_departure_track = 'early_out');

  SELECT SUM(tb.duration_minutes)::integer
    INTO v_break_minutes
    FROM public.timesheet_breaks tb
   WHERE tb.timesheet_id = v_ts.id
     AND tb.break_end IS NOT NULL;

  v_meal_is_paid := EXISTS (
    SELECT 1 FROM hr.roles r
    WHERE r.id = v_shift.role_id
      AND public.role_name_is_security(r.name)
  );

  v_gross_minutes := EXTRACT(EPOCH FROM (v_now - v_ts.clock_in)) / 60.0;
  v_net_minutes   := GREATEST(
    0,
    v_gross_minutes - CASE WHEN v_meal_is_paid THEN 0 ELSE COALESCE(v_break_minutes, 0) END
  );

  UPDATE public.timesheets SET
    clock_out       = v_now,
    departure_track = v_departure_track,
    updated_at      = v_now
  WHERE id = v_ts.id
    AND clock_out IS NULL;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Already clocked out');
  END IF;

  v_from_state := public.get_shift_fsm_state(
    v_shift.lifecycle_status, v_shift.assignment_status,
    v_shift.assignment_outcome, v_shift.trading_status,
    v_shift.is_cancelled, v_shift.bidding_status
  );

  UPDATE public.shifts SET
    lifecycle_status = 'Completed'::public.shift_lifecycle,
    updated_at       = v_now
  WHERE id = p_shift_id;

  UPDATE public.billables SET
    timesheet_id = v_ts.id,
    updated_at   = v_now
  WHERE shift_id = p_shift_id
    AND payroll_exported = false;

  v_to_state := public.get_shift_fsm_state(
    'Completed'::public.shift_lifecycle, v_shift.assignment_status,
    v_shift.assignment_outcome, v_shift.trading_status,
    v_shift.is_cancelled, v_shift.bidding_status
  );

  INSERT INTO public.shift_events (
    shift_id, employee_id, actor_id, event_type, event_time, metadata, actor_role, domain
  ) VALUES (
    p_shift_id,
    v_shift.assigned_employee_id,
    p_user_id,
    CASE WHEN v_early_out THEN 'EARLY_OUT' ELSE 'OP_APPLIED' END::public.shift_event_type,
    v_now,
    jsonb_build_object(
      'op', 'clock_out',
      'domain', 'attendance',
      'departure', CASE
                     WHEN v_departure_track = 'early_out' THEN 'early'
                     WHEN v_departure_track = 'late_out' THEN 'late'
                     ELSE 'on_time'
                   END,
      'departure_track', v_departure_track::text,
      'net_minutes', round(v_net_minutes::numeric, 0),
      'actual_unpaid_break_minutes', v_break_minutes,
      'from_state', v_from_state,
      'to_state',   v_to_state,
      'source', 'sm_clock_out_shift'
    ),
    'employee',
    'attendance'
  )
  ON CONFLICT (shift_id, employee_id, event_type, event_time) DO NOTHING;

  RETURN jsonb_build_object(
    'success',                     true,
    'departure_track',             v_departure_track::text,
    'clock_out',                   v_now,
    'actual_end',                  v_now,
    'actual_net_minutes',          round(v_net_minutes::numeric, 0),
    'actual_unpaid_break_minutes', v_break_minutes,
    'early_out',                   v_early_out,
    'distance_m',                  round(v_distance_m::numeric, 1)
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_create_swap_request(p_requester_shift_id uuid, p_target_id uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller  uuid := auth.uid();
  v_shift   shifts%ROWTYPE;
  v_start   timestamptz;
  v_swap_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Not authenticated', 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT * INTO v_shift FROM shifts WHERE id = p_requester_shift_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Shift not found', 'code', 'SHIFT_NOT_FOUND');
  END IF;

  IF v_shift.assigned_employee_id IS DISTINCT FROM v_caller AND NOT public.can_act_on_shift('swap.approve', v_shift.id) THEN
    RETURN json_build_object('success', false, 'error', 'You are not assigned to this shift', 'code', 'FORBIDDEN');
  END IF;

  v_start := COALESCE(
    v_shift.start_at,
    (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp
      AT TIME ZONE v_shift.timezone
  );
  IF v_start IS NOT NULL AND v_start <= now() THEN
    RETURN json_build_object('success', false, 'error', 'Time locked: shift has already started', 'code', 'TIME_LOCKED');
  END IF;

  IF v_shift.trading_status IS DISTINCT FROM 'NoTrade' THEN
    RETURN json_build_object('success', false, 'error', 'This shift is already in a trade', 'code', 'TRADE_IN_PROGRESS');
  END IF;

  IF public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
       v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled) <> 'S4' THEN
    RETURN json_build_object('success', false, 'error', 'Only a confirmed shift can be posted for trade', 'code', 'INVALID_STATE');
  END IF;

  IF public.shift_is_held(p_requester_shift_id) THEN
    RETURN json_build_object('success', false, 'error', 'This shift is offered in another trade — withdraw that offer first', 'code', 'TRADE_IN_PROGRESS');
  END IF;

  IF EXISTS (
    SELECT 1 FROM shift_swaps
    WHERE requester_shift_id = p_requester_shift_id
      AND status IN ('OPEN', 'MANAGER_PENDING')
  ) THEN
    RETURN json_build_object('success', false, 'error', 'An active swap already exists for this shift', 'code', 'SWAP_EXISTS');
  END IF;

  INSERT INTO shift_swaps (requester_id, requester_shift_id, target_id, reason, status)
  VALUES (v_caller, p_requester_shift_id, p_target_id, p_reason, 'OPEN')
  RETURNING id INTO v_swap_id;

  UPDATE shifts
  SET trading_status = 'TradeRequested', trade_requested_at = now()
  WHERE id = p_requester_shift_id;

  RETURN json_build_object('success', true, 'swap_id', v_swap_id);
EXCEPTION WHEN OTHERS THEN
  RETURN json_build_object('success', false, 'error', SQLERRM, 'code', SQLSTATE);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_employee_drop_shift(p_shift_id uuid, p_employee_id uuid DEFAULT auth.uid(), p_reason text DEFAULT NULL::text, p_reason_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_shift          RECORD;
    v_state          text;
    v_reason         public.cancellation_reasons%ROWTYPE;
    v_notice         interval;
    v_notice_hours   numeric;
    v_is_critical    boolean;
    v_urgency        text;
    v_event_type     public.shift_event_type;
    -- Standard vs critical (late) cancellation, and the urgent lane (B-D3).
    v_cancel_cutoff  constant interval := interval '24 hours';
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_assignee_or(p_shift_id, p_employee_id, 'shift.assign');
    SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Shift not found or deleted');
    END IF;

    IF v_shift.assigned_employee_id IS DISTINCT FROM p_employee_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'You are not assigned to this shift');
    END IF;

    v_state := public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
                                          v_shift.assignment_outcome, v_shift.trading_status,
                                          v_shift.is_cancelled);

    -- S4 only: an unanswered offer (S3) is rejected, which costs the employee
    -- nothing; dropping it logged a cancellation against them
    IF v_state <> 'S4' THEN
        RETURN jsonb_build_object('success', false, 'code', 'ILLEGAL_STATE',
            'error', format('sm_employee_drop_shift requires state S4, current state is %s', v_state));
    END IF;

    IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp AT TIME ZONE v_shift.timezone) <= now() THEN
        RETURN jsonb_build_object('success', false, 'code', 'SHIFT_STARTED',
            'error', 'This shift has already started and cannot be dropped');
    END IF;

    IF public.shift_is_held(p_shift_id) THEN
        RETURN jsonb_build_object('success', false, 'code', 'TRADE_IN_PROGRESS',
            'error', 'This shift is offered in a trade — withdraw the offer before dropping it');
    END IF;

    IF p_reason_code IS NOT NULL THEN
        SELECT * INTO v_reason
        FROM public.cancellation_reasons
        WHERE code = p_reason_code AND is_active;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false,
                'error', format('Unknown cancellation reason: %s', p_reason_code));
        END IF;

        IF v_reason.requires_note AND COALESCE(btrim(p_reason), '') = '' THEN
            RETURN jsonb_build_object('success', false,
                'error', format('Reason "%s" requires a note', v_reason.label));
        END IF;
    END IF;

    v_notice       := v_shift.start_at - now();
    v_notice_hours := ROUND(EXTRACT(epoch FROM v_notice)::numeric / 3600, 2);
    v_is_critical  := v_shift.start_at IS NOT NULL AND v_notice <= v_cancel_cutoff;
    v_urgency      := CASE
                          WHEN v_shift.start_at IS NULL             THEN 'normal'
                          WHEN v_notice <= v_cancel_cutoff          THEN 'urgent'
                          ELSE 'normal'
                      END;
    v_event_type   := CASE WHEN v_is_critical THEN 'LATE_CANCELLED' ELSE 'CANCELLED' END::public.shift_event_type;

    PERFORM set_config('app.audit.employee_drop', '1', true);

    UPDATE public.shifts SET
        assigned_employee_id = NULL,
        assigned_at          = NULL,
        assignment_status    = 'unassigned'::public.shift_assignment_status,
        assignment_outcome   = NULL,
        bidding_status       = 'on_bidding'::public.shift_bidding_status,
        fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
        last_dropped_by      = p_employee_id,
        last_rejected_by     = NULL,
        last_modified_by     = p_employee_id,
        updated_at           = NOW()
    WHERE id = p_shift_id;

    PERFORM set_config('app.audit.employee_drop', '0', true);

    INSERT INTO public.shift_events
        (shift_id, employee_id, actor_id, event_type, event_time, metadata, actor_role, domain)
    VALUES (
        p_shift_id,
        p_employee_id,
        p_employee_id,
        v_event_type,
        now(),
        jsonb_build_object(
            'op',           'employee_drop',
            'from_state',   v_state,
            'to_state',     'S5',
            'cancellation', CASE WHEN v_is_critical THEN 'critical' ELSE 'standard' END,
            'urgency',      v_urgency,
            'notice_hours', v_notice_hours,
            'source',       'sm_employee_drop_shift'
        )
        || CASE WHEN p_reason_code IS NOT NULL
                THEN jsonb_build_object('reason_code', p_reason_code) ELSE '{}'::jsonb END
        || CASE WHEN COALESCE(btrim(p_reason), '') <> ''
                THEN jsonb_build_object('reason_note', btrim(p_reason)) ELSE '{}'::jsonb END,
        'employee',
        'assignment'
    )
    ON CONFLICT ON CONSTRAINT uniq_shift_event DO NOTHING;

    RETURN jsonb_build_object(
        'success',      true,
        'from_state',   v_state,
        'to_state',     'S5',
        'cancellation', CASE WHEN v_is_critical THEN 'critical' ELSE 'standard' END,
        'urgency',      v_urgency,
        'notice_hours', v_notice_hours
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_place_bid(p_shift_id uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_shift  public.shifts%ROWTYPE;
  v_bid    public.shift_bids%ROWTYPE;
  v_rule   text;
  v_detail text;
  v_bid_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated', 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND OR public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
       v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled, v_shift.bidding_status) <> 'S5' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This shift is not open for bidding', 'code', 'NOT_ON_BIDDING');
  END IF;
  IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp
                                AT TIME ZONE v_shift.timezone) <= now() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Bidding closed: the shift has started', 'code', 'BIDDING_CLOSED');
  END IF;
  IF v_caller IN (v_shift.last_dropped_by, v_shift.last_rejected_by) THEN
    RETURN jsonb_build_object('success', false, 'error', 'You dropped or declined this shift, so you cannot bid on it', 'code', 'EXCLUDED');
  END IF;

  SELECT * INTO v_bid FROM public.shift_bids
   WHERE shift_id = p_shift_id AND employee_id = v_caller FOR UPDATE;
  IF FOUND AND v_bid.status = 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'You have already bid on this shift', 'code', 'ALREADY_BID');
  END IF;

  -- hard impossibilities only; every other rule is checked when a winner is picked
  SELECT c.rule_id, c.details INTO v_rule, v_detail
    FROM internal.eba_check_assignment(p_shift_id, v_caller) c
   WHERE c.tier = 'BLOCKING'
     AND c.rule_id IN ('V8_LEAVE_CONFLICT', 'V8_NO_OVERLAP', 'V8_QUALIFICATIONS',
                       'V8_QUALIFICATION_EXPIRED', 'V8_EMPLOYMENT_TARGET')
   LIMIT 1;
  IF v_rule IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_detail, 'code', v_rule);
  END IF;

  IF v_bid.id IS NULL THEN
    INSERT INTO public.shift_bids (shift_id, employee_id, status, notes)
    VALUES (p_shift_id, v_caller, 'pending', p_notes)
    RETURNING id INTO v_bid_id;
  ELSE
    UPDATE public.shift_bids SET
      status      = 'pending',
      notes       = p_notes,
      created_at  = now(),
      reviewed_at = NULL,
      reviewed_by = NULL,
      updated_at  = now()
    WHERE id = v_bid.id
    RETURNING id INTO v_bid_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'bid_id', v_bid_id);
EXCEPTION WHEN unique_violation THEN
  -- a concurrent bid by the same employee won the race
  RETURN jsonb_build_object('success', false, 'error', 'You have already bid on this shift', 'code', 'ALREADY_BID');
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_refresh_shift_snapshots(p_shift_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF p_shift_id IS NULL THEN
        RETURN;
    END IF;

    DELETE FROM public.assignment_snapshots WHERE shift_id = p_shift_id;

    INSERT INTO public.assignment_snapshots (
        shift_id, episode_seq, employee_id, source,
        became_active_at, ended_at, end_reason,
        attended, late_in, early_out, is_current,
        organization_id, department_id, sub_department_id,
        shift_date, scheduled_start, refreshed_at,
        early_in, late_out, on_time_in, on_time_out, auto_clock_out
    )
    WITH
    late_cancel_threshold AS (
        SELECT interval '24 hours' AS val
    ),
    ordered_events AS (
        SELECT
            se.id           AS event_id,
            se.shift_id,
            se.employee_id,
            se.event_type,
            se.event_time,
            se.metadata
        FROM public.shift_events se
        WHERE se.shift_id = p_shift_id
          AND se.employee_id IS NOT NULL
    ),
    classified AS (
        SELECT
            oe.*,
            (oe.event_type IN ('ASSIGNED','OFFERED','EMERGENCY_ASSIGNED','SWAPPED_IN')) AS is_opening_type,
            (oe.event_type IN ('REJECTED','IGNORED','CANCELLED','LATE_CANCELLED',
                               'SWAPPED_OUT','NO_SHOW','UNASSIGNED'))                    AS is_closing_type
        FROM ordered_events oe
    ),
    boundary_events AS (
        SELECT
            c.shift_id,
            c.event_id,
            c.event_time,
            c.employee_id,
            c.is_opening_type,
            LAG(c.is_closing_type) OVER w AS prev_boundary_was_closing,
            LAG(c.employee_id)     OVER w AS prev_boundary_employee
        FROM classified c
        WHERE c.is_opening_type OR c.is_closing_type
        WINDOW w AS (PARTITION BY c.shift_id ORDER BY c.event_time, c.event_id)
    ),
    boundary_starts AS (
        SELECT
            be.shift_id,
            be.event_id,
            CASE
                WHEN be.is_opening_type AND (
                         be.prev_boundary_employee IS NULL
                      OR be.prev_boundary_was_closing
                      OR be.employee_id IS DISTINCT FROM be.prev_boundary_employee
                     )
                THEN 1 ELSE 0
            END AS starts_new_episode
        FROM boundary_events be
    ),
    episode_assigned AS (
        SELECT
            c.*,
            SUM(COALESCE(bs.starts_new_episode, 0))
                OVER (PARTITION BY c.shift_id ORDER BY c.event_time, c.event_id
                      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS episode_seq
        FROM classified c
        LEFT JOIN boundary_starts bs
               ON bs.shift_id = c.shift_id AND bs.event_id = c.event_id
    ),
    episode_agg AS (
        SELECT
            ea.shift_id,
            ea.episode_seq,
            (ARRAY_AGG(ea.employee_id ORDER BY ea.event_time, ea.event_id))[1] AS employee_id,
            MIN(ea.event_time) AS opened_at,
            MIN(ea.event_time) FILTER (
                WHERE ea.event_type IN ('ACCEPTED','EMERGENCY_ASSIGNED','SWAPPED_IN')
            ) AS became_active_at,
            BOOL_OR(ea.event_type = 'OFFERED')              AS had_offer,
            BOOL_OR(ea.event_type = 'ACCEPTED')             AS had_accept,
            BOOL_OR(ea.event_type = 'ASSIGNED')             AS had_assign,
            BOOL_OR(ea.event_type = 'EMERGENCY_ASSIGNED')    AS had_emergency,
            BOOL_OR(ea.event_type = 'SWAPPED_IN')            AS had_swap_in,
            BOOL_OR(ea.event_type = 'CHECKED_IN')            AS had_checked_in,
            BOOL_OR(ea.event_type = 'LATE_IN')               AS had_late_in_event,
            BOOL_OR(ea.event_type = 'EARLY_OUT')             AS had_early_out_event,
            (ARRAY_AGG(ea.event_type ORDER BY ea.event_time DESC, ea.event_id DESC)
                FILTER (WHERE ea.event_type IN ('REJECTED','IGNORED','CANCELLED','LATE_CANCELLED',
                                                 'SWAPPED_OUT','NO_SHOW','UNASSIGNED')))[1]
                AS closing_event_type,
            (ARRAY_AGG(ea.event_time ORDER BY ea.event_time DESC, ea.event_id DESC)
                FILTER (WHERE ea.event_type IN ('REJECTED','IGNORED','CANCELLED','LATE_CANCELLED',
                                                 'SWAPPED_OUT','NO_SHOW','UNASSIGNED')))[1]
                AS closing_event_time
        FROM episode_assigned ea
        WHERE ea.episode_seq > 0
        GROUP BY ea.shift_id, ea.episode_seq
    ),
    episode_with_shift AS (
        SELECT
            ep.*,
            MAX(ep.episode_seq) OVER (PARTITION BY ep.shift_id) AS max_episode_seq,
            s.shift_date,
            s.organization_id,
            s.department_id,
            s.sub_department_id,
            s.lifecycle_status,
            s.start_at AS scheduled_start,
            s.end_at AS scheduled_end,
            lct.val AS late_cancel_threshold
        FROM episode_agg ep
        JOIN public.shifts s ON s.id = ep.shift_id
        CROSS JOIN late_cancel_threshold lct
    ),
    episode_final AS (
        SELECT
            ews.shift_id,
            ews.episode_seq,
            ews.employee_id,
            ews.opened_at,
            ews.became_active_at,
            ews.closing_event_time AS closed_at,
            CASE
                WHEN ews.closing_event_type = 'REJECTED'       THEN 'rejected'
                WHEN ews.closing_event_type = 'IGNORED'        THEN 'ignored'
                WHEN ews.closing_event_type = 'SWAPPED_OUT'    THEN 'swapped_out'
                WHEN ews.closing_event_type = 'NO_SHOW'        THEN 'no_show'
                WHEN ews.closing_event_type = 'UNASSIGNED'     THEN 'unassigned'
                WHEN ews.closing_event_type IN ('CANCELLED', 'LATE_CANCELLED') THEN
                    CASE
                        WHEN ews.scheduled_start IS NOT NULL
                             AND ews.closing_event_time IS NOT NULL
                             AND (ews.scheduled_start - ews.closing_event_time) <= ews.late_cancel_threshold
                        THEN 'cancelled_late'
                        ELSE 'cancelled_standard'
                    END
                WHEN ews.closing_event_type IS NULL
                     AND ews.lifecycle_status = 'Completed'
                     AND ews.episode_seq = ews.max_episode_seq THEN 'fulfilled'
                ELSE 'open'
            END AS terminal_outcome,
            ews.had_accept,
            ews.had_emergency,
            ews.had_swap_in,
            COALESCE(ews.had_checked_in, FALSE) AS attended_from_events,
            COALESCE(ews.had_late_in_event, FALSE) AS late_in_from_events,
            COALESCE(ews.had_early_out_event, FALSE) AS early_out_from_events,
            ews.shift_date,
            ews.organization_id,
            ews.department_id,
            ews.sub_department_id,
            ews.scheduled_start,
            ews.scheduled_end
        FROM episode_with_shift ews
    ),
    ts_agg AS (
        SELECT
            s.id AS shift_id,
            COALESCE(ts.employee_id, b.employee_id) AS employee_id,
            MIN(ts.clock_in)  AS clock_in,
            MAX(ts.clock_out) AS clock_out,
            MIN(
                COALESCE(
                    (s.shift_date + b.billable_start) AT TIME ZONE s.timezone,
                    ts.clock_in
                )
            ) AS effective_clock_in,
            MAX(
                COALESCE(
                    (CASE
                        WHEN b.billable_end IS NOT NULL AND b.billable_end < COALESCE(b.billable_start, s.start_time)
                            THEN s.shift_date + interval '1 day' + b.billable_end
                        WHEN b.billable_end IS NOT NULL
                            THEN s.shift_date + b.billable_end
                        ELSE NULL
                     END) AT TIME ZONE s.timezone,
                    ts.clock_out
                )
            ) AS effective_clock_out
        FROM public.shifts s
        LEFT JOIN public.timesheets ts ON ts.shift_id = s.id
        LEFT JOIN public.billables b ON b.shift_id = s.id
        WHERE s.id = p_shift_id
          AND (ts.id IS NOT NULL OR b.id IS NOT NULL)
        GROUP BY s.id, COALESCE(ts.employee_id, b.employee_id)
    ),
    episodes_for_shift AS (
        SELECT
            ef.shift_id,
            ef.episode_seq,
            ef.employee_id,
            ef.opened_at,
            ef.closed_at,
            ef.terminal_outcome,
            ef.had_accept,
            ef.had_emergency,
            ef.had_swap_in,
            (ef.attended_from_events OR t.clock_in IS NOT NULL) AS attended,
            (ef.late_in_from_events
                OR (t.effective_clock_in IS NOT NULL AND ef.scheduled_start IS NOT NULL
                    AND t.effective_clock_in > ef.scheduled_start + interval '7.5 minutes')
            ) AS late_in,
            (ef.early_out_from_events
                OR (t.effective_clock_out IS NOT NULL AND ef.scheduled_end IS NOT NULL
                    AND t.effective_clock_out < ef.scheduled_end - interval '7.5 minutes')
            ) AS early_out,
            ef.shift_date,
            ef.organization_id,
            ef.department_id,
            ef.sub_department_id,
            ef.became_active_at,
            ef.scheduled_start,
            (t.effective_clock_in IS NOT NULL AND ef.scheduled_start IS NOT NULL
             AND t.effective_clock_in < ef.scheduled_start - interval '7.5 minutes'
            ) AS early_in,
            (t.effective_clock_out IS NOT NULL AND ef.scheduled_end IS NOT NULL
             AND t.effective_clock_out > ef.scheduled_end + interval '7.5 minutes'
            ) AS late_out,
            (t.effective_clock_in IS NOT NULL AND ef.scheduled_start IS NOT NULL
             AND t.effective_clock_in >= ef.scheduled_start - interval '7.5 minutes'
             AND t.effective_clock_in <= ef.scheduled_start + interval '7.5 minutes'
            ) AS on_time_in,
            (t.effective_clock_out IS NOT NULL AND ef.scheduled_end IS NOT NULL
             AND t.effective_clock_out >= ef.scheduled_end - interval '7.5 minutes'
             AND t.effective_clock_out <= ef.scheduled_end + interval '7.5 minutes'
            ) AS on_time_out
        FROM episode_final ef
        LEFT JOIN ts_agg t
            ON t.shift_id = ef.shift_id
            AND t.employee_id = ef.employee_id
            AND t.effective_clock_in >= ef.opened_at
            AND (ef.closed_at IS NULL OR t.effective_clock_in <= ef.closed_at)
    )
    SELECT
        ep.shift_id,
        ep.episode_seq,
        ep.employee_id,
        CASE
            WHEN ep.had_emergency THEN 'emergency'
            WHEN ep.had_swap_in   THEN 'trade_approve'
            WHEN EXISTS (
                SELECT 1
                FROM public.shift_events se
                WHERE se.shift_id = ep.shift_id
                  AND se.event_type = 'ASSIGNED'
                  AND se.metadata->>'op' = 'select_winner'
                  AND se.event_time >= ep.opened_at
                  AND (ep.closed_at IS NULL OR se.event_time <= ep.closed_at)
            ) THEN 'bid_win'
            ELSE 'publish_confirm'
        END AS source,
        COALESCE(ep.became_active_at, ep.opened_at) AS became_active_at,
        ep.closed_at AS ended_at,
        CASE
            WHEN ep.terminal_outcome = 'fulfilled'          THEN 'worked'
            WHEN ep.terminal_outcome = 'cancelled_standard' THEN 'dropped_std'
            WHEN ep.terminal_outcome = 'cancelled_late'     THEN 'dropped_late'
            WHEN ep.terminal_outcome = 'no_show'            THEN 'no_show'
            WHEN ep.terminal_outcome = 'swapped_out'        THEN 'traded_out'
            WHEN ep.terminal_outcome = 'unassigned'         THEN 'reassigned'
            WHEN ep.terminal_outcome = 'open'
                 AND ep.episode_seq < MAX(ep.episode_seq) OVER (PARTITION BY ep.shift_id)
                                                             THEN 'reassigned'
            WHEN ep.terminal_outcome = 'open'               THEN NULL
            ELSE NULL
        END AS end_reason,
        ep.attended,
        ep.late_in,
        ep.early_out,
        (ep.terminal_outcome = 'open'
            AND ep.episode_seq = MAX(ep.episode_seq) OVER (PARTITION BY ep.shift_id))
                                                            AS is_current,
        ep.organization_id,
        ep.department_id,
        ep.sub_department_id,
        ep.shift_date,
        ep.scheduled_start,
        now() AS refreshed_at,
        ep.early_in,
        ep.late_out,
        ep.on_time_in,
        ep.on_time_out,
        false AS auto_clock_out
    FROM episodes_for_shift ep
    WHERE (ep.had_accept OR ep.had_emergency OR ep.had_swap_in);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_reject_offer(p_shift_id uuid, p_user_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_shift RECORD; v_state text;
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_assignee_or(p_shift_id, p_user_id, 'shift.assign');
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Shift not found or deleted');
  END IF;

  IF v_shift.assigned_employee_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: You can only reject shifts offered to you');
  END IF;

  v_state := public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status, v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled);

  IF v_state != 'S3' THEN
    RETURN jsonb_build_object('success', false, 'error', format('sm_reject_offer requires state S3, current state is %s', v_state));
  END IF;

  -- After the start the minute timer owns an unanswered offer (S10, code A); B-D12
  IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp AT TIME ZONE v_shift.timezone) <= now() THEN
    RETURN jsonb_build_object('success', false, 'code', 'SHIFT_STARTED',
      'error', 'This shift has already started and the offer can no longer be declined');
  END IF;

  UPDATE public.shifts SET
    assigned_employee_id = NULL,
    assigned_at          = NULL,
    assignment_status    = 'unassigned'::public.shift_assignment_status,
    assignment_outcome   = NULL,
    bidding_status       = 'on_bidding'::public.shift_bidding_status,
    fulfillment_status   = 'bidding'::public.shift_fulfillment_status,
    last_rejected_by     = p_user_id,
    last_dropped_by      = NULL,
    last_modified_by     = p_user_id,
    updated_at           = NOW()
  WHERE id = p_shift_id;

  INSERT INTO public.shift_events (shift_id, employee_id, event_type, event_time, metadata)
  VALUES (p_shift_id, p_user_id, 'REJECTED', NOW(), jsonb_build_object('source', 'sm_reject_offer', 'reason', p_reason));

  RETURN jsonb_build_object('success', true, 'from_state', v_state, 'to_state', 'S5');
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_submit_swap_offer(p_swap_id uuid, p_offered_shift_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_caller   uuid := auth.uid();
  v_swap     public.shift_swaps%ROWTYPE;
  v_shift    public.shifts%ROWTYPE;
  v_req      public.shifts%ROWTYPE;
  v_offer_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Not authenticated', 'code', 'UNAUTHENTICATED');
  END IF;

  SELECT * INTO v_swap FROM public.shift_swaps WHERE id = p_swap_id FOR UPDATE;
  IF NOT FOUND OR v_swap.status <> 'OPEN' THEN
    RETURN json_build_object('success', false, 'error', 'This trade is no longer open for offers', 'code', 'SWAP_NOT_OPEN');
  END IF;
  IF v_swap.requester_id = v_caller OR v_swap.requester_shift_id = p_offered_shift_id THEN
    RETURN json_build_object('success', false, 'error', 'You cannot offer on your own trade', 'code', 'INVALID_OFFER');
  END IF;

  SELECT * INTO v_req FROM public.shifts WHERE id = v_swap.requester_shift_id;
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_offered_shift_id FOR UPDATE;
  IF NOT FOUND OR v_shift.assigned_employee_id IS DISTINCT FROM v_caller THEN
    RETURN json_build_object('success', false, 'error', 'You can only offer one of your own shifts', 'code', 'INVALID_OFFER');
  END IF;
  IF public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status,
       v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled) <> 'S4' THEN
    RETURN json_build_object('success', false, 'error', 'Only a confirmed shift that is not being traded can be offered', 'code', 'INVALID_OFFER');
  END IF;
  IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp
                                AT TIME ZONE v_shift.timezone) <= now()
     OR COALESCE(v_req.start_at, (v_req.shift_date::text || ' ' || v_req.start_time::text)::timestamp
                                AT TIME ZONE v_req.timezone) <= now() THEN
    RETURN json_build_object('success', false, 'error', 'Time locked: a shift has already started', 'code', 'TIME_LOCKED');
  END IF;
  IF public.shift_is_held(p_offered_shift_id) THEN
    RETURN json_build_object('success', false, 'error', 'That shift is already offered in a trade', 'code', 'SHIFT_ALREADY_OFFERED');
  END IF;
  IF EXISTS (SELECT 1 FROM public.swap_offers
              WHERE swap_request_id = p_swap_id AND offerer_id = v_caller
                AND status IN ('SUBMITTED', 'SELECTED')) THEN
    RETURN json_build_object('success', false, 'error', 'You already have an offer on this trade', 'code', 'OFFER_EXISTS');
  END IF;

  INSERT INTO public.swap_offers (swap_request_id, offerer_id, offered_shift_id, status)
  VALUES (p_swap_id, v_caller, p_offered_shift_id, 'SUBMITTED')
  RETURNING id INTO v_offer_id;

  RETURN json_build_object('success', true, 'offer_id', v_offer_id);
EXCEPTION WHEN unique_violation THEN
  -- a concurrent submit won the race for the same peer slot or the same shift
  RETURN json_build_object('success', false, 'error', 'That shift or offer slot was just taken', 'code', 'SHIFT_ALREADY_OFFERED');
END;
$function$
;

CREATE OR REPLACE FUNCTION public.sm_unpublish_shift(p_shift_id uuid, p_user_id uuid DEFAULT auth.uid(), p_reason text DEFAULT 'Unpublished'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_shift RECORD;
  v_state text;
  v_to_state text;
BEGIN
  -- authz guard (20261005 rpc guards): reject callers without authority before any work
  PERFORM public.sm_require_shift_action(p_shift_id, 'shift.publish');
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Shift not found or deleted'); END IF;

  v_state := public.get_shift_fsm_state(v_shift.lifecycle_status, v_shift.assignment_status, v_shift.assignment_outcome, v_shift.trading_status, v_shift.is_cancelled);
  IF v_state NOT IN ('S3', 'S4', 'S5', 'S6', 'S7') THEN
    RETURN jsonb_build_object('success', false, 'error', format('sm_unpublish_shift requires a Published state (S3/S4/S5/S6/S7), current state is %s', v_state));
  END IF;
  -- a started shift waits for the timer sweep (at most a minute); unpublishing
  -- it would turn it into a draft the sweep then cancels with the wrong code
  IF COALESCE(v_shift.start_at, (v_shift.shift_date::text || ' ' || v_shift.start_time::text)::timestamp AT TIME ZONE v_shift.timezone) <= now() THEN
    RETURN jsonb_build_object('success', false, 'code', 'SHIFT_STARTED', 'error', 'This shift has already started and cannot be unpublished');
  END IF;

  -- Cancel active trade/swap requests if unpublishing a trade-pending shift (S6/S7)
  IF v_shift.trading_status IN ('TradeRequested', 'TradeAccepted') THEN
    UPDATE public.shift_swaps SET
      status = 'CANCELLED',
      updated_at = NOW()
    WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
      AND status IN ('OPEN', 'MANAGER_PENDING', 'OFFER_SELECTED');

    UPDATE public.shifts SET
      trading_status = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL,
      last_modified_by = p_user_id,
      updated_at = NOW()
    WHERE id IN (
      SELECT CASE WHEN requester_shift_id = p_shift_id THEN target_shift_id ELSE requester_shift_id END
      FROM public.shift_swaps
      WHERE (requester_shift_id = p_shift_id OR target_shift_id = p_shift_id)
    ) AND id <> p_shift_id;

    UPDATE public.shifts SET
      trading_status = 'NoTrade'::public.shift_trading,
      trade_requested_at = NULL
    WHERE id = p_shift_id;
  END IF;

  IF v_state IN ('S3', 'S4', 'S6', 'S7') THEN
    v_to_state := 'S2';
    UPDATE public.shifts SET
      lifecycle_status   = 'Draft'::public.shift_lifecycle,
      assignment_outcome = NULL,
      bidding_status     = 'not_on_bidding'::public.shift_bidding_status,
      fulfillment_status = 'none'::public.shift_fulfillment_status,
      last_modified_by   = p_user_id,
      last_modified_reason = p_reason,
      updated_at         = NOW()
    WHERE id = p_shift_id;
  ELSE
    v_to_state := 'S1';
    UPDATE public.shifts SET
      lifecycle_status   = 'Draft'::public.shift_lifecycle,
      bidding_status     = 'not_on_bidding'::public.shift_bidding_status,
      fulfillment_status = 'none'::public.shift_fulfillment_status,
      last_modified_by   = p_user_id,
      last_modified_reason = p_reason,
      updated_at         = NOW()
    WHERE id = p_shift_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'from_state', v_state, 'to_state', v_to_state);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.trg_bid_lock_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_shift_start TIMESTAMPTZ;
BEGIN
  SELECT COALESCE(start_at,
         (shift_date::TEXT || ' ' || start_time::TEXT)::TIMESTAMP AT TIME ZONE timezone)
  INTO   v_shift_start
  FROM   shifts
  WHERE  id = NEW.shift_id
  LIMIT  1;

  IF v_shift_start IS NOT NULL AND v_shift_start <= NOW() THEN
    RAISE EXCEPTION 'BIDDING_LOCKED: Bidding is closed once the shift has started';
  END IF;

  RETURN NEW;
END;
$function$
;

-- CREATE OR REPLACE VIEW drops security_invoker unless it is restated.
CREATE OR REPLACE VIEW public.v_shift_assignment_episodes WITH (security_invoker = true) AS
WITH late_cancel_threshold AS (
         SELECT '24:00:00'::interval AS val
        ), ordered_events AS (
         SELECT se.id AS event_id,
            se.shift_id,
            se.employee_id,
            se.event_type,
            se.event_time,
            se.metadata,
            row_number() OVER (PARTITION BY se.shift_id ORDER BY se.event_time, se.id) AS rn
           FROM shift_events se
          WHERE se.employee_id IS NOT NULL
        ), classified AS (
         SELECT oe.event_id,
            oe.shift_id,
            oe.employee_id,
            oe.event_type,
            oe.event_time,
            oe.metadata,
            oe.rn,
            oe.event_type = ANY (ARRAY['ASSIGNED'::shift_event_type, 'OFFERED'::shift_event_type, 'EMERGENCY_ASSIGNED'::shift_event_type, 'SWAPPED_IN'::shift_event_type]) AS is_opening_type,
            oe.event_type = ANY (ARRAY['REJECTED'::shift_event_type, 'IGNORED'::shift_event_type, 'CANCELLED'::shift_event_type, 'LATE_CANCELLED'::shift_event_type, 'SWAPPED_OUT'::shift_event_type, 'NO_SHOW'::shift_event_type, 'UNASSIGNED'::shift_event_type]) AS is_closing_type
           FROM ordered_events oe
        ), boundary_events AS (
         SELECT c.shift_id,
            c.event_id,
            c.event_time,
            c.employee_id,
            c.is_opening_type,
            lag(c.is_closing_type) OVER w AS prev_boundary_was_closing,
            lag(c.employee_id) OVER w AS prev_boundary_employee
           FROM classified c
          WHERE c.is_opening_type OR c.is_closing_type
          WINDOW w AS (PARTITION BY c.shift_id ORDER BY c.event_time, c.event_id)
        ), boundary_starts AS (
         SELECT be.shift_id,
            be.event_id,
                CASE
                    WHEN be.is_opening_type AND (be.prev_boundary_employee IS NULL OR be.prev_boundary_was_closing OR be.employee_id IS DISTINCT FROM be.prev_boundary_employee) THEN 1
                    ELSE 0
                END AS starts_new_episode
           FROM boundary_events be
        ), episode_assigned AS (
         SELECT c.event_id,
            c.shift_id,
            c.employee_id,
            c.event_type,
            c.event_time,
            c.metadata,
            c.rn,
            c.is_opening_type,
            c.is_closing_type,
            sum(COALESCE(bs.starts_new_episode, 0)) OVER (PARTITION BY c.shift_id ORDER BY c.event_time, c.event_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS episode_seq
           FROM classified c
             LEFT JOIN boundary_starts bs ON bs.shift_id = c.shift_id AND bs.event_id = c.event_id
        ), episode_agg AS (
         SELECT ea.shift_id,
            ea.episode_seq,
            (array_agg(ea.employee_id ORDER BY ea.event_time, ea.event_id))[1] AS employee_id,
            min(ea.event_time) AS opened_at,
            min(ea.event_time) FILTER (WHERE ea.event_type = ANY (ARRAY['ACCEPTED'::shift_event_type, 'EMERGENCY_ASSIGNED'::shift_event_type, 'SWAPPED_IN'::shift_event_type])) AS became_active_at,
            bool_or(ea.event_type = 'OFFERED'::shift_event_type) AS had_offer,
            bool_or(ea.event_type = 'ACCEPTED'::shift_event_type) AS had_accept,
            bool_or(ea.event_type = 'ASSIGNED'::shift_event_type) AS had_assign,
            bool_or(ea.event_type = 'EMERGENCY_ASSIGNED'::shift_event_type) AS had_emergency,
            bool_or(ea.event_type = 'SWAPPED_IN'::shift_event_type) AS had_swap_in,
            bool_or(ea.event_type = 'CHECKED_IN'::shift_event_type) AS had_checked_in,
            bool_or(ea.event_type = 'LATE_IN'::shift_event_type) AS had_late_in_event,
            bool_or(ea.event_type = 'EARLY_OUT'::shift_event_type) AS had_early_out_event,
            (array_agg(ea.event_type ORDER BY ea.event_time DESC, ea.event_id DESC) FILTER (WHERE ea.event_type = ANY (ARRAY['REJECTED'::shift_event_type, 'IGNORED'::shift_event_type, 'CANCELLED'::shift_event_type, 'LATE_CANCELLED'::shift_event_type, 'SWAPPED_OUT'::shift_event_type, 'NO_SHOW'::shift_event_type, 'UNASSIGNED'::shift_event_type])))[1] AS closing_event_type,
            (array_agg(ea.event_time ORDER BY ea.event_time DESC, ea.event_id DESC) FILTER (WHERE ea.event_type = ANY (ARRAY['REJECTED'::shift_event_type, 'IGNORED'::shift_event_type, 'CANCELLED'::shift_event_type, 'LATE_CANCELLED'::shift_event_type, 'SWAPPED_OUT'::shift_event_type, 'NO_SHOW'::shift_event_type, 'UNASSIGNED'::shift_event_type])))[1] AS closing_event_time
           FROM episode_assigned ea
          WHERE ea.episode_seq > 0
          GROUP BY ea.shift_id, ea.episode_seq
        ), episode_with_shift AS (
         SELECT ep.shift_id,
            ep.episode_seq,
            ep.employee_id,
            ep.opened_at,
            ep.became_active_at,
            ep.had_offer,
            ep.had_accept,
            ep.had_assign,
            ep.had_emergency,
            ep.had_swap_in,
            ep.had_checked_in,
            ep.had_late_in_event,
            ep.had_early_out_event,
            ep.closing_event_type,
            ep.closing_event_time,
            max(ep.episode_seq) OVER (PARTITION BY ep.shift_id) AS max_episode_seq,
            s.shift_date,
            s.organization_id,
            s.department_id,
            s.sub_department_id,
            s.lifecycle_status,
            s.start_at AS scheduled_start,
            s.end_at AS scheduled_end,
            lct.val AS late_cancel_threshold
           FROM episode_agg ep
             JOIN shifts s ON s.id = ep.shift_id
             CROSS JOIN late_cancel_threshold lct
        ), episode_final AS (
         SELECT ews.shift_id,
            ews.episode_seq,
            ews.employee_id,
            ews.opened_at,
            ews.became_active_at,
            ews.closing_event_time AS closed_at,
                CASE
                    WHEN ews.had_emergency THEN 'EMERGENCY_ASSIGNED'::text
                    WHEN ews.had_swap_in THEN 'SWAPPED_IN'::text
                    WHEN ews.had_assign THEN 'ASSIGNED'::text
                    WHEN ews.had_offer THEN 'OFFERED'::text
                    ELSE 'ASSIGNED'::text
                END AS opening_event,
                CASE
                    WHEN ews.closing_event_type = 'REJECTED'::shift_event_type THEN 'rejected'::text
                    WHEN ews.closing_event_type = 'IGNORED'::shift_event_type THEN 'ignored'::text
                    WHEN ews.closing_event_type = 'SWAPPED_OUT'::shift_event_type THEN 'swapped_out'::text
                    WHEN ews.closing_event_type = 'NO_SHOW'::shift_event_type THEN 'no_show'::text
                    WHEN ews.closing_event_type = 'UNASSIGNED'::shift_event_type THEN 'unassigned'::text
                    WHEN ews.closing_event_type = ANY (ARRAY['CANCELLED'::shift_event_type, 'LATE_CANCELLED'::shift_event_type]) THEN
                    CASE
                        WHEN ews.scheduled_start IS NOT NULL AND ews.closing_event_time IS NOT NULL AND (ews.scheduled_start - ews.closing_event_time) <= ews.late_cancel_threshold THEN 'cancelled_late'::text
                        ELSE 'cancelled_standard'::text
                    END
                    WHEN ews.closing_event_type IS NULL AND ews.lifecycle_status = 'Completed'::shift_lifecycle AND ews.episode_seq = ews.max_episode_seq THEN 'fulfilled'::text
                    ELSE 'open'::text
                END AS terminal_outcome,
            ews.had_offer,
            ews.had_accept,
            ews.had_assign,
            ews.had_emergency,
            ews.had_swap_in,
            COALESCE(ews.had_checked_in, false) AS attended_from_events,
            COALESCE(ews.had_late_in_event, false) AS late_in_from_events,
            COALESCE(ews.had_early_out_event, false) AS early_out_from_events,
            ews.shift_date,
            ews.organization_id,
            ews.department_id,
            ews.sub_department_id,
            ews.scheduled_start,
            ews.scheduled_end,
            ews.lifecycle_status
           FROM episode_with_shift ews
        ), ts_agg AS (
         SELECT s.id AS shift_id,
            COALESCE(ts.employee_id, b.employee_id) AS employee_id,
            min(ts.clock_in) AS clock_in,
            max(ts.clock_out) AS clock_out,
            min(COALESCE(((s.shift_date + b.billable_start) AT TIME ZONE s.timezone), ts.clock_in)) AS effective_clock_in,
            max(COALESCE((
                CASE
                    WHEN b.billable_end IS NOT NULL AND b.billable_end < COALESCE(b.billable_start, s.start_time) THEN s.shift_date + '1 day'::interval + b.billable_end::interval
                    WHEN b.billable_end IS NOT NULL THEN s.shift_date + b.billable_end
                    ELSE NULL::timestamp without time zone
                END AT TIME ZONE s.timezone), ts.clock_out)) AS effective_clock_out
           FROM shifts s
             LEFT JOIN timesheets ts ON ts.shift_id = s.id
             LEFT JOIN billables b ON b.shift_id = s.id
          WHERE ts.id IS NOT NULL OR b.id IS NOT NULL
          GROUP BY s.id, (COALESCE(ts.employee_id, b.employee_id))
        )
 SELECT ef.shift_id,
    ef.episode_seq,
    ef.employee_id,
    ef.opened_at,
    ef.closed_at,
    ef.opening_event,
    ef.terminal_outcome,
    ef.had_offer,
    ef.had_accept,
    ef.had_assign,
    ef.had_emergency,
    ef.had_swap_in,
    ef.attended_from_events OR t.clock_in IS NOT NULL AS attended,
    ef.late_in_from_events OR t.effective_clock_in IS NOT NULL AND ef.scheduled_start IS NOT NULL AND t.effective_clock_in > (ef.scheduled_start + '00:07:30'::interval) AS late_in,
    ef.early_out_from_events OR t.effective_clock_out IS NOT NULL AND ef.scheduled_end IS NOT NULL AND t.effective_clock_out < (ef.scheduled_end - '00:07:30'::interval) AS early_out,
    ef.shift_date,
    ef.organization_id,
    ef.department_id,
    ef.sub_department_id,
    ef.became_active_at,
    ef.scheduled_start,
    t.effective_clock_in IS NOT NULL AND ef.scheduled_start IS NOT NULL AND t.effective_clock_in < (ef.scheduled_start - '00:07:30'::interval) AS early_in,
    t.effective_clock_out IS NOT NULL AND ef.scheduled_end IS NOT NULL AND t.effective_clock_out > (ef.scheduled_end + '00:07:30'::interval) AS late_out,
    t.effective_clock_in IS NOT NULL AND ef.scheduled_start IS NOT NULL AND t.effective_clock_in >= (ef.scheduled_start - '00:07:30'::interval) AND t.effective_clock_in <= (ef.scheduled_start + '00:07:30'::interval) AS on_time_in,
    t.effective_clock_out IS NOT NULL AND ef.scheduled_end IS NOT NULL AND t.effective_clock_out >= (ef.scheduled_end - '00:07:30'::interval) AND t.effective_clock_out <= (ef.scheduled_end + '00:07:30'::interval) AS on_time_out,
    false AS auto_clock_out
   FROM episode_final ef
     LEFT JOIN ts_agg t ON t.shift_id = ef.shift_id AND t.employee_id = ef.employee_id AND t.effective_clock_in >= ef.opened_at AND (ef.closed_at IS NULL OR t.effective_clock_in <= ef.closed_at);
