#!/usr/bin/env bash
# Compare a local database's schema with production's, object by object.
#
#   scripts/db/fingerprint-compare.sh <local db container> <work dir>
#
# Fingerprints both (scripts/db/schema-fingerprint.sql), fetches the full
# definition of any function whose hash differs, and classifies the result
# (scripts/db/fingerprint_compare.py). Writes the verdict to <work dir>/schema-status
# and exits with it:
#   0 MATCH               every object matches (or is a known-equivalent re-deparse)
#   2 COMMENT_ONLY_DRIFT  only function comments/whitespace differ (listed)
#   1 MISMATCH            a real difference (listed, with a diff excerpt)
#   3 NOT_CHECKED         production or the local database could not be read
# Read-only against both. Used by scripts/db/verify-baseline.sh and scripts/bench/run.sh.
# IGNORE_SCHEMA=<name> leaves that schema out of the LOCAL fingerprint only (the
# bench's own `bench` schema); production is always fingerprinted in full.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
CONTAINER="${1:?local db container}"
WORK="${2:?work dir}"
mkdir -p "$WORK"

verdict() {  # verdict <code>
  local word
  case "$1" in 0) word=MATCH ;; 2) word=COMMENT_ONLY_DRIFT ;; 3) word=NOT_CHECKED ;; *) word=MISMATCH ;; esac
  echo "$word" > "$WORK/schema-status"
  exit "$1"
}

# prod-connection.sh exits on bad credentials; try it in a subshell first.
if ! ( . scripts/db/prod-connection.sh ) > "$WORK/prod-connection.log" 2>&1; then
  sed 's/^/  /' "$WORK/prod-connection.log" >&2
  echo "  schema: NOT_CHECKED (production unreachable)" >&2
  verdict 3
fi
# shellcheck source=scripts/db/prod-connection.sh
. scripts/db/prod-connection.sh

local_psql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -X -At -v ON_ERROR_STOP=1 "$@"
}

if ! local_psql -v ignore_schema="${IGNORE_SCHEMA:-}" -f - < scripts/db/schema-fingerprint.sql > "$WORK/local.txt" \
   || ! prod_psql -f - < scripts/db/schema-fingerprint.sql > "$WORK/prod.txt"; then
  echo "  schema: NOT_CHECKED (fingerprint query failed)" >&2
  verdict 3
fi

EQUIV=scripts/db/fingerprint-equivalent.tsv
python3 scripts/db/fingerprint_compare.py names "$WORK/prod.txt" "$WORK/local.txt" "$EQUIV" > "$WORK/changed-functions.txt"
: > "$WORK/prod-defs.tsv"; : > "$WORK/local-defs.tsv"
if [ -s "$WORK/changed-functions.txt" ]; then
  python3 scripts/db/fingerprint_compare.py defs-sql "$WORK/changed-functions.txt" > "$WORK/defs.sql"
  local_psql -F $'\t' -f - < "$WORK/defs.sql" > "$WORK/local-defs.tsv" || : > "$WORK/local-defs.tsv"
  prod_psql  -F $'\t' -f - < "$WORK/defs.sql" > "$WORK/prod-defs.tsv"  || : > "$WORK/prod-defs.tsv"
fi

python3 scripts/db/fingerprint_compare.py classify "$WORK/prod.txt" "$WORK/local.txt" "$EQUIV" \
  "$WORK/prod-defs.tsv" "$WORK/local-defs.tsv"
verdict "$?"
