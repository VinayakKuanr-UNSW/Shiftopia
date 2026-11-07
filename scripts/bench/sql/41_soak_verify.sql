-- Scale bench, stage 4 (verify): after the soak, every cohort shift must be where
-- its story says the app should have taken it, and the shift clock's cost per run.
--   psql -f 41_soak_verify.sql
\set ON_ERROR_STOP on

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'shift-timer-sweep';

CREATE TEMP TABLE soak_end AS
SELECT k.story, s.id,
       public.get_shift_fsm_state(s.lifecycle_status, s.assignment_status, s.assignment_outcome,
                                  s.trading_status, s.is_cancelled, s.bidding_status) AS state,
       s.kickoff_cancel_code AS code, s.assignment_outcome::text AS outcome,
       t.clock_in IS NOT NULL AS punched_in, t.clock_out IS NOT NULL AS punched_out,
       t.departure_track::text AS departure, b.status::text AS billable
  FROM bench.soak k
  JOIN public.shifts s ON s.id = k.id
  LEFT JOIN public.timesheets t ON t.shift_id = s.id
  LEFT JOIN public.billables b ON b.shift_id = s.id;

-- Expected end per story.
CREATE TEMP TABLE soak_expect (story text, ok_when text);
INSERT INTO soak_expect VALUES
 ('full',         'S9, punched in and out'),
 ('no_clock_out', 'S8, punched in, departure missing'),
 ('no_clock_in',  'S9 no-show, billable no_show'),
 ('unanswered',   'S10 code A'),
 ('bidding',      'S10 code B'),
 ('draft',        'S10 code C');

SELECT e.story, e.ok_when AS expected, count(x.id) AS shifts,
       count(x.id) FILTER (WHERE CASE e.story
           WHEN 'full'         THEN x.state = 'S9' AND x.punched_in AND x.punched_out
           WHEN 'no_clock_out' THEN x.state = 'S8' AND x.punched_in AND x.departure = 'missing'
           WHEN 'no_clock_in'  THEN x.state = 'S9' AND x.outcome = 'no_show' AND x.billable = 'no_show'
           WHEN 'unanswered'   THEN x.state = 'S10' AND x.code = 'A'
           WHEN 'bidding'      THEN x.state = 'S10' AND x.code = 'B'
           WHEN 'draft'        THEN x.state = 'S10' AND x.code = 'C' END) AS reached,
       string_agg(DISTINCT x.state || coalesce('/' || x.code, ''), ',') AS states_seen
  FROM soak_expect e LEFT JOIN soak_end x USING (story)
 GROUP BY e.story, e.ok_when ORDER BY 1;

-- The shift clock during the soak: every run, how long, did it fail.
SELECT count(*) AS runs,
       count(*) FILTER (WHERE d.status <> 'succeeded') AS failed,
       round(percentile_cont(0.5)  WITHIN GROUP (ORDER BY extract(epoch FROM d.end_time - d.start_time))::numeric, 3) AS p50_s,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM d.end_time - d.start_time))::numeric, 3) AS p95_s,
       round(max(extract(epoch FROM d.end_time - d.start_time))::numeric, 3) AS max_s
  FROM cron.job_run_details d
 WHERE d.command = 'SELECT public.process_shift_timers()'
   AND d.start_time >= (SELECT min(start_at) - interval '30 minutes' FROM bench.soak);
SELECT d.start_time, d.status, left(d.return_message, 200) AS message
  FROM cron.job_run_details d
 WHERE d.command = 'SELECT public.process_shift_timers()' AND d.status <> 'succeeded'
 ORDER BY d.start_time LIMIT 10;

SELECT * FROM bench.summary WHERE stage = 'soak' ORDER BY op;
SELECT * FROM bench.failures WHERE stage = 'soak';
