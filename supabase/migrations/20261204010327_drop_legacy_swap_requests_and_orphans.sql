-- =============================================================================
-- Drop the legacy swap table and the auto-approve leftovers
-- =============================================================================
-- public.swap_requests: superseded by shift_swaps; 0 rows, no app reader or
--   writer, and (after the previous migration) no function reads it. Its SELECT
--   policy was USING (true) for every authenticated user — a cross-tenant read.
--   Dropping it takes its indexes, policies and triggers; the two trigger
--   functions fire for nothing else.
-- shift_swaps.auto_decision_id / review_flag, enum swap_auto_decision_kind:
--   left by the auto-approve pipeline removed in 20260804010000; nothing reads
--   or writes them.
-- shift_swaps.swap_type: never set (always the default 'swap') and never read;
--   an offer always carries a shift, so there is no giveaway variant.
-- shift_swaps.target_accepted / target_response_at: never read or written.
-- enum swap_status: the pre-FSM lowercase statuses; no column or function uses it.
-- =============================================================================

DROP TABLE public.swap_requests;

DROP FUNCTION public.trg_swap_expired_notification_fn();
DROP FUNCTION public.trg_swap_outcome_notification();

ALTER TABLE public.shift_swaps
    DROP COLUMN auto_decision_id,
    DROP COLUMN review_flag,
    DROP COLUMN swap_type,
    DROP COLUMN target_accepted,
    DROP COLUMN target_response_at;

DROP TYPE public.swap_auto_decision_kind;
DROP TYPE public.swap_status;
