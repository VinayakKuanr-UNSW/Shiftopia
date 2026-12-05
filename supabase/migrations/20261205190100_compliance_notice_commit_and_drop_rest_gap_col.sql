-- =============================================================================
-- Compliance hardening (#56 & #58):
--   1. Enforce V8_ROSTER_CHANGE_NOTICE at commit for manager publish and
--      post-publish roster changes through sm_apply_shift_op ->
--      _apply_shift_op_write (publish, assign on Published, edit on Published),
--      sm_bulk_publish_shifts, and internal.trg_shift_eba_compliance (flag #56,
--      BCEC UCA 2009 cl 4.8).
--   2. Drop deprecated public.profiles.rest_gap_agreement_8h after verifying
--      every true row has its migrated shorter_rest_gap consent (flag #58).
--
-- Rewritten functions (live pg_proc md5(prosrc) before this migration):
--   public._apply_shift_op_write       : 2c4108defe910514a951d5e880a56173
--   public.sm_bulk_publish_shifts      : 65cc37cccfc6afc7a647fd3ffa1288cd
--   internal.trg_shift_eba_compliance  : 09536ea145aa9db5d3eff46f4e60b16b
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. public._apply_shift_op_write — pass proposed_at / emergency on manager
--    edits and direct assignments to already-published shifts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._apply_shift_op_write(
    p_shift_id uuid,
    p_op       text,
    p_payload  jsonb,
    p_actor    uuid
)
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
  v_is_published   boolean := false;
  v_emergency      boolean := COALESCE((p_payload->>'emergency')::boolean, false);
  v_notice_map     jsonb;
BEGIN
  SELECT * INTO v_cur FROM public.shifts WHERE id = p_shift_id;
  v_is_published := (v_cur.lifecycle_status = 'Published'::public.shift_lifecycle);

  IF p_op = 'assign' THEN
    v_emp := NULLIF(p_payload->>'employee_id', '')::uuid;
    IF v_emp IS NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'MISSING_EMPLOYEE_ID');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_emp::text));

    -- Manager assigning an employee directly to an already-published shift is
    -- a roster change: time it by now() for V8_ROSTER_CHANGE_NOTICE (BCEC cl 4.8).
    IF v_is_published THEN
      PERFORM set_config('compliance.request',
        jsonb_build_object('proposed_at', now(), 'emergency', v_emergency)::text, true);
    END IF;

    SELECT rule_id, details INTO v_breach_rule, v_breach_details
      FROM internal.eba_check_assignment(p_shift_id, v_emp) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
     WHERE tier = 'BLOCKING'
     ORDER BY c.eba_ord
     LIMIT 1;

    IF v_is_published THEN
      PERFORM set_config('compliance.request', '', true);
    END IF;

    IF v_breach_rule IS NOT NULL THEN
      RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
    END IF;

    IF v_is_published THEN
      v_notice_map := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
      PERFORM set_config('compliance.commit_notice',
        (v_notice_map || jsonb_build_object(p_shift_id::text, v_emergency))::text, true);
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

      -- Publishing an assigned shift posts/re-posts the employee's roster (BCEC cl 4.8(1)
      -- and D8 unpublish -> edit -> publish): time it by now() for V8_ROSTER_CHANGE_NOTICE.
      PERFORM set_config('compliance.request',
        jsonb_build_object('proposed_at', now(), 'emergency', v_emergency)::text, true);

      SELECT rule_id, details INTO v_breach_rule, v_breach_details
        FROM internal.eba_check_assignment(p_shift_id, v_cur.assigned_employee_id) WITH ORDINALITY AS c(is_compliant, rule_id, rule_name, tier, summary, details, payload, eba_ord)
       WHERE tier = 'BLOCKING'
       ORDER BY c.eba_ord
       LIMIT 1;

      PERFORM set_config('compliance.request', '', true);

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;

      v_notice_map := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
      PERFORM set_config('compliance.commit_notice',
        (v_notice_map || jsonb_build_object(p_shift_id::text, v_emergency))::text, true);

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

    v_notice_map := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
    IF v_notice_map ? p_shift_id::text THEN
      PERFORM set_config('compliance.commit_notice', (v_notice_map - p_shift_id::text)::text, true);
    END IF;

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

    -- only a live bid wins (03-bidding-fsm.md §5): the gateway is callable
    -- directly, and a withdrawn or closed bid must not be flipped to accepted
    IF NOT EXISTS (SELECT 1 FROM public.shift_bids
                    WHERE shift_id = p_shift_id AND employee_id = v_winner AND status = 'pending') THEN
      RETURN jsonb_build_object('applied', false, 'note', 'WINNER_NOT_PENDING');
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
    WHERE shift_id = p_shift_id AND employee_id = v_winner
      AND status = 'pending';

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
      'subgroup_id','timezone','is_training',
      'target_employment_type','target_requires_flexible',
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

      IF v_is_published THEN
        PERFORM set_config('compliance.request',
          jsonb_build_object('proposed_at', now(), 'emergency', v_emergency)::text, true);
      END IF;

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

      IF v_is_published THEN
        PERFORM set_config('compliance.request', '', true);
      END IF;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;

      IF v_is_published THEN
        v_notice_map := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
        PERFORM set_config('compliance.commit_notice',
          (v_notice_map || jsonb_build_object(p_shift_id::text, v_emergency))::text, true);
      END IF;
    ELSIF v_cur.assigned_employee_id IS NOT NULL AND NOT v_do_unassign AND (
      p_payload ? 'start_time' OR p_payload ? 'end_time' OR p_payload ? 'shift_date' OR
      p_payload ? 'role_id' OR p_payload ? 'unpaid_break_minutes' OR
      p_payload ? 'break_start' OR p_payload ? 'break_end' OR p_payload ? 'unpaid_breaks'
    ) THEN
      PERFORM pg_advisory_xact_lock(hashtext('emp_assign:' || v_cur.assigned_employee_id::text));

      IF v_is_published THEN
        PERFORM set_config('compliance.request',
          jsonb_build_object('proposed_at', now(), 'emergency', v_emergency)::text, true);
      END IF;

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

      IF v_is_published THEN
        PERFORM set_config('compliance.request', '', true);
      END IF;

      IF v_breach_rule IS NOT NULL THEN
        RETURN jsonb_build_object('applied', false, 'note', 'EBA_COMPLIANCE_BREACH', 'rule_id', v_breach_rule, 'details', v_breach_details);
      END IF;

      IF v_is_published THEN
        v_notice_map := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
        PERFORM set_config('compliance.commit_notice',
          (v_notice_map || jsonb_build_object(p_shift_id::text, v_emergency))::text, true);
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
      subgroup_id           = COALESCE(NULLIF(p_payload->>'subgroup_id','')::uuid, subgroup_id),
      -- in the same UPDATE as subgroup_id: the Office rule needs both at once
      target_employment_type   = COALESCE(NULLIF(p_payload->>'target_employment_type',''), target_employment_type),
      target_requires_flexible = COALESCE((p_payload->>'target_requires_flexible')::boolean, target_requires_flexible),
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
$function$;

REVOKE ALL ON FUNCTION public._apply_shift_op_write(uuid, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._apply_shift_op_write(uuid, text, jsonb, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. public.sm_bulk_publish_shifts — mark bulk-published shifts in
--    compliance.commit_notice so trg_shift_eba_compliance enforces notice
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sm_bulk_publish_shifts(
    p_shift_ids         uuid[],
    p_actor_id          uuid DEFAULT NULL::uuid,
    p_expected_versions jsonb DEFAULT NULL::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_total_count   int;
    v_success_count int;
    v_stale_ids     uuid[];
    v_actor_name    text;
    v_actor_role    text;
    v_notice_map    jsonb;
BEGIN
    IF NOT public.sm_request_is_system() THEN
        p_actor_id := auth.uid();
        PERFORM public.sm_require_shift_action(sid, 'shift.publish') FROM unnest(p_shift_ids) AS sid;
    END IF;

    v_total_count := array_length(p_shift_ids, 1);

    IF p_actor_id IS NOT NULL THEN
        SELECT
            COALESCE(first_name || ' ' || COALESCE(last_name, ''), email),
            left(lower(legacy_system_role::text), 50)
        INTO v_actor_name, v_actor_role
        FROM profiles
        WHERE id = p_actor_id;
    ELSE
        v_actor_name := 'System';
        v_actor_role := 'system_automation';
    END IF;

    -- Bulk publishing posts assigned shifts as a manager action: record them in
    -- compliance.commit_notice so trg_shift_eba_compliance checks V8_ROSTER_CHANGE_NOTICE.
    v_notice_map := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
    PERFORM set_config(
        'compliance.commit_notice',
        (v_notice_map || COALESCE(
            (SELECT jsonb_object_agg(sid::text, false)
               FROM unnest(COALESCE(p_shift_ids, '{}'::uuid[])) AS sid),
            '{}'::jsonb
        ))::text,
        true
    );

    WITH locked AS MATERIALIZED (
        SELECT
            s.id,
            s.version,
            s.assigned_employee_id,
            s.shift_date,
            s.target_employment_type,
            s.lifecycle_status,
            s.assignment_status,
            s.start_at
        FROM shifts s
        WHERE s.id = ANY(p_shift_ids)
        ORDER BY s.id
        FOR UPDATE
    ),
    stale AS (
        SELECT l.id
        FROM locked l
        WHERE p_expected_versions IS NOT NULL
          AND (p_expected_versions ->> l.id::text)::int IS DISTINCT FROM l.version
    ),
    shift_calculations AS (
        SELECT
            l.id,
            l.assigned_employee_id,
            l.shift_date,
            l.target_employment_type = 'FT' AS is_ft,
            CASE
                WHEN l.lifecycle_status::text = 'Draft' AND l.assignment_status::text = 'unassigned' THEN 'S1'
                WHEN l.lifecycle_status::text = 'Draft' AND l.assignment_status::text = 'assigned' THEN 'S2'
            END as current_state,
            l.start_at as shift_start_tz,
            get_time_category(l.start_at) as time_cat
        FROM locked l
        WHERE l.id NOT IN (SELECT id FROM stale)
    ),
    valid_transitions AS (
        SELECT
            id,
            current_state,
            time_cat,
            CASE
                WHEN is_ft AND current_state = 'S2' THEN 'S4'
                WHEN is_ft THEN NULL
                WHEN current_state = 'S1' THEN 'S5'
                WHEN current_state = 'S2' THEN 'S3'
                ELSE NULL
            END as new_state_id,
            public.fn_calculate_offer_deadline(shift_start_tz, NOW()) as offer_deadline
        FROM shift_calculations
        WHERE current_state IN ('S1', 'S2')
          AND time_cat != 'PAST'
          AND NOT (assigned_employee_id IS NOT NULL
                   AND public.employee_on_approved_leave(assigned_employee_id, shift_date))
    ),
    updated_rows AS (
        UPDATE shifts s
        SET
            lifecycle_status = 'Published',
            published_at = NOW(),
            last_modified_by = p_actor_id,
            updated_at = NOW(),
            bidding_status = CASE WHEN vt.new_state_id = 'S5' THEN 'on_bidding' ELSE s.bidding_status END,
            fulfillment_status = CASE
                WHEN vt.new_state_id = 'S5' THEN 'bidding'::shift_fulfillment_status
                WHEN vt.new_state_id = 'S4' THEN 'scheduled'::shift_fulfillment_status
                WHEN vt.new_state_id = 'S3' THEN 'offered'::shift_fulfillment_status
                ELSE s.fulfillment_status
            END,
            assignment_outcome = CASE
                WHEN vt.new_state_id = 'S4' THEN 'confirmed'
                WHEN vt.new_state_id = 'S3' THEN NULL
                ELSE s.assignment_outcome
            END,
            offer_expires_at = CASE WHEN vt.new_state_id = 'S3' THEN vt.offer_deadline ELSE s.offer_expires_at END
        FROM valid_transitions vt
        WHERE s.id = vt.id AND vt.new_state_id IS NOT NULL
        RETURNING s.id, vt.current_state, vt.new_state_id, vt.offer_deadline
    ),
    offers_upsert AS (
        INSERT INTO public.shift_offers (shift_id, employee_id, status, offer_expires_at)
        SELECT ur.id, l.assigned_employee_id, 'Pending', ur.offer_deadline
        FROM updated_rows ur
        JOIN locked l ON l.id = ur.id
        WHERE ur.new_state_id = 'S3'
          AND l.assigned_employee_id IS NOT NULL
        ON CONFLICT (shift_id, employee_id) DO UPDATE
        SET offer_expires_at = EXCLUDED.offer_expires_at,
            status           = 'Pending',
            updated_at       = NOW()
        RETURNING id
    )
    SELECT
        (SELECT count(*) FROM updated_rows),
        (SELECT COALESCE(array_agg(id), '{}') FROM stale)
    INTO v_success_count, v_stale_ids;

    RETURN jsonb_build_object(
        'success', true,
        'total_requested', v_total_count,
        'success_count', v_success_count,
        'failure_count', v_total_count - v_success_count,
        'stale_ids', to_jsonb(v_stale_ids),
        'message', format('Successfully published %s of %s shifts', v_success_count, v_total_count)
    );

EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Error in sm_bulk_publish_shifts: %', SQLERRM;
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;

REVOKE ALL ON FUNCTION public.sm_bulk_publish_shifts(uuid[], uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sm_bulk_publish_shifts(uuid[], uuid, jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. internal.trg_shift_eba_compliance — forward commit_notice to commit check
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION internal.trg_shift_eba_compliance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_cur    public.shifts%ROWTYPE;
    v_key    text;
    v_done   text;
    v_notice jsonb;
    v_change jsonb;
    v_hit    record;
    v_name   text;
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

    v_notice := COALESCE(NULLIF(current_setting('compliance.commit_notice', true), '')::jsonb, '{}'::jsonb);
    v_change := jsonb_build_object('shift_id', v_cur.id, 'employee_id', v_cur.assigned_employee_id);
    IF v_cur.lifecycle_status = 'Published'::public.shift_lifecycle AND v_notice ? v_cur.id::text THEN
        v_change := v_change || jsonb_build_object(
            'proposed_at', now(),
            'emergency',   COALESCE((v_notice ->> v_cur.id::text)::boolean, false)
        );
    END IF;

    SELECT r.rule_id, r.details INTO v_hit
      FROM internal.compliance_check('commit', jsonb_build_array(v_change))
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

REVOKE ALL ON FUNCTION internal.trg_shift_eba_compliance() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Drop deprecated public.profiles.rest_gap_agreement_8h (flag #58)
-- ---------------------------------------------------------------------------
-- Safety check: ensure every true row already has a migrated shorter_rest_gap
-- consent before dropping the column.
DO $$
DECLARE
    v_missing int;
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name   = 'profiles'
           AND column_name  = 'rest_gap_agreement_8h'
    ) THEN
        INSERT INTO public.compliance_consents (employee_id, organization_id, kind, valid_from, method, note)
        SELECT DISTINCT p.id, uc.organization_id, 'shorter_rest_gap', NULL::date, 'migrated',
               'Migrated from profiles.rest_gap_agreement_8h (ICC cl 40.2 written agreement)'
          FROM public.profiles p
          JOIN hr.user_contracts uc ON uc.user_id = p.id
         WHERE p.rest_gap_agreement_8h
           AND NOT EXISTS (
               SELECT 1 FROM public.compliance_consents cc
                WHERE cc.employee_id = p.id
                  AND cc.organization_id = uc.organization_id
                  AND cc.kind = 'shorter_rest_gap'
           );

        SELECT count(*) INTO v_missing
          FROM public.profiles p
          JOIN hr.user_contracts uc ON uc.user_id = p.id
         WHERE p.rest_gap_agreement_8h
           AND NOT EXISTS (
               SELECT 1 FROM public.compliance_consents cc
                WHERE cc.employee_id = p.id
                  AND cc.organization_id = uc.organization_id
                  AND cc.kind = 'shorter_rest_gap'
           );
        IF v_missing > 0 THEN
            RAISE EXCEPTION 'Refusing to drop profiles.rest_gap_agreement_8h: % unmigrated row(s)', v_missing;
        END IF;
    END IF;
END $$;

ALTER TABLE public.profiles DROP COLUMN IF EXISTS rest_gap_agreement_8h;
