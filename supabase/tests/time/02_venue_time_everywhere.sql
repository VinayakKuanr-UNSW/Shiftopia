-- LOCAL TEST DB ONLY. Run after access_matrix/01_fixtures.sql; everything rolls back.
-- Venue time everywhere (migration *_venue_time_everywhere): no SQL reads a venue's
-- wall clock or "today" as Sydney's. Uses the fixture "Other Org" (Australia/Perth,
-- two to three hours behind Sydney) and persona F, whose contract is there.
-- One line per case.
\set QUIET on
BEGIN;
DO $t$
DECLARE
    other constant uuid := '00000000-0000-0000-0000-0000000000f2';
    f     constant uuid := 'a0000000-0000-4000-8000-000000000008';
    s4    constant uuid := 'b1000000-0000-4000-8000-000000000004';
    names text;
    n     bigint;
BEGIN
    -- 1. Every shift carries its zone, even past the trigger that sets it.
    BEGIN
        SET LOCAL session_replication_role = replica;
        UPDATE public.shifts SET timezone = NULL WHERE id = s4;
        RAISE NOTICE 'a shift without a zone: accepted';
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'a shift without a zone: refused (%)', SQLSTATE;
    END;
    SET LOCAL session_replication_role = origin;

    SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY 1) INTO names
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname IN ('public', 'internal', 'hr') AND p.prokind IN ('f', 'p')
       -- _t_* are the test fixtures' own helpers (_t_anchor dates them in Sydney), not app code.
       AND p.proname NOT LIKE '\_t\_%'
       AND pg_get_functiondef(p.oid) LIKE '%''Australia/Sydney''%';
    RAISE NOTICE 'functions that name ''Australia/Sydney'': %', COALESCE(names, 'none');

    -- 2. TOIL: a punch snaps to the venue's minute; "finished" is the venue's clock.
    RAISE NOTICE 'a 09:07:30 Perth punch snaps to minute %',
        internal.toil_snap_minute_of_day('2026-12-03 09:07:30+08', 'Australia/Perth');
    RAISE NOTICE 'a 09:00-12:00 Perth shift, clocked in, manual end: at 10:00 Perth %, at 12:30 Perth %',
        COALESCE(internal.toil_billable_net_minutes(NULL, '12:00', '2026-12-03 09:00+08', NULL, '2026-12-03', '09:00', '12:00',
                                                   0, 0, 'Australia/Perth', '2026-12-03 10:00+08')::text, 'not yet'),
        COALESCE(internal.toil_billable_net_minutes(NULL, '12:00', '2026-12-03 09:00+08', NULL, '2026-12-03', '09:00', '12:00',
                                                   0, 0, 'Australia/Perth', '2026-12-03 12:30+08')::text, 'not yet');
    RAISE NOTICE 'TOIL today for a Perth employee is the venue''s date: %',
        internal.toil_today(f) = public.organization_today(other);

    -- 3. Casual fairness: with no date given, as of the venue's today.
    SELECT count(*) INTO n FROM (
        SELECT * FROM public.recompute_casual_fairness(other)
        EXCEPT
        SELECT * FROM public.recompute_casual_fairness(other, public.organization_today(other))) d;
    RAISE NOTICE 'fairness without a date matches the venue''s today: %', n = 0;
END
$t$;
ROLLBACK;
