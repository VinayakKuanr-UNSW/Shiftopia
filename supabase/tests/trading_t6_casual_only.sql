-- Run after trading_fixture.sql in the same session (CI: trading.int.test.ts);
-- everything rolls back.
-- Trading T6 — casual shifts only (business spec 2026-12-04; supersedes D10).
-- Four future casual shifts become S4 for A, B, C and D; A's and D's are then made
-- part-time (one each, so the post and offer cases do not depend on each other).
--
-- Expected output (a NOTICE):
--   post-PT CASUAL_ONLY; post-casual ok; offer-PT CASUAL_ONLY; offer-casual ok
-- Before 20261204130000: post-PT ok and offer-PT ok.

BEGIN;
DO $$
DECLARE
  sft uuid[]; emp uuid[];
  a uuid; b uuid; c uuid; d uuid; a1 uuid; b1 uuid; c1 uuid; d1 uuid;
  sw uuid;
  res text := '';
BEGIN
  SELECT f.emp, f.sft INTO emp, sft FROM pg_temp.trading_fixture(4) f;
  a := emp[1]; b := emp[2]; c := emp[3]; d := emp[4];
  a1 := sft[1]; b1 := sft[2]; c1 := sft[3]; d1 := sft[4];

  -- A's and D's shifts become part-time. Triggers off: the employment-target trigger would
  -- refuse a casual employee on a part-time shift, and only the target matters here.
  SET LOCAL session_replication_role = replica;
  UPDATE public.shifts SET target_employment_type = 'PT' WHERE id IN (a1, d1);
  SET LOCAL session_replication_role = origin;

  -- A cannot post a part-time shift
  PERFORM set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  res := res || 'post-PT ' || coalesce(public.sm_create_swap_request(a1)->>'code', 'ok') || '; ';

  -- B can post a casual one
  PERFORM set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  sw := (public.sm_create_swap_request(b1)->>'swap_id')::uuid;
  res := res || 'post-casual ' || CASE WHEN sw IS NULL THEN 'FAILED' ELSE 'ok' END || '; ';

  -- D cannot offer a part-time shift on it; C can offer a casual one
  PERFORM set_config('request.jwt.claims', json_build_object('sub', d, 'role', 'authenticated')::text, true);
  res := res || 'offer-PT ' || coalesce(public.sm_submit_swap_offer(sw, d1)->>'code', 'ok') || '; ';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', c, 'role', 'authenticated')::text, true);
  res := res || 'offer-casual ' || coalesce(public.sm_submit_swap_offer(sw, c1)->>'code', 'ok');

  RAISE NOTICE '%', res;
END $$;
ROLLBACK;
