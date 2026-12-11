# Shift Card Consolidation — Phased Plan

**Status:** PROPOSED (2026-12-11) · not started
**Goal:** one shift card the whole app shares. One data model, one set of parts,
three levels of detail. Today there are eight live designs plus one dead one.
**DB changes:** none.

---

## 1. Why

Every page that shows a shift builds its own card from its own data shape, so
the pages disagree about the same shift. Each disagreement below was a real bug:

- clock-in shown as `00:25` on the roster planner and `10:25` on My Roster,
  because three local formatters gave three different answers;
- the **Topped Up to Min** badge never rendered on the roster planner, because
  its adapter dropped the floor flags;
- "net length" meant billable net on Timesheets, the raw column on the planner
  and scheduled net on My Roster;
- every bid and swap card was priced at a flat default rate;
- the closing midnight read `00:00` / `12:00 AM` until 39 label sites were
  fixed one by one (flag #66).

Sharing one *component* did not prevent any of these. `SharedShiftCard` is
already shared by about 15 surfaces, but each caller converts the row its own
way. **The fix is a shared data model first; the shared visuals come second.**

### What NOT to build

Not one card with every detail and a flag for each one. `SharedShiftCard` is
that design already: 1,127 lines, 52 props, 11 of them only show, hide or
re-lay out parts, and a second, separate layout inside it (`default`/`nested`).
The flag combinations go untested, and a small grid tile would mount the whole
payroll/compliance card to print "09:00–17:00 · Bar".

### Target shape

```
src/modules/<location — decision D6>/shift-card/
  model.ts          ShiftCardModel + toShiftCardModel.from*(): THE conversion
  parts/            TimeRange, RoleHeading, IdentityGrid, BreaksLine, NetHours,
                    GroupAccent, LifecycleBadge, PayLine, ComplianceBadges, …
  ShiftTile.tsx     a shift on a time grid
  ShiftSummary.tsx  a shift in a list (scan / pick / tap)
  ShiftDetail.tsx   one shift, everything (today's timecard)
  index.tsx         <ShiftCard density="tile" | "summary" | "detail" model={…} />
```

Desktop vs mobile is **not** a fourth design. A page picks a density for its
space (desktop grids use tiles; mobile swaps grids for lists and uses summaries),
and Detail lays itself out by width (`stack` narrow, `columns` wide; already built).

---

## 2. Today: every surface

| Surface | Route | Design today | Source type | Target |
|---|---|---|---|---|
| [GroupModeView](../../src/modules/rosters/ui/modes/GroupModeView.tsx) | /rosters | SmartShiftCard compact | `Shift` | Tile |
| [PeopleModeGrid](../../src/modules/rosters/ui/modes/PeopleModeGrid.tsx) | /rosters | SmartShiftCard compact | `Shift` | Tile |
| [RolesModeView](../../src/modules/rosters/ui/modes/RolesModeView.tsx) | /rosters | SmartShiftCard compact | `Shift` | Tile |
| [EventsModeView](../../src/modules/rosters/ui/modes/EventsModeView.tsx) | /rosters | SmartShiftCard compact | `Shift` | Tile |
| [DrillDownPanel](../../src/modules/rosters/ui/components/DrillDownPanel.tsx) | /rosters | SmartShiftCard comfortable → timecard | `Shift` | Detail |
| [UnfilledShiftsPanel](../../src/modules/rosters/ui/modes/UnfilledShiftsPanel.tsx) | /rosters | own `ShiftCard` (line 136) | `UnfilledShift` | Summary |
| [ShiftExpandDialog](../../src/modules/rosters/ui/dialogs/ShiftExpandDialog.tsx) | /rosters | timecard (`columns`) | `Shift` | Detail |
| [MyRosterShift](../../src/modules/rosters/ui/my-roster/MyRosterShift.tsx) — grids, desktop month | /my-roster | ShiftPill | `ShiftWithDetails` | Tile |
| [MyRosterShift](../../src/modules/rosters/ui/my-roster/MyRosterShift.tsx) — mobile month | /my-roster | SharedShiftCard `nested` | `ShiftWithDetails` | Summary |
| [MobileRosterAgendaView](../../src/modules/rosters/ui/my-roster/MobileRosterAgendaView.tsx), [MonthView](../../src/modules/rosters/ui/my-roster/MonthView.tsx) list | /my-roster | MobileShiftCard | `Shift` | Summary |
| [DropShiftDrawer](../../src/modules/rosters/ui/my-roster/DropShiftDrawer.tsx), [CreateSwapRequestModal](../../src/modules/rosters/ui/my-roster/CreateSwapRequestModal.tsx) | /my-roster | MobileShiftCard (on desktop too) | `Shift` | Summary |
| [ShiftDetailsDialog](../../src/modules/rosters/ui/my-roster/ShiftDetailsDialog.tsx), [MyOffersModal](../../src/modules/rosters/ui/my-roster/MyOffersModal.tsx) | /my-roster | timecard | `ShiftWithDetails`, `OfferData` | Detail |
| [TimesheetMobileCard](../../src/modules/timesheets/ui/components/TimesheetMobileCard.tsx) | /timesheet (mobile), /my-attendance | timecard | `TimesheetRow` | Detail |
| [BidOpportunityCard](../../src/modules/planning/bidding/ui/components/BidOpportunityCard.tsx), [BidOpportunityDrawer](../../src/modules/planning/bidding/ui/components/BidOpportunityDrawer.tsx) | /my-bids | timecard | bid opportunity | Detail (D4) |
| [OpenBidsView/ShiftCard](../../src/modules/planning/bidding/ui/views/OpenBidsView/ShiftCard.tsx) | /management/bids | timecard | `ManagerBidShift` | Detail |
| [EmployeeSwapCards](../../src/modules/planning/swapping/ui/components/employee-swaps/EmployeeSwapCards.tsx) | /my-swaps | timecard ×3, `default` ×1 | swap shift | Detail (D5) |
| [SwapDetailDrawer](../../src/modules/planning/swapping/ui/components/employee-swaps/SwapDetailDrawer.tsx), [UnifiedSwapModal](../../src/modules/planning/swapping/ui/components/UnifiedSwapModal.tsx) | /my-swaps | timecard | swap shift | Detail |
| [SwapComparison](../../src/modules/planning/swapping/ui/components/manager-swaps/SwapComparison.tsx) | /management/swaps | timecard | `SwapRequestManagement` | Detail |
| [TemplateEditor](../../src/modules/templates/ui/components/TemplateEditor.tsx) | /templates | [templates ShiftCard](../../src/modules/templates/ui/components/ShiftCard.tsx) | `TemplateShift` (no date) | Summary |
| — | — | SmartShiftCard `detailed` | — | **Delete** (unreachable: no caller passes `cardVariant="detailed"`) |

Not cards; out of scope: the desktop timesheet table, the bids table view
(`BidOpportunityListItem`), and the shift rows inside leave dialogs, the payroll
ledger and team availability.

Card code today: 2,907 lines across six files (`SharedShiftCard` 1,127,
`SmartShiftCard` 861, `UnfilledShiftsPanel` 355, templates `ShiftCard` 215,
`MobileShiftCard` 211, `ShiftPill` 138).

---

## 3. Decisions needed (from the product owner)

Nothing is restyled without an explicit pick. Phase 3 brings side-by-side
screenshots at desktop and mobile widths for each.

| # | Decision | Recommendation |
|---|---|---|
| D1 | **Tile look:** `ShiftPill` (My Roster) or the planner's compact tile? | Decide from screenshots. Either way the planner keeps its manager extras as opt-ins. |
| D2 | **Summary look** | `MobileShiftCard`: it already carries the most fields, and the templates card is nearly identical. |
| D3 | **Detail look** | Unchanged (today's timecard). |
| D4 | **/my-bids card view:** Detail or Summary? | Detail (bids are decided on pay and compliance). |
| D5 | **EmployeeSwapCards' one `default` card** | Detail, like its three siblings (probably a slip). |
| D6 | **Where the folder lives.** ADR-001 forbids module→module imports, but every consumer already imports `core`, and today's card lives in `planning` while `rosters`/`timesheets` import it. | `core/ui/shift-card/` for model types, parts and layouts (pure presentation, no domain imports). The `from*` mappers sit beside it and call the domain helpers through their modules' public `index.ts`. |

---

## 4. Phases

All phases on **one feature branch**. Local gates after every phase:
`npx tsc -p tsconfig.app.json --noEmit`, `npx vitest run`, and the DOM-dump
diff. One CI run and one merge at the end. Commit or park the current
`docs/compliance-module-plans` work before branching.

Each phase leaves the app working and shippable on its own. Phases 0–2 change
**no visuals**; any DOM difference they produce is either a bug fix (listed and
signed off) or a mistake.

### Phase 0 — Safety net (S)

1. **DOM-dump harness** for every surface in §2: render each over fixed
   fixtures and write `document.body.innerHTML` per state. Use the method that
   proved the swap-page split changed nothing:
   - stub framer-motion and heavy children;
   - normalise Radix ids;
   - fake only `Date`.

   Fixtures must cover:
   - a midnight-ending shift, an overnight shift, a DST-day shift;
   - a topped-up-to-minimum timesheet, a casual on a level, a salaried shift;
   - a cancelled shift, a past shift, a locked shift;
   - a shift with no date (template) and one with no assignee.
2. **Planner performance baseline:** mount time and re-render count for a
   week view at the interactive row cap, plus My Roster week. Record the numbers
   in this doc.
3. **Delete dead code:** `SmartShiftCard`'s `DetailedCard` and the
   `cardVariant` prop chain in `PeopleModeGrid`. The dumps must be identical.

**Exit:** baseline dumps committed; perf numbers recorded.

### Phase 1 — One model (M) — no visual change

1. `ShiftCardModel`, the facts any card may show, already resolved:
   - identity: org, dept, sub-dept, group ref and colour, role, employee;
   - timing: date (optional), start, end (wall clock, venue zone), crosses midnight;
   - breaks: paid, unpaid, rostered window;
   - lengths: scheduled net, billable net, `wasToppedUp`, `requiredMinutes`;
   - actuals: clock-in/out, adjusted start/end and their sources, variance reasons;
   - status: lifecycle, past, locked, timesheet status, trade/offer state;
   - pay: employment basis (shift target before profile scalar), level, estimate;
   - compliance-badge inputs.
2. **One mapper per source shape**, all in `model.ts`, all built on the same
   derivation helpers. Mappers: `fromShift`, `fromShiftWithDetails`,
   `fromTimesheetRow`, `fromBidShift`, `fromSwapShift`, `fromOffer`,
   `fromTemplateShift`, `fromUnfilledShift`. Existing helpers are reused, not
   re-written:
   - `formatClockTime`, `formatWindowEnd`;
   - `applyMinEngagementFloor`, `resolveShiftStatus`;
   - the group-tone helper.
3. **Mapper unit tests seeded from the bugs in §1:**
   - a UTC `timestamptz` clock-in shows venue time;
   - `netLength` is billable;
   - the floor flags survive;
   - the end reads `24:00`;
   - pay precedence;
   - a template with no date.

   Each must fail against the old adapter's logic.
4. **Switch every surface** to build its props from a mapper (the card
   components themselves are untouched). Every DOM-dump diff is an adapter that
   was wrong: list it in `docs/things-we-flag.md` and get it signed off.
5. Replace the prop-by-prop greps in
   [`shift-card-contract.test.ts`](../../src/modules/rosters/ui/components/__tests__/shift-card-contract.test.ts)
   with one rule: every surface obtains its card data from `toShiftCardModel`.

**Exit:** no surface converts a row by hand; dumps identical or explained.

### Phase 2 — Shared parts (M) — no visual change

1. Extract each fact's rendering once: `TimeRange`, `RoleHeading`,
   `IdentityGrid`, `BreaksLine`, `NetHours`, `GroupAccent`, `LifecycleBadge`,
   `PayLine`, `TradeLabel`, `EmploymentBadge`, and `ComplianceBadges` (today's
   `ShiftRuleHeader`). A part takes a `size` prop where cards use different type
   sizes today, so this phase reproduces current visuals exactly.
2. Rebuild today's cards from the parts.
3. Guard test: no time formatting, slicing or AM/PM logic outside `parts/`.

**Exit:** every card is parts plus layout; dumps identical.

### Phase 3 — Design review (S) — gate

Screenshots of the candidates for D1–D5 in every context from §2, at 375, 768
and 1440 px, light and dark. **Work stops here until the picks are made.**

### Phase 4 — Summary: 5 → 1 (M)

1. Build `ShiftSummary.tsx` on parts, in the D2 look. It has slots for:
   - actions (the template overflow menu);
   - a drag handle (the unfilled panel);
   - selection.
2. Migrate:
   - the four `MobileShiftCard` callers;
   - the template editor;
   - the unfilled panel;
   - My Roster's mobile-month `nested` card;
   - and D5 if it is "Summary".
3. Port `MobileShiftCard.test`, templates `ShiftCard.test` and
   `ShiftPill.midnight.test` to the new card. Delete the old files.

**Exit:** the user has reviewed the visual diff; the old summary cards are deleted.

### Phase 5 — Tile: 2 → 1 (L) — the risky one

1. Build `ShiftTile.tsx` with two layouts:
   - `fill`: height follows the shift's length (My Roster grids);
   - `fixed`: the planner cell.
2. Manager extras are **opt-in**: assignee, lock, editing presence, overflow
   menu, compliance badges. Today `SmartShiftCard` calls `useShiftPresence` for
   every card it renders; the tile mounts presence only where it is enabled.
   Drag stays in the existing `Draggable*ShiftCard` wrappers.
3. Mapper output is memoised per shift (`useMemo`). The tile is `React.memo`
   with a model-aware equality check; follow the
   [`MyRosterShift.memo`](../../src/modules/rosters/ui/my-roster/__tests__/MyRosterShift.memo.test.tsx)
   pattern.
4. Migrate the four planner modes and My Roster's pill path. Delete `ShiftPill`
   and `SmartShiftCard`; `DrillDownPanel` renders `ShiftDetail` directly.
5. **Perf gate:** mount time and re-render counts no worse than the Phase 0
   baseline.

**Exit:** the perf gate passes; the old tiles are deleted.

### Phase 6 — Detail cleanup (M)

1. `SharedShiftCard` becomes `ShiftDetail.tsx`, built on parts:
   - the `default`/`nested` branch is gone (moved to Summary);
   - its sections split into their own files, keeping each under 800 lines.
2. Replace the four `hide*` booleans and `defaultExpandedSections` with one
   explicit list, e.g. `sections={['scheduled', 'actual', 'payroll', 'variance']}`.
   That turns 11 independent switches into one readable choice.
3. Cut the wrappers down to mapper plus slots: `BidOpportunityCard`, the bids
   `ShiftCard`, `TimesheetMobileCard`, `AttendanceCard`.
4. Migrate the ~15 timecard callers (mechanical, since Phase 1 already gave
   them models).

**Exit:** `SharedShiftCard.tsx` is deleted; dumps match the Phase 3 sign-off.

### Phase 7 — One entry point, guards, docs (S)

1. Consumers import only `<ShiftCard density model … />` from the folder's
   `index.tsx`; the layouts are private.
2. Guards:
   - no component outside the folder named `*ShiftCard` or `ShiftPill`;
   - every `<ShiftCard>` gets a model from `toShiftCardModel`;
   - extend [`cardContract.test.ts`](../../src/modules/core/ui/layout/__tests__/cardContract.test.ts)
     to scan the folder (it only scans `*Card(s).tsx` filenames, so `ShiftTile`,
     `ShiftSummary` and `ShiftDetail` would otherwise escape it).
3. Write a module doc for the card, add flag rows, and mark this plan COMPLETE.

---

## 5. Risks

| Risk | Mitigation |
|---|---|
| Adapter logic carries hidden rules (pay precedence, EBA floor) that a mapper drops | Phase 1 mapper tests are seeded from past bugs, and each must fail on old logic. DOM dumps catch the rest. |
| Planner gets slower | Phase 0 baseline, Phase 5 gate, opt-in manager extras, memoised models. |
| Restyle without consent | Phases 0–2 are pixel-neutral by construction; Phase 3 is a hard gate. |
| Big-bang merge | Every phase is shippable alone; the order (model → parts → summary → tile → detail) puts the riskiest step after the cheap wins. |
| Source-reading guards match comments | Strip comments first, as the existing guards do. |

## 6. Size

| Phase | Size | Changes visuals? |
|---|---|---|
| 0 Safety net | S | No |
| 1 One model | M | No (bug-fix diffs only, signed off) |
| 2 Shared parts | M | No |
| 3 Design review | S | — (gate) |
| 4 Summary | M | Yes, per D2 |
| 5 Tile | L | Yes, per D1 |
| 6 Detail | M | No (beyond D4/D5) |
| 7 Entry point | S | No |

Phases 0–2 are worth doing even if 4–7 never happen: they end the "same shift,
different numbers" bug class on their own.
