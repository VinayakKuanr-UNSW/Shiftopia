"""Compare two schema fingerprints (scripts/db/schema-fingerprint.sql output).

Used by scripts/db/fingerprint-compare.sh, in three steps:

  names    PROD LOCAL EQUIV
      print the functions whose definitions differ (present on both sides)
  defs-sql NAMES
      print a query returning name <TAB> base64(pg_get_functiondef) for them
  classify PROD LOCAL EQUIV PROD_DEFS LOCAL_DEFS
      print the verdict and exit 0 MATCH, 2 COMMENT_ONLY_DRIFT, 1 MISMATCH

A difference is accepted as known-equivalent when both hashes match a line in
EQUIV (fingerprint-equivalent.tsv). A function whose definitions differ only in
comments or whitespace outside literals (sql_lexer) is COMMENT_ONLY_DRIFT.
Anything else - including a function whose definition could not be fetched or
lexed - is a MISMATCH.
"""
import base64
import difflib
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from sql_lexer import comment_only_difference  # noqa: E402

Key = tuple[str, str]

MATCH, MISMATCH, COMMENT_ONLY = 0, 1, 2


def load_fingerprint(path: str) -> dict[Key, str]:
    with open(path) as f:
        rows = (line.rstrip("\n").split("\t") for line in f if line.strip())
        return {(kind, name): digest for kind, name, digest in rows}


def load_equivalent(path: str) -> set[tuple[str, str, str, str]]:
    with open(path) as f:
        fields = (line.rstrip("\n").split("\t") for line in f)
        return {tuple(f[:4]) for f in fields if len(f) >= 4 and not f[0].startswith("#")}


def load_defs(path: str) -> dict[str, str]:
    defs: dict[str, str] = {}
    with open(path) as f:
        for line in f:
            if line.strip():
                name, encoded = line.rstrip("\n").split("\t", 1)
                defs[name] = base64.b64decode(encoded).decode("utf-8")
    return defs


def differences(prod: dict[Key, str], local: dict[Key, str],
                equivalent: set[tuple[str, str, str, str]]) -> tuple[list[tuple[Key, str]], int]:
    """(key, reason) for every unaccepted difference, and the accepted count."""
    found, accepted = [], 0
    for key in sorted(prod.keys() | local.keys()):
        p, loc = prod.get(key), local.get(key)
        if p == loc:
            continue
        if (key[0], key[1], p, loc) in equivalent:
            accepted += 1
            continue
        reason = "missing locally" if loc is None else "missing in production" if p is None else "differs"
        found.append((key, reason))
    return found, accepted


def changed_functions(found: list[tuple[Key, str]]) -> list[str]:
    return [key[1] for key, reason in found if key[0] == "function" and reason == "differs"]


def defs_sql(names: list[str]) -> str:
    quoted = ",\n  ".join("'" + n.replace("'", "''") + "'" for n in names)
    return (
        "SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',\n"
        "       replace(encode(convert_to(pg_get_functiondef(p.oid), 'UTF8'), 'base64'), E'\\n', '')\n"
        "  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace\n"
        " WHERE n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'\n"
        f" IN (\n  {quoted}\n);\n"
    )


def excerpt(prod_def: str, local_def: str, limit: int = 12) -> list[str]:
    diff = difflib.unified_diff(prod_def.splitlines(), local_def.splitlines(),
                                "production", "local", lineterm="", n=0)
    lines = [line for line in diff if not line.startswith(("---", "+++"))]
    shown = ["        " + line[:140] for line in lines[:limit]]
    if len(lines) > limit:
        shown.append(f"        … {len(lines) - limit} more diff line(s)")
    return shown


def classify(prod: dict[Key, str], local: dict[Key, str], equivalent: set[tuple[str, str, str, str]],
             prod_defs: dict[str, str], local_defs: dict[str, str]) -> int:
    found, accepted = differences(prod, local, equivalent)
    comment_only, real = [], []
    for key, reason in found:
        name = key[1]
        if key[0] == "function" and reason == "differs" and name in prod_defs and name in local_defs \
                and comment_only_difference(prod_defs[name], local_defs[name]):
            comment_only.append(key)
        else:
            real.append((key, reason))

    if real:
        print(f"  schema: MISMATCH - {len(real)} object(s) differ from production:")
        for (kind, name), reason in real:
            print(f"    {kind:<20} {name}  ({reason})")
            if kind == "function" and name in prod_defs and name in local_defs:
                print("\n".join(excerpt(prod_defs[name], local_defs[name])))
    if comment_only:
        print(f"  schema: {len(comment_only)} function(s) differ from production ONLY in comments/whitespace:")
        for kind, name in comment_only:
            print(f"    {kind:<20} {name}")
    if real:
        return MISMATCH
    if comment_only:
        print(f"  schema: COMMENT_ONLY_DRIFT ({len(prod)} objects; {accepted} known-equivalent re-deparses)")
        return COMMENT_ONLY
    print(f"  schema: MATCH ({len(prod)} objects; {accepted} known-equivalent re-deparses)")
    return MATCH


def main(argv: list[str]) -> int:
    command = argv[1] if len(argv) > 1 else ""
    if command == "names" and len(argv) == 5:
        found, _ = differences(load_fingerprint(argv[2]), load_fingerprint(argv[3]), load_equivalent(argv[4]))
        print("\n".join(changed_functions(found)))
        return 0
    if command == "defs-sql" and len(argv) == 3:
        with open(argv[2]) as f:
            names = [line.strip() for line in f if line.strip()]
        print(defs_sql(names))
        return 0
    if command == "classify" and len(argv) == 7:
        return classify(load_fingerprint(argv[2]), load_fingerprint(argv[3]), load_equivalent(argv[4]),
                        load_defs(argv[5]), load_defs(argv[6]))
    print(__doc__, file=sys.stderr)
    return 64


if __name__ == "__main__":
    sys.exit(main(sys.argv))
