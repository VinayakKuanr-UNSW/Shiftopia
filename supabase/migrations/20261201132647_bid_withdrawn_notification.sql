-- ============================================================================
-- A manager who withdraws an employee's bid now tells them.
--
-- withdraw_bid_rpc lets a bid.assign holder withdraw someone else's pending bid,
-- but trg_bid_outcome_notification had no 'withdrawn' branch, so the employee
-- simply saw the bid vanish. The bidder's own withdraw stays silent.
-- Body otherwise identical to 20261104095045 (bidding B1).
--
-- Prior definition (prosrc md5, check against Supabase before applying):
--   trg_bid_outcome_notification  2bcb2bf829d6c8c413b752a2f8d46520  (20261104095045)
--
-- Test: supabase/tests/bid_withdrawn_notification.sql
-- ============================================================================

CREATE OR REPLACE FUNCTION public.trg_bid_outcome_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_shift RECORD;
  v_date  text;
  -- a bid row is reused across bidding rounds; created_at marks the round
  v_round text := NEW.id::text || ':' || extract(epoch FROM NEW.created_at)::bigint::text;
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  SELECT shift_date, start_time, lifecycle_status, assignment_status, is_cancelled
  INTO   v_shift
  FROM   shifts
  WHERE  id = NEW.shift_id
  LIMIT  1;
  v_date := COALESCE(v_shift.shift_date::TEXT, 'an upcoming date');

  IF NEW.status = 'accepted' THEN
    PERFORM notify_user(
      NEW.employee_id,
      'bid_accepted',
      'Bid accepted — shift assigned',
      'Your bid for the shift on ' || v_date || ' was accepted. Check My Roster.',
      NEW.shift_id,
      'shift',
      '/my-roster',
      'bid_accepted:' || v_round
    );
  ELSIF NEW.status = 'rejected' THEN
    PERFORM notify_user(
      NEW.employee_id,
      'bid_rejected',
      'Bid not selected',
      'Your bid for the shift on ' || v_date || ' was not selected this time.',
      NEW.shift_id,
      'shift',
      '/bids',
      'bid_rejected:' || v_round
    );
  ELSIF NEW.status = 'expired' THEN
    PERFORM notify_user(
      NEW.employee_id,
      'bid_rejected',
      'Bidding closed',
      'Bidding for the shift on ' || v_date || ' closed at its start without a winner.',
      NEW.shift_id,
      'shift',
      '/bids',
      'bid_expired:' || v_round
    );
  ELSIF NEW.status = 'cancelled' THEN
    PERFORM notify_user(
      NEW.employee_id,
      'shift_updated',
      'Bid cancelled',
      CASE WHEN v_shift.lifecycle_status = 'Published' AND v_shift.assignment_status IS DISTINCT FROM 'assigned'
                AND NOT COALESCE(v_shift.is_cancelled, false)
           THEN 'Your bid for the shift on ' || v_date || ' was cancelled because your leave on that day was approved.'
           ELSE 'The shift on ' || v_date || ' was withdrawn from bidding, so your bid was cancelled.'
      END,
      NEW.shift_id,
      'shift',
      '/bids',
      'bid_cancelled:' || v_round
    );
  ELSIF NEW.status = 'withdrawn' AND auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM NEW.employee_id THEN
    -- a manager withdrew it (withdraw_bid_rpc lets bid.assign holders do so);
    -- the bidder's own withdraw needs no notice
    PERFORM notify_user(
      NEW.employee_id,
      'shift_updated',
      'Bid withdrawn by a manager',
      'A manager withdrew your bid for the shift on ' || v_date || '. You can bid again while it is open.',
      NEW.shift_id,
      'shift',
      '/bids',
      'bid_withdrawn:' || v_round
    );
  END IF;

  RETURN NEW;
END;
$function$;
