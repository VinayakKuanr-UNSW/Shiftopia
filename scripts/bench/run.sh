#!/usr/bin/env bash
# The scale bench, end to end, against a LOCAL stack built from this repo.
# Nothing here writes to production; production is only READ, by the schema
# fingerprint (scripts/db/fingerprint-compare.sh).
#
#   nohup scripts/bench/run.sh >/dev/null 2>&1 &   # full run (~4h: the soak is real time);
#                                              # detached, so it outlives the terminal/session
#   SKIP_UP=1 scripts/bench/run.sh             # reuse the running bench: re-sync migrations, reset, reseed
#   START_AT=soak scripts/bench/run.sh         # seeded bench: gate, then soak onwards
#
# Data:      WORKERS=2800 WEEKS_BACK=104 WEEKS_FWD=8 SEED=42   (~1.06M shifts; WEEKS_BACK=312 ~3M)
# Reads:     READ_LADDER=10,25,50,100,150 READ_STEP_SEC=300     (k6, open loop, requests/s)
# Writes:    WRITE_LADDER="25 50 100 200" WRITE_STEP_SEC=180    (pgbench -R, app calls/s)
# Mixed:     MIXED_SEC=1800 MIXED_READ_RATE=50 MIXED_WRITE_RATE=25
# Queues:    TOPUP_SEC=300 CLIENTS=16;  K6_SESSIONS=20 GoTrue sign-ins per k6 run (limit 30 / 5 min)
# Soak:      SOAK=0 skips the real-time lifecycle cohort (a quick mechanics check, not a result)
# Safety:    FORCE=1 runs on battery; ALLOW_SCHEMA_MISMATCH=1 / ALLOW_UNVERIFIED=1 bench a schema
#            that differs from production / could not be compared (the report says so)
#
# Stages:
#   up      rebuild from supabase/migrations (or re-sync + reset), then fingerprint
#           against production: MATCH / COMMENT_ONLY_DRIFT go ahead, anything else stops
#   00-10   people, rosters, leave; ~1M shifts of history (triggers off, proven by 30)
#   20-21   the future window through the real RPCs: create, publish x3 batch
#           sizes, offers, bids, winners
#   30      integrity gate (the DB's own rules over every row)
#   40      soak cohort: lives its whole life in real time under the cron shift clock,
#           while the load phases run on top:
#             read ladder   k6 alone at each READ_LADDER rate
#             write ladder  pgbench alone at each WRITE_LADDER rate
#             mixed         reads + writes together for MIXED_SEC, nightly jobs once mid-way
#   41      soak verification; then k6 at 1 VU (per-request cost)
#   60      production's calendar jobs, timed on the idle bench
# Report: .bench-results/<stamp>/report.md (exit 1 if an acceptance check fails)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
BENCH=scripts/bench
PROJECT=shiftopia-bench
DB="supabase_db_$PROJECT"
REST="supabase_rest_$PROJECT"
KONG="supabase_kong_$PROJECT"
NET="supabase_network_$PROJECT"
WORKERS="${WORKERS:-2800}"; WEEKS_BACK="${WEEKS_BACK:-104}"; WEEKS_FWD="${WEEKS_FWD:-8}"; SEED="${SEED:-42}"
READ_LADDER="${READ_LADDER:-10,25,50,100,150}"; READ_STEP_SEC="${READ_STEP_SEC:-300}"
WRITE_LADDER="${WRITE_LADDER:-25 50 100 200}"; WRITE_STEP_SEC="${WRITE_STEP_SEC:-180}"
MIXED_SEC="${MIXED_SEC:-1800}"; MIXED_READ_RATE="${MIXED_READ_RATE:-50}"; MIXED_WRITE_RATE="${MIXED_WRITE_RATE:-25}"
TOPUP_SEC="${TOPUP_SEC:-300}"; CLIENTS="${CLIENTS:-16}"; SOAK="${SOAK:-1}"; K6_SESSIONS="${K6_SESSIONS:-20}"
K6_IMAGE="${K6_IMAGE:-grafana/k6:0.54.0}"
PROBE_IMAGE="${PROBE_IMAGE:-alpine:3.20}"
OUT="$ROOT/.bench-results/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"/{pgbench,pgss,topups}
date +%s > "$OUT/started_at"
MAIN=$$

die() { echo "run.sh: $*" | tee -a "$OUT/log.txt" >&2; exit 1; }
stage() { echo; echo "== $(date +%H:%M:%S) $*" | tee -a "$OUT/log.txt"; }
psqlb() { docker exec -i "$DB" psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 "$@"; }
# Statement stats inside functions need the superuser; on Supabase's image that is supabase_admin.
psqla() { docker exec -i "$DB" psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
run_sql() { local f="$1"; shift; psqlb -q "$@" < "$BENCH/sql/$f" 2>&1 | tee "$OUT/${f%.sql}.txt"; }

# ── Safety ───────────────────────────────────────────────────────────────────
# Every bench statement goes through `docker exec` into the LOCAL bench
# container; this proves the container is the supabase CLI's bench stack.
bench_container_ok() {
  [ "$(docker inspect -f '{{index .Config.Labels "com.supabase.cli.project"}}' "$DB" 2>/dev/null)" = "$PROJECT" ]
}
if pmset -g batt 2>/dev/null | grep -q "Battery Power"; then
  [ -n "${FORCE:-}" ] || die "on battery: plug in and keep the lid open (a sleep voids the soak), or FORCE=1"
  echo "WARNING: on battery (FORCE=1). A sleep voids the soak." | tee -a "$OUT/log.txt"
fi
# The soak runs in real time: caffeinate stops idle and system sleep for the
# whole run; nothing stops a closed lid on battery. report.sh lists any sleep.
if command -v caffeinate >/dev/null; then caffeinate -ims -w "$MAIN" & fi
pmset -g assertions > "$OUT/power-assertions.txt" 2>&1 || true

BG=()
cleanup() {
  # wait reaps each job, so bash doesn't report the kill as "Terminated" in the log.
  for p in "${BG[@]:-}"; do [ -n "$p" ] && { kill "$p"; wait "$p"; } 2>/dev/null || true; done
  docker rm -f bench-pgrst-probe >/dev/null 2>&1 || true
}
trap cleanup EXIT

# ── Schema: rebuild or reset, then always compare with production ───────────
if [ "${START_AT:-}" = soak ]; then
  stage "resume at the soak on the already-seeded bench"
  bench_container_ok || die "no bench container ($DB, label $PROJECT): run scripts/bench/up.sh"
  [ "$(psqlb -At -c "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'bench'
                                       AND table_name = 'op_weight' AND column_name = 'fallback')")" = t ] \
    || die "the bench was seeded by an older version of these scripts: reseed (SKIP_UP=1)"
  # A resumed run starts its own phases: drop what an earlier run measured, keep the seed stages.
  psqlb -q -c "TRUNCATE bench.phases, bench.topups, bench.metrics, bench.empty_claims, bench.queue;
               DELETE FROM bench.results
                WHERE stage IN ('soak', 'mixed', 'nightly', 'nightly_under_load') OR stage LIKE 'write\_%'"
elif [ -n "${SKIP_UP:-}" ]; then
  stage "re-sync migrations into .bench and reset the running bench"
  bench_container_ok || die "no bench container ($DB, label $PROJECT): run scripts/bench/up.sh"
  for d in migrations seeds functions; do rsync -a --delete "supabase/$d/" ".bench/supabase/$d/"; done
  cp supabase/seed.sql .bench/supabase/seed.sql
  supabase db reset --workdir .bench >/dev/null
else
  stage "up: rebuild from migrations + fingerprint against production"
  "$BENCH/up.sh" 2>&1 | tail -8 | tee "$OUT/up.txt"
  bench_container_ok || die "up.sh did not leave a bench container running"
fi

stage "schema fingerprint against production"
IGNORE_SCHEMA=bench scripts/db/fingerprint-compare.sh "$DB" "$OUT/schema" 2>&1 | tee "$OUT/schema.txt" || true
SCHEMA_STATUS="$(cat "$OUT/schema/schema-status" 2>/dev/null || echo NOT_CHECKED)"
case "$SCHEMA_STATUS" in
  MATCH|COMMENT_ONLY_DRIFT) ;;
  NOT_CHECKED) [ -n "${ALLOW_UNVERIFIED:-}" ] || die "schema NOT_CHECKED against production (ALLOW_UNVERIFIED=1 to bench anyway)" ;;
  *) [ -n "${ALLOW_SCHEMA_MISMATCH:-}" ] || die "schema $SCHEMA_STATUS: the bench would measure different code (see $OUT/schema.txt)" ;;
esac
echo "schema: $SCHEMA_STATUS" | tee -a "$OUT/log.txt"

psqla -c "ALTER SYSTEM SET pg_stat_statements.track = 'all'" -c "SELECT pg_reload_conf()" >/dev/null

# ── What this run is, for the report header ─────────────────────────────────
{
  echo "git_sha=$(git rev-parse HEAD)"
  echo "git_branch=$(git rev-parse --abbrev-ref HEAD)"
  echo "git_uncommitted_files=$(git status --porcelain | wc -l | tr -d ' ')"
  echo "migrations_count=$(find supabase/migrations -name '*.sql' | wc -l | tr -d ' ')"
  echo "migrations_sha256=$(find supabase/migrations -name '*.sql' | LC_ALL=C sort | xargs cat | shasum -a 256 | cut -c1-16)"
  echo "schema_status=$SCHEMA_STATUS"
  echo "data=seed=$SEED workers=$WORKERS weeks_back=$WEEKS_BACK weeks_fwd=$WEEKS_FWD"
  echo "reads=ladder=$READ_LADDER step_sec=$READ_STEP_SEC mixed_rate=$MIXED_READ_RATE k6_sessions=$K6_SESSIONS"
  echo "writes=ladder=${WRITE_LADDER// /,} step_sec=$WRITE_STEP_SEC mixed_rate=$MIXED_WRITE_RATE clients=$CLIENTS topup_sec=$TOPUP_SEC"
  echo "mixed_sec=$MIXED_SEC"
  echo "soak=$SOAK"
  echo "machine=$(sysctl -n hw.model 2>/dev/null) cpus=$(sysctl -n hw.ncpu 2>/dev/null) mem_gb=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 )) macos=$(sw_vers -productVersion 2>/dev/null)"
  echo "docker=$(docker info --format '{{.ServerVersion}} {{.NCPU}} {{.MemTotal}}' | awk '{ printf "%s cpus=%s mem_gb=%d", $1, $2, $3 / 1073741824 }')"
  echo "postgres=$(psqlb -At -c "SELECT string_agg(name || '=' || setting || coalesce(unit, ''), ' ' ORDER BY name) FROM pg_settings
     WHERE name IN ('server_version', 'shared_buffers', 'work_mem', 'effective_cache_size', 'max_connections',
                    'maintenance_work_mem', 'random_page_cost', 'max_parallel_workers_per_gather', 'jit')")"
  echo "postgrest=$(docker inspect -f '{{.Config.Image}}' "$REST")"
  echo "k6=$K6_IMAGE"
} > "$OUT/meta.txt"

# ── Seed ─────────────────────────────────────────────────────────────────────
if [ "${START_AT:-}" != soak ]; then
  stage "00 people, rosters, leave";        run_sql 00_setup.sql -1 -v workers="$WORKERS" -v weeks_back="$WEEKS_BACK" -v weeks_fwd="$WEEKS_FWD" -v seed="$SEED"
  stage "10 history (triggers off)";         run_sql 10_history.sql -1
  stage "20 harness";                         run_sql 20_harness.sql
  stage "21 future through the real RPCs";   run_sql 21_future.sql
fi
stage "30 integrity gate";                  run_sql 30_check.sql

# ── Background: contention sampling every 10 s ──────────────────────────────
# PostgREST's pool metrics live on its admin port inside the bench network; a
# tiny sidecar copies them into $OUT for the sampler.
echo setup > "$OUT/.phase"
docker run -d --rm --name bench-pgrst-probe --network "$NET" -v "$OUT:/out" "$PROBE_IMAGE" sh -c \
  "while :; do wget -qO /out/.pgrst.new -T 3 http://$REST:3001/metrics && mv /out/.pgrst.new /out/.pgrst.prom; sleep 5; done" \
  >/dev/null 2>&1 || echo "PostgREST pool metrics unavailable (probe did not start)" | tee -a "$OUT/log.txt"
(
  while kill -0 "$MAIN" 2>/dev/null; do
    phase="$(cat "$OUT/.phase")"
    stats="$(docker stats --no-stream --format '{{json .}}' "$DB" "$REST" "$KONG" 2>/dev/null | paste -sd, -)"
    pool="$(grep '^pgrst_db_pool' "$OUT/.pgrst.prom" 2>/dev/null | tr '\n' ' ' || true)"
    echo "SELECT bench.sample_metrics(:'phase', :'stats'::jsonb, :'pool');" \
      | psqlb -q -v phase="$phase" -v stats="[${stats}]" -v pool="$pool" >/dev/null 2>&1 || true
    sleep 8
  done
) &
BG+=($!)

# ── Phases ───────────────────────────────────────────────────────────────────
phase_begin() {  # phase_begin <name> <kind> <write rate|''> <read rate|''>
  echo "$1" > "$OUT/.phase"
  psqla -c "SELECT pg_stat_statements_reset()" >/dev/null
  psqlb -q -c "INSERT INTO bench.phases (name, kind, write_rate, read_rate)
               VALUES ('$1', '$2', NULLIF('$3', '')::numeric, NULLIF('$4', '')::numeric)"
}
phase_end() {  # phase_end <name>
  psqlb -q -c "UPDATE bench.phases SET ended_at = clock_timestamp() WHERE name = '$1'"
  psqlb --csv -c "SELECT calls, round(total_exec_time::numeric, 1) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms,
                         round(max_exec_time::numeric, 1) AS max_ms, rows, left(regexp_replace(query, '\s+', ' ', 'g'), 200) AS query
                    FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 40" > "$OUT/pgss/$1.csv"
  echo between > "$OUT/.phase"
}
topup() {  # topup <phase> <rate> <window s>
  run_sql 50_mixed_topup.sql -v rate="$2" -v window="$3" -v phase="$1" > "$OUT/topups/$1-$(date +%H%M%S).txt" \
    || die "top-up for $1 failed: $(grep -m1 ERROR "$OUT/50_mixed_topup.txt")"
}
k6run() {  # k6run <name> [-e K=V ...]   (k6's own -e: container env does not reach __ENV)
  local d="$OUT/k6-$1"; shift
  mkdir -p "$d"; cp "$OUT/reads-config.json" "$BENCH/k6/reads.js" "$d/"
  docker run --rm -v "$d:/bench" "$K6_IMAGE" run --quiet -e K6_SESSIONS="$K6_SESSIONS" "$@" /bench/reads.js \
    > "$d/k6.txt" 2>&1 || true
}
pgbench_run() {  # pgbench_run <phase> <rate> <seconds>: open loop at <rate> app calls/s
  psqlb -At -c "SELECT bench.pgbench_script('$1')" > "$OUT/pgbench/$1.sql"
  docker cp "$OUT/pgbench/$1.sql" "$DB:/tmp/$1.sql"
  docker exec "$DB" pgbench -n -U postgres -d postgres -c "$CLIENTS" -j 4 -R "$2" -T "$3" -P 10 \
    -f "/tmp/$1.sql" > "$OUT/pgbench/$1.txt" 2>&1 || true
}
write_load() {  # write_load <phase> <rate> <seconds>: top up, keep topping up, run pgbench
  local win=$(( $3 < TOPUP_SEC ? $3 : TOPUP_SEC ))
  topup "$1" "$2" "$win"
  ( while sleep "$TOPUP_SEC" && kill -0 "$MAIN" 2>/dev/null; do topup "$1" "$2" "$TOPUP_SEC"; done ) &
  local loop=$!
  pgbench_run "$1" "$2" "$3"
  { kill "$loop"; wait "$loop"; } 2>/dev/null || true
}

if [ "$SOAK" = 1 ]; then
  psqla -c "SELECT pg_stat_statements_reset()" >/dev/null
  stage "40 soak cohort";                   run_sql 40_soak_setup.sql
  SOAK_UNTIL="$(psqlb -At -c "SELECT max(start_at + make_interval(mins => len_min)) + interval '10 minutes' FROM bench.soak")"
  echo "soak runs until $SOAK_UNTIL" | tee -a "$OUT/log.txt"
  psqlb -q -c "CALL bench.punch_driver('$SOAK_UNTIL')" > "$OUT/punch-driver.txt" 2>&1 &
  PUNCH=$!; BG+=("$PUNCH")
fi

node "$BENCH/extract-selects.mjs" > "$OUT/selects.json"
psqlb -At > "$OUT/actors.json" <<'SQL'
SELECT json_build_object(
  'org', (SELECT org_id FROM bench.params),
  'managers', (SELECT json_agg(json_build_object('id', id, 'email', email, 'dept', department_id, 'sub', sub_department_id))
                 FROM bench.emp WHERE is_manager AND i < 200000),
  'workers', (SELECT json_agg(id) FROM bench.emp WHERE NOT is_manager));
SQL
STATUS_JSON="$(supabase status --workdir .bench -o json 2>/dev/null)"
python3 - "$OUT" "$STATUS_JSON" <<'PY'
import json, sys
out, status = sys.argv[1], json.loads(sys.argv[2])
cfg = json.load(open(f"{out}/actors.json"))
cfg.update(base="http://host.docker.internal:54321", anonKey=status["ANON_KEY"],
           jwtSecret=status["JWT_SECRET"], selects=json.load(open(f"{out}/selects.json")))
json.dump(cfg, open(f"{out}/reads-config.json", "w"))
PY

stage "read ladder: k6 alone at ${READ_LADDER} requests/s, ${READ_STEP_SEC}s each"
for rate in ${READ_LADDER//,/ }; do
  name="$(printf 'read_r%03d' "$rate")"
  phase_begin "$name" read "" "$rate"
  k6run "$name" -e MODE=steady -e SCENARIO="$name" -e RATE="$rate" -e DURATION_SEC="$READ_STEP_SEC"
  phase_end "$name"
done

stage "write ladder: pgbench alone at ${WRITE_LADDER} calls/s, ${WRITE_STEP_SEC}s each"
for rate in $WRITE_LADDER; do
  name="$(printf 'write_r%03d' "$rate")"
  phase_begin "$name" write "$rate" ""
  write_load "$name" "$rate" "$WRITE_STEP_SEC"
  phase_end "$name"
done

stage "mixed: ${MIXED_READ_RATE} reads/s + ${MIXED_WRITE_RATE} writes/s for ${MIXED_SEC}s, nightly jobs mid-way"
phase_begin mixed mixed "$MIXED_WRITE_RATE" "$MIXED_READ_RATE"
printf 'k6_mixed_start\t%s\n' "$(date +%s)" >> "$OUT/timeline.tsv"
k6run mixed -e MODE=steady -e SCENARIO=mixed -e RATE="$MIXED_READ_RATE" -e DURATION_SEC="$MIXED_SEC" &
K6M=$!; BG+=("$K6M")
write_load mixed "$MIXED_WRITE_RATE" "$MIXED_SEC" &
WM=$!; BG+=("$WM")
sleep $(( MIXED_SEC / 2 ))
run_sql 60_nightly.sql -v stage=nightly_under_load > /dev/null
wait "$WM" || true
wait "$K6M" || true
printf 'k6_mixed_end\t%s\n' "$(date +%s)" >> "$OUT/timeline.tsv"
phase_end mixed

if [ "$SOAK" = 1 ]; then
  echo soak > "$OUT/.phase"
  stage "waiting for the soak cohort to finish its life (until $SOAK_UNTIL)"
  wait "$PUNCH" || true
  stage "41 soak verification";             run_sql 41_soak_verify.sql
fi

stage "k6 at 1 VU, 2 min (per-request cost)"
phase_begin vu1 read "" ""
k6run vu1 -e MODE=vu1 -e DURATION_SEC=120
phase_end vu1
echo idle > "$OUT/.phase"
stage "60 calendar jobs";                   run_sql 60_nightly.sql

stage "report"
psqlb --csv -c "SELECT * FROM bench.metrics ORDER BY at" > "$OUT/metrics.csv"
status=0
"$BENCH/report.sh" "$OUT" > "$OUT/report.md" || status=$?
echo "Report: $OUT/report.md" | tee -a "$OUT/log.txt"
exit "$status"
