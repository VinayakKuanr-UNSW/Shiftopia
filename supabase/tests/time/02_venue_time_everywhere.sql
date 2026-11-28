-- LOCAL TEST DB ONLY. Run after access_matrix/01_fixtures.sql; everything rolls back.
-- Venue time everywhere (migration *_venue_time_everywhere): no SQL reads a venue's
-- wall clock or "today" as Sydney's. Everything here is in the fixture "Other Org"
-- (Australia/Perth, two to three hours behind Sydney), at times relative to now in
-- Perth, so a Sydney reading and a Perth reading disagree whatever the hour.
-- One line per case.
\set QUIET on
BEGIN;
DO $t$
DECLARE
    other  constant uuid := '00000000-0000-0000-0000-0000000000f2';
    dept   constant uuid := 'd2000000-0000-4000-8000-000000000001';
    sub    constant uuid := '52000000-0000-4000-8000-000000000001';
    f      constant uuid := 'a0000000-0000-4000-8000-000000000008';  -- persona F, contract at Other Org
    s4     constant uuid := 'b1000000-0000-4000-8000-000000000004';
    tpl    constant uuid := 'e7000000-0000-4000-8000-000000000001';
    grp    constant uuid := 'e7000000-0000-4000-8000-000000000002';
    sgrp   constant uuid := 'e7000000-0000-4000-8000-000000000003';
    s_now  constant uuid := 'e7000000-0000-4000-8000-000000000011';
    s_soon constant uuid := 'e7000000-0000-4000-8000-000000000012';
    perth  timestamp := now() AT TIME ZONE 'Australia/Perth';
    soon   timestamp := date_trunc('minute', (now() + interval '1 hour') AT TIME ZONE 'Australia/Perth');
    today  date := public.organization_today(other);
    r      jsonb;
    names  text;
    n      integer;
BEGIN
    -- 1. Every shift carries its zone.
    BEGIN
        SET LOCAL session_replication_role = replica;  -- past the trigger that sets it
        UPDATE public.shifts SET timezone = NULL WHERE id = s4;
        RAISE NOTICE 'a shift without a zone: accepted';
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'a shift without a zone: refused (%)', SQLSTATE;
    END;
    SET LOCAL session_replication_role = origin;

    SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY 1) INTO names
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname IN ('public', 'internal', 'hr') AND p.prokind IN ('f', 'p')
       AND pg_get_functiondef(p.oid) LIKE '%Australia/Sydney%';
    RAISE NOTICE 'functions that name Australia/Sydney: %', COALESCE(names, 'none');

    -- 2. A template applied at 9 am Perth creates that venue's 10 am shift
    --    (read as Sydney's wall clock it had "started" hours ago and was skipped).
    INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
    VALUES (tpl, 'Venue time', other, dept, sub, 'draft');
    INSERT INTO public.template_groups (id, template_id, name, sort_order) VALUES (grp, tpl, 'Convention Centre', 0);
    INSERT INTO public.template_subgroups (id, group_id, name, sort_order) VALUES (sgrp, grp, 'Venue Time', 0);
    INSERT INTO public.template_shifts (subgroup_id, day_of_week, start_time, end_time, target_employment_type)
    VALUES (sgrp, NULL, soon::time, (soon + interval '4 hours')::time, 'Casual');
    r := public.apply_template_to_date_range_v2(tpl, soon::date, soon::date, NULL);
    RAISE NOTICE 'template shift an hour from now (Perth): created %, skipped as started %',
        r->>'shifts_created', r->>'shifts_skipped';
    SELECT count(*) INTO n FROM public.shifts
     WHERE template_id = tpl AND timezone = 'Australia/Perth' AND start_at = soon AT TIME ZONE 'Australia/Perth';
    RAISE NOTICE 'its instant is the Perth wall clock: %', n = 1;

    r := public.preview_template_application(tpl, today - 1, today);
    RAISE NOTICE 'template preview starts at the venue''s today: %', (r->>'from_date')::date = today;

    -- 3. Roster days: a sub-group added from yesterday starts at the venue's today.
    PERFORM public.add_roster_subgroup_range(other, dept, sub, 'convention_centre', 'Venue Day', today - 1, today);
    SELECT string_agg((r0.start_date - today)::text, ',' ORDER BY r0.start_date) INTO names
      FROM public.rosters r0
      JOIN public.roster_groups g ON g.roster_id = r0.id
      JOIN public.roster_subgroups rs ON rs.roster_group_id = g.id AND rs.name = 'Venue Day'
     WHERE r0.organization_id = other;
    RAISE NOTICE 'sub-group added to days (0 = venue today): %', names;

    -- 4. Timers (fixed-UTC cron, every organization): each shift's own zone. Two
    --    confirmed Perth shifts, written without instants so the zone decides.
    SET LOCAL session_replication_role = replica;
    INSERT INTO public.shifts (id, roster_id, roster_subgroup_id, organization_id, department_id, sub_department_id,
                               shift_date, start_time, end_time, timezone, start_at, end_at, target_employment_type,
                               lifecycle_status, assignment_status, assignment_outcome, assigned_employee_id, version)
    SELECT v.id, rs.roster_id, rs.id, other, dept, sub,
           v.st::date, v.st::time, (v.st + interval '3 hours')::time, 'Australia/Perth', NULL, NULL, 'Casual',
           'Published', 'assigned', 'confirmed', f, 1
      FROM (SELECT r0.id AS roster_id, x.id
              FROM public.rosters r0
              JOIN public.roster_groups g ON g.roster_id = r0.id
              JOIN public.roster_subgroups x ON x.roster_group_id = g.id AND x.name = 'Venue Day'
             WHERE r0.organization_id = other AND r0.start_date = today) rs,
           (VALUES (s_now, date_trunc('minute', perth - interval '30 minutes')),
                   (s_soon, date_trunc('minute', perth + interval '90 minutes'))) AS v(id, st)
    ;
    SET LOCAL session_replication_role = origin;
    PERFORM public.process_shift_timers();
    SELECT string_agg(lifecycle_status::text, ',' ORDER BY id) INTO names FROM public.shifts WHERE id IN (s_now, s_soon);
    RAISE NOTICE 'timers: Perth shift that began 30 min ago, and one in 90 min: %', names;

    -- 5. TOIL: a punch snaps to the venue's minute; "finished" is the venue's clock.
    RAISE NOTICE 'a 09:07:30 Perth punch snaps to minute %',
        internal.toil_snap_minute_of_day('2026-12-03 09:07:30+08', 'Australia/Perth');
    RAISE NOTICE 'a 09:00–12:00 Perth shift, clocked in, manual end: at 10:00 Perth %, at 12:30 Perth %',
        COALESCE(internal.toil_billable_net_minutes(NULL, '12:00', '2026-12-03 09:00+08', NULL, '2026-12-03', '09:00', '12:00',
                                                   0, 0, 'Australia/Perth', '2026-12-03 10:00+08')::text, 'not yet'),
        COALESCE(internal.toil_billable_net_minutes(NULL, '12:00', '2026-12-03 09:00+08', NULL, '2026-12-03', '09:00', '12:00',
                                                   0, 0, 'Australia/Perth', '2026-12-03 12:30+08')::text, 'not yet');
    RAISE NOTICE 'TOIL today for a Perth employee is the venue''s date: %', internal.toil_today(f) = today;
END
$t$;
ROLLBACK;
