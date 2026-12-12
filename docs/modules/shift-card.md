# The shift card

Every shift the app draws comes from one folder:
[`src/modules/core/ui/shift-card/`](../../src/modules/core/ui/shift-card/). Code
outside it imports from the folder's
[`index.ts`](../../src/modules/core/ui/shift-card/index.ts) and nothing else.
The history and the design decisions behind it are in the
[consolidation plan](../architecture/shift-card-consolidation-plan.md).

## Three densities

A shift is drawn at one of three densities. Each takes its own input, built by
the folder's mappers; none is a hand-built object.

| Density | Used for | Input |
|---|---|---|
| `ShiftTile` | A grid cell: the roster planner (all four modes), My Roster's day, 3-day, week and month grids | Plain values. Times come from `shiftTimes(row)`. |
| `ShiftSummary` | A list row: My Roster's agenda and drawers, the swap and drop pickers, the template editor, the unfilled panel | `facts` from `summaryFromShift(row)` or `summaryFromTemplateShift(t)` |
| `ShiftDetail` | Everything about one shift: bids, offers, swaps, the timesheet card, the drill-down, the expand dialog | `toShiftDetailProps(model)`, where the model comes from `fromShift`, `fromTimesheetRow` or the `useShiftCardModel(row)` hook |

The inputs differ on purpose. The planner draws up to 8,000 tiles, and a tile's
`memo` only holds if its props are plain values. A list row needs a handful of
facts, and the detail needs all of them.

### Drawing a shift

```tsx
import { ShiftDetail, toShiftDetailProps, useShiftCardModel } from '@/modules/core/ui/shift-card';

const model = useShiftCardModel(row);
return <ShiftDetail {...toShiftDetailProps(model)} footerActions={<AcceptButton />} />;
```

A caller sets presentation only (slots, sections, click). It never sets a data
prop by hand: `shift-card-contract.test.ts` fails if one does.

### Wrappers

A wrapper is the model plus its surface's own controls. Examples:
`PlannerShiftTile` (assignee, lifecycle badge, menu, presence),
`MyRosterShiftSummary`, `TemplateShiftSummary`, `BidOpportunityCard`,
`ManagerBidShiftDetail`, `TimesheetMobileCard` and `DrillDownShiftDetail`. A
wrapper holds no card layout and is not named `*ShiftCard`.

## ShiftDetail

The identity grid always leads (Org, Dept, Sub-Dept, Group, Sub-Group, Role,
Employee). Under it come the panes, each a file in `detail/`:

- **Scheduled:** the date (in the header, so a collapsed card still says when),
  times, breaks, gross and net.
- **Actual:** the clock times and the live arrival and departure rules.
- **Payroll:** the billable window and where it came from, the pay floor
  ("Topped up to 3h") and TOIL. It is locked until the shift ends.
- **Variance:** billable minus scheduled, gross and net.

| Prop | Default | Meaning |
|---|---|---|
| `sections` | all four | Which panes to show, in order. The bids cards show `['scheduled']`. |
| `openSections` | none | Which panes start open. |
| `sectionLayout` | `stack` | `columns` puts Scheduled, Actual and Payroll side by side with Variance beneath, all open (the expand dialog). |
| `identityFields` | all seven | A subset, for a surface that already states the rest. The drill-down uses `['role', 'employee']`. |
| `topContent`, `footerActions`, `moveTopContentToBottom` | | Slots for the surface's own controls. |
| `timerText`, `isExpired`, `isPast`, `isFlat` | | The countdown banner, the past tone, embedding without a border. |
| `onClick` | | Makes the card a button. A click on a control inside it (a section toggle, a slot button, a checkbox) belongs to that control. |

Net is always the worked time. When the EBA minimum engagement tops pay up, the
badge states the paid amount (decision #69).

## Parts and formatting

Each fact is rendered once, by a part in `parts/`: `TimeRange`, `NetHours`,
`BreaksLine`, `PayLine` and `PayFloorBadges`, `RoleHeading`, `IdentityGrid`,
`GroupAccent`, `LifecycleBadge`, `TradeLabel`, `EmploymentBadge`, `RulePill`.
Times, durations and breaks are spelled in `parts/format.ts`. A closing midnight
reads 24:00 and a missing time reads `--:--`; every time is in the venue's zone
and on the 24-hour clock. A card that formats a time itself fails
`card-formatting-guard.test.ts`.

Cards take their colour from the shift's group, as set on the Settings page:
`groupToneStyle(color)` puts the `--gc` variables on the card root, and
`resolveGroupColor` / `useShiftGroupOf` find the group.

## Guards

| Test | Keeps |
|---|---|
| `core/ui/shift-card/__tests__/entry-point.guard.test.ts` | Imports from the index only; no `*ShiftCard` / `ShiftPill` component outside the folder; tiles and summaries built from the mappers |
| `rosters/ui/components/__tests__/shift-card-contract.test.ts` | Every `ShiftDetail` spreads `toShiftDetailProps(...)` and sets no data prop by hand |
| `core/ui/shift-card/parts/__tests__/card-formatting-guard.test.ts` | Cards format no time, duration or hours themselves |
| `core/ui/layout/__tests__/cardContract.test.ts` | The whole folder keeps the card anatomy (type floor, weights, radius, no blur, no hover motion). `ShiftTile` is exempt as a grid tile. |
| `core/ui/shift-card/__tests__/ShiftDetail.test.tsx`, `model.test.ts` | The detail's behaviour; what the model computes |

## Checking a change

- **DOM dumps:** `npx vitest run src/test/shift-card-dom` compares every
  surface in every fixture case against `__dumps__/`. After an intended change,
  refresh with `-u` and read each diff (`git diff -U0`) before committing.
- **Planner speed:** `SHIFT_CARD_PERF=1 npx vitest run src/test/shift-card-dom/planner-perf.bench.test.tsx`.
- **Design board:** `shift-card-board.html` with the dev server on :8080 shows
  every density in every case. `node src/test/shift-card-design/shoot.mjs <dir>`
  screenshots it at 375, 768 and 1440 px in both themes.

## Open

- **#71:** on a daylight-saving day, hours are wall-clock time in the generated
  DB columns. Whether pay should follow worked time is a pay decision.
- **#85 (2):** the planner tile's `memo` does not hold yet. The modes pass a
  fresh shift object, handlers and menu on every render, so a refetch re-renders
  every tile.
