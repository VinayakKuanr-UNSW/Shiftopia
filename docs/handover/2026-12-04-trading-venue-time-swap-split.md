# Handover: venue time V7, trading clean-up, swap-page split (2026-12-04)

Context for a fresh Claude session. Everything below is **merged, applied and
deployed**; nothing is in flight. Read the "Open items" section to pick the next
job.

## 1. State right now

- `main` = `1e61daa8` (merge of #92). Main CI + Vercel deploy green for every
  merge below. The main checkout is clean and on `main`.
- Supabase (the DEV project, the only database; no local DB) has every
  migration in `main` applied, last one `20261204120000`.
- Worktrees: only ones that are **not ours** remain (`wt-bidding` from another
  Claude session; two under `~/.gemini/antigravity/worktrees/`). Leave them.
- Every deleted branch/stash SHA is in
  `~/.claude/projects/-Users-vinayakkuanr-Documents-Superman-ULTIMATE/memory/deleted-refs-2026-12-04.txt`.

## 2. What shipped this session

| PR | What | DB |
|---|---|---|
| #89 | **Venue time V7**: 25 SQL functions stopped hard-coding `'Australia/Sydney'`; they read the venue's zone. Regenerated from live `pg_get_functiondef`, not the stale `archive/d1-sqltime` draft. Test `supabase/tests/time/02_venue_time_everywhere.sql` (skips the CI-only `_t_*` fixture helpers). Flag #24. | `20261204100000` |
| #90 | **Flag #26**: `process_shift_timers` failed every run since 2026-11-30 (4,776 failures) because one UPDATE cancelling all kickoff drafts hit full-time drafts, which `fn_full_time_shift_rules` refuses. The timer now sets `app.ft_cancel_reason = 'internal_cancel'` around its two kickoff-cancel UPDATEs. Test `supabase/tests/process_shift_timers_ft_draft_kickoff.sql`. | `20261204110000` |
| #91 | **Trading clean-up**: `trading_t1`–`t5` build their own fixture (`supabase/tests/trading_fixture.sql`, a `pg_temp` function) and run in CI via `tests/integration/flows/trading.int.test.ts` (flag #22). Dropped the unused `shift_swaps.manager_approved` column and the dead `priority` field in `swap.types.ts`. | `20261204120000` |
| #92 | **Swap pages split** below 800 lines (Employee 1,689 → 453, Manager 1,214 → 395) into `swapping/ui/components/employee-swaps/`, `.../manager-swaps/`, `swapping/ui/swap-timing.ts`, `swapping/model/manager-swap-view.ts`. Markup moved verbatim; a DOM-dump harness proved 72 states byte-identical. | none |

Also done (no PR): Android Gradle build fixed (an iCloud `" 2"` resource copy
deleted; `capacitor.build.gradle` back to Java 21); the IDE's Java extension
told to ignore `.claude/worktrees/**` (local `.vscode/settings.json`); 74
merged remote branches deleted (`archive/*` kept); MEMORY.md compacted.

## 3. Open items (pick from here)

From `docs/things-we-flag.md`:

- **#15: now actionable.** PR #86 is merged and deployed, so the client no longer
  sends `p_user_id`. Drop `sm_select_bid_winner(uuid, uuid, uuid)`, recreate it as
  `(uuid, uuid)`, re-grant `authenticated` + `service_role`, and update
  `supabase/tests/bidding_b1_integrity.sql` to the 2-argument call. Grep the
  client and edge functions for any remaining 3-argument caller first.
- **#27: design call for the user.** The manager swap cards
  (`manager-swaps/ManagerSwapCards.tsx`) break the card contract (`font-black`,
  `backdrop-blur-md`, hover lift, `hover:shadow-2xl`). They're listed in
  `KNOWN_OFFENDERS` in `core/ui/layout/__tests__/cardContract.test.ts`. **Do not
  restyle without the user's say-so.** If they agree, restyle and remove the
  exception.
- **#25: decision.** Local branch `agent/e2-orgtree` (local only, not on origin)
  holds an unapplied draft `20261128071801_retire_hr_department_mirrors.sql`.
  Ask whether the hr department mirrors still need retiring; if not, delete the
  branch (log its SHA in the deleted-refs file first).
- **#14**: `supabase/tests/shift_creates_timesheet_and_billable.sql` edits a
  Published copy, which `fn_shift_published_frozen` refuses. Rewrite its edit
  step (unpublish → edit → republish).
- #2 (iCloud `dist/` copies; `rm -rf dist` before building) and #3 (template
  undo keeps subgroups) are known/by design.

## 4. How the user wants work done (memory has the detail)

- **Merge once CI is green**: confirm `headRefOid` equals local, then
  `gh pr merge N --merge --match-head-commit <sha>`. Never merge red.
- **One feature = one branch**, local gates first (`npx tsc -p tsconfig.app.json
  --noEmit`, `npm run verify`), then one apply → PR → CI → merge.
- **Migrations**: generate from the live definition, hash-check before, byte-
  compare after, and the version must **sort after** every migration that
  redefines the same object. Apply by hand (BEGIN; file; INSERT into
  `supabase_migrations.schema_migrations`; COMMIT) via `prod_psql` from the main
  checkout: `( cd <repo> && . scripts/db/prod-connection.sh && prod_psql < file )`.
  Never `supabase db push`.
- **Fix or flag**: fix bugs you find in place, or add a row to
  `docs/things-we-flag.md`.
- **Never restyle the user's designs**; never `npx playwright install` without
  asking; no `--no-verify`; never `git stash` to test old code (use a temporary
  worktree or `git show`).
- GateGuard denies the first edit of each file until you state importers, API,
  data and the user's verbatim instruction. That's expected; state them and retry.

## 5. Useful tooling

- Screenshots: cached headless Chromium (memory `headless-screenshots`).
  Employee login `test1@test.com`/`test1`, manager `test146@test.com`/`test146`.
  Dev has **no swaps** right now, so swap pages show empty states.
- For a "no visual change" refactor, the DOM-dump harness method is in memory
  `card-contract-scans-by-filename`.
- Navigate with graphify first: `python3 scripts/graphify/ask.py brief <entity>`.
