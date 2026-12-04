-- sm_approve_peer_swap is internal: only the shift gateway may call it.
--
-- It is SECURITY DEFINER, checks no permission, never checks that a swap
-- exists, and overwrites assigned_employee_id on the ids it is handed. Granted
-- to `authenticated`, any signed-in user could reassign any unstarted shift
-- through /rpc/sm_approve_peer_swap. The only legitimate caller is
-- _apply_shift_op_write (op 'approve_trade'), which version-guards the shift
-- and requires a MANAGER_PENDING swap first.
--
-- Checks:
--   A. EXECUTE is held by postgres and service_role only (no authenticated, anon or PUBLIC)
--   B. the gateway caller is SECURITY DEFINER with the same owner, so it still runs it
--
-- Expected output (as the error text):  PASSED (rolled back): A B

DO $$
DECLARE
  v_fn       oid := 'public.sm_approve_peer_swap(uuid,uuid,uuid,uuid)'::regprocedure;
  v_gateway  oid := 'public._apply_shift_op_write'::regproc;
  v_grantees text;
  v_passed   text := '';
BEGIN
  -- A
  SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',')
    INTO v_grantees
  FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
  WHERE p.oid = v_fn AND a.privilege_type = 'EXECUTE'
    AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role'));
  IF v_grantees IS NOT NULL THEN
    RAISE EXCEPTION 'FAILED (rolled back): A — also executable by: %', v_grantees;
  END IF;
  v_passed := v_passed || 'A ';

  -- B
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc g, pg_proc f
    WHERE g.oid = v_gateway AND f.oid = v_fn
      AND g.prosecdef AND g.proowner = f.proowner
      AND g.prosrc LIKE '%sm_approve_peer_swap%'
  ) THEN
    RAISE EXCEPTION 'FAILED (rolled back): B — _apply_shift_op_write no longer reaches it as its owner';
  END IF;
  v_passed := v_passed || 'B';

  RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END $$;
