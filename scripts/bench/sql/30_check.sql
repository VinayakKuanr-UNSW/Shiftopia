-- Scale bench, integrity gate: the loaded data must satisfy the database's own
-- rules, or the workloads measure something the app can never produce.
--   psql -f 30_check.sql        (raises at the end if any check fails)
\set ON_ERROR_STOP on

CREATE TEMP TABLE chk (name text, bad bigint, detail text);

-- 1. Every shift maps to a real FSM state (S1-S10), by the DB's own deriver.
INSERT INTO chk
SELECT 'fsm state is valid', count(*) FILTER (WHERE st !~ '^S([1-9]|10)$'),
       string_agg(DISTINCT st, ',' ORDER BY st)
  FROM (SELECT public.get_shift_fsm_state(lifecycle_status, assignment_status, assignment_outcome,
                                          trading_status, is_cancelled, bidding_status) AS st
          FROM public.shifts) s;

-- 2. Every live, assigned shift has its timesheet + billable pair, on the assignee.
INSERT INTO chk
SELECT 'live shift has its pair', count(*), NULL
  FROM public.shifts s
  LEFT JOIN public.timesheets t ON t.shift_id = s.id AND t.employee_id = s.assigned_employee_id
  LEFT JOIN public.billables b ON b.shift_id = s.id
 WHERE s.lifecycle_status IN ('Published', 'InProgress', 'Completed')
   AND s.assigned_employee_id IS NOT NULL AND NOT s.is_cancelled
   AND (t.id IS NULL OR b.id IS NULL);

-- 3. No employee has two overlapping live shifts.
INSERT INTO chk
SELECT 'no overlapping shifts', count(*), NULL
  FROM (SELECT start_at, lag(end_at) OVER (PARTITION BY assigned_employee_id ORDER BY start_at) AS prev_end
          FROM public.shifts
         WHERE assigned_employee_id IS NOT NULL AND NOT is_cancelled) x
 WHERE x.prev_end > x.start_at;

-- 4. A no-show is exactly an assigned, completed shift whose timesheet is all 'missing'.
INSERT INTO chk
SELECT 'no-show shape', count(*), NULL
  FROM public.shifts s JOIN public.timesheets t ON t.shift_id = s.id
 WHERE coalesce(s.assignment_outcome = 'no_show', false) IS DISTINCT FROM t.is_no_show;

-- 5. The EBA engine finds no BLOCKING breach on a sample of assigned shifts.
INSERT INTO chk
SELECT 'eba sample (2,000) clean', count(*) FILTER (WHERE r.tier = 'BLOCKING'),
       string_agg(DISTINCT r.rule_id, ',') FILTER (WHERE r.tier = 'BLOCKING')
  FROM (SELECT id, assigned_employee_id FROM public.shifts
         WHERE assigned_employee_id IS NOT NULL AND NOT is_cancelled
         ORDER BY hashtext(id::text) LIMIT 2000) s
 CROSS JOIN LATERAL internal.eba_check_assignment(s.id, s.assigned_employee_id)
       AS r(is_compliant, rule_id, rule_name, tier, summary, details, payload);

-- 6. Scale: at least a million shifts.
INSERT INTO chk SELECT 'shifts >= 1,000,000', greatest(0, 1000000 - count(*)), count(*)::text FROM public.shifts;

SELECT name, bad, CASE WHEN bad = 0 THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM chk;

DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM chk WHERE bad > 0) THEN
        RAISE EXCEPTION 'Integrity gate failed: the bench data breaks the app''s own rules.';
    END IF;
END $$;
