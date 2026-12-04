-- Scale bench, the call harness. Every workload op goes through bench.call():
-- claim one work item, become that user (JWT claims + role authenticated, so
-- auth.uid(), RLS, grants and every sm_require_* guard run exactly as for the
-- app), call the same RPC the client calls, and log outcome + latency.
--   psql -f 20_harness.sql
\set ON_ERROR_STOP on

CREATE OR REPLACE FUNCTION bench.become(p_uid uuid) RETURNS void
LANGUAGE sql AS $$
    SELECT set_config('request.jwt.claims',
                      json_build_object('sub', p_uid, 'role', 'authenticated')::text, true),
           set_config('request.jwt.claim.sub', p_uid::text, true),
           set_config('role', 'authenticated', true);
$$;

-- The RPC for each op, as the client calls it. %1$L = shift id, %2$L = actor,
-- %3$s = current shift version, %4$L = arg jsonb.
CREATE TABLE bench.ops (op text PRIMARY KEY, sql text NOT NULL);
INSERT INTO bench.ops VALUES
 ('create',        $q$SELECT to_jsonb(public.sm_create_shift(%4$L::jsonb, %2$L))$q$),
 ('edit',          $q$SELECT public.sm_apply_shift_op(%1$L, %3$s, 'edit', %4$L::jsonb || '{"reason":"Shift edited"}')$q$),
 ('delete',        $q$SELECT to_jsonb(public.sm_delete_shift(%1$L, %2$L, 'Manual deletion', %3$s))$q$),
 ('publish',       $q$SELECT public.sm_apply_shift_op(%1$L, %3$s, 'publish', '{}')$q$),
 ('bulk_publish',  $q$SELECT public.sm_bulk_publish_shifts(ARRAY(SELECT jsonb_array_elements_text(%4$L::jsonb->'ids'))::uuid[], %2$L, NULL)$q$),
 ('unpublish',     $q$SELECT to_jsonb(public.sm_unpublish_shift(%1$L, %2$L, 'bench'))$q$),
 ('accept_offer',  $q$SELECT to_jsonb(public.sm_accept_offer(%1$L, %2$L))$q$),
 ('reject_offer',  $q$SELECT to_jsonb(public.sm_reject_offer(%1$L, %2$L, 'bench'))$q$),
 ('place_bid',     $q$SELECT to_jsonb(public.sm_place_bid(%1$L, NULL))$q$),
 ('withdraw_bid',  $q$SELECT to_jsonb(public.withdraw_bid_rpc((%4$L::jsonb->>'bid_id')::uuid, %2$L))$q$),
 ('select_winner', $q$SELECT to_jsonb(public.sm_select_bid_winner(%1$L, (%4$L::jsonb->>'winner')::uuid, %2$L))$q$),
 ('cancel',        $q$SELECT to_jsonb(public.sm_cancel_shift(%1$L, 'Event cancelled (bench)', %3$s))$q$),
 ('drop',          $q$SELECT to_jsonb(public.sm_employee_drop_shift(%1$L, %2$L, 'bench', NULL))$q$),
 ('swap_request',  $q$SELECT to_jsonb(public.sm_create_swap_request(%1$L, NULL, 'bench'))$q$),
 ('swap_offer',    $q$SELECT to_jsonb(public.sm_submit_swap_offer((%4$L::jsonb->>'swap_id')::uuid, %1$L))$q$),
 ('emergency',     $q$SELECT to_jsonb(public.sm_emergency_assign(%1$L, (%4$L::jsonb->>'employee')::uuid, 'bench', %2$L))$q$),
 ('clock_in',      $q$SELECT to_jsonb(public.check_in_shift(%1$L, -33.8742, 151.1990))$q$),
 ('clock_out',     $q$SELECT to_jsonb(public.sm_clock_out_shift(%1$L, %2$L, -33.8742, 151.1990))$q$);

-- Run one op on one item and log it.
CREATE OR REPLACE FUNCTION bench.run_item(p_stage text, p_op text, p_shift uuid, p_actor uuid, p_arg jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_sql   text;
    v_ver   int;
    v_res   jsonb;
    v_t0    timestamptz;
    v_ok    boolean;
    v_code  text;
    v_err   text;
BEGIN
    SELECT sql INTO STRICT v_sql FROM bench.ops WHERE op = p_op;
    -- The client sends the version it last saw; here, the current one.
    SELECT version INTO v_ver FROM public.shifts WHERE id = p_shift;
    v_sql := format(v_sql, p_shift, p_actor, coalesce(v_ver, 0), p_arg);

    v_t0 := clock_timestamp();
    BEGIN
        PERFORM bench.become(p_actor);
        -- Deferred triggers (EBA compliance, overlap) fire here, as at the app's commit.
        SET CONSTRAINTS ALL IMMEDIATE;
        EXECUTE v_sql INTO v_res;
        SET CONSTRAINTS ALL DEFERRED;
        PERFORM set_config('role', 'postgres', true);
        v_ok   := coalesce((v_res->>'ok')::boolean, (v_res->>'success')::boolean, true);
        v_code := coalesce(v_res->>'code', CASE WHEN NOT v_ok THEN left(v_res->>'error', 120) END);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('role', 'postgres', true);
        v_ok := false;
        v_code := SQLSTATE;
        v_err := left(SQLERRM, 300);
    END;
    INSERT INTO bench.results (stage, op, ok, code, err, ms)
    VALUES (p_stage, p_op, v_ok, v_code, coalesce(v_err, CASE WHEN NOT v_ok THEN left(v_res::text, 300) END),
            extract(epoch FROM clock_timestamp() - v_t0) * 1000);
END $$;

-- A claim that found nothing due, per stage and op: an open-loop workload that
-- asks for work it cannot get is under-supplied, and its results don't count.
-- fallback is set when the claim ran that op instead (bench.op_weight.fallback):
-- a substitution, real work but off the target mix, reported as such.
CREATE TABLE bench.empty_claims (
    stage    text NOT NULL,
    op       text NOT NULL,
    fallback text,
    at       timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Claim and run one queued item that is due (due_at has passed). The
-- (op, due_at, id) index stops at the first not-yet-due item, so a poll of a
-- queue holding only future work reads one index entry. When no item for p_op
-- is due: with p_fallback, log a substitution and claim that op instead;
-- otherwise return false and log an empty claim unless p_log_empty is false
-- (pollers and drains, which end on an empty claim by design).
CREATE OR REPLACE FUNCTION bench.call(p_stage text, p_op text, p_log_empty boolean DEFAULT true,
                                      p_fallback text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE v_item bench.queue;
BEGIN
    DELETE FROM bench.queue q
     WHERE q.id = (SELECT id FROM bench.queue
                    WHERE op = p_op AND due_at <= now()
                    ORDER BY due_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING q.* INTO v_item;
    IF NOT FOUND THEN
        IF p_fallback IS NOT NULL THEN
            INSERT INTO bench.empty_claims (stage, op, fallback) VALUES (p_stage, p_op, p_fallback);
            RETURN bench.call(p_stage, p_fallback, p_log_empty);
        END IF;
        IF p_log_empty THEN
            INSERT INTO bench.empty_claims (stage, op) VALUES (p_stage, p_op);
        END IF;
        RETURN false;
    END IF;
    PERFORM bench.run_item(p_stage, p_op, v_item.shift_id, v_item.actor, v_item.arg);
    RETURN true;
END $$;

-- Drain a whole queue in one session, committing per item (single-client stages).
CREATE OR REPLACE PROCEDURE bench.drain(p_stage text, p_op text)
LANGUAGE plpgsql AS $$
BEGIN
    WHILE bench.call(p_stage, p_op, false) LOOP
        COMMIT;
    END LOOP;
    COMMIT;
END $$;

-- ── Concurrent write workload ───────────────────────────────────────────────
-- The op mix of the write phases: the one source for both the pgbench script
-- (bench.pgbench_script) and the queue sizing (50_mixed_topup.sql).
CREATE TABLE bench.op_weight (op text PRIMARY KEY REFERENCES bench.ops, weight int NOT NULL CHECK (weight >= 0),
                              fallback text REFERENCES bench.ops);
INSERT INTO bench.op_weight (op, weight) VALUES
 -- managers
 ('edit', 18), ('create', 12), ('publish', 14), ('unpublish', 3), ('cancel', 3), ('delete', 2),
 ('select_winner', 3),
 -- employees
 ('accept_offer', 12), ('reject_offer', 2), ('place_bid', 12), ('withdraw_bid', 3), ('drop', 8),
 ('swap_request', 8);
-- Ops whose supply the roster cannot keep up with at the higher rates: winners
-- need a bidding shift that already has a bid (create -> publish -> bid ->
-- winner, three top-ups), deletes need a draft. A claim that finds none runs
-- the manager's edit instead (43k drafts), logged as a substitution.
UPDATE bench.op_weight SET fallback = 'edit' WHERE op IN ('select_winner', 'delete');

-- One pgbench transaction = one weighted op for p_stage. Generated so the mix
-- lives in bench.op_weight only.
CREATE OR REPLACE FUNCTION bench.pgbench_script(p_stage text) RETURNS text
LANGUAGE sql STABLE AS $$
    WITH w AS (
        SELECT op, fallback, sum(weight) OVER (ORDER BY op) AS upto, sum(weight) OVER () AS total,
               row_number() OVER (ORDER BY op) AS k
          FROM bench.op_weight WHERE weight > 0
    )
    SELECT '\set r random(1, ' || max(total) || ')' || chr(10)
           || string_agg(CASE WHEN k = 1 THEN '\if' ELSE '\elif' END || ' :r <= ' || upto || chr(10)
                         || format('SELECT bench.call(%L, %L, true, %L);', p_stage, op, fallback) || chr(10),
                         '' ORDER BY k)
           || '\endif' || chr(10)
      FROM w
$$;

-- The run's timeline, written by run.sh: what each phase offered.
CREATE TABLE bench.phases (
    name        text PRIMARY KEY,
    kind        text NOT NULL,           -- read | write | mixed
    write_rate  numeric,                 -- offered calls/s (pgbench -R)
    read_rate   numeric,                 -- offered requests/s (k6 constant-arrival-rate)
    started_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
    ended_at    timestamptz
);

-- Each queue top-up, per op: what the next window needs and what was added.
CREATE TABLE bench.topups (
    at       timestamptz NOT NULL DEFAULT clock_timestamp(),
    phase    text NOT NULL,
    op       text NOT NULL,
    need     int NOT NULL,                -- rate x window x weight share x 1.2
    queued   int NOT NULL,                -- due items already waiting
    added    int NOT NULL,
    purged   int NOT NULL                 -- stale items (shift moved on) removed
);

-- ── Contention sampling (every 10 s, run.sh) ────────────────────────────────
CREATE TABLE bench.metrics (
    at                   timestamptz NOT NULL DEFAULT clock_timestamp(),
    phase                text,
    conn_total           int,          -- client backends
    conn_active          int,
    idle_in_tx           int,
    wait_lock            int,          -- active client backends waiting, by wait_event_type
    wait_lwlock          int,
    wait_io              int,
    wait_client          int,
    wait_other           int,
    locks_waiting        int,          -- pg_locks not granted
    xact_commit          bigint,       -- pg_stat_database counters (cumulative; diff them)
    xact_rollback        bigint,
    blks_read            bigint,
    blks_hit             bigint,
    temp_files           bigint,
    temp_bytes           bigint,
    deadlocks            bigint,
    tup_inserted         bigint,
    tup_updated          bigint,
    tup_deleted          bigint,
    pgrst_pool_max       int,          -- PostgREST admin /metrics, when reachable
    pgrst_pool_available int,
    pgrst_pool_waiting   int,
    pgrst_pool_timeouts  bigint,
    docker               jsonb         -- docker stats rows: db, rest, kong
);

CREATE OR REPLACE FUNCTION bench.sample_metrics(p_phase text, p_docker jsonb, p_pgrst text)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO bench.metrics (phase, conn_total, conn_active, idle_in_tx, wait_lock, wait_lwlock, wait_io,
                               wait_client, wait_other, locks_waiting, xact_commit, xact_rollback, blks_read,
                               blks_hit, temp_files, temp_bytes, deadlocks, tup_inserted, tup_updated, tup_deleted,
                               pgrst_pool_max, pgrst_pool_available, pgrst_pool_waiting, pgrst_pool_timeouts, docker)
    SELECT p_phase, a.total, a.active, a.idle_in_tx, a.w_lock, a.w_lwlock, a.w_io, a.w_client, a.w_other,
           (SELECT count(*) FROM pg_locks WHERE NOT granted),
           d.xact_commit, d.xact_rollback, d.blks_read, d.blks_hit, d.temp_files, d.temp_bytes, d.deadlocks,
           d.tup_inserted, d.tup_updated, d.tup_deleted,
           substring(p_pgrst FROM 'pgrst_db_pool_max ([0-9.]+)')::numeric,
           substring(p_pgrst FROM 'pgrst_db_pool_available ([0-9.]+)')::numeric,
           substring(p_pgrst FROM 'pgrst_db_pool_waiting ([0-9.]+)')::numeric,
           substring(p_pgrst FROM 'pgrst_db_pool_timeouts_total ([0-9.]+)')::numeric,
           p_docker
      FROM (SELECT count(*) AS total,
                   count(*) FILTER (WHERE state = 'active') AS active,
                   count(*) FILTER (WHERE state LIKE 'idle in transaction%') AS idle_in_tx,
                   count(*) FILTER (WHERE state <> 'idle' AND wait_event_type = 'Lock') AS w_lock,
                   count(*) FILTER (WHERE state <> 'idle' AND wait_event_type = 'LWLock') AS w_lwlock,
                   count(*) FILTER (WHERE state <> 'idle' AND wait_event_type = 'IO') AS w_io,
                   count(*) FILTER (WHERE state <> 'idle' AND wait_event_type = 'Client') AS w_client,
                   count(*) FILTER (WHERE state <> 'idle' AND wait_event_type NOT IN ('Lock', 'LWLock', 'IO', 'Client')) AS w_other
              FROM pg_stat_activity
             WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()) a,
           pg_stat_database d
     WHERE d.datname = current_database();
$$;

-- Latency summary per stage/op.
CREATE OR REPLACE VIEW bench.summary AS
SELECT stage, op, count(*) AS calls,
       count(*) FILTER (WHERE ok) AS ok,
       round(100.0 * count(*) FILTER (WHERE NOT ok) / count(*), 1) AS fail_pct,
       round(percentile_cont(0.5)  WITHIN GROUP (ORDER BY ms)::numeric, 1) AS p50_ms,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)::numeric, 1) AS p95_ms,
       round(percentile_cont(0.99) WITHIN GROUP (ORDER BY ms)::numeric, 1) AS p99_ms,
       round(max(ms), 1) AS max_ms
  FROM bench.results GROUP BY stage, op;

CREATE OR REPLACE VIEW bench.failures AS
SELECT stage, op, code, count(*) AS n, min(err) AS sample
  FROM bench.results WHERE NOT ok GROUP BY stage, op, code ORDER BY n DESC;
