## graphify

This project has a knowledge graph at graphify-out/ covering code, SQL migrations, docs and memory.
How to maintain or repair the graph is in docs/operations/graphify.md. Read it only when changing the graph.

Look things up in tiers, and stop at the first tier that answers the question:
- T0 `graphify-out/wiki/index.md` (~5k tok) — community map, the entry point.
- T1 one `graphify-out/wiki/<Community>.md` (~1k tok) — one subsystem.
- T2 `python3 scripts/graphify/ask.py <mode> <arg>` (~0.3–0.9k tok) — `brief` (start here), `impact`, `surface`, `owns`, `warnings`, `docs`.
- T3 raw source — only the files T2 named.

Never read `graphify-out/GRAPH_REPORT.md` (~37k tok) or `graph.json` (~3.9M tok) into context.
For cross-module questions use `ask.py`, not `graphify query`, which drifts into the UI god nodes.

Workflow:
- Use the graph before a broad grep when the task touches interconnected or unfamiliar code. Skip it for trivial edits.
- Before changing shared code or a DB object, run `ask.py impact` or `brief`.
- The graph is not proof. TS edges are only ~30–45% complete, so finish any negative finding with a targeted grep. If graphify fails, say so and read the source instead.
- After changing code, refresh with `scripts/graphify/refresh.sh`. Never use bare `graphify update .`, which wipes the DB layer.
- For substantial tasks, report what the graph showed, what changed, the impact, the checks run with their results, and the remaining risk.
