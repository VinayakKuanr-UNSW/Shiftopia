-- ============================================================================
-- Retire the legacy shift_bidding_status values on_bidding_normal and
-- on_bidding_urgent.
--
-- Nothing has written them since the S6 collapse (2026-06-18): bidding is the
-- single 'on_bidding' value, and urgency is gone from the product (2026-12-02).
-- 0 rows hold either value. Postgres cannot drop an enum value, so the type is
-- rebuilt: rename the old type, create the new one, move shifts.bidding_status
-- across, then drop the old type.
--
-- Objects that depend on the type or on the column are rebuilt around the swap:
--   - policy shifts_select_bidding                (dropped and recreated)
--   - check  chk_bidding_requires_unassigned      (dropped and recreated)
--   - the column default 'not_on_bidding'         (dropped and reset)
--   - get_shift_fsm_state(..., shift_bidding_status)  (argument type; dropped
--     and recreated with the same body and the same grants)
-- Four functions compared against the legacy literals and are rewritten; three
-- of them compare an enum against untyped literals, which would raise
-- "invalid input value for enum" once the values are gone.
--
-- Prior definitions (md5 of pg_get_functiondef, checked against Supabase
-- before applying):
--   fn_full_time_shift_rules  cfe7f63a5931e8cb8458d7edc87d795b
--   get_bidding_kpis          c68ed18a118ecb674d934690f14127d0
--   get_manager_scorecard     82a9559548dd15ffae2fdca62652d9f5
--   get_marketplace_kpis      5449f8e179cdb081eeb99db366dd226c
--   get_shift_fsm_state       3703865cd4259723441409949274eb32  (unchanged)
--
-- Test: supabase/tests/retire_legacy_bidding_status.sql
-- ============================================================================

-- ── 1. Swap the type ────────────────────────────────────────────────────────
ALTER TYPE public.shift_bidding_status RENAME TO shift_bidding_status_old;

CREATE TYPE public.shift_bidding_status AS ENUM (
    'not_on_bidding',
    'bidding_closed_no_winner',
    'on_bidding'
);

DROP POLICY "shifts_select_bidding" ON public.shifts;
ALTER TABLE public.shifts DROP CONSTRAINT chk_bidding_requires_unassigned;
ALTER TABLE public.shifts ALTER COLUMN bidding_status DROP DEFAULT;

ALTER TABLE public.shifts
    ALTER COLUMN bidding_status TYPE public.shift_bidding_status
    USING bidding_status::text::public.shift_bidding_status;

ALTER TABLE public.shifts
    ALTER COLUMN bidding_status SET DEFAULT 'not_on_bidding'::public.shift_bidding_status;

ALTER TABLE public.shifts
    ADD CONSTRAINT chk_bidding_requires_unassigned
    CHECK (NOT (bidding_status = 'on_bidding'::public.shift_bidding_status
                AND assigned_employee_id IS NOT NULL));

CREATE POLICY "shifts_select_bidding" ON public.shifts
    FOR SELECT TO authenticated
    USING (
        bidding_status = 'on_bidding'::public.shift_bidding_status
        AND EXISTS (
            SELECT 1
              FROM user_contracts
             WHERE user_contracts.user_id = (SELECT auth.uid() AS uid)
               AND user_contracts.status = 'Active'::text
               AND user_contracts.sub_department_id = shifts.sub_department_id
        )
    );

-- ── 2. get_shift_fsm_state: same body, argument now the new type ───────────
DROP FUNCTION public.get_shift_fsm_state(
    shift_lifecycle, shift_assignment_status, shift_assignment_outcome,
    shift_trading, boolean, public.shift_bidding_status_old);

CREATE OR REPLACE FUNCTION public.get_shift_fsm_state(p_lifecycle_status shift_lifecycle, p_assignment_status shift_assignment_status, p_assignment_outcome shift_assignment_outcome, p_trading_status shift_trading, p_is_cancelled boolean, p_bidding_status shift_bidding_status DEFAULT NULL::shift_bidding_status)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF COALESCE(p_is_cancelled, FALSE) OR p_lifecycle_status = 'Cancelled' THEN RETURN 'S10'; END IF;
  IF p_lifecycle_status = 'Completed'  THEN RETURN 'S9'; END IF;
  IF p_lifecycle_status = 'InProgress' THEN RETURN 'S8'; END IF;

  IF p_lifecycle_status = 'Published' THEN
    IF p_trading_status = 'TradeRequested' THEN RETURN 'S6'; END IF;
    IF p_trading_status = 'TradeAccepted'  THEN RETURN 'S7'; END IF;

    IF p_assignment_status = 'assigned' THEN
      IF p_assignment_outcome = 'confirmed' THEN RETURN 'S4'; END IF;
      RETURN 'S3';   -- no outcome yet: awaiting the employee's decision
    END IF;

    RETURN 'S5';     -- unassigned + published = bidding
  END IF;

  IF p_lifecycle_status = 'Draft' THEN
    RETURN CASE WHEN p_assignment_status = 'assigned' THEN 'S2' ELSE 'S1' END;
  END IF;

  RETURN 'UNKNOWN';
END;
$function$
;

GRANT EXECUTE ON FUNCTION public.get_shift_fsm_state(shift_lifecycle, shift_assignment_status, shift_assignment_outcome, shift_trading, boolean, public.shift_bidding_status)
    TO PUBLIC, anon, authenticated, service_role;

DROP TYPE public.shift_bidding_status_old;

-- ── 3. Functions that named the legacy values ──────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_full_time_shift_rules()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_was_bidding boolean := false;
  v_was_trading boolean := false;
  v_was_cancelled boolean := false;
BEGIN
  IF NEW.target_employment_type IS DISTINCT FROM 'FT' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    v_was_bidding := OLD.bidding_status = 'on_bidding';
    v_was_trading := OLD.trading_status::text <> 'NoTrade';
    v_was_cancelled := OLD.is_cancelled;
  END IF;

  IF (NEW.bidding_status = 'on_bidding') AND NOT v_was_bidding THEN
    RAISE EXCEPTION 'Full-time shifts cannot be put up for bidding.' USING HINT = 'FT_NO_BIDDING';
  END IF;
  IF NEW.trading_status::text <> 'NoTrade' AND NOT v_was_trading THEN
    RAISE EXCEPTION 'Full-time shifts cannot be traded.' USING HINT = 'FT_NO_TRADING';
  END IF;
  -- A full-time shift is cancelled only through internal.cancel_shift_unchecked
  -- (manager cancel, code E; approved leave, code F), which sets this for the
  -- one UPDATE it runs. A client writing is_cancelled by hand is still refused.
  IF NEW.is_cancelled AND NOT v_was_cancelled
     AND coalesce(current_setting('app.ft_cancel_reason', true), '') <> 'internal_cancel' THEN
    RAISE EXCEPTION 'Full-time shifts cannot be cancelled. Delete the shift instead.' USING HINT = 'FT_NO_CANCEL';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.assigned_employee_id IS NOT NULL AND NEW.assigned_employee_id IS NULL THEN
    RAISE EXCEPTION 'Full-time shifts cannot be unassigned. Delete the shift instead.' USING HINT = 'FT_NO_UNASSIGN';
  END IF;
  RETURN NEW;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_bidding_kpis(p_from date, p_to date, p_org_ids uuid[] DEFAULT NULL::uuid[], p_dept_ids uuid[] DEFAULT NULL::uuid[], p_subdept_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(open_bidding_shifts integer, total_bids integer, winners_selected integer, unfilled_open_shifts integer, avg_bids_per_open_shift numeric, open_shift_fill_rate numeric, bid_success_rate numeric, unfilled_open_shift_rate numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    RETURN QUERY
    WITH
    open_shifts AS (
        SELECT
            s.id,
            s.assigned_employee_id
        FROM shifts s
          WHERE s.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR s.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR s.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR s.sub_department_id = ANY(p_subdept_ids))
          AND (
                s.bidding_status IN ('on_bidding', 'bidding_closed_no_winner')
                OR EXISTS (SELECT 1 FROM shift_bids b WHERE b.shift_id = s.id)
              )
    ),
    bid_counts AS (
        SELECT COUNT(b.id)::int AS total_bids
        FROM shift_bids b
        JOIN open_shifts os ON os.id = b.shift_id
    ),
    shift_metrics AS (
        SELECT
            COUNT(*)::int AS open_bidding_shifts,
            COUNT(*) FILTER (WHERE assigned_employee_id IS NOT NULL)::int
                AS winners_selected,
            COUNT(*) FILTER (WHERE assigned_employee_id IS NULL)::int
                AS unfilled_open_shifts
        FROM open_shifts
    )
    SELECT
        sm.open_bidding_shifts,
        bc.total_bids,
        sm.winners_selected,
        sm.unfilled_open_shifts,
        CASE WHEN sm.open_bidding_shifts = 0 THEN 0
             ELSE ROUND(bc.total_bids::numeric / sm.open_bidding_shifts, 2)
        END AS avg_bids_per_open_shift,
        CASE WHEN sm.open_bidding_shifts = 0 THEN 0
             ELSE ROUND(sm.winners_selected::numeric
                        / sm.open_bidding_shifts * 100, 2)
        END AS open_shift_fill_rate,
        CASE WHEN bc.total_bids = 0 THEN 0
             ELSE ROUND(sm.winners_selected::numeric
                        / bc.total_bids * 100, 2)
        END AS bid_success_rate,
        CASE WHEN sm.open_bidding_shifts = 0 THEN 0
             ELSE ROUND(sm.unfilled_open_shifts::numeric
                        / sm.open_bidding_shifts * 100, 2)
        END AS unfilled_open_shift_rate
    FROM shift_metrics sm
    CROSS JOIN bid_counts bc;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_manager_scorecard(p_from date, p_to date, p_org_ids uuid[] DEFAULT NULL::uuid[], p_dept_ids uuid[] DEFAULT NULL::uuid[], p_subdept_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(managed_published_shifts integer, filled_shifts integer, fill_rate numeric, open_shifts integer, covered_open_shifts integer, open_coverage_rate numeric, published_snapshots integer, distinct_shifts integer, churn_rate numeric, emergency_fill_count integer, emergency_fill_rate numeric, reassignment_count integer, avg_publish_lead_time_hours numeric, manager_actions integer, employee_actions integer, system_actions integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    RETURN QUERY
    WITH
    pub_shifts AS (
        SELECT
            s.id,
            s.assigned_employee_id,
            s.start_at AS scheduled_start,
            s.published_at,
            s.bidding_status
        FROM shifts s
          WHERE s.lifecycle_status <> 'Draft'
          AND s.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR s.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR s.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR s.sub_department_id = ANY(p_subdept_ids))
    ),
    shift_flags AS (
        SELECT
            ps.id,
            ps.assigned_employee_id,
            ps.scheduled_start,
            ps.published_at,
            (
                EXISTS (
                    SELECT 1 FROM shift_events e
                    WHERE e.shift_id = ps.id AND e.event_type = 'OFFERED'
                )
                OR EXISTS (
                    SELECT 1 FROM shift_bids b WHERE b.shift_id = ps.id
                )
                OR ps.bidding_status IN ('on_bidding', 'bidding_closed_no_winner')
            ) AS is_open
        FROM pub_shifts ps
    ),
    shift_metrics AS (
        SELECT
            COUNT(*)::int                                                AS managed_published_shifts,
            COUNT(*) FILTER (WHERE assigned_employee_id IS NOT NULL)::int
                                                                         AS filled_shifts,
            COUNT(*) FILTER (WHERE is_open)::int                         AS open_shifts,
            COUNT(*) FILTER (WHERE is_open AND assigned_employee_id IS NOT NULL)::int
                                                                         AS covered_open_shifts,
            AVG(
                EXTRACT(EPOCH FROM (scheduled_start - published_at)) / 3600.0
            ) FILTER (
                WHERE scheduled_start IS NOT NULL
                  AND published_at   IS NOT NULL
                  AND scheduled_start >= published_at
            )                                                            AS avg_publish_lead_time_hours
        FROM shift_flags
    ),
    snaps AS (
        SELECT
            asnp.shift_id,
            asnp.source,
            asnp.end_reason
        FROM assignment_snapshots asnp
        WHERE asnp.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR asnp.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR asnp.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR asnp.sub_department_id = ANY(p_subdept_ids))
    ),
    snapshot_metrics AS (
        SELECT
            COUNT(*)::int                                                AS published_snapshots,
            COUNT(DISTINCT shift_id)::int                               AS distinct_shifts,
            COUNT(*) FILTER (WHERE source = 'emergency')::int           AS emergency_fill_count,
            COUNT(*) FILTER (WHERE end_reason = 'reassigned')::int      AS reassignment_count
        FROM snaps
    ),
    action_metrics AS (
        SELECT
            COUNT(*) FILTER (WHERE e.actor_role = 'manager')::int        AS manager_actions,
            COUNT(*) FILTER (WHERE e.actor_role = 'employee')::int       AS employee_actions,
            COUNT(*) FILTER (WHERE e.actor_role = 'system')::int         AS system_actions
        FROM shift_events e
        JOIN shifts s ON s.id = e.shift_id
          WHERE s.lifecycle_status <> 'Draft'
          AND s.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR s.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR s.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR s.sub_department_id = ANY(p_subdept_ids))
    )
    SELECT
        sm.managed_published_shifts,
        sm.filled_shifts,
        CASE WHEN sm.managed_published_shifts = 0 THEN 0
             ELSE ROUND(sm.filled_shifts::numeric / sm.managed_published_shifts * 100, 2) END
                                                                         AS fill_rate,
        sm.open_shifts,
        sm.covered_open_shifts,
        CASE WHEN sm.open_shifts = 0 THEN 0
             ELSE ROUND(sm.covered_open_shifts::numeric / sm.open_shifts * 100, 2) END
                                                                         AS open_coverage_rate,
        spm.published_snapshots,
        spm.distinct_shifts,
        CASE WHEN spm.distinct_shifts = 0 THEN 0
             ELSE ROUND(
                 (spm.published_snapshots - spm.distinct_shifts)::numeric
                 / spm.distinct_shifts * 100, 2) END                    AS churn_rate,
        spm.emergency_fill_count,
        CASE WHEN spm.published_snapshots = 0 THEN 0
             ELSE ROUND(spm.emergency_fill_count::numeric
                        / spm.published_snapshots * 100, 2) END          AS emergency_fill_rate,
        spm.reassignment_count,
        ROUND(COALESCE(sm.avg_publish_lead_time_hours, 0), 2)            AS avg_publish_lead_time_hours,
        am.manager_actions,
        am.employee_actions,
        am.system_actions
    FROM shift_metrics     sm
    CROSS JOIN snapshot_metrics spm
    CROSS JOIN action_metrics   am;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_marketplace_kpis(p_from date, p_to date, p_org_ids uuid[] DEFAULT NULL::uuid[], p_dept_ids uuid[] DEFAULT NULL::uuid[], p_subdept_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS TABLE(published_shifts integer, filled_shifts integer, fill_rate numeric, open_shifts integer, covered_open_shifts integer, open_coverage_rate numeric, published_snapshots integer, distinct_filled_shifts integer, churn_rate numeric, avg_time_to_fill_hours numeric, marketplace_eligible_shifts integer, marketplace_used_shifts integer, marketplace_utilization_rate numeric, offers_resolved integer, offer_accept_rate numeric, offer_reject_rate numeric, offer_ignore_rate numeric, trades_initiated integer, trade_completion_rate numeric, trade_rejection_rate numeric, trade_cancellation_rate numeric, trade_expiry_rate numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    RETURN QUERY
    WITH
    pub_shifts AS (
        SELECT
            s.id,
            s.assigned_employee_id,
            s.start_at AS scheduled_start,
            s.shift_date,
            s.bidding_status,
            s.published_at,
            s.created_at,
            s.organization_id,
            s.department_id,
            s.sub_department_id
        FROM shifts s
          WHERE s.published_at IS NOT NULL
          AND s.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR s.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR s.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR s.sub_department_id = ANY(p_subdept_ids))
    ),
    shift_flags AS (
        SELECT
            ps.id,
            ps.assigned_employee_id,
            EXISTS (
                SELECT 1 FROM shift_events e
                WHERE e.shift_id = ps.id AND e.event_type = 'OFFERED'
            ) AS had_offer,
            EXISTS (
                SELECT 1 FROM shift_bids b WHERE b.shift_id = ps.id
            ) AS had_bid,
            EXISTS (
                SELECT 1 FROM shift_swaps sw WHERE sw.requester_shift_id = ps.id
            ) AS had_swap,
            (ps.bidding_status IN ('on_bidding', 'bidding_closed_no_winner')) AS went_on_bidding
        FROM pub_shifts ps
    ),
    shift_metrics AS (
        SELECT
            COUNT(*)::int                                              AS published_shifts,
            COUNT(*) FILTER (WHERE assigned_employee_id IS NOT NULL)::int
                                                                       AS filled_shifts,
            COUNT(*) FILTER (WHERE had_offer OR had_bid OR went_on_bidding)::int
                                                                       AS open_shifts,
            COUNT(*) FILTER (
                WHERE (had_offer OR had_bid OR went_on_bidding)
                  AND assigned_employee_id IS NOT NULL
            )::int                                                     AS covered_open_shifts,
            COUNT(*)::int                                              AS marketplace_eligible_shifts,
            COUNT(*) FILTER (WHERE had_offer OR had_bid OR had_swap)::int
                                                                       AS marketplace_used_shifts
        FROM shift_flags
    ),
    snaps AS (
        SELECT
            asnp.shift_id,
            asnp.became_active_at,
            asnp.scheduled_start
        FROM assignment_snapshots asnp
        WHERE asnp.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR asnp.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR asnp.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR asnp.sub_department_id = ANY(p_subdept_ids))
    ),
    ttf AS (
        SELECT
            sn.shift_id,
            sn.became_active_at,
            COALESCE(
                (
                    SELECT MAX(e.event_time)
                    FROM shift_events e
                    WHERE e.shift_id   = sn.shift_id
                      AND e.event_type = 'OFFERED'
                      AND e.event_time < sn.became_active_at
                ),
                sh.published_at,
                sh.created_at
            ) AS open_started_at
        FROM snaps sn
        LEFT JOIN shifts sh ON sh.id = sn.shift_id
    ),
    snapshot_metrics AS (
        SELECT
            COUNT(*)::int                          AS published_snapshots,
            COUNT(DISTINCT shift_id)::int          AS distinct_filled_shifts
        FROM snaps
    ),
    ttf_metrics AS (
        SELECT
            AVG(
                EXTRACT(EPOCH FROM (became_active_at - open_started_at)) / 3600.0
            ) FILTER (
                WHERE open_started_at IS NOT NULL
                  AND became_active_at IS NOT NULL
                  AND became_active_at >= open_started_at
            ) AS avg_time_to_fill_hours
        FROM ttf
    ),
    offer_metrics AS (
        SELECT
            COUNT(*) FILTER (WHERE ep.had_offer AND ep.had_accept)::int AS accepted,
            COUNT(*) FILTER (WHERE ep.had_offer AND NOT ep.had_accept
                                   AND ep.terminal_outcome NOT IN ('ignored','open'))::int AS rejected,
            COUNT(*) FILTER (WHERE ep.had_offer AND NOT ep.had_accept
                                   AND ep.terminal_outcome = 'ignored')::int AS ignored,
            COUNT(*) FILTER (WHERE ep.had_offer
                                   AND (ep.had_accept OR ep.terminal_outcome <> 'open'))::int AS resolved
        FROM v_shift_assignment_episodes ep
        WHERE ep.shift_date BETWEEN p_from AND p_to
          AND ep.terminal_outcome <> 'shift_deleted'
          AND (p_org_ids     IS NULL OR ep.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR ep.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR ep.sub_department_id = ANY(p_subdept_ids))
    ),
    trade_metrics AS (
        SELECT
            COUNT(*)::int                                                  AS total,
            COUNT(*) FILTER (WHERE ss.status = 'APPROVED')::int            AS completed,
            COUNT(*) FILTER (WHERE ss.status = 'REJECTED')::int            AS rejected,
            COUNT(*) FILTER (WHERE ss.status = 'CANCELLED')::int           AS cancelled,
            COUNT(*) FILTER (WHERE ss.status = 'EXPIRED')::int             AS expired
        FROM shift_swaps ss
        JOIN shifts s ON s.id = ss.requester_shift_id
          WHERE s.shift_date BETWEEN p_from AND p_to
          AND (p_org_ids     IS NULL OR s.organization_id   = ANY(p_org_ids))
          AND (p_dept_ids    IS NULL OR s.department_id     = ANY(p_dept_ids))
          AND (p_subdept_ids IS NULL OR s.sub_department_id = ANY(p_subdept_ids))
    )
    SELECT
        sm.published_shifts,
        sm.filled_shifts,
        CASE WHEN sm.published_shifts = 0 THEN 0
             ELSE ROUND(sm.filled_shifts::numeric / sm.published_shifts * 100, 2) END
                                                                       AS fill_rate,
        sm.open_shifts,
        sm.covered_open_shifts,
        CASE WHEN sm.open_shifts = 0 THEN 0
             ELSE ROUND(sm.covered_open_shifts::numeric / sm.open_shifts * 100, 2) END
                                                                       AS open_coverage_rate,
        spm.published_snapshots,
        spm.distinct_filled_shifts,
        CASE WHEN spm.distinct_filled_shifts = 0 THEN 0
             ELSE ROUND(
                 (spm.published_snapshots - spm.distinct_filled_shifts)::numeric
                 / spm.distinct_filled_shifts * 100, 2) END           AS churn_rate,
        ROUND(COALESCE(tm.avg_time_to_fill_hours, 0), 2)              AS avg_time_to_fill_hours,
        sm.marketplace_eligible_shifts,
        sm.marketplace_used_shifts,
        CASE WHEN sm.marketplace_eligible_shifts = 0 THEN 0
             ELSE ROUND(sm.marketplace_used_shifts::numeric
                        / sm.marketplace_eligible_shifts * 100, 2) END AS marketplace_utilization_rate,
        om.resolved                                                   AS offers_resolved,
        CASE WHEN om.resolved = 0 THEN 0
             ELSE ROUND(om.accepted::numeric / om.resolved * 100, 2) END AS offer_accept_rate,
        CASE WHEN om.resolved = 0 THEN 0
             ELSE ROUND(om.rejected::numeric / om.resolved * 100, 2) END AS offer_reject_rate,
        CASE WHEN om.resolved = 0 THEN 0
             ELSE ROUND(om.ignored::numeric  / om.resolved * 100, 2) END AS offer_ignore_rate,
        trm.total                                                     AS trades_initiated,
        CASE WHEN trm.total = 0 THEN 0
             ELSE ROUND(trm.completed::numeric / trm.total * 100, 2) END AS trade_completion_rate,
        CASE WHEN trm.total = 0 THEN 0
             ELSE ROUND(trm.rejected::numeric / trm.total * 100, 2) END AS trade_rejection_rate,
        CASE WHEN trm.total = 0 THEN 0
             ELSE ROUND(trm.cancelled::numeric / trm.total * 100, 2) END AS trade_cancellation_rate,
        CASE WHEN trm.total = 0 THEN 0
             ELSE ROUND(trm.expired::numeric / trm.total * 100, 2) END AS trade_expiry_rate
    FROM shift_metrics    sm
    CROSS JOIN snapshot_metrics spm
    CROSS JOIN ttf_metrics      tm
    CROSS JOIN offer_metrics    om
    CROSS JOIN trade_metrics    trm;
END;
$function$
;
