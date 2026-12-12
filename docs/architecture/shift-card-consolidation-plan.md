# Shift Card Consolidation — Phased Plan

**Status:** COMPLETE (2026-12-12): Phases 0–7 done on `feat/shift-card-consolidation`. The card is documented in [docs/modules/shift-card.md](../modules/shift-card.md).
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

> **As built (Phase 7):** the folder is `core/ui/shift-card/`, and `index.ts`
> exports the three layouts and their mappers instead of one `<ShiftCard density>`
> switch. Each density takes a different input (plain values for the tile, facts for
> the summary, the full model for the detail), so a switch would only add
> indirection. Phase 7's results give the reasons.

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
| ~~MyRosterShift — mobile month~~ | — | SharedShiftCard `nested` | — | **Deleted** in Phase 1 prep: unreachable (the mobile month renders dots and a MobileShiftCard drawer; every other caller passes `height` or is desktop-only). |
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
| — | — | SmartShiftCard `detailed` | — | **Deleted** in Phase 0 (unreachable: no caller passed `cardVariant="detailed"`) |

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
| D1 | **Tile look:** `ShiftPill` (My Roster) or the planner's compact tile? | Decide from screenshots. Either way the planner keeps its manager extras as opt-ins. **Picked: `ShiftPill`** (Phase 3). |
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

#### Phase 0 results (2026-12-11)

**Dumps.** [`src/test/shift-card-dom/`](../../src/test/shift-card-dom/)
writes 418 `.html` dumps for 36 surface variants under `__dumps__/`, covering
every row of §2. A plain `npx vitest run` fails on any DOM change; refresh with
`npx vitest run src/test/shift-card-dom -u` and review the diff.
[`harness.tsx`](../../src/test/shift-card-dom/harness.tsx) explains the method.

- **Fixtures** ([`fixtures.ts`](../../src/test/shift-card-dom/fixtures.ts)): ten
  cases, one per fixture listed in step 1. The template case is the TemplateEditor's dateless
  shifts.
- **Determinism:** the process zone is pinned to UTC, so a viewer-zone leak
  shows as a wrong time. The dumps are byte-identical with the machine zone set
  to Sydney and to New York.
- **Real mappers** wherever a test can reach them: `useManagerBidShifts`,
  `mapToUIModel`, `projectPeople`, and `getMyOffers` / `getEmployeeShifts` /
  swaps.api over a fake Supabase client.
- **Frozen copies** where the mapping is module-private or inline in a page:
  - the swaps.api mappers;
  - RostersPlannerPage's unfilled adapter;
  - EmployeeBids' `availableShifts`;
  - TimesheetPage's row map;
  - useRosterProjections' re-hydration.

  A Phase 1 swap of these shows up as a dump diff, which is the point.
- **Not covered:**
  - `getShiftsForTimesheet`'s API mapping;
  - MyOffersModal's Accepted / Declined tabs (`getMyOfferHistory`); the same
    item renders them.

**Perf baseline.** [`planner-perf.bench.test.tsx`](../../src/test/shift-card-dom/planner-perf.bench.test.tsx)
is opt-in:

```
SHIFT_CARD_PERF=1 npx vitest run src/test/shift-card-dom/planner-perf.bench.test.tsx
```

Setup:
- one week at `INTERACTIVE_ROW_CAP` (8,000 shifts) over 800 people, 10 roles,
  20 sub-groups and 40 events;
- card renders are counted inside the card's `React.memo`, so a bail-out is not
  counted;
- People mode is virtualised and jsdom has no layout, so the bench renders a
  fixed 10-row window.

Runs on an Apple M4 Pro with Node 24.13 and jsdom. Mount times varied by under
5% across three runs; the render counts are exact.

| Surface | Shifts | Mount | Commits | Cards at mount | Same data again | One shift changed |
|---|---:|---:|---:|---:|---:|---:|
| Planner, Group | 8,000 | 7.2 s | 6 | 8,000 | 8,000 | 8,000 |
| Planner, Roles | 8,000 | 7.2 s | 4 | 8,000 | 8,000 | 8,000 |
| Planner, Events | 8,000 | 0.42 s | 6 | 480 | 480 | 480 |
| Planner, People (10 rows) | 8,000 | 0.19 s | 5 | 100 | 100 | 100 |
| My Roster, week | 28 | 17 ms | 1 | 28 | 0 | 1 |
| My Roster, week: open a shift | 28 | — | — | — | 0 | — |

How to read the table:
- **Planner:** every card renders again whenever its mode re-renders, even when
  the data has not changed. `SmartShiftCard`'s `memo` never holds, so a refetch
  of an unchanged week at the cap re-renders all 8,000 cards.
- **My Roster:** its memo does hold; this row also shows that the counter can
  read zero.
- **Phase 5 gate:** mount no slower, and "same data again" / "one shift
  changed" for the planner modes falling towards 0 / 1.

**Dead code removed; all 418 dumps identical afterwards.**
- `SmartShiftCard`'s `DetailedCard`, the `'detailed'` variant and the imports
  and helpers only it used: 861 → 478 lines.
- `PeopleModeGrid`'s `cardVariant` chain.
- `ShiftRuleHeader`'s `'detailed'` variant: its one caller passed `'compact'`.

**What the dumps show.** Rows 68–72 in
[things-we-flag.md](../things-we-flag.md). Phases 1–2 must fix these
deliberately; each fix is an expected dump diff.
- **#68:** scheduled times show seconds in the drill-down timecard and the
  unfilled panel.
- **#69:** "Topped Up to Min" sits beside a payroll Net that is not topped up.
- **#70:** the unfilled panel measures wall-clock minutes; there is no duration
  for a midnight-ending or overnight shift, and the DST day is wrong.
- **#71:** the bid cards' Net is also wall-clock on the DST day.
- **#72:** the templates `ShiftCard` subscribes to skills and licences and
  discards them.

My Roster's mobile-month card shows the *scheduled* Net (2h) for a topped-up
shift. That is a choice for the Phase 3 design gate, not a bug.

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

#### Phase 1 results (2026-12-11)

- **The model** lives in `src/modules/core/ui/shift-card/` (D6):
  - `model.ts` holds `ShiftCardModel`, `fromShift(row, ctx)`, `fromTimesheetRow(entry)`, `shiftTimes(row)` (scheduled times only, for busy grids) and `toSharedShiftCardProps(model, { dateFormat })`.
  - `useShiftCardModel.ts` wraps `fromShift` in the row's own jurisdiction.
  - Two mappers cover every source: every other surface already held a shift row (bids, swaps and offers spread the row into their view models). The planned `fromBidShift` / `fromSwapShift` / `fromOffer` / `fromTemplateShift` / `fromUnfilledShift` mappers proved unnecessary; the unfilled list keeps a thin `fromUnfilledShift` beside its panel.
- **Every surface switched:**
  - all 15 `<SharedShiftCard>` call sites spread `toSharedShiftCardProps(…)` and set presentation only;
  - SmartShiftCard compact, ShiftPill, MobileShiftCard, the templates `ShiftCard` and the unfilled panel take their times from `shiftTimes`.
- **Guards:**
  - `core/ui/shift-card/__tests__/model.test.ts` pins venue-time clock-ins, dropped seconds, the billable floored net and its flags, 24:00, pay precedence, the template with no date, and the gaps that read `--:--`.
  - `shift-card-contract.test.ts` is now one rule: every card spreads the model and sets no data prop by hand. It absorbs `shared-shift-card-group-source.test.ts`.
- **Dump diffs:** every one is a fix, recorded in `docs/things-we-flag.md`:
  - #68 and #70 Fixed;
  - #71 reworded as an open pay/DB decision (DST-day hours are wall clock in the DB itself);
  - #74–#81 new.
  - The biggest is #74: the EBA payment floor ignored the `FT` / `PT` codes on shifts, so FT shifts were topped up like casual ones.
- **Tiles render identically.** The roster grid, My Roster pills and the template list show no dump diff.

### Phase 2 — Shared parts (M) — no visual change

1. Extract each fact's rendering once: `TimeRange`, `RoleHeading`,
   `IdentityGrid`, `BreaksLine`, `NetHours`, `GroupAccent`, `LifecycleBadge`,
   `PayLine`, `TradeLabel`, `EmploymentBadge`, and `ComplianceBadges` (today's
   `ShiftRuleHeader`). A part takes a `size` prop where cards use different type
   sizes today, so this phase reproduces current visuals exactly.
2. Rebuild today's cards from the parts.
3. Guard test: no time formatting, slicing or AM/PM logic outside `parts/`.

**Exit:** every card is parts plus layout; dumps identical.

#### Phase 2 results (2026-12-12)

- **The parts** live in `src/modules/core/ui/shift-card/parts/`:
  - `format.ts` spells every time, duration, break, role and employment label once: `clockText`, `endClockText`, `timeRangeText`, `grossMinutes`, `formatMins`, `formatSignedMins`, `formatHours`, `breakLedgerText`, `breakSplitText`, `roleDisplayName`, `employmentLabel`.
  - Eleven parts render from it: `TimeRange`, `NetHours`, `BreaksLine`, `PayLine` (+ `PayFloorBadges`), `RoleHeading`, `IdentityGrid`, `GroupAccent`, `TradeLabel`, `EmploymentBadge`, `LifecycleBadge` (was `rosters/ui/components/ShiftStateCircleBadge`) and `ComplianceBadges` (was `ShiftRuleHeader`, plus the timecard's `RulePill`).
- **No `size` prop.** The cards' type classes differ in more than size (weight, case, tracking, colour), so a part renders the fact's text and its own inner markup, and the card passes its classes; where the markup itself differs, the part takes a `variant` (`BreaksLine` `ledger | split`, `TradeLabel` `icon | badge`, `NetHours` `hours | hm`). Phase 3 picks one look per fact; Phases 4–6 then drop the variants that lose.
- **Every card rebuilt:** SharedShiftCard (1,118 → ~1,015 lines; its own time parser and formatters are gone), SmartShiftCard compact, ShiftPill, MobileShiftCard, the templates `ShiftCard`, the unfilled panel's card, and the expand dialog's header line.
- **Guard:** `parts/__tests__/card-formatting-guard.test.ts`: each card imports the parts and none formats a time, slices one, does AM/PM arithmetic, spells `--:--`, rounds with `toFixed` or divides by 60. It fails on all seven files as they stood after Phase 1 (27 lines).
- **Dumps byte-identical:** all 35 surfaces, no dump file changed. The few text changes a fixture does not reach are flag #82.

### Phase 3 — Design review (S) — gate

Screenshots of the candidates for D1–D5 in every context from §2, at 375, 768
and 1440 px, light and dark. **Work stops here until the picks are made.**

#### Phase 3 results (2026-12-12): picks made

- **The board:** `shift-card-board.html` (repo root, served by the dev server,
  not a build input) renders the real cards over the DOM-dump fixtures inside
  frames sized like each surface, with the clock frozen at the fixtures' "now".
  `?theme=light|dark`, `?section=d1`. `node src/test/shift-card-design/shoot.mjs <dir>`
  screenshots every section at 375/768/1440, light and dark. Phases 4–6 re-run it
  to compare against these picks.
- **Picks (product owner, all as recommended):**
  - **D1 Tile = `ShiftPill`'s look.** On My Roster's week grid the planner's
    compact row is a short strip that hides the shift's length; the pill fills
    its slot and shows time, role and group, and in the planner row it shows
    time and role instead of a truncated sub-group. Manager extras stay opt-in.
  - **D2 Summary = `MobileShiftCard`.**
  - **D3 Detail = unchanged** (today's timecard).
  - **D4 /my-bids = Detail.**
  - **D5 = Detail**, like its three siblings.
  - **#69: Net stays worked time; the badge states the paid amount** (e.g.
    "Topped up to 3h" instead of "Topped Up to Min"). Net means worked time on
    every card, so My Roster's mobile-month card keeps its scheduled Net. Done
    in Phase 6 (it lives in `PayFloorBadges`).
- **Still open:** #71 (DST-day hours: wall clock or worked) is a pay decision.
- **Found on the way:** the templates row was unreadable on the light theme
  (flag #83, fixed).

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

#### Phase 4 results (2026-12-12)

- **One summary card:** `core/ui/shift-card/ShiftSummary.tsx`, in My Roster's
  look, over `summary.ts` (`ShiftSummaryFacts`, `summaryFromShift`,
  `summaryFromTemplateShift`). Slots: `actions` (pinned to the corner, clicks
  stay inside), a forwarded ref for drag, `showDate`, `groupColor` resolved by the
  caller. No selection slot: no caller selects.
- **Migrated:** My Roster's agenda, month drawer, drop drawer and swap request
  (through `MyRosterShiftSummary`, which was `MobileShiftCard`: group colour plus
  mapper); the template editor (`TemplateShiftSummary`, which was the templates
  `ShiftCard`: mapper plus its Edit / Clone / Delete menu, now in the group's
  Settings colour); the unfilled panel (its own card is gone; the panel makes
  the summary a drag source). The mobile-month `nested` card was already deleted
  in Phase 1. `ShiftPill.midnight.test` stays with the tile (Phase 5).
- **Dumps:** the agenda and month drawer are byte-identical, so the shared card
  is My Roster's card exactly. The drawers changed only by dropping a button role
  that did nothing (flag #84). The template editor and unfilled panel changed to
  the picked look.
- **Guards:** `cardContract` now scans `ShiftSummary.tsx` (its name does not end
  in `Card`); the formatting guard scans it in place of the two deleted cards.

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

#### Phase 5 results (2026-12-12)

- **One tile:** `core/ui/shift-card/ShiftTile.tsx` (memoised, primitive props),
  in My Roster's pill look. `fill` follows the shift's length (a tile up to 30 px
  tall lays out as one row); `fixed` is one row. Slots: `leading`, `trailing`
  (clicks stay inside; a tile with `trailing` is a `div`, so no button nests in
  a button), `overlay`; `showEndTime`, `muted` (past: neutral tone).
- **Planner:** `rosters/ui/components/PlannerShiftTile.tsx` (was
  `SmartShiftCard`) is the tile plus the manager extras: lifecycle badge, range,
  assignee, overflow menu, editing presence (mounted only here), lock, drag and
  selection states. The role no longer repeats the sub-group the row already
  names, and a cut-off role is named on hover.
- **My Roster:** `MyRosterShift` renders `ShiftTile` directly; `ShiftPill` is
  deleted. Its grid and month dumps are byte-identical.
- **Drill-down:** renders the timecard itself (`DrillDownShiftCard`); its dumps
  are byte-identical. `ShiftDetail` arrives in Phase 6.
- **Perf gate: passes.** Same machine, before → after: Group 7.2 s → 7.0 s,
  Roles 6.8 s → 6.5 s, Events 0.43 s → 0.41 s, People 0.19 s → 0.18 s, My Roster
  21 ms → 13 ms; every render count identical.
- **Not done (deviation):** step 3's memo. The modes pass a fresh shift object,
  click handler and menu on every render, so the planner still re-renders all
  8,000 tiles on an unchanged refetch, as at baseline. A comparator that ignored
  those props would leave menus calling stale handlers; making them stable is
  per-mode work in the four mode views (flag #85).
- **Dead code removed:** the never-supplied `complianceMap` / `ComplianceInfo`
  plumbing through Group, Events and People modes (the tile never read it), and
  the `variant`, `compliance` and `showStatusIcons` props.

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
5. #69 (Phase 3 pick): `PayFloorBadges` states the paid amount ("Topped up
   to 3h"); Net stays worked time.

**Exit:** `SharedShiftCard.tsx` is deleted; dumps match the Phase 3 sign-off.

#### Phase 6 results (2026-12-12)

- **One detail:** `core/ui/shift-card/ShiftDetail.tsx` (321 lines) lays out the
  identity grid, the timer, the slots and the panes. Each pane is its own file in
  `detail/`: `ScheduledSection`, `ActualSection`, `PayrollSection` and
  `VarianceSection`, on one `DetailSection` shell. The longest file is 153 lines.
  `SharedShiftCard.tsx` (1,015 lines) is deleted.
- **Eleven switches → three choices:** `sections` (which panes, in order),
  `openSections` (which start open) and `sectionLayout`. These props are gone:
  `variant`, `identityGrid`, `hideActualClocking`, `hidePayrollSection`,
  `hideBreadcrumbs`, `hideSegmentedBox`, `defaultExpandedSections`, `statusIcons`
  and `showPayrollRules`. Every caller used the identity grid, so the heading,
  breadcrumb and segmented-box branches were dead and went with them, as did the
  `default` layout, whose one user was SwapListItem (D5).
- **Mapper:** `toSharedShiftCardProps` → `toShiftDetailProps`. Its `dateFormat`
  option, `netLength` and `timesheetStatus` are gone; the timecard read none of
  them.
- **D5:** SwapListItem is the timecard, like its three siblings.
- **#69:** the badge reads "Topped up to 3h" (the paid amount) on the timecard
  and on the desktop timesheet row. Net stays the worked time.
- **Wrappers (step 3):** `BidOpportunityCard`, the bids `ShiftCard`,
  `TimesheetMobileCard` and `AttendanceCard` were already model plus slots after
  Phase 1, so no code changed. TimesheetMobileCard's other lines are its edit form
  and variance dialog: timesheet behaviour, not card layout.
- **Fixed on the way (flag #86):** no date on any detail card; dead card clicks
  in UnifiedSwapModal and the drill-down (#85 part 1); UnifiedSwapModal's
  eligibility badge never shown.
- **Dumps:** 314 changed and 30 were written; every change was checked.
  - 248 differ only by the date in the Scheduled header, and 12 by the date plus
    the #69 wording.
  - The remaining 54 are the intended behaviour changes: clickable cards in the
    drill-down (unassigned) and UnifiedSwapModal, which also gained the badge,
    and SwapListItem as the timecard. Its 30 new dumps are the expanded states a
    timecard has.
- **Gates:** tsc is clean; vitest passes 423 files and 5,088 tests. The board was
  screenshot at 375, 768 and 1440 in both themes, with no console errors.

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


#### Phase 7 results (2026-12-12)

- **One entry point:** `core/ui/shift-card/index.ts`. All 19 consumers outside
  the folder import from it; the files behind it are private.
- **Deviation:** there is no `<ShiftCard density model … />` switch.
  - The densities take different inputs on purpose: the tile takes plain values
    so its `memo` can hold across 8,000 planner tiles, the summary takes
    `facts`, and the detail takes the full model.
  - A switch component would add a render layer and a union type over three
    unrelated prop sets, and buy nothing the index does not.
  - "Every card gets a model" became "every density gets its input from the
    folder's mappers", which the guard checks.
- **Guards:** a new `core/ui/shift-card/__tests__/entry-point.guard.test.ts`
  checks:
  - imports from the index only;
  - no `*ShiftCard` / `ShiftPill` component outside the folder;
  - every `ShiftSummary` built from `summaryFrom*`;
  - every `ShiftTile` built from `shiftTimes`.

  Its three structural checks fail on the Phase 6 tree (checked in a throwaway
  worktree). `cardContract.test.ts` now scans the whole folder; `ShiftTile`
  joined the grid-tile exemption, in place of the deleted `SmartShiftCard`
  entry.
- **Renames:**
  - `OpenBidsView/ShiftCard` → `ManagerBidShiftDetail`
  - `DrillDownShiftCard` → `DrillDownShiftDetail`
  - the planner's `DraggableShiftCard*` → `DraggableShiftTile*`
- **Dead code:** `ComplianceBadges` (the rule-row component) lost its last user
  when the `default` layout went in Phase 6. It is deleted, and `RulePill` has
  its own file.
- **Docs:** a new module doc, [docs/modules/shift-card.md](../modules/shift-card.md).
  Flag #32 (bids' `'ICC Sydney'` fallback) was stale and is closed: the Phase 1
  model removed it.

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
