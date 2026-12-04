-- =============================================================================
-- Trading KPIs read the live trade table
-- =============================================================================
-- Every trading figure in Insights was 0. These four functions counted trades
-- from public.swap_requests, a legacy table no code has written since the
-- trading FSM moved to public.shift_swaps (0 rows; lowercase statuses the FSM
-- never used). get_marketplace_kpis already reads shift_swaps; these now match.
--
-- Column map:  swap_requests.original_shift_id        -> shift_swaps.requester_shift_id
--              swap_requests.requested_by_employee_id -> shift_swaps.requester_id
--              status 'approved' / 'rejected' / 'cancelled' -> 'APPROVED' / 'REJECTED' / 'CANCELLED'
--
-- Bodies are the live pg_get_functiondef text (md5-checked 2026-12-04) with only
-- those lines changed. CREATE OR REPLACE keeps owner, grants and attributes.
-- Must apply before 20261204010327_drop_legacy_swap_requests_and_orphans.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_quarterly_performance_report(p_year integer, p_quarter integer, p_org_ids uuid[] DEFAULT NULL::uuid[], p_dept_ids uuid[] DEFAULT NULL::uuid[], p_subdept_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(employee_id uuid, employee_name text, total_offers integer, accepted integer, rejected integer, expired integer, assigned integer, emergency_assigned integer, cancel_standard integer, cancel_late integer, swap_out integer, late_clock_in integer, early_clock_out integer, no_show integer, completed integer, acceptance_rate numeric, rejection_rate numeric, ignorance_rate numeric, cancel_rate numeric, late_cancel_rate numeric, swap_rate numeric, reliability_score numeric, late_clock_in_rate numeric, early_clock_out_rate numeric, no_show_rate numeric, drop_rate numeric, total_bids integer, bids_accepted integer, bid_success_rate numeric, assignment_changes integer, trade_requests integer, trade_completion_rate numeric, trade_cancellation_rate numeric, attendance_compliance_rate numeric, performance_score numeric, engagement_score numeric, standard_drop_rate numeric, urgent_drop_rate numeric, early_clock_in integer, late_clock_out integer, early_clock_in_rate numeric, late_clock_out_rate numeric, on_time_in integer, on_time_out integer, on_time_in_rate numeric, on_time_out_rate numeric, auto_clock_out integer, auto_clock_out_rate numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_start date;
    v_end   date;
    v_perm  jsonb;
    v_allowed_org_ids     uuid[];
    v_allowed_dept_ids    uuid[];
    v_allowed_subdept_ids uuid[];
    v_org_ids     uuid[];
    v_dept_ids    uuid[];
    v_subdept_ids uuid[];
BEGIN
    IF NOT public.holds_action('kpi.view') THEN
        RAISE EXCEPTION 'insufficient_privilege: managerial access required for performance reports';
    END IF;

    v_perm := public.resolve_user_permissions();

    SELECT COALESCE(array_agg(DISTINCT (org->>'id')::uuid), ARRAY[]::uuid[])
    INTO v_allowed_org_ids
    FROM jsonb_array_elements(COALESCE(v_perm->'allowed_scope_tree'->'organizations', '[]'::jsonb)) org;

    SELECT COALESCE(array_agg(DISTINCT (dept->>'id')::uuid), ARRAY[]::uuid[])
    INTO v_allowed_dept_ids
    FROM jsonb_array_elements(COALESCE(v_perm->'allowed_scope_tree'->'organizations', '[]'::jsonb)) org,
         jsonb_array_elements(COALESCE(org->'departments', '[]'::jsonb)) dept;

    SELECT COALESCE(array_agg(DISTINCT (sd->>'id')::uuid), ARRAY[]::uuid[])
    INTO v_allowed_subdept_ids
    FROM jsonb_array_elements(COALESCE(v_perm->'allowed_scope_tree'->'organizations', '[]'::jsonb)) org,
         jsonb_array_elements(COALESCE(org->'departments', '[]'::jsonb)) dept,
         jsonb_array_elements(COALESCE(dept->'subdepartments', '[]'::jsonb)) sd;

    IF array_length(v_allowed_org_ids, 1) IS NULL THEN
        -- Manager flag is set but no Type Y scope resolved (e.g. cert data
        -- inconsistency) — fail closed to zero rows rather than everyone.
        RETURN;
    END IF;

    v_org_ids := CASE WHEN p_org_ids IS NULL THEN v_allowed_org_ids
                      ELSE ARRAY(SELECT unnest(p_org_ids) INTERSECT SELECT unnest(v_allowed_org_ids)) END;
    v_dept_ids := CASE WHEN p_dept_ids IS NULL THEN v_allowed_dept_ids
                       ELSE ARRAY(SELECT unnest(p_dept_ids) INTERSECT SELECT unnest(v_allowed_dept_ids)) END;
    v_subdept_ids := CASE WHEN p_subdept_ids IS NULL THEN v_allowed_subdept_ids
                          ELSE ARRAY(SELECT unnest(p_subdept_ids) INTERSECT SELECT unnest(v_allowed_subdept_ids)) END;

    SELECT qdr.v_start, qdr.v_end INTO v_start, v_end
    FROM quarter_date_range(p_year, p_quarter) qdr;

    RETURN QUERY
    WITH
    -- Offer behaviour from episodes view
    offer_agg AS (
        SELECT
            ep.employee_id AS emp_id,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.terminal_outcome <> 'unassigned')::int                           AS total_offers_sent,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.had_accept AND ep.terminal_outcome <> 'unassigned')::int          AS total_accepted,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.terminal_outcome = 'rejected')::int AS total_rejected,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.terminal_outcome = 'ignored')::int  AS total_expired,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.had_accept AND ep.terminal_outcome IN ('cancelled_standard','cancelled_late','no_show'))::int AS dropped_count
        FROM v_shift_assignment_episodes ep
        WHERE ep.shift_date BETWEEN v_start AND v_end
          AND ep.terminal_outcome != 'shift_deleted'
          AND (array_length(v_org_ids,1)     IS NULL OR ep.organization_id    = ANY(v_org_ids))
          AND (array_length(v_dept_ids,1)    IS NULL OR ep.department_id     = ANY(v_dept_ids))
          AND (array_length(v_subdept_ids,1) IS NULL OR ep.sub_department_id = ANY(v_subdept_ids))
        GROUP BY ep.employee_id
    ),

    -- Assignment, Reliability, Attendance from assignment_snapshots
    snap_agg AS (
        SELECT
            snap.employee_id AS emp_id,
            COUNT(*) FILTER (WHERE snap.source != 'emergency')::int                  AS assigned_count,
            COUNT(*) FILTER (WHERE snap.source = 'emergency')::int                    AS emergency_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'worked')::int                   AS completed_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'dropped_std')::int              AS cancel_standard_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'dropped_late')::int             AS cancel_late_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'traded_out')::int               AS swap_out_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'no_show')::int                  AS no_show_count,
            COUNT(*) FILTER (WHERE snap.late_in AND snap.end_reason = 'worked')::int  AS late_clock_in_count,
            COUNT(*) FILTER (WHERE snap.early_out AND snap.end_reason = 'worked')::int AS early_clock_out_count,
            COUNT(*) FILTER (WHERE snap.early_in AND snap.end_reason = 'worked')::int  AS early_clock_in_count,
            COUNT(*) FILTER (WHERE snap.late_out AND snap.end_reason = 'worked')::int  AS late_clock_out_count,
            COUNT(*) FILTER (WHERE snap.on_time_in AND snap.end_reason = 'worked')::int AS on_time_in_count,
            COUNT(*) FILTER (WHERE snap.on_time_out AND snap.end_reason = 'worked')::int AS on_time_out_count,
            COUNT(*) FILTER (WHERE snap.auto_clock_out AND snap.end_reason = 'worked')::int AS auto_clock_out_count,
            COUNT(*)::int                                                             AS held_count,

            -- Assignment Changes: standard cancel, late cancel, no show, traded out, reassigned
            COUNT(*) FILTER (WHERE snap.end_reason IS NOT NULL AND snap.end_reason != 'worked')::int AS assignment_changes,
            -- Compliant count (for Attendance percentage): completed/worked AND neither late check-in nor early check-out
            COUNT(*) FILTER (WHERE snap.end_reason = 'worked' AND NOT snap.late_in AND NOT snap.early_out)::int AS compliant_count,

            -- Standard drops (TTS > 24 hours)
            COUNT(*) FILTER (WHERE snap.end_reason = 'dropped_std' AND (snap.scheduled_start - snap.ended_at) > interval '24 hours')::int AS standard_drop_count,
            -- Urgent drops (4 hours < TTS <= 24 hours)
            COUNT(*) FILTER (WHERE snap.end_reason = 'dropped_std' AND (snap.scheduled_start - snap.ended_at) <= interval '24 hours')::int AS urgent_drop_count
        FROM assignment_snapshots snap
        WHERE snap.shift_date BETWEEN v_start AND v_end
          AND (array_length(v_org_ids,1)     IS NULL OR snap.organization_id    = ANY(v_org_ids))
          AND (array_length(v_dept_ids,1)    IS NULL OR snap.department_id     = ANY(v_dept_ids))
          AND (array_length(v_subdept_ids,1) IS NULL OR snap.sub_department_id = ANY(v_subdept_ids))
        GROUP BY snap.employee_id
    ),

    -- Bidding metrics
    bid_agg AS (
        SELECT
            sb.employee_id AS emp_id,
            COUNT(*)::int                                       AS total_bids,
            COUNT(*) FILTER (WHERE sb.status = 'accepted')::int AS bids_accepted
        FROM shift_bids sb
        JOIN shifts s ON s.id = sb.shift_id
        WHERE s.shift_date BETWEEN v_start AND v_end
          AND (array_length(v_org_ids,1)     IS NULL OR s.organization_id    = ANY(v_org_ids))
          AND (array_length(v_dept_ids,1)    IS NULL OR s.department_id     = ANY(v_dept_ids))
          AND (array_length(v_subdept_ids,1) IS NULL OR s.sub_department_id = ANY(v_subdept_ids))
        GROUP BY sb.employee_id
    ),

    -- Trading metrics
    trade_agg AS (
        SELECT
            sr.requester_id AS emp_id,
            COUNT(*)::int AS trade_requests,
            COUNT(*) FILTER (WHERE sr.status = 'APPROVED')::int AS trades_approved,
            COUNT(*) FILTER (WHERE sr.status = 'CANCELLED')::int AS trades_cancelled
        FROM shift_swaps sr
        JOIN shifts s ON s.id = sr.requester_shift_id
        WHERE s.shift_date BETWEEN v_start AND v_end
          AND (array_length(v_org_ids,1)     IS NULL OR s.organization_id    = ANY(v_org_ids))
          AND (array_length(v_dept_ids,1)    IS NULL OR s.department_id     = ANY(v_dept_ids))
          AND (array_length(v_subdept_ids,1) IS NULL OR s.sub_department_id = ANY(v_subdept_ids))
        GROUP BY sr.requester_id
    ),

    all_emps AS (
        SELECT emp_id FROM offer_agg
        UNION
        SELECT emp_id FROM snap_agg
        UNION
        SELECT emp_id FROM bid_agg
        UNION
        SELECT emp_id FROM trade_agg
    ),

    raw_metrics AS (
        SELECT
            ae.emp_id                                               AS employee_id,
            COALESCE(prof.full_name, ae.emp_id::text)::text        AS employee_name,
            COALESCE(oa.total_offers_sent,    0)::int              AS total_offers,
            COALESCE(oa.total_accepted,       0)::int              AS accepted,
            COALESCE(oa.total_rejected,       0)::int              AS rejected,
            COALESCE(oa.total_expired,        0)::int              AS expired,
            COALESCE(sa.assigned_count,       0)::int              AS assigned,
            COALESCE(sa.emergency_count,      0)::int              AS emergency_assigned,
            COALESCE(sa.cancel_standard_count,0)::int              AS cancel_standard,
            COALESCE(sa.cancel_late_count,    0)::int              AS cancel_late,
            COALESCE(sa.swap_out_count,       0)::int              AS swap_out,
            COALESCE(sa.late_clock_in_count,  0)::int              AS late_clock_in,
            COALESCE(sa.early_clock_out_count,0)::int              AS early_clock_out,
            COALESCE(sa.no_show_count,        0)::int              AS no_show,
            COALESCE(sa.completed_count,      0)::int              AS completed,

            -- Offer rates
            ROUND(CASE WHEN COALESCE(oa.total_offers_sent,0)=0 THEN 0
                  ELSE oa.total_accepted::numeric/oa.total_offers_sent*100 END,2)::numeric AS acceptance_rate,
            ROUND(CASE WHEN COALESCE(oa.total_offers_sent,0)=0 THEN 0
                  ELSE oa.total_rejected::numeric/oa.total_offers_sent*100 END,2)::numeric AS rejection_rate,
            ROUND(CASE WHEN COALESCE(oa.total_offers_sent,0)=0 THEN 0
                  ELSE oa.total_expired::numeric/oa.total_offers_sent*100 END,2)::numeric  AS ignorance_rate,

            -- Assignment/cancellation rates
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.cancel_standard_count,0)::numeric/sa.held_count*100 END,2)::numeric AS cancel_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.cancel_late_count,0)::numeric/sa.held_count*100 END,2)::numeric AS late_cancel_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.swap_out_count,0)::numeric/sa.held_count*100 END,2)::numeric AS swap_rate,

            -- Reliability
            GREATEST(0,LEAST(100,ROUND(
                100
                -CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                      ELSE (COALESCE(sa.cancel_standard_count,0)+COALESCE(sa.cancel_late_count,0))::numeric/sa.held_count*30 END
                -CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                      ELSE COALESCE(sa.cancel_late_count,0)::numeric/sa.held_count*20 END
                -CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0 ELSE COALESCE(sa.no_show_count,0)::numeric/sa.held_count*40 END
                -CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                      ELSE COALESCE(sa.late_clock_in_count,0)::numeric/sa.completed_count*5 END
                -CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                      ELSE COALESCE(sa.early_clock_out_count,0)::numeric/sa.completed_count*5 END
            ,2)))::numeric AS reliability_score,

            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.late_clock_in_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS late_clock_in_rate,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.early_clock_out_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS early_clock_out_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.no_show_count,0)::numeric/sa.held_count*100 END,2)::numeric AS no_show_rate,
            ROUND(CASE WHEN COALESCE(oa.total_accepted,0)=0 THEN 0
                  ELSE COALESCE(oa.dropped_count,0)::numeric/oa.total_accepted*100 END,2)::numeric AS drop_rate,

            COALESCE(ba.total_bids, 0)::int AS total_bids,
            COALESCE(ba.bids_accepted, 0)::int AS bids_accepted,
            ROUND(CASE WHEN COALESCE(ba.total_bids,0)=0 THEN 0
                  ELSE ba.bids_accepted::numeric/ba.total_bids*100 END, 2)::numeric AS bid_success_rate,

            COALESCE(sa.assignment_changes, 0)::int AS assignment_changes,
            COALESCE(ta.trade_requests, 0)::int AS trade_requests,
            ROUND(CASE WHEN COALESCE(ta.trade_requests,0)=0 THEN 0
                  ELSE ta.trades_approved::numeric/ta.trade_requests*100 END, 2)::numeric AS trade_completion_rate,
            ROUND(CASE WHEN COALESCE(ta.trade_requests,0)=0 THEN 0
                  ELSE ta.trades_cancelled::numeric/ta.trade_requests*100 END, 2)::numeric AS trade_cancellation_rate,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE sa.compliant_count::numeric/sa.completed_count*100 END, 2)::numeric AS attendance_compliance_rate,

            -- Standard and Urgent Drop rates
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE sa.standard_drop_count::numeric/sa.held_count*100 END,2)::numeric AS standard_drop_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE sa.urgent_drop_count::numeric/sa.held_count*100 END,2)::numeric AS urgent_drop_rate,

            COALESCE(sa.early_clock_in_count, 0)::int AS early_clock_in,
            COALESCE(sa.late_clock_out_count, 0)::int AS late_clock_out,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.early_clock_in_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS early_clock_in_rate,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.late_clock_out_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS late_clock_out_rate,

            -- New attendance fields
            COALESCE(sa.on_time_in_count, 0)::int AS on_time_in,
            COALESCE(sa.on_time_out_count, 0)::int AS on_time_out,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.on_time_in_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS on_time_in_rate,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.on_time_out_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS on_time_out_rate,

            -- Auto clock-out: denominator = worked snapshots
            COALESCE(sa.auto_clock_out_count, 0)::int AS auto_clock_out,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.auto_clock_out_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS auto_clock_out_rate
        FROM all_emps ae
        LEFT JOIN profiles      prof ON prof.id   = ae.emp_id
        LEFT JOIN offer_agg     oa   ON oa.emp_id = ae.emp_id
        LEFT JOIN snap_agg      sa   ON sa.emp_id = ae.emp_id
        LEFT JOIN bid_agg       ba   ON ba.emp_id = ae.emp_id
        LEFT JOIN trade_agg     ta   ON ta.emp_id = ae.emp_id
    )
    SELECT
        rm.employee_id,
        rm.employee_name,
        rm.total_offers,
        rm.accepted,
        rm.rejected,
        rm.expired,
        rm.assigned,
        rm.emergency_assigned,
        rm.cancel_standard,
        rm.cancel_late,
        rm.swap_out,
        rm.late_clock_in,
        rm.early_clock_out,
        rm.no_show,
        rm.completed,
        rm.acceptance_rate,
        rm.rejection_rate,
        rm.ignorance_rate,
        rm.cancel_rate,
        rm.late_cancel_rate,
        rm.swap_rate,
        rm.reliability_score,
        rm.late_clock_in_rate,
        rm.early_clock_out_rate,
        rm.no_show_rate,
        rm.drop_rate,
        rm.total_bids,
        rm.bids_accepted,
        rm.bid_success_rate,

        rm.assignment_changes,
        rm.trade_requests,
        rm.trade_completion_rate,
        rm.trade_cancellation_rate,
        rm.attendance_compliance_rate,
        -- performance_score: weighted sum of Reliability, Acceptance, Attendance, Bid Success
        ROUND(
            (rm.reliability_score * 0.35) +
            (rm.acceptance_rate * 0.25) +
            (rm.attendance_compliance_rate * 0.20) +
            (rm.bid_success_rate * 0.20),
            2
        )::numeric AS performance_score,
        -- engagement_score: marketplace activity per shift actually worked, not a raw
        -- point count. GREATEST(completed,1) avoids div-by-0 for employees with no
        -- worked shifts yet; the *30 scale means a raw ratio of ~3.33 activity-points
        -- per shift worked reaches the 100 ceiling — a starting default, not a
        -- precisely product-validated constant. Normalizing this way (vs. the old
        -- bids*8 + trades*12 + offers*10 point count) stops the score from simply
        -- tracking tenure length / shift volume.
        GREATEST(0, LEAST(100, ROUND(
            (rm.total_bids + rm.trade_requests * 1.5 + rm.total_offers * 1.25)
            / GREATEST(rm.completed, 1)
            * 30,
            2
        )))::numeric AS engagement_score,

        rm.standard_drop_rate,
        rm.urgent_drop_rate,

        rm.early_clock_in,
        rm.late_clock_out,
        rm.early_clock_in_rate,
        rm.late_clock_out_rate,

        -- New attendance fields
        rm.on_time_in,
        rm.on_time_out,
        rm.on_time_in_rate,
        rm.on_time_out_rate,

        -- Auto clock-out
        rm.auto_clock_out,
        rm.auto_clock_out_rate
    FROM raw_metrics rm
    ORDER BY employee_name;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_employee_quarterly_performance(p_employee_id uuid, p_year integer, p_quarter integer)
 RETURNS TABLE(employee_id uuid, total_offers integer, accepted integer, rejected integer, expired integer, assigned integer, emergency_assigned integer, completed integer, no_show integer, swap_out integer, acceptance_rate numeric, rejection_rate numeric, ignorance_rate numeric, cancel_rate numeric, late_cancel_rate numeric, no_show_rate numeric, swap_rate numeric, reliability_score numeric, late_clock_in_rate numeric, early_clock_out_rate numeric, attendance_compliance_rate numeric, total_bids integer, bids_accepted integer, bid_success_rate numeric, trade_requests integer, performance_score numeric, engagement_score numeric, calculated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_start date;
    v_end   date;
BEGIN
    IF NOT (p_employee_id = auth.uid() OR public.can_act_on_employee('kpi.view', p_employee_id)) THEN
        RAISE EXCEPTION 'insufficient_privilege: may only view your own performance, or requires managerial access';
    END IF;

    SELECT qdr.v_start, qdr.v_end INTO v_start, v_end
    FROM quarter_date_range(p_year, p_quarter) qdr;

    RETURN QUERY
    WITH
    offer_agg AS (
        SELECT
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.terminal_outcome <> 'unassigned')::int                  AS total_offers_sent,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.had_accept AND ep.terminal_outcome <> 'unassigned')::int AS total_accepted,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.terminal_outcome = 'rejected')::int                     AS total_rejected,
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.terminal_outcome = 'ignored')::int                      AS total_expired
        FROM v_shift_assignment_episodes ep
        WHERE ep.employee_id = p_employee_id
          AND ep.shift_date BETWEEN v_start AND v_end
          AND ep.terminal_outcome != 'shift_deleted'
    ),
    snap_agg AS (
        SELECT
            COUNT(*) FILTER (WHERE snap.source != 'emergency')::int                   AS assigned_count,
            COUNT(*) FILTER (WHERE snap.source = 'emergency')::int                    AS emergency_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'worked')::int                   AS completed_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'dropped_std')::int              AS cancel_standard_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'dropped_late')::int             AS cancel_late_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'traded_out')::int               AS swap_out_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'no_show')::int                  AS no_show_count,
            COUNT(*) FILTER (WHERE snap.late_in AND snap.end_reason = 'worked')::int  AS late_clock_in_count,
            COUNT(*) FILTER (WHERE snap.early_out AND snap.end_reason = 'worked')::int AS early_clock_out_count,
            COUNT(*) FILTER (WHERE snap.end_reason = 'worked' AND NOT snap.late_in AND NOT snap.early_out)::int AS compliant_count,
            COUNT(*)::int                                                             AS held_count
        FROM assignment_snapshots snap
        WHERE snap.employee_id = p_employee_id
          AND snap.shift_date BETWEEN v_start AND v_end
    ),
    bid_agg AS (
        SELECT
            COUNT(*)::int                                       AS total_bids,
            COUNT(*) FILTER (WHERE sb.status = 'accepted')::int AS bids_accepted
        FROM shift_bids sb
        JOIN shifts s ON s.id = sb.shift_id
        WHERE sb.employee_id = p_employee_id
          AND s.shift_date BETWEEN v_start AND v_end
    ),
    trade_agg AS (
        SELECT COUNT(*)::int AS trade_requests
        FROM shift_swaps sr
        JOIN shifts s ON s.id = sr.requester_shift_id
        WHERE sr.requester_id = p_employee_id
          AND s.shift_date BETWEEN v_start AND v_end
    ),
    raw_metrics AS (
        SELECT
            COALESCE(oa.total_offers_sent, 0)::int AS total_offers,
            COALESCE(oa.total_accepted,    0)::int AS accepted,
            COALESCE(oa.total_rejected,    0)::int AS rejected,
            COALESCE(oa.total_expired,     0)::int AS expired,
            COALESCE(sa.assigned_count,    0)::int AS assigned,
            COALESCE(sa.emergency_count,   0)::int AS emergency_assigned,
            COALESCE(sa.completed_count,   0)::int AS completed,
            COALESCE(sa.no_show_count,     0)::int AS no_show,
            COALESCE(sa.swap_out_count,    0)::int AS swap_out,

            ROUND(CASE WHEN COALESCE(oa.total_offers_sent,0)=0 THEN 0
                  ELSE oa.total_accepted::numeric/oa.total_offers_sent*100 END,2)::numeric AS acceptance_rate,
            ROUND(CASE WHEN COALESCE(oa.total_offers_sent,0)=0 THEN 0
                  ELSE oa.total_rejected::numeric/oa.total_offers_sent*100 END,2)::numeric AS rejection_rate,
            ROUND(CASE WHEN COALESCE(oa.total_offers_sent,0)=0 THEN 0
                  ELSE oa.total_expired::numeric/oa.total_offers_sent*100 END,2)::numeric  AS ignorance_rate,

            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.cancel_standard_count,0)::numeric/sa.held_count*100 END,2)::numeric AS cancel_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.cancel_late_count,0)::numeric/sa.held_count*100 END,2)::numeric AS late_cancel_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.no_show_count,0)::numeric/sa.held_count*100 END,2)::numeric AS no_show_rate,
            ROUND(CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                  ELSE COALESCE(sa.swap_out_count,0)::numeric/sa.held_count*100 END,2)::numeric AS swap_rate,

            GREATEST(0,LEAST(100,ROUND(
                100
                -CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                      ELSE (COALESCE(sa.cancel_standard_count,0)+COALESCE(sa.cancel_late_count,0))::numeric/sa.held_count*30 END
                -CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0
                      ELSE COALESCE(sa.cancel_late_count,0)::numeric/sa.held_count*20 END
                -CASE WHEN COALESCE(sa.held_count,0)=0 THEN 0 ELSE COALESCE(sa.no_show_count,0)::numeric/sa.held_count*40 END
                -CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                      ELSE COALESCE(sa.late_clock_in_count,0)::numeric/sa.completed_count*5 END
                -CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                      ELSE COALESCE(sa.early_clock_out_count,0)::numeric/sa.completed_count*5 END
            ,2)))::numeric AS reliability_score,

            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.late_clock_in_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS late_clock_in_rate,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE COALESCE(sa.early_clock_out_count,0)::numeric/sa.completed_count*100 END,2)::numeric AS early_clock_out_rate,
            ROUND(CASE WHEN COALESCE(sa.completed_count,0)=0 THEN 0
                  ELSE sa.compliant_count::numeric/sa.completed_count*100 END, 2)::numeric AS attendance_compliance_rate,

            COALESCE(ba.total_bids, 0)::int AS total_bids,
            COALESCE(ba.bids_accepted, 0)::int AS bids_accepted,
            ROUND(CASE WHEN COALESCE(ba.total_bids,0)=0 THEN 0
                  ELSE ba.bids_accepted::numeric/ba.total_bids*100 END, 2)::numeric AS bid_success_rate,

            COALESCE(ta.trade_requests, 0)::int AS trade_requests
        FROM offer_agg oa, snap_agg sa, bid_agg ba, trade_agg ta
    )
    SELECT
        p_employee_id,
        rm.total_offers,
        rm.accepted,
        rm.rejected,
        rm.expired,
        rm.assigned,
        rm.emergency_assigned,
        rm.completed,
        rm.no_show,
        rm.swap_out,
        rm.acceptance_rate,
        rm.rejection_rate,
        rm.ignorance_rate,
        rm.cancel_rate,
        rm.late_cancel_rate,
        rm.no_show_rate,
        rm.swap_rate,
        rm.reliability_score,
        rm.late_clock_in_rate,
        rm.early_clock_out_rate,
        rm.attendance_compliance_rate,
        rm.total_bids,
        rm.bids_accepted,
        rm.bid_success_rate,
        rm.trade_requests,
        -- Same weighting as get_quarterly_performance_report(): keep these two in sync.
        ROUND(
            (rm.reliability_score * 0.35) +
            (rm.acceptance_rate * 0.25) +
            (rm.attendance_compliance_rate * 0.20) +
            (rm.bid_success_rate * 0.20),
            2
        )::numeric AS performance_score,
        GREATEST(0, LEAST(100, ROUND(
            (rm.total_bids + rm.trade_requests * 1.5 + rm.total_offers * 1.25)
            / GREATEST(rm.completed, 1)
            * 30,
            2
        )))::numeric AS engagement_score,
        now() AS calculated_at
    FROM raw_metrics rm;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_kpi_marketplace_trend(p_from date, p_to date, p_grain text DEFAULT 'week'::text, p_org_ids uuid[] DEFAULT NULL::uuid[], p_dept_ids uuid[] DEFAULT NULL::uuid[], p_subdept_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(bucket_start date, open_shifts integer, bids_placed integer, winners_selected integer, award_rate numeric, swaps_initiated integer, swaps_completed integer, swaps_rejected integer, swaps_cancelled integer, swap_completion_rate numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_perm jsonb;
    v_allowed_org_ids uuid[]; v_allowed_dept_ids uuid[]; v_allowed_subdept_ids uuid[];
    v_org_ids uuid[]; v_dept_ids uuid[]; v_subdept_ids uuid[];
    v_grain text;
BEGIN
    IF NOT public.holds_action('kpi.view') THEN
        RAISE EXCEPTION 'insufficient_privilege: managerial access required for KPI aggregates';
    END IF;

    -- Whitelist, never interpolate: p_grain reaches date_trunc.
    v_grain := CASE lower(COALESCE(p_grain, 'week')) WHEN 'day' THEN 'day' ELSE 'week' END;

    v_perm := public.resolve_user_permissions();

    SELECT COALESCE(array_agg(DISTINCT (org->>'id')::uuid), ARRAY[]::uuid[])
      INTO v_allowed_org_ids
      FROM jsonb_array_elements(COALESCE(v_perm->'allowed_scope_tree'->'organizations', '[]'::jsonb)) org;

    SELECT COALESCE(array_agg(DISTINCT (dept->>'id')::uuid), ARRAY[]::uuid[])
      INTO v_allowed_dept_ids
      FROM jsonb_array_elements(COALESCE(v_perm->'allowed_scope_tree'->'organizations', '[]'::jsonb)) org,
           jsonb_array_elements(COALESCE(org->'departments', '[]'::jsonb)) dept;

    SELECT COALESCE(array_agg(DISTINCT (sd->>'id')::uuid), ARRAY[]::uuid[])
      INTO v_allowed_subdept_ids
      FROM jsonb_array_elements(COALESCE(v_perm->'allowed_scope_tree'->'organizations', '[]'::jsonb)) org,
           jsonb_array_elements(COALESCE(org->'departments', '[]'::jsonb)) dept,
           jsonb_array_elements(COALESCE(dept->'subdepartments', '[]'::jsonb)) sd;

    IF array_length(v_allowed_org_ids, 1) IS NULL THEN RETURN; END IF;

    v_org_ids := CASE WHEN p_org_ids IS NULL THEN v_allowed_org_ids
                      ELSE ARRAY(SELECT unnest(p_org_ids) INTERSECT SELECT unnest(v_allowed_org_ids)) END;
    v_dept_ids := CASE WHEN p_dept_ids IS NULL THEN v_allowed_dept_ids
                       ELSE ARRAY(SELECT unnest(p_dept_ids) INTERSECT SELECT unnest(v_allowed_dept_ids)) END;
    v_subdept_ids := CASE WHEN p_subdept_ids IS NULL THEN v_allowed_subdept_ids
                          ELSE ARRAY(SELECT unnest(p_subdept_ids) INTERSECT SELECT unnest(v_allowed_subdept_ids)) END;

    RETURN QUERY
    WITH buckets AS (
        SELECT generate_series(
                   date_trunc(v_grain, p_from::timestamp),
                   date_trunc(v_grain, p_to::timestamp),
                   CASE v_grain WHEN 'day' THEN interval '1 day' ELSE interval '1 week' END
               )::date AS b
    ),
    scoped_shifts AS (
        SELECT s.id, date_trunc(v_grain, s.shift_date::timestamp)::date AS b, s.bidding_status
        FROM public.shifts s
        WHERE s.shift_date BETWEEN p_from AND p_to
          AND (array_length(v_org_ids,1)     IS NULL OR s.organization_id    = ANY(v_org_ids))
          AND (array_length(v_dept_ids,1)    IS NULL OR s.department_id     = ANY(v_dept_ids))
          AND (array_length(v_subdept_ids,1) IS NULL OR s.sub_department_id = ANY(v_subdept_ids))
    ),
    bid_agg AS (
        SELECT ss.b,
               COUNT(DISTINCT ss.id) FILTER (
                   WHERE ss.bidding_status NOT IN ('not_on_bidding', 'bidding_closed_no_winner')
                      OR sb.id IS NOT NULL
               )::int                                                    AS open_shifts,
               COUNT(sb.id)::int                                         AS bids_placed,
               COUNT(DISTINCT sb.shift_id) FILTER (WHERE sb.status = 'accepted')::int AS winners
        FROM scoped_shifts ss
        LEFT JOIN public.shift_bids sb ON sb.shift_id = ss.id
        GROUP BY ss.b
    ),
    swap_agg AS (
        SELECT ss.b,
               COUNT(sr.id)::int                                              AS initiated,
               COUNT(*) FILTER (WHERE sr.status = 'APPROVED')::int            AS completed,
               COUNT(*) FILTER (WHERE sr.status = 'REJECTED')::int            AS rejected,
               COUNT(*) FILTER (WHERE sr.status = 'CANCELLED')::int           AS cancelled
        FROM scoped_shifts ss
        JOIN public.shift_swaps sr ON sr.requester_shift_id = ss.id
        GROUP BY ss.b
    )
    SELECT
        bk.b,
        COALESCE(ba.open_shifts, 0),
        COALESCE(ba.bids_placed, 0),
        COALESCE(ba.winners, 0),
        ROUND(CASE WHEN COALESCE(ba.open_shifts,0) = 0 THEN 0
                   ELSE ba.winners::numeric / ba.open_shifts * 100 END, 2),
        COALESCE(sa.initiated, 0),
        COALESCE(sa.completed, 0),
        COALESCE(sa.rejected, 0),
        COALESCE(sa.cancelled, 0),
        ROUND(CASE WHEN COALESCE(sa.initiated,0) = 0 THEN 0
                   ELSE sa.completed::numeric / sa.initiated * 100 END, 2)
    FROM buckets bk
    LEFT JOIN bid_agg  ba ON ba.b = bk.b
    LEFT JOIN swap_agg sa ON sa.b = bk.b
    ORDER BY bk.b;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_metric_detailed_analysis(p_metric_id text, p_start_date date, p_end_date date, p_org_ids uuid[] DEFAULT NULL::uuid[], p_dept_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_current_val text;
    v_target_val text;
    v_trend text;
    v_summary text;
    v_details text;
    v_chart_data jsonb;
    v_recs text[];
    v_title text;
    v_chart_type text := 'line';
BEGIN
    v_recs := ARRAY['Review staff availability patterns', 'Analyze demand variance by day-of-week', 'Consider automated notifications for schedule changes'];

    IF p_metric_id = 'shift-fill-rate' THEN
        v_title := 'Shift Fill Rate Analysis';
        WITH daily AS (
            SELECT shift_date as d, COUNT(*) as t, COUNT(*) FILTER (WHERE assigned_employee_id IS NOT NULL) as f
            FROM shifts WHERE shift_date BETWEEN p_start_date AND p_end_date AND lifecycle_status != 'Draft'
            AND (p_org_ids IS NULL OR organization_id = ANY(p_org_ids)) AND (p_dept_ids IS NULL OR department_id = ANY(p_dept_ids))
            GROUP BY 1 ORDER BY 1
        )
        SELECT jsonb_agg(jsonb_build_object('label', d, 'value', ROUND(f::numeric/NULLIF(t,0)*100,1))) INTO v_chart_data FROM daily;

        SELECT ROUND(COUNT(*) FILTER (WHERE assigned_employee_id IS NOT NULL)::numeric/NULLIF(COUNT(*),0)*100,1)::text INTO v_current_val
        FROM shifts WHERE shift_date BETWEEN p_start_date AND p_end_date AND lifecycle_status != 'Draft'
        AND (p_org_ids IS NULL OR organization_id = ANY(p_org_ids)) AND (p_dept_ids IS NULL OR department_id = ANY(p_dept_ids));

        v_target_val := '95%';
        v_summary := 'Current fill rate is ' || COALESCE(v_current_val, '0') || '% across the selected period.';
        v_details := 'Shift fill rate tracks the percentage of published shifts that have an assigned employee. Falling below 90% typically indicates a recruitment need or a mismatch between staff availability and roster demand.';

    ELSIF p_metric_id = 'no-show-rate' THEN
        v_title := 'No-Show Rate Analysis';
        WITH daily AS (
            SELECT s.shift_date as d,
                   COUNT(*) FILTER (WHERE s.assigned_employee_id IS NOT NULL) as a,
                   COUNT(*) FILTER (WHERE COALESCE(t.is_no_show, false) OR b.status = 'no_show' OR s.assignment_outcome = 'no_show') as n
            FROM shifts s
            LEFT JOIN timesheets t ON t.shift_id = s.id
            LEFT JOIN billables b ON b.shift_id = s.id
            WHERE s.shift_date BETWEEN p_start_date AND p_end_date
              AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
              AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids))
            GROUP BY 1 ORDER BY 1
        )
        SELECT jsonb_agg(jsonb_build_object('label', d, 'value', ROUND(n::numeric/NULLIF(a,0)*100,1))) INTO v_chart_data FROM daily;

        SELECT ROUND(
          COUNT(*) FILTER (WHERE COALESCE(t.is_no_show, false) OR b.status = 'no_show' OR s.assignment_outcome = 'no_show')::numeric
          / NULLIF(COUNT(*) FILTER (WHERE s.assigned_employee_id IS NOT NULL), 0) * 100, 1
        )::text INTO v_current_val
        FROM shifts s
        LEFT JOIN timesheets t ON t.shift_id = s.id
        LEFT JOIN billables b ON b.shift_id = s.id
        WHERE s.shift_date BETWEEN p_start_date AND p_end_date
          AND s.assigned_employee_id IS NOT NULL
          AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
          AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids));

        v_target_val := '<2%';
        v_summary := 'The average no-show rate is ' || COALESCE(v_current_val, '0') || '%.';
        v_details := 'A high no-show rate is a critical indicator of poor employee engagement or scheduling conflicts. Investigate specific departments or roles with recurring issues.';

    ELSIF p_metric_id = 'attendance-compliance-rate' THEN
        v_title := 'Attendance Compliance Analysis';
        WITH daily AS (
            SELECT s.shift_date AS d,
                   COUNT(*) FILTER (WHERE s.end_reason = 'worked') AS w,
                   COUNT(*) FILTER (WHERE s.end_reason = 'worked' AND NOT s.late_in AND NOT s.early_out) AS ok
            FROM assignment_snapshots s
            WHERE s.shift_date BETWEEN p_start_date AND p_end_date
              AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
              AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids))
            GROUP BY 1 ORDER BY 1
        )
        SELECT jsonb_agg(jsonb_build_object('label', d, 'value', ROUND(ok::numeric/NULLIF(w,0)*100,1))) INTO v_chart_data FROM daily;
        SELECT ROUND(COUNT(*) FILTER (WHERE s.end_reason = 'worked' AND NOT s.late_in AND NOT s.early_out)::numeric
                     / NULLIF(COUNT(*) FILTER (WHERE s.end_reason = 'worked'),0) * 100, 1)::text
        INTO v_current_val
        FROM assignment_snapshots s
        WHERE s.shift_date BETWEEN p_start_date AND p_end_date
          AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
          AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids));
        v_target_val := '95%';
        v_summary := 'Attendance compliance is ' || COALESCE(v_current_val, '0') || '% across the selected period.';
        v_details := 'Counts shifts that were worked AND clocked in on time AND clocked out on time, over shifts worked. The grace window is 7.5 minutes either side of schedule.';
        v_recs := ARRAY['Check whether late starts cluster on particular shift times', 'Review sites with repeated missing clock-outs', 'Confirm rosters give enough travel time between venues'];

    ELSIF p_metric_id = 'cancellation-rate' THEN
        v_title := 'Cancellation Analysis';
        WITH weekly AS (
            SELECT date_trunc('week', s.shift_date::timestamp)::date AS d,
                   COUNT(*) AS held,
                   COUNT(*) FILTER (WHERE s.end_reason IN ('dropped_std','dropped_late')) AS c
            FROM assignment_snapshots s
            WHERE s.shift_date BETWEEN p_start_date AND p_end_date
              AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
              AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids))
            GROUP BY 1 ORDER BY 1
        )
        SELECT jsonb_agg(jsonb_build_object('label', d, 'value', ROUND(c::numeric/NULLIF(held,0)*100,1))) INTO v_chart_data FROM weekly;
        SELECT ROUND(COUNT(*) FILTER (WHERE s.end_reason IN ('dropped_std','dropped_late'))::numeric
                     / NULLIF(COUNT(*),0) * 100, 1)::text
        INTO v_current_val
        FROM assignment_snapshots s
        WHERE s.shift_date BETWEEN p_start_date AND p_end_date
          AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
          AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids));
        v_target_val := '5%';
        v_summary := 'Cancellation rate is ' || COALESCE(v_current_val, '0') || '% of shifts held.';
        v_details := 'Shifts released by the person holding them, over all shifts held. Two kinds, split at 24 hours notice: standard above, critical at or below. 4 hours is a different line entirely - the urgent/emergent boundary, where exchange operations are blocked.';
        v_recs := ARRAY['Look at the reason distribution before the rate', 'Critical cancellations matter more than the total', 'Check whether one sub-department carries most of them'];
        v_chart_type := 'bar';

    ELSIF p_metric_id = 'open-shift-award-rate' THEN
        v_title := 'Open-Shift Award Analysis';
        WITH weekly AS (
            SELECT date_trunc('week', s.shift_date::timestamp)::date AS d,
                   COUNT(DISTINCT s.id) AS opened,
                   COUNT(DISTINCT sb.shift_id) FILTER (WHERE sb.status = 'accepted') AS won
            FROM shifts s
            LEFT JOIN shift_bids sb ON sb.shift_id = s.id
            WHERE s.shift_date BETWEEN p_start_date AND p_end_date
              AND s.bidding_status NOT IN ('not_on_bidding','bidding_closed_no_winner')
              AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
              AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids))
            GROUP BY 1 ORDER BY 1
        )
        SELECT jsonb_agg(jsonb_build_object('label', d, 'value', ROUND(won::numeric/NULLIF(opened,0)*100,1))) INTO v_chart_data FROM weekly;
        SELECT ROUND(COUNT(DISTINCT sb.shift_id) FILTER (WHERE sb.status = 'accepted')::numeric
                     / NULLIF(COUNT(DISTINCT s.id),0) * 100, 1)::text
        INTO v_current_val
        FROM shifts s
        LEFT JOIN shift_bids sb ON sb.shift_id = s.id
        WHERE s.shift_date BETWEEN p_start_date AND p_end_date
          AND s.bidding_status NOT IN ('not_on_bidding','bidding_closed_no_winner')
          AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
          AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids));
        v_target_val := '80%';
        v_summary := 'Open-shift award rate is ' || COALESCE(v_current_val, '0') || '% across the selected period.';
        v_details := 'Open bidding shifts that ended with a winner selected. Distinct from bid win rate, which is winners over ALL bids placed and falls as competition per shift rises.';
        v_recs := ARRAY['Check shifts that expired without a single bid first', 'Compare bids per shift against award rate', 'Review whether urgent shifts are opening late'];
        v_chart_type := 'bar';

    ELSIF p_metric_id = 'swap-completion-rate' THEN
        v_title := 'Swap Completion Analysis';
        WITH weekly AS (
            SELECT date_trunc('week', s.shift_date::timestamp)::date AS d,
                   COUNT(sr.id) AS started,
                   COUNT(*) FILTER (WHERE sr.status = 'APPROVED') AS done
            FROM shifts s
            JOIN shift_swaps sr ON sr.requester_shift_id = s.id
            WHERE s.shift_date BETWEEN p_start_date AND p_end_date
              AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
              AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids))
            GROUP BY 1 ORDER BY 1
        )
        SELECT jsonb_agg(jsonb_build_object('label', d, 'value', ROUND(done::numeric/NULLIF(started,0)*100,1))) INTO v_chart_data FROM weekly;
        SELECT ROUND(COUNT(*) FILTER (WHERE sr.status = 'APPROVED')::numeric / NULLIF(COUNT(sr.id),0) * 100, 1)::text
        INTO v_current_val
        FROM shifts s
        JOIN shift_swaps sr ON sr.requester_shift_id = s.id
        WHERE s.shift_date BETWEEN p_start_date AND p_end_date
          AND (p_org_ids IS NULL OR s.organization_id = ANY(p_org_ids))
          AND (p_dept_ids IS NULL OR s.department_id = ANY(p_dept_ids));
        v_target_val := '75%';
        v_summary := 'Swap completion rate is ' || COALESCE(v_current_val, '0') || '% of swaps initiated.';
        v_details := 'Swaps that reached an approved completion, over swaps initiated. The shortfall splits into manager rejections, requester withdrawals and expiries, each pointing at a different fix.';
        v_recs := ARRAY['Find which stage the pipeline leaks at before acting', 'Expiries suggest nobody saw the request', 'Manager rejections suggest a compliance or cost block'];
        v_chart_type := 'bar';

    ELSE
        v_title := initcap(replace(p_metric_id, '-', ' '));
        v_current_val := '—';
        v_target_val := '—';
        v_summary := 'Detailed analysis for ' || v_title || ' is pending full database migration.';
        v_details := 'We are currently mapping historical events to this metric. Please check back as more data points are indexed.';
        v_chart_data := '[]'::jsonb;
    END IF;

    v_trend := 'stable';

    RETURN json_build_object(
        'title', v_title,
        'summary', v_summary,
        'details', v_details,
        'metrics', jsonb_build_object(
            'current', COALESCE(v_current_val, '0'),
            'target', COALESCE(v_target_val, '—'),
            'trend', v_trend
        ),
        'chartData', COALESCE(v_chart_data, '[]'::jsonb),
        'chartType', v_chart_type,
        'recommendations', v_recs
    );
END;
$function$;
