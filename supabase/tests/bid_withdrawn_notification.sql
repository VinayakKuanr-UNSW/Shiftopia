-- A manager withdrawing someone's bid tells them; the bidder's own withdraw
-- stays silent (20261201132647_bid_withdrawn_notification).
--
-- Uses any bid on a future shift (or makes one), sets it pending, then
-- withdraws it twice through the table with the trigger live:
--   1. as another user (a manager)  -> one 'bid_withdrawn:%' notification
--   2. as the bidder themselves     -> none
-- Earlier notifications for that person and shift are cleared before each case,
-- so notify_user's 10-second rate limit cannot hide a missing one.
-- Ends by raising, so everything is rolled back.
--
-- Expected output (as the error text):
--   PASSED (rolled back): manager-withdraw notified; own-withdraw silent
-- Before the migration:
--   FAILED (rolled back): manager-withdraw sent 0 notifications

DO $$
DECLARE
    v_bid      public.shift_bids%ROWTYPE;
    v_manager  uuid;
    v_shift    uuid;
    v_emp      uuid;
    v_count    int;
BEGIN
    SELECT b.* INTO v_bid
      FROM public.shift_bids b
      JOIN public.shifts s ON s.id = b.shift_id
     WHERE s.start_at > now() + interval '1 day'
     ORDER BY b.created_at DESC
     LIMIT 1;

    IF v_bid.id IS NULL THEN
        SELECT s.id INTO v_shift FROM public.shifts s
         WHERE s.start_at > now() + interval '1 day' ORDER BY s.start_at LIMIT 1;
        SELECT p.id INTO v_emp FROM public.profiles p ORDER BY p.created_at LIMIT 1;
        IF v_shift IS NULL OR v_emp IS NULL THEN
            RAISE EXCEPTION 'FAILED (rolled back): fixture — no future shift or profile to bid with';
        END IF;
        INSERT INTO public.shift_bids (shift_id, employee_id, status)
        VALUES (v_shift, v_emp, 'pending')
        RETURNING * INTO v_bid;
    END IF;

    SELECT p.id INTO v_manager FROM public.profiles p
     WHERE p.id <> v_bid.employee_id ORDER BY p.created_at LIMIT 1;
    IF v_manager IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): fixture — need a second profile to act as the manager';
    END IF;

    -- 1. a manager withdraws it
    UPDATE public.shift_bids SET status = 'pending', updated_at = now() WHERE id = v_bid.id;
    DELETE FROM public.notifications WHERE profile_id = v_bid.employee_id AND entity_id = v_bid.shift_id;
    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_manager, 'role', 'authenticated')::text, true);
    UPDATE public.shift_bids SET status = 'withdrawn', updated_at = now() WHERE id = v_bid.id;

    SELECT count(*) INTO v_count FROM public.notifications
     WHERE profile_id = v_bid.employee_id AND dedup_key LIKE 'bid_withdrawn:%';
    IF v_count <> 1 THEN
        RAISE EXCEPTION 'FAILED (rolled back): manager-withdraw sent % notifications', v_count;
    END IF;

    -- 2. the bidder withdraws it themselves
    UPDATE public.shift_bids SET status = 'pending', updated_at = now() WHERE id = v_bid.id;
    DELETE FROM public.notifications WHERE profile_id = v_bid.employee_id AND entity_id = v_bid.shift_id;
    PERFORM set_config('request.jwt.claims',
        json_build_object('sub', v_bid.employee_id, 'role', 'authenticated')::text, true);
    UPDATE public.shift_bids SET status = 'withdrawn', updated_at = now() WHERE id = v_bid.id;

    SELECT count(*) INTO v_count FROM public.notifications
     WHERE profile_id = v_bid.employee_id AND entity_id = v_bid.shift_id;
    IF v_count <> 0 THEN
        RAISE EXCEPTION 'FAILED (rolled back): own-withdraw sent % notifications', v_count;
    END IF;

    RAISE EXCEPTION 'PASSED (rolled back): manager-withdraw notified; own-withdraw silent';
END
$$;
