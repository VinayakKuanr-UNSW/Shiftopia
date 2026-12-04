-- Compliance Phase 2, step 5: the database front door.
--
--   internal.compliance_stage_policy(stage)  which rules and tiers a stage runs
--   internal.compliance_check(stage, changes) the engine, filtered by the policy
--   public.compliance_check(stage, changes)   the same, behind the definer-RPC guard
--   public.sm_place_bid                       asks stage bid_place; names no rule ids
--   internal.trg_shift_eba_compliance         asks stage commit
--
-- WHAT A STAGE IS. The app's front door, checkCompliance({ stage, changes }),
-- routes each workflow stage to an engine (stage-policy.ts). The database had no
-- such door: sm_place_bid listed five rule ids inline and the commit trigger
-- filtered BLOCKING itself. The stages the database runs now live in one table,
-- compliance_stage_policy, which DATABASE_STAGE_POLICY in stage-policy.ts mirrors
-- and database-stage-policy-parity.test.ts compares, entry by entry.
--
-- WHAT A CHANGE IS. One element of p_changes is "this employee works this
-- shift": { employee_id, shift_id?, organization_id?, shift_date?, start_time?,
-- end_time?, unpaid_break_minutes?, role_id? }, the arguments
-- eba_check_assignment already takes. Each change is judged on its own, against
-- the schedule as it stands, exactly as eba_check_assignment judges it.
--
-- WHAT A ROW CARRIES. eba_check_assignment's columns, then:
--   layer     the code of the rule set that decided the hit. Phase 2 resolves
--             exactly one set per organization, so the set is the only layer;
--             Phase 3 introduces statute / agreement / policy layers.
--   citation  that set's citation for the rule.
--   shift_id, employee_id  which change the row belongs to.
-- Rows without a rule id (Passed, No employee assigned, …) pass through
-- unchanged and carry neither. layer and citation are resolved only when a
-- hit exists, so a change with no hit can never fail on the lookup.
--
-- WHY TWO FUNCTIONS. The trigger and sm_place_bid call the internal one, as they
-- called internal.eba_check_assignment before: the trigger runs under the
-- session's JWT, and the public guard would refuse a manager or a trade
-- counterparty who cannot view the other party's schedule.
--
-- public.eba_check_assignment stays, unchanged, as the app's entry point for
-- one release (stage create_assigned answers the same rows).

-- ── 1. Stage policy ──────────────────────────────────────────────────────────

CREATE FUNCTION internal.compliance_stage_policy(p_stage text)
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
    v_policy := CASE p_stage
        WHEN 'create_assigned' THEN '{"rules": "all", "tiers": ["BLOCKING", "WARNING"]}'::jsonb
        WHEN 'publish' THEN '{"rules": "all", "tiers": ["BLOCKING", "WARNING"]}'::jsonb
        WHEN 'bid_place' THEN '{"rules": ["V8_LEAVE_CONFLICT", "V8_NO_OVERLAP", "V8_QUALIFICATIONS", "V8_QUALIFICATION_EXPIRED", "V8_EMPLOYMENT_TARGET"], "tiers": ["BLOCKING"]}'::jsonb
        WHEN 'commit' THEN '{"rules": "all", "tiers": ["BLOCKING"]}'::jsonb
    END;
    IF v_policy IS NULL THEN
        RAISE EXCEPTION 'Compliance stage % does not run in the database', COALESCE(p_stage, '(null)')
            USING ERRCODE = '22023';
    END IF;
    RETURN v_policy;
END;
$function$;

REVOKE ALL ON FUNCTION internal.compliance_stage_policy(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_stage_policy(text) TO authenticated, service_role;

-- ── 2. The engine behind the door ────────────────────────────────────────────

CREATE FUNCTION internal.compliance_check(p_stage text, p_changes jsonb)
 RETURNS TABLE(is_compliant boolean, rule_id text, rule_name text, tier text, summary text, details text, payload jsonb, layer text, citation text, shift_id uuid, employee_id uuid)
 LANGUAGE plpgsql
 VOLATILE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
#variable_conflict use_column
DECLARE
    v_policy   jsonb := internal.compliance_stage_policy(p_stage);
    v_all      boolean;
    v_wanted   text[];
    v_tiers    text[];
    v_change   jsonb;
    v_shift_id uuid;
    v_employee uuid;
    v_org      uuid;
    v_date     date;
    v_set      jsonb;
    v_code     text;
    v_hit      record;
BEGIN
    IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) = 0 THEN
        RAISE EXCEPTION 'compliance_check needs a non-empty array of changes' USING ERRCODE = '22023';
    END IF;

    v_all   := v_policy -> 'rules' = '"all"'::jsonb;
    v_wanted := CASE WHEN v_all THEN NULL
                     ELSE ARRAY(SELECT jsonb_array_elements_text(v_policy -> 'rules')) END;
    v_tiers := ARRAY(SELECT jsonb_array_elements_text(v_policy -> 'tiers'));

    FOR v_change IN SELECT e FROM jsonb_array_elements(p_changes) AS e LOOP
        IF jsonb_typeof(v_change) IS DISTINCT FROM 'object' OR NULLIF(v_change ->> 'employee_id', '') IS NULL THEN
            RAISE EXCEPTION 'Each compliance change needs an employee_id' USING ERRCODE = '22023';
        END IF;

        v_shift_id := (v_change ->> 'shift_id')::uuid;
        v_employee := (v_change ->> 'employee_id')::uuid;
        v_date     := (v_change ->> 'shift_date')::date;
        v_org      := NULL;
        v_set      := NULL;
        IF v_shift_id IS NOT NULL THEN
            SELECT s.organization_id, COALESCE(v_date, s.shift_date)
              INTO v_org, v_date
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
                    IF v_org IS NULL OR v_date IS NULL THEN
                        RAISE EXCEPTION 'A compliance change without shift_id needs organization_id and shift_date'
                            USING ERRCODE = '22023';
                    END IF;
                    v_set := internal.compliance_rule_set_for(v_org, v_date);
                    SELECT crs.code INTO v_code
                      FROM public.organization_compliance_rule_sets ocrs
                      JOIN public.compliance_rule_sets crs ON crs.id = ocrs.rule_set_id
                     WHERE ocrs.organization_id = v_org
                       AND ocrs.valid_from <= v_date
                       AND (ocrs.valid_to IS NULL OR v_date <= ocrs.valid_to);
                END IF;
            END IF;

            is_compliant := v_hit.is_compliant;
            rule_id      := v_hit.rule_id;
            rule_name    := v_hit.rule_name;
            tier         := v_hit.tier;
            summary      := v_hit.summary;
            details      := v_hit.details;
            payload      := v_hit.payload;
            layer        := CASE WHEN v_hit.rule_id IS NULL THEN NULL ELSE v_code END;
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

-- ── 3. The front door ────────────────────────────────────────────────────────

CREATE FUNCTION public.compliance_check(p_stage text, p_changes jsonb)
 RETURNS TABLE(is_compliant boolean, rule_id text, rule_name text, tier text, summary text, details text, payload jsonb, layer text, citation text, shift_id uuid, employee_id uuid)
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

-- ── 5. sm_place_bid asks the bid_place stage (from the live definition) ───────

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

  -- hard impossibilities only (the bid_place stage policy names them); every
  -- other rule is checked when a winner is picked
  SELECT c.rule_id, c.details INTO v_rule, v_detail
    FROM internal.compliance_check('bid_place',
           jsonb_build_array(jsonb_build_object('shift_id', p_shift_id, 'employee_id', v_caller)))
         WITH ORDINALITY AS c
   WHERE c.rule_id IS NOT NULL
   ORDER BY c.ordinality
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
      updated_at  = now()
    WHERE id = v_bid.id
    RETURNING id INTO v_bid_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'bid_id', v_bid_id);
EXCEPTION WHEN unique_violation THEN
  -- a concurrent bid by the same employee won the race
  RETURN jsonb_build_object('success', false, 'error', 'You have already bid on this shift', 'code', 'ALREADY_BID');
END;
$function$;

-- ── 6. The commit trigger asks the commit stage (from the live definition) ───

CREATE OR REPLACE FUNCTION internal.trg_shift_eba_compliance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_cur  public.shifts%ROWTYPE;
    v_key  text;
    v_done text;
    v_hit  record;
    v_name text;
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW.assigned_employee_id     IS NOT DISTINCT FROM OLD.assigned_employee_id
       AND NEW.shift_date               IS NOT DISTINCT FROM OLD.shift_date
       AND NEW.start_time               IS NOT DISTINCT FROM OLD.start_time
       AND NEW.end_time                 IS NOT DISTINCT FROM OLD.end_time
       AND NEW.break_start              IS NOT DISTINCT FROM OLD.break_start
       AND NEW.break_end                IS NOT DISTINCT FROM OLD.break_end
       AND NEW.unpaid_breaks            IS NOT DISTINCT FROM OLD.unpaid_breaks
       AND NEW.unpaid_break_minutes     IS NOT DISTINCT FROM OLD.unpaid_break_minutes
       AND NEW.paid_break_minutes       IS NOT DISTINCT FROM OLD.paid_break_minutes
       AND NEW.role_id                  IS NOT DISTINCT FROM OLD.role_id
       AND NEW.sub_department_id        IS NOT DISTINCT FROM OLD.sub_department_id
       AND NEW.target_employment_type   IS NOT DISTINCT FROM OLD.target_employment_type
       AND NEW.target_requires_flexible IS NOT DISTINCT FROM OLD.target_requires_flexible
       AND NEW.is_training              IS NOT DISTINCT FROM OLD.is_training
       AND NEW.user_contract_id         IS NOT DISTINCT FROM OLD.user_contract_id
       AND NEW.required_skills          IS NOT DISTINCT FROM OLD.required_skills
       AND NEW.required_licenses        IS NOT DISTINCT FROM OLD.required_licenses
       AND NOT (NEW.lifecycle_status = 'Published' AND OLD.lifecycle_status IS DISTINCT FROM 'Published')
       AND NOT (COALESCE(OLD.is_cancelled, false) AND NOT COALESCE(NEW.is_cancelled, false))
    THEN
        RETURN NULL;
    END IF;

    SELECT * INTO v_cur FROM public.shifts s WHERE s.id = NEW.id;
    IF NOT FOUND
       OR v_cur.assigned_employee_id IS NULL
       OR COALESCE(v_cur.is_cancelled, false)
       OR v_cur.lifecycle_status = 'Cancelled' THEN
        RETURN NULL;
    END IF;

    v_key  := v_cur.id::text || ':' || v_cur.version::text;
    v_done := COALESCE(current_setting('eba.checked', true), '');
    IF strpos(v_done, v_key) > 0 THEN
        RETURN NULL;
    END IF;
    PERFORM set_config('eba.checked', v_done || ',' || v_key, true);

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_cur.assigned_employee_id::text));

    SELECT r.rule_id, r.details INTO v_hit
      FROM internal.compliance_check('commit',
             jsonb_build_array(jsonb_build_object('shift_id', v_cur.id, 'employee_id', v_cur.assigned_employee_id)))
           WITH ORDINALITY AS r
     WHERE r.rule_id IS NOT NULL
     ORDER BY r.ordinality
     LIMIT 1;

    IF FOUND THEN
        SELECT NULLIF(trim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), '')
          INTO v_name FROM public.profiles p WHERE p.id = v_cur.assigned_employee_id;
        RAISE EXCEPTION '% cannot work the shift on % (%–%): %',
            COALESCE(v_name, 'This employee'),
            to_char(v_cur.shift_date, 'Dy FMDD Mon'),
            to_char(v_cur.start_time, 'HH24:MI'),
            to_char(v_cur.end_time, 'HH24:MI'),
            v_hit.details
            USING ERRCODE = 'check_violation', HINT = 'EBA_COMPLIANCE:' || v_hit.rule_id;
    END IF;

    RETURN NULL;
END;
$function$;
