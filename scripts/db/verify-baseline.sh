#!/usr/bin/env bash
# Prove that supabase/migrations + supabase/seeds rebuild production.
#
# Starts a throwaway local Supabase from a copy of supabase/, fingerprints every
# app-owned object there and in production (scripts/db/schema-fingerprint.sql),
# and diffs the two. Then compares reference-seed row counts. Exit 0 = match,
# 2 = only function comments/whitespace differ, 1 = a real difference.
# Read-only against production.
#
#   scripts/db/verify-baseline.sh
#   KEEP=1 scripts/db/verify-baseline.sh   # leave the local stack up afterwards
#
# scripts/bench/up.sh reuses this with PROJECT_ID, WORK, EXCLUDE and KEEP set.
#
# Needs Docker, the supabase CLI, and SUPABASE_DB_PASSWORD (env or .env.local).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
# shellcheck source=scripts/db/prod-connection.sh
. scripts/db/prod-connection.sh

PROJECT_ID="${PROJECT_ID:-shiftopia-baseline-verify}"
WORK="${WORK:-$(mktemp -d)}"
EXCLUDE="${EXCLUDE:-studio,imgproxy,mailpit,logflare,vector,edge-runtime,postgres-meta,supavisor,realtime}"
mkdir -p "$WORK/supabase"
cp -R supabase/migrations supabase/seeds supabase/seed.sql supabase/functions "$WORK/supabase/"
sed -E "s/^project_id = .*/project_id = \"$PROJECT_ID\"/" supabase/config.toml > "$WORK/supabase/config.toml"

cleanup() {
  if [ -z "${KEEP:-}" ]; then
    supabase stop --workdir "$WORK" --no-backup >/dev/null 2>&1 || true
    rm -rf "$WORK"
  else
    echo "Local stack left running: supabase stop --workdir $WORK --no-backup"
  fi
}
trap cleanup EXIT

echo "Starting a throwaway local Supabase ($PROJECT_ID) — applies every migration and seed…"
supabase start --workdir "$WORK" -x "$EXCLUDE"

local_psql() {
  docker exec -i "supabase_db_$PROJECT_ID" psql -U postgres -d postgres -X -At -v ON_ERROR_STOP=1 "$@"
}

echo "Fingerprinting local and production…"
# Differences listed in fingerprint-equivalent.tsv (both hashes must match) are
# proven-equivalent re-deparses and pass. A function differing only in comments
# is COMMENT_ONLY_DRIFT (exit 2): still a failure here, so CI stays strict, but
# scripts/bench/up.sh accepts it. The verdict word is in $WORK/schema-status.
fingerprint=0
scripts/db/fingerprint-compare.sh "supabase_db_$PROJECT_ID" "$WORK" || fingerprint=$?
case "$fingerprint" in
  0) status=0 ;;
  2) status=2 ;;
  *) status=1 ;;
esac

# Every table the reference seed covers must hold exactly production's rows.
count_sql="$(sed -n -E 's/^-- ([a-z_]+\.[a-z_]+)$/select '"'"'\1'"'"', count(*) from \1 union all/p' supabase/seeds/reference.sql | sed '$ s/ union all$//')"
if [ -n "$count_sql" ]; then
  local_psql -c "$count_sql order by 1" > "$WORK/local.counts"
  prod_psql  -c "$count_sql order by 1" > "$WORK/prod.counts"
  if diff "$WORK/prod.counts" "$WORK/local.counts" > "$WORK/counts.diff"; then
    echo "  reference data: identical ($(wc -l < "$WORK/prod.counts" | tr -d ' ') tables)"
  else
    echo "  reference data: DIFFERS (< production, > local)"
    sed 's/^/    /' "$WORK/counts.diff"
    status=1
  fi
fi

exit "$status"
