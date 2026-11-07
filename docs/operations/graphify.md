# Knowledge graph (graphify): how it works and how to maintain it

The everyday rules (retrieval tiers, `ask.py`, refresh after changing code) are in the root `CLAUDE.md`. This page holds the detail behind them: read it when changing, refreshing or repairing the graph, or when a query returns something surprising.

## `ask.py` modes

For cross-module questions use TYPED traversal, not generic BFS. `graphify query` is undirected and depth-2 from any node lands in the god nodes (`cn()` has 283 edges, `Button` 169), so it spends its whole budget on UI primitives. Use instead:

- `python3 scripts/graphify/ask.py brief <entity>`     — START HERE. All four layers at once (~450 tok): definition, callers, guards, recorded landmines, doc sections
- `python3 scripts/graphify/ask.py impact <table|fn>`  — who breaks if this DB object changes
- `python3 scripts/graphify/ask.py surface <path frag>` — which DB objects a module touches
- `python3 scripts/graphify/ask.py owns <table|fn>`     — which migrations define it (+ RLS/triggers)
- `python3 scripts/graphify/ask.py warnings <frag>`     — recorded landmines attached to that entity
- `python3 scripts/graphify/ask.py docs <frag>`         — the doc SECTIONS (file#line) that explain it

`graphify path "A" "B"` and `graphify explain "X"` remain fine for single-node questions.

`GRAPH_REPORT.md` (~37k tokens, 579 communities) is worth reading only when you genuinely need global god-node/cohesion statistics. Query `graph.json` with a script, never by reading it.

## Layers and refresh

The graph spans FOUR layers: TS/Python (AST), the SQL migrations (`sql_layer.py`), documentation sections bound to the entities they describe (`docs_layer.py`), and institutional memory (`memory_layer.py`). `graphify update .` refreshes only the first and wipes the DB nodes from `graph.json` — so ALWAYS refresh with `scripts/graphify/refresh.sh` (update → sql → merge → docs → memory → merge-from-pure-AST → check; docs/memory read DB nodes from the merged `graph.json`, and the final merge must start from the saved AST graph or the previous run's doc edges survive).

- Two identical refreshes must produce identical graphs — if they don't, something is order-dependent.
- `supabase/migrations*` is in `.graphifyignore` on purpose: newer graphify parses `.sql` into disconnected stubs that duplicate `sql_layer.py`.
- The layer scripts import `graphify`, so they need graphify's interpreter, not system `python3` (`refresh.sh` resolves it).
- The post-commit hook runs `refresh.sh` in the background; result in `graphify-out/.last_check.txt`. Check it before trusting a negative result.

## Integrity check

`python3 scripts/graphify/check.py` asserts the graph is intact (all four layers present, no dangling edges, no dedup drift in provenance). The post-commit hook runs it; run it yourself if a query returns something surprising.

NEVER rebuild with graphify's default label dedup. It merges nodes by normalised label + fuzzy match, which collapses every `index.ts`/`Props`/`handler` in a 1,100-file codebase into one node with wrong provenance. `merge_layers.py` uses exact-ID dedup only.

Never invent graph results or CLI flags (check `--help`).

## Semantic layer (opt-in)

The semantic layer (`semantic_layer.py`, or `graphify extract docs --backend gemini`) is OPT-IN and deliberately NOT in the post-commit hook: it costs money and hits the Gemini free-tier 250k-input-tokens/minute cap unless run with `--max-concurrency 1`. Measured ROI on this repo was poor — $0.28 and ~9 min bought 13 genuinely-new-type edges plus 26 concept/rationale nodes, against 1,624 edges that `docs_layer.py` derives for free in 2.4s. graphify also DROPS the doc→code edges the model finds when extraction is scoped to `docs/` ("out-of-scope item(s) attributed to N file(s) not dispatched"), and those are the edges `docs_layer.py` already produces deterministically. Re-run it only when you specifically want concept/rationale nodes.
