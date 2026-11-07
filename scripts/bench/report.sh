#!/usr/bin/env bash
# Markdown report for one bench run: scripts/bench/report.sh <results dir> > report.md
# Exits 1 when an acceptance check fails (the checks are listed at the top).
set -euo pipefail
OUT="$1"
DB=supabase_db_shiftopia-bench
q() { docker exec -i "$DB" psql -U postgres -d postgres -X -At "$@"; }
csv_md() { python3 -c '
import csv, sys
rows = list(csv.reader(sys.stdin))
if not rows: sys.exit()
print("| " + " | ".join(rows[0]) + " |"); print("|" + "---|" * len(rows[0]))
for r in rows[1:]: print("| " + " | ".join(c.replace("|", "/").replace("\n", " ")[:160] for c in r) + " |")'; }
md() { docker exec -i "$DB" psql -U postgres -d postgres -X --csv "$@" | csv_md; }
meta() { sed -n "s/^$1=//p" "$OUT/meta.txt" 2>/dev/null; }
read_step_sec="$(meta reads | sed -n 's/.*step_sec=\([0-9]*\).*/\1/p')"

# ── Load-phase numbers from pgbench, k6 and the timeline ─────────────────────
python3 - "$OUT" > "$OUT/phases.json" <<'PY'
import glob, json, os, re, sys
out = sys.argv[1]
res = {"pgbench": {}, "k6": {}, "timeline": {}}
for f in glob.glob(f"{out}/pgbench/*.txt"):
    t = open(f).read()
    g = lambda pat: (m.group(1) if (m := re.search(pat, t)) else None)
    res["pgbench"][os.path.basename(f)[:-4]] = {
        "duration_s": float(g(r"duration: (\d+) s") or 0),
        "lag_avg_ms": g(r"schedule lag: avg ([\d.]+)"), "lag_max_ms": g(r"schedule lag: avg [\d.]+ \(max ([\d.]+)"),
        "latency_avg_ms": g(r"latency average = ([\d.]+) ms"), "tps": g(r"tps = ([\d.]+)"),
        "failed": g(r"number of failed transactions: (\d+)")}
for f in glob.glob(f"{out}/k6-*/k6-summary.json"):
    name = f.split("/k6-")[1].split("/")[0]
    m = json.load(open(f))["metrics"]
    v = lambda k, s: m.get(k, {}).get("values", {}).get(s, 0)
    reqs = {}
    for k, val in m.items():
        if k.startswith("http_req_duration{") and "name:" in k:
            s = val["values"]
            reqs[k.split("name:")[1].rstrip("}")] = {x: s.get(x, 0) for x in ("count", "p(50)", "p(95)", "p(99)", "max")}
    res["k6"][name] = {"count": v(f"http_reqs{{scenario:{name}}}", "count"),
                       "dropped": v(f"dropped_iterations{{scenario:{name}}}", "count"),
                       "failed_rate": v(f"http_req_failed{{scenario:{name}}}", "rate"), "requests": reqs}
if os.path.exists(f"{out}/timeline.tsv"):
    for line in open(f"{out}/timeline.tsv"):
        k, ts = line.split()
        res["timeline"][k] = int(ts)
print(json.dumps(res))
PY

# Write phases: offered vs achieved (real calls / pgbench's -T seconds) and empty claims per op.
WRITES_CSV="$(docker exec -i "$DB" psql -U postgres -d postgres -X --csv -v pj="$(cat "$OUT/phases.json")" <<'SQL'
WITH pj AS (SELECT key AS phase, (value->>'duration_s')::numeric AS secs FROM jsonb_each(:'pj'::jsonb -> 'pgbench')),
     p AS (SELECT ph.name, ph.write_rate, ph.started_at, pj.secs
             FROM bench.phases ph JOIN pj ON pj.phase = ph.name WHERE ph.write_rate IS NOT NULL),
     calls AS (SELECT stage, op, count(*) AS n, count(*) FILTER (WHERE NOT ok) AS refused FROM bench.results GROUP BY 1, 2),
     empty AS (SELECT stage, op, count(*) FILTER (WHERE fallback IS NULL) AS n,
                      count(*) FILTER (WHERE fallback IS NOT NULL) AS subst
                 FROM bench.empty_claims GROUP BY 1, 2),
     per_op AS (SELECT p.name, w.op, coalesce(c.n, 0) AS calls, coalesce(c.refused, 0) AS refused, coalesce(e.n, 0) AS empty,
                       coalesce(e.subst, 0) AS subst,
                       round(100.0 * coalesce(e.n, 0)
                             / nullif(coalesce(c.n, 0) + coalesce(e.n, 0) + coalesce(e.subst, 0), 0), 2) AS empty_pct
                  FROM p CROSS JOIN bench.op_weight w
                  LEFT JOIN calls c ON c.stage = p.name AND c.op = w.op
                  LEFT JOIN empty e ON e.stage = p.name AND e.op = w.op
                 WHERE w.weight > 0)
SELECT p.name AS phase, p.write_rate AS offered_per_s,
       round(sum(o.calls) / nullif(p.secs, 0), 1) AS achieved_per_s,
       round(100.0 * sum(o.calls) / nullif(p.secs, 0) / p.write_rate - 100, 1) AS achieved_vs_offered_pct,
       sum(o.calls) AS calls, sum(o.empty) AS empty_claims,
       round(100.0 * sum(o.empty) / nullif(sum(o.calls) + sum(o.empty), 0), 2) AS empty_pct,
       coalesce(max(o.empty_pct), 0) AS worst_op_empty_pct,
       coalesce(string_agg(o.op, ', ' ORDER BY o.empty_pct DESC) FILTER (WHERE o.empty_pct >= 1), '') AS ops_over_1pct,
       coalesce(string_agg(o.op || ' ' || o.subst, ', ' ORDER BY o.subst DESC) FILTER (WHERE o.subst > 0), '')
         AS substituted_to_fallback,
       round(100.0 * sum(o.refused) / nullif(sum(o.calls), 0), 1) AS refused_pct
  FROM p JOIN per_op o ON o.name = p.name
 GROUP BY p.name, p.write_rate, p.secs, p.started_at
 ORDER BY p.started_at
SQL
)"

# ── Acceptance (WP1) ──────────────────────────────────────────────────────────
SAMPLES="$(q -c "SELECT count(*), count(DISTINCT phase), count(pgrst_pool_max) FROM bench.metrics
                  WHERE phase NOT IN ('setup', 'between', 'idle')")"
MINUTES="$(q <<'SQL'
WITH r AS (SELECT at FROM bench.results WHERE stage = 'mixed'),
     b AS (SELECT min(at) AS t0, max(at) AS t1 FROM r),
     m AS (SELECT floor(extract(epoch FROM r.at - b.t0) / 60) AS k, count(*) AS n FROM r, b GROUP BY 1)
SELECT coalesce(min(m.n), 0) || ' ' || count(*) FROM m, b WHERE m.k < floor(extract(epoch FROM b.t1 - b.t0) / 60);
SQL
)"
SPAN="$(q -c "SELECT extract(epoch FROM min(at))::bigint || ' ' || extract(epoch FROM max(at))::bigint FROM bench.results WHERE stage = 'mixed'")"
MIXED_RATE="$(q -c "SELECT write_rate FROM bench.phases WHERE name = 'mixed'")"
ACCEPT="$(python3 - "$OUT" "$WRITES_CSV" "$(meta mixed_sec)" "$(meta schema_status)" "$SAMPLES" "$MINUTES" "$SPAN" "$MIXED_RATE" \
  2> "$OUT/.acceptance" <<'PY'
import csv, io, json, sys
out, writes_csv, mixed_sec, schema, samples, minutes, span, mixed_rate = sys.argv[1:9]
pj = json.load(open(f"{out}/phases.json"))
rows = list(csv.DictReader(io.StringIO(writes_csv)))
checks = []
def check(name, ok, detail):
    checks.append((name, "PASS" if ok else "FAIL", detail))

mixed_sec, mixed_rate = float(mixed_sec or 0), float(mixed_rate or 0)
# 1. Mixed writes all the way through: every full minute present, none below 80% of the offered rate.
min_per_min, n_min = (int(x) for x in (minutes.split() or ["0", "0"]))
need_min = int(mixed_sec // 60) - 1
check("Mixed writes run for the whole phase",
      n_min >= need_min and min_per_min >= 0.8 * mixed_rate * 60,
      f"{n_min} full minutes with writes (need {need_min}); slowest minute {min_per_min} calls "
      f"(offered {mixed_rate * 60:.0f}/min)")
# 2. Reads overlap the whole mixed phase.
t = pj["timeline"]
w = [int(x) for x in span.split()] if span.strip() else []
if "k6_mixed_start" in t and "k6_mixed_end" in t and w:
    overlap = min(t["k6_mixed_end"], w[1]) - max(t["k6_mixed_start"], w[0])
    k6 = pj["k6"].get("mixed", {})
    check("k6 reads overlap the whole mixed phase", overlap >= 0.95 * mixed_sec and k6.get("count", 0) > 0,
          f"overlap {overlap / 60:.1f} of {mixed_sec / 60:.0f} min; {k6.get('count', 0):.0f} reads, "
          f"{k6.get('dropped', 0):.0f} dropped")
else:
    check("k6 reads overlap the whole mixed phase", False, "no mixed-phase timeline or writes")
# 3/4. Every write phase: empty claims < 1% for every op; achieved within 5% of offered.
for r in rows:
    worst = float(r["worst_op_empty_pct"] or 0)
    check(f"{r['phase']}: empty claims < 1% for every op", worst < 1,
          f"worst op {worst:.2f}%" + (f" ({r['ops_over_1pct']})" if r["ops_over_1pct"] else "")
          + (f"; substituted: {r['substituted_to_fallback']}" if r["substituted_to_fallback"] else ""))
    dev = float(r["achieved_vs_offered_pct"] or -100)
    check(f"{r['phase']}: achieved write rate within 5% of offered", abs(dev) <= 5,
          f"{r['achieved_per_s']}/s of {r['offered_per_s']}/s ({dev:+.1f}%)")
if not rows:
    check("Write phases ran", False, "no pgbench results")
# 5. Contention samples recorded, with PostgREST pool metrics.
n, phases, pool = (int(x) for x in samples.split("|"))
check("Contention metrics recorded", n > 0 and pool > 0,
      f"{n} samples over {phases} phases; {pool} with PostgREST pool metrics")
# 6. Schema verified against production on this path.
check("Schema verified against production", schema in ("MATCH", "COMMENT_ONLY_DRIFT"), schema or "missing")

print("| check | result | detail |"); print("|---|---|---|")
for c in checks:
    print(f"| {c[0]} | **{c[1]}** | {c[2]} |")
print("FAILED" if any(c[1] == "FAIL" for c in checks) else "PASSED", file=sys.stderr)
PY
)"

# ── Header ───────────────────────────────────────────────────────────────────
echo "# Scale bench report — $(basename "$OUT")"
echo
echo "Local Supabase built from \`supabase/migrations\`, compared with production before seeding."
echo "Laptop Docker with Postgres defaults: read absolute numbers as relative."
echo
if [ -f "$OUT/started_at" ]; then
  since="$(date -r "$(cat "$OUT/started_at")" '+%Y-%m-%d %H:%M:%S')"
  sleeps="$(pmset -g log 2>/dev/null | awk -v s="$since" '($1" "$2) >= s && $4 == "Sleep" {print $1" "$2}')"
  if [ -n "$sleeps" ]; then
    echo "> **INVALID: the machine slept during this run** ($(echo "$sleeps" | wc -l | tr -d ' ') times, first at $(echo "$sleeps" | head -1))."
    echo "> Soak and load results across a sleep are not measurements."
  else
    echo "Machine stayed awake for the whole run (pmset log)."
  fi
fi
echo
echo "| run | |"; echo "|---|---|"
for k in git_sha git_branch git_uncommitted_files migrations_count migrations_sha256 schema_status data reads writes mixed_sec soak machine docker postgres postgrest k6; do
  echo "| $k | \`$(meta "$k")\` |"
done
echo
echo "### Schema check"
echo '```'; grep -E '^  schema|^    ' "$OUT/schema.txt" 2>/dev/null | head -20 || echo "(missing)"; echo '```'
echo
echo "## Acceptance"
echo "$ACCEPT"
echo
echo "## Data"
md -c "SELECT relname AS table, n_live_tup AS rows, pg_size_pretty(pg_total_relation_size(relid)) AS size
         FROM pg_stat_user_tables WHERE schemaname IN ('public','hr') AND n_live_tup > 10000 ORDER BY n_live_tup DESC"
echo
echo "## Integrity gate"
echo '```'; sed -n '/name/,/rows)/p' "$OUT/30_check.txt"; echo '```'

# ── Reads ────────────────────────────────────────────────────────────────────
k6_table() {  # k6_table <scenario>...
  python3 - "$OUT/phases.json" "$@" <<'PY'
import json, sys
pj = json.load(open(sys.argv[1]))
order = ["roster_subdept_week", "roster_dept_week", "my_roster", "get_roster_view", "bidding_kpis"]
print("| load | request | count | p50 ms | p95 ms | p99 ms | max ms |"); print("|---|---|---|---|---|---|---|")
for name in sys.argv[2:]:
    k = pj["k6"].get(name)
    if not k:
        print(f"| {name} | (no k6 summary: see k6-{name}/k6.txt) | | | | | |"); continue
    for r in order:
        s = k["requests"].get(r)
        if s and s["count"]:
            print(f"| {name} | {r} | {s['count']:.0f} | {s['p(50)']:.0f} | {s['p(95)']:.0f} | {s['p(99)']:.0f} | {s['max']:.0f} |")
PY
}
read_phases="$(q -c "SELECT string_agg(name, ' ' ORDER BY started_at) FROM bench.phases WHERE kind = 'read' AND read_rate IS NOT NULL")"
echo
echo "## Reads alone: open-loop ladder (k6 through Kong)"
echo "Requests arrive at the offered rate whatever the latency; when the stack cannot keep up, k6 drops iterations."
python3 - "$OUT/phases.json" "${read_step_sec:-0}" $read_phases <<'PY'
import json, sys
pj, step = json.load(open(sys.argv[1])), float(sys.argv[2])
print("| load | offered req/s | achieved req/s | dropped | failed % |"); print("|---|---|---|---|---|")
for name in sys.argv[3:]:
    k = pj["k6"].get(name, {})
    achieved = k.get("count", 0) / step if step else 0
    print(f"| {name} | {int(name.split('_r')[1])} | {achieved:.1f} | {k.get('dropped', 0):.0f} | {k.get('failed_rate', 0) * 100:.2f} |")
PY
echo
# shellcheck disable=SC2086
k6_table $read_phases

# ── Writes ───────────────────────────────────────────────────────────────────
echo
echo "## Writes: open-loop ladder and mixed (pgbench -R; every call a real app RPC as its user)"
echo "Achieved counts real calls only (bench.results). An empty claim is a scheduled call that found no work."
echo "A substitution is a scheduled call whose op had no work and that ran its fallback op (bench.op_weight) instead."
echo "$WRITES_CSV" | csv_md
echo
echo "### Mix: target share vs actual share of real calls, % (substitutions move share to the fallback op)"
md -c "WITH c AS (SELECT stage, op, count(*) AS n FROM bench.results GROUP BY 1, 2),
            t AS (SELECT stage, sum(n) AS n FROM c GROUP BY 1)
       SELECT w.op, round(100.0 * w.weight / sum(w.weight) OVER (), 1) AS target,
              (SELECT string_agg(p.name || ': ' || coalesce(round(100.0 * c.n / t.n, 1), 0), '  ·  ' ORDER BY p.started_at)
                 FROM bench.phases p JOIN t ON t.stage = p.name LEFT JOIN c ON c.stage = p.name AND c.op = w.op
                WHERE p.write_rate IS NOT NULL) AS actual_by_phase
         FROM bench.op_weight w WHERE w.weight > 0 ORDER BY w.weight DESC, w.op"
echo
python3 - "$OUT/phases.json" <<'PY'
import json, sys
pj = json.load(open(sys.argv[1]))
print("| phase | pgbench tps (incl. empty) | latency avg ms | schedule lag avg ms | lag max ms | failed tx |")
print("|---|---|---|---|---|---|")
for k, v in pj["pgbench"].items():
    print(f"| {k} | {v['tps']} | {v['latency_avg_ms']} | {v['lag_avg_ms']} | {v['lag_max_ms']} | {v['failed']} |")
PY
echo
echo "### Per op and load: p50 / p95 ms (refused %)"
md -c "SELECT r.op,
              string_agg(p.name || ': ' || round(r.p50, 1) || ' / ' || round(r.p95, 1) || ' (' || r.refused_pct || '%)',
                         '  ·  ' ORDER BY p.started_at) AS by_load
         FROM (SELECT stage, op, percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)::numeric AS p50,
                      percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)::numeric AS p95,
                      round(100.0 * count(*) FILTER (WHERE NOT ok) / count(*), 1) AS refused_pct
                 FROM bench.results GROUP BY stage, op) r
         JOIN bench.phases p ON p.name = r.stage
        GROUP BY r.op ORDER BY r.op"
echo
echo "### Queue supply (each top-up: the next window's need vs what was due)"
md -c "SELECT phase, op, count(*) AS topups, max(need) AS max_need, min(queued + added) AS min_supplied,
              sum(added) AS added, sum(purged) AS purged,
              CASE WHEN bool_or(queued + added < need) THEN 'SHORT' ELSE 'ok' END AS supply
         FROM bench.topups GROUP BY phase, op
        HAVING bool_or(queued + added < need) OR phase = 'mixed'
        ORDER BY min(at), op"

# ── Mixed ────────────────────────────────────────────────────────────────────
echo
echo "## Mixed: reads and writes together"
k6_table mixed
echo
echo "Nightly jobs ran once mid-way through the mixed phase (under load) and again at the end (idle):"
md -c "SELECT op AS job, round(max(ms) FILTER (WHERE stage = 'nightly_under_load')) AS under_load_ms,
              round(max(ms) FILTER (WHERE stage = 'nightly')) AS idle_ms, bool_and(ok) AS ok
         FROM bench.results WHERE stage IN ('nightly', 'nightly_under_load') GROUP BY op ORDER BY op"

# ── Contention ───────────────────────────────────────────────────────────────
echo
echo "## Contention per phase (sampled every 10 s)"
md -c "WITH m AS (
         SELECT m.*, (SELECT replace(e->>'CPUPerc', '%', '')::numeric FROM jsonb_array_elements(m.docker) e
                       WHERE e->>'Name' = 'supabase_db_shiftopia-bench') AS db_cpu,
                     (SELECT replace(e->>'CPUPerc', '%', '')::numeric FROM jsonb_array_elements(m.docker) e
                       WHERE e->>'Name' = 'supabase_rest_shiftopia-bench') AS rest_cpu
           FROM bench.metrics m WHERE phase NOT IN ('setup', 'between', 'idle'))
       SELECT phase, count(*) AS samples,
              round(avg(conn_active), 1) AS active_avg, max(conn_active) AS active_max, max(idle_in_tx) AS idle_tx_max,
              max(wait_lock) AS lock_wait_max, max(wait_lwlock) AS lwlock_max, max(wait_io) AS io_wait_max,
              max(locks_waiting) AS locks_waiting_max,
              round((max(xact_commit) - min(xact_commit)) / nullif(extract(epoch FROM max(at) - min(at)), 0)) AS commits_per_s,
              round(100.0 * (max(blks_hit) - min(blks_hit))
                    / nullif(max(blks_hit) - min(blks_hit) + max(blks_read) - min(blks_read), 0), 2) AS cache_hit_pct,
              pg_size_pretty(max(temp_bytes) - min(temp_bytes)) AS temp,
              max(deadlocks) - min(deadlocks) AS deadlocks,
              max(pgrst_pool_waiting) AS pool_wait_max, max(pgrst_pool_timeouts) - min(pgrst_pool_timeouts) AS pool_timeouts,
              round(avg(db_cpu)) AS db_cpu_avg, round(max(db_cpu)) AS db_cpu_max, round(avg(rest_cpu)) AS rest_cpu_avg
         FROM m GROUP BY phase ORDER BY min(at)"

# ── Lifecycle, workflows, per-request cost ───────────────────────────────────
echo
echo "## Workflow latency (seeding and soak stages; every call as the real user, via the app's RPCs)"
md -c "SELECT * FROM bench.summary WHERE stage NOT IN (SELECT name FROM bench.phases) ORDER BY stage, op"
echo
echo "### Refusals and errors (all stages)"
md -c "SELECT * FROM bench.failures LIMIT 30"
echo
if [ -f "$OUT/41_soak_verify.txt" ]; then
  echo "## Soak: a cohort's whole life under the cron shift clock"
  echo '```'; cat "$OUT/41_soak_verify.txt"; echo '```'
  echo
fi
echo "## Heaviest statements per phase (pg_stat_statements, reset at each phase start)"
for f in "$OUT"/pgss/*.csv; do
  [ -f "$f" ] || continue
  echo; echo "### $(basename "$f" .csv)"
  head -9 "$f" | csv_md
done
echo
echo "## One request at a time (k6, 1 VU: what a request costs)"
k6_table vu1
echo
echo "## Calendar jobs (idle)"
md -c "SELECT op AS job, ok, round(ms/1000.0, 2) AS seconds, err FROM bench.results WHERE stage = 'nightly' ORDER BY id"

[ "$(cat "$OUT/.acceptance")" = PASSED ]
