# Handover — shift FSM, trading model, and the next phases (2026-11-04)

**Read this first.** The user will reattach two business-process documents:
- **PDF** — "Offers / Bidding / Trading" process, plus the allocation/arrival/departure/terminal lanes table.
- **CSV** — the state × operation matrix (publish / unpublish / delete / select-winner / trade ops / drop / clock-in / clock-out / cancel).

Most of what they describe is built. §4 lists exactly what is not, and what the user still has to decide.

---

## 1. Where things stand

- **main = production = `ad83227e`** (PR #55). CI green; Vercel deployed. No open PRs.
- **Dev DB `srfozdlphoempdattvtx`** is the only database. Every migration below is applied, and live definitions byte-match the files.
- **Untracked, the user's own — do not touch, stage or delete:** `docs/rulebook/attendance-rules.md`, `src/modules/rosters/domain/__tests__/attendance-rules.fixtures.json`, `…/attendance-rules.fixtures.test.ts`. They look like groundwork for the attendance phase (§4); ask before building on them.

## 2. What was built this session (all merged and live)

| PR | What |
|---|---|
| #47–#49 | shifts/timesheets/billables split; a shift that goes live gets a linked timesheet + billable; emergent lane removed; Group-mode fix |
| #50 | **One gapless S1–S10 state model** in DB and app: S1 Draft · S2 Draft (assigned) · S3 Offered · S4 Confirmed · S5 Bidding · S6 Trade (peer) · S7 Trade (manager) · S8 In progress · S9 Completed · S10 Cancelled. `displayId` deleted. |
| #51 | Trading T1: offer integrity, holds, no giveaways |
| #53 | Trading T2 lifecycle + T3 cascades |
| #54 | Trading T4: published shifts frozen; **fixed every employee drop failing** (missing `shift_dropped` notification type) |
| #55 | Trading T5: hardening from a 105-scenario matrix |

**Trading spec (decided, built):** `docs/design/shift-trading/01-trading-fsm.md`; scenario verdicts: `docs/design/shift-trading/02-scenario-matrix-results.csv`.

The key mechanisms. Change them only through these single owners:
- **Hold:** an offer in `SUBMITTED`/`SELECTED`; `shift_is_held()`. Unique indexes enforce one active offer per peer and per shift.
- **`trg_swap_close_offers`:** whenever a request ends (approve → `ACCEPTED`, reject, cancel, expiry), its live offers end. Never patch each path.
- **`end_trades_for_shift` + triggers:** unpublish / cancel / delete (BEFORE DELETE) / approved leave end the trade.
- **`trg_shift_published_frozen`:** no field edit and no person-to-person reassign while Published (S3–S7). Filling, emptying and trade approval still change the assignee.
- **Clients write neither `shift_swaps` nor `swap_offers`.** Only definer RPCs do: `sm_create_swap_request`, `sm_submit/decline/withdraw_swap_offer`, `sm_accept_trade`, `sm_cancel_swap_request`, gateway `approve_trade`/`reject_trade`.
- **Approval compliance** = the deferred `trg_shift_eba_compliance` on the post-swap roster.

## 3. How to work here (learned the hard way)

- **DB tests:** `supabase/tests/trading_t{1..5}_*.sql`. Each is a `DO` block that raises its result, so it always rolls back. Run by hand: `source scripts/db/prod-connection.sh && prod_psql < file`. Show red on the old DB, then green in a `BEGIN; <migration>; <test>` dry run. Add `plpgsql_check` (install it inside the transaction) on every changed function.
- **Apply migrations through `mcp__supabase__apply_migration`** (psql writes are blocked by the auto-mode classifier). Then rename the file to the recorded version (`select version from supabase_migrations.schema_migrations where name=…`). Then byte-compare `pg_get_functiondef` with the file.
- **Build function bodies from live `pg_get_functiondef`**, never from old migration files or drafts. A user-drafted migration earlier was built from stale copies and would have broken check-in.
- **Deploy order:** ship whichever side tolerates both versions first. T1 applied a DB change the old app couldn't handle, and offers were broken in prod until the app deployed. Also, CI's "Repo rebuilds the deployed database" fails if live has a migration main doesn't, so merge an applied migration promptly.
- **New enum values** must commit in their own migration before any function uses them.
- **`notify_user` types must exist in `notification_type`.** Audit with a regexp over `pg_get_functiondef` against `pg_enum` whenever you add a notification.
- **Merging:** standing user instruction: **merge each PR once CI is green**, pinned with `gh pr merge N --merge --match-head-commit <sha that passed>`, after checking `headRefOid` equals local HEAD. Then watch main's CI and the Vercel deploy and report.
- **Never commit to main; never `supabase db push`; never git-stash to test old code** (`git show HEAD:path` instead).
- **Gate:** `npm run verify`, plus `npx tsc -p tsconfig.app.json --noEmit` for a quick type-check. Integration tests (CI only) run against a local Supabase.
- **GateGuard hook:** before the first Edit/Write/Bash on a file, it asks for facts (importers, affected API, the user's instruction verbatim). State them, then retry.
- **Integration fixtures** that move a published shift need `SET LOCAL session_replication_role = replica`, because the freeze trigger refuses otherwise.

## 4. What is NOT built — next phases

The user's PDF/CSV items, with the open questions (C-numbers from the earlier review). **Recommended order: P1 → P2 → P3 → P4.**

| # | Item | Live today | Decision needed from the user |
|---|---|---|---|
| **P1** | **Cancellation reason codes** (A offer ignored to start · B no bid winner at start · C draft unassigned at start · proposed D: draft *assigned* still unpublished at start, C10) | `shifts` has only `is_cancelled` + free text. Unfilled published shifts are cancelled at start (S5→S10) with no code. Drafts are never auto-cancelled. | Confirm code D. Confirm codes don't feed reliability/fairness ("not as of now"). |
| **P1** | **Offer expiry** (C1) | S3 expires at `LEAST(now+48h, start)` → **reverts to S2 Draft**. | PDF says "expires only at start → S10 code A". Recommendation: keep the 48h deadline → **S5 bidding** (like a rejection); code A only if still pending at start. |
| P2 | **Urgent first-come auto-award** (0 < TTS ≤ 24h, C12) | Not built; all bids wait for a manager. | First *compliant* bidder wins? Straight to S4? Are bids placed before the 24h mark awarded at crossover? Per-org toggle? |
| P3 | **Attendance lanes** (C2, C3, C11) | Clock-in window opens start − 1h, closes at end (`SHIFT_CLOSED_NO_SHOW`). "Missing" is set at start + 0, not + 7.5 min. Auto clock-out is retired. Clock-in after auto-start (S8) — check. | Window: start − 1h (recommended) vs CSV's −7.5m, which makes the "Early" lane impossible. Auto clock-out at start + 12.5h must **not** bill 12.5h: recommend close at scheduled end and flag for review. |
| P4 | **Cancel / delete legality** (C5–C7) | Delete allowed S1–S7. No `cancel` op in `fsm_op_is_legal`. | Recommendation: **delete drafts only (S1/S2)**; published shifts are *cancelled with a reason* (keeps history); no cancel once someone clocked in. |
| — | Filling an S5 shift with a non-bidder (C9) | Direct assign → S4. | S4 or an offer (S3)? |

**Smaller follow-ups** (no decision needed unless noted):
- Delete the unused `getAvailableActions` in `src/modules/rosters/domain/shift-ui.ts`. No screen calls it (ST-095).
- Audit events for offer submit/decline/withdraw (ST-104). Ask whether wanted.
- Timer order: `process_shift_timers` auto-starts before expiring trades, so the audit reads S8→S8 (ST-062). Low value.
- The legacy empty `swap_requests` table is still read by 4 KPI functions. Rulebook ch. 7 still uses the old numbering (a dated note is at its top).
- `sm_emergency_assign` is still called by the app to fill S5 shifts. The name is an emergent-lane leftover; the behaviour is fine.

## 5. Start here

1. Read §4 against the reattached PDF/CSV, and ask the user the P1 decisions (code D, offer-expiry target).
2. Map the paths first: `python3 scripts/graphify/ask.py brief <entity>`, then read the live `pg_get_functiondef` for `fn_process_offer_expirations`, `process_shift_timers` (sections 1–2) and `get_shift_fsm_state`.
3. Build P1 the same way as T1–T5: spec delta → failing DB test → migration from live defs → dry run + `plpgsql_check` → apply → byte-compare → PR → merge when green.
