#!/usr/bin/env bash
# Start the scale bench: a local Supabase built from supabase/migrations and
# proven to match production first (scripts/db/verify-baseline.sh). Refuses to
# continue if the schema differs — a bench of stale code measures nothing.
#
#   scripts/bench/up.sh
#   supabase stop --workdir .bench --no-backup   # tear it down
#
# Read-only against production (the fingerprint). Needs Docker, the supabase
# CLI, and SUPABASE_DB_PASSWORD (env or .env.local).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if docker ps --format '{{.Names}}' | grep -q '^supabase_db_shiftopia-bench$'; then
  echo "Bench already running. Tear down first: supabase stop --workdir .bench --no-backup" >&2
  exit 1
fi
rm -rf .bench

# Exit 2 = only function comments differ from production (listed above): the
# bench measures the same code, so it goes ahead; run.sh records the verdict.
rc=0
PROJECT_ID=shiftopia-bench WORK="$ROOT/.bench" KEEP=1 \
EXCLUDE=studio,imgproxy,mailpit,logflare,vector,postgres-meta,supavisor,realtime \
  scripts/db/verify-baseline.sh || rc=$?
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then
  echo "Bench schema differs from production: refusing to bench it." >&2
  exit "$rc"
fi
