-- sm_move_shift: drop the four legacy roster parameters (phase 8 follow-up).
--
-- 20261129080000 kept p_group_type, p_sub_group_name, p_shift_group_id and
-- p_roster_subgroup_id in the signature but stopped reading them: the columns
-- they fed (shifts.roster_id / roster_subgroup_id / shift_group_id) are gone.
-- The app stopped sending them 2026-12-01.
--
-- Safe in either order with the frontend deploy: supabase-js omits undefined
-- keys, so a client still on the old bundle sends only p_shift_id,
-- p_subgroup_id, p_shift_date and p_user_id, which resolve to the new signature.
--
-- The body is copied unchanged from 20261129080000, authz guard included. The
-- first block refuses to run if the live body differs from that one (md5 of
-- prosrc), so a later hand edit is not silently overwritten.

BEGIN;

DO $check$
DECLARE v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5
    FROM pg_proc
   WHERE oid = 'public.sm_move_shift(uuid, text, text, uuid, uuid, date, uuid, uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM 'b135551b9c40711183f0a47230cb69c8' THEN
    RAISE EXCEPTION 'sm_move_shift live body differs from 20261129080000 (md5 %) - re-derive from pg_get_functiondef', v_md5;
  END IF;
END
$check$;

DROP FUNCTION public.sm_move_shift(uuid, text, text, uuid, uuid, date, uuid, uuid);

CREATE FUNCTION public.sm_move_shift(
    p_shift_id uuid,
    p_subgroup_id uuid DEFAULT NULL::uuid,
    p_shift_date date DEFAULT NULL::date,
    p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.sm_require_shift_action(p_shift_id, 'shift.edit');
  UPDATE shifts SET
      subgroup_id        = COALESCE(p_subgroup_id, subgroup_id),
      shift_date         = COALESCE(p_shift_date, shift_date),
      updated_at         = NOW(),
      last_modified_by   = p_user_id
  WHERE id = p_shift_id;
  IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Shift not found or already deleted');
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$function$;

-- Supabase's default privileges grant EXECUTE to anon and authenticated on
-- create; reset, then grant exactly what the old signature had.
REVOKE ALL ON FUNCTION public.sm_move_shift(uuid, uuid, date, uuid)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sm_move_shift(uuid, uuid, date, uuid)
    TO authenticated, service_role;

COMMIT;
