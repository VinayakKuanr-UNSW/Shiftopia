-- Shift notifications state the start time on a 24-hour clock.
--
-- The app shows every time as 24-hour HH:mm (a range ending at midnight reads
-- 24:00 — see src/modules/core/lib/time-window.ts). These notification bodies
-- were the one place still writing 'HH12:MI AM' ("at 06:00 PM"), so the same
-- shift read 18:00 on the roster and 06:00 PM in the inbox.
--
-- Only the five TO_CHAR(start_time, ...) formats change; the body is otherwise
-- the live pg_get_functiondef (md5 2e104b090ee6c6d45038080ec3e3025b before,
-- 7f7c5ed135979db28e996deeeb04b055 after). CREATE OR REPLACE keeps the ACL
-- and the shifts.trg_shifts_notify binding. Notifications already sent keep
-- their stored text.

CREATE OR REPLACE FUNCTION public.trg_shift_notifications()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_was_published      BOOLEAN;
  v_is_published       BOOLEAN;
  v_is_cancelled       BOOLEAN;
  v_assignment_changed BOOLEAN;
  v_meaningful_edit    BOOLEAN;
BEGIN
  v_was_published    := OLD.lifecycle_status::TEXT IN ('Published', 'InProgress');
  v_is_published     := NEW.lifecycle_status::TEXT IN ('Published', 'InProgress');
  v_is_cancelled     := NEW.lifecycle_status::TEXT = 'Cancelled';

  v_assignment_changed := COALESCE(OLD.assigned_employee_id::TEXT, '')
                       <> COALESCE(NEW.assigned_employee_id::TEXT, '');

  v_meaningful_edit := (OLD.start_time IS DISTINCT FROM NEW.start_time)
                    OR (OLD.end_time   IS DISTINCT FROM NEW.end_time)
                    OR (OLD.role_id    IS DISTINCT FROM NEW.role_id);

  -- ── PUBLISHED PATHS ────────────────────────────────────────────────────
  IF v_is_published AND NEW.assigned_employee_id IS NOT NULL THEN

    -- Path A: Draft → Published + Assigned = OFFER (S3), which the employee
    -- must accept/decline in the Offers inbox — or CONFIRMED (S4) directly
    IF NOT v_was_published AND OLD.lifecycle_status::TEXT = 'Draft' THEN
      -- Published straight to Confirmed (a full-time shift, or one inside the
      -- 4h emergency window): there is no offer to accept, so do not tell the
      -- employee to accept or decline one (2026-10-18).
      IF NEW.assignment_outcome::TEXT IN ('confirmed', 'emergency_assigned') THEN
        PERFORM notify_user(
          NEW.assigned_employee_id,
          'shift_assigned',
          'Shift confirmed',
          'You are rostered on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
            || ' at ' || TO_CHAR(NEW.start_time, 'HH24:MI')
            || ' — this shift is confirmed; there is nothing to accept',
          NEW.id, 'shift', '/my-roster',
          'SHIFT_ASSIGNED_' || NEW.id::TEXT
        );
      ELSE
      PERFORM notify_user(
        NEW.assigned_employee_id,
        'shift_assigned',
        'New shift offer',
        'You have a shift offer on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
          || ' at ' || TO_CHAR(NEW.start_time, 'HH24:MI')
          || ' — check your Offers inbox to accept or decline',
        NEW.id, 'shift', '/my-roster',
        'SHIFT_ASSIGNED_' || NEW.id::TEXT
      );
      END IF;

    -- Path B: Reassignment while Published (old employee out, new employee in)
    ELSIF v_assignment_changed THEN
      IF OLD.assigned_employee_id IS NOT NULL THEN
        PERFORM notify_user(
          OLD.assigned_employee_id,
          'shift_cancelled',
          'Shift reassigned',
          'Your shift on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
            || ' has been reassigned to another employee',
          NEW.id, 'shift', '/my-roster',
          'SHIFT_REASSIGNED_OLD_' || NEW.id::TEXT
        );
      END IF;
      PERFORM notify_user(
        NEW.assigned_employee_id,
        'shift_assigned',
        'New shift offer',
        'You have a shift offer on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
          || ' at ' || TO_CHAR(NEW.start_time, 'HH24:MI')
          || ' — check your Offers inbox',
        NEW.id, 'shift', '/my-roster',
        'SHIFT_ASSIGNED_' || NEW.id::TEXT || '_TO_' || NEW.assigned_employee_id::TEXT
      );

    -- Path C: New assignment on already-Published shift (bid winner, emergency offer)
    ELSIF NOT v_assignment_changed AND NOT v_was_published
          AND OLD.assigned_employee_id IS NULL THEN
      PERFORM notify_user(
        NEW.assigned_employee_id,
        'shift_assigned',
        'New shift assigned',
        'You have been assigned a shift on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
          || ' at ' || TO_CHAR(NEW.start_time, 'HH24:MI'),
        NEW.id, 'shift', '/my-roster',
        'SHIFT_ASSIGNED_' || NEW.id::TEXT
      );

    -- Path D: Meaningful time/role edit on same-assignment Published shift
    ELSIF NOT v_assignment_changed AND v_meaningful_edit THEN
      PERFORM notify_user(
        NEW.assigned_employee_id,
        'shift_updated',
        'Shift updated',
        'Your shift on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
          || ' has been updated — please check the new details',
        NEW.id, 'shift', '/my-roster',
        'SHIFT_UPDATED_' || NEW.id::TEXT || '_'
          || MD5(
               COALESCE(NEW.start_time::TEXT, '') || '|' ||
               COALESCE(NEW.end_time::TEXT,   '') || '|' ||
               COALESCE(NEW.role_id::TEXT,    '')
             )
      );
    END IF;
  END IF;

  -- ── CANCELLATION (was Published, now Cancelled, had assignment) ──────────
  IF v_is_cancelled AND v_was_published AND OLD.assigned_employee_id IS NOT NULL THEN
    PERFORM notify_user(
      OLD.assigned_employee_id,
      'shift_cancelled',
      'Shift cancelled',
      'Your shift on ' || TO_CHAR(NEW.shift_date, 'Dy DD Mon')
        || ' at ' || TO_CHAR(OLD.start_time, 'HH24:MI')
        || ' has been cancelled',
      NEW.id, 'shift', '/my-roster',
      'SHIFT_CANCELLED_' || NEW.id::TEXT
    );
  END IF;

  -- Draft, Completed → intentionally silent
  RETURN NEW;
END;
$function$;
