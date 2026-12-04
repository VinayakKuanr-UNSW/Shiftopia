# Shift, Attendance and Payroll Rules — the one spec

Status: **SPEC (planning).** Nothing here is implemented unless a section says "today".
Executable form of the attendance rules:
[`attendance-rules.fixtures.json`](../../src/modules/rosters/domain/__tests__/attendance-rules.fixtures.json).
The TypeScript engine and the SQL mirrors must both reproduce every fixture case.

Marks used below: **today** = verified in the live database or code on 2026-10-31.
**proposed** = new in this spec. **DECISION** = needs an owner answer (collected in §14).

## 1. Principles

1. **Attendance state is derived**, never stored as a separate truth. It is a function of
   `(now, shift, punches)`. The database stores only durable facts: the punches, and the few
   outcomes a human or payroll needs (`no_show`, `auto_clock_out`).
2. **Actual is immutable.** `actual_start` / `actual_end` are written only by the clock-in and
   clock-out functions and the auto clock-out. Nobody edits them, including managers.
3. **Billable is separate and editable.** It starts from Actual and every change is audited.
4. **One engine.** Time Rules, Live Rules and the DB sweeps are replaced by one definition (§6).
   Payroll Rules stays a separate *view* (billable times, not punches) but shares the classifier.
5. **Time is an instant.** All comparisons use `timestamptz`; offsets are elapsed time, so DST
   cannot move them. Wall-clock appears only when a roster time is first converted (§3).
6. **A fact lives in one place.** Reasons and history are derived from audit events, not copied
   into extra columns (§4.5).

## 2. Constants

| Name | Value | Used for |
|---|---|---|
| Grace `G` | **±7.5 min** | Arrival, departure, and the timesheet variance-reason rule |
| Check-in window opens | `start − 60 min` | Clock-in |
| Check-in window closes | `end` (exclusive) | Clock-in; from `end` a shift with no clock-in is a No Show |
| Auto clock-out | `max(clock-in, start) + 12.5 h` | Closes a clocked-in shift with no clock-out |
| Max shift length | 12.5 h | Enforced by the compliance engine |
| Urgent / Emergent | `start − now` ≤ 24 h / ≤ 4 h | Planning label |
| Bidding / offer lockout | `start − 4 h` | Offers retract, bidding reverts |
| Display time zone | Australia/Sydney | Display only; storage is UTC |

## 3. Time handling

- `shifts.start_at` / `end_at` are `timestamptz`. The trigger `recalc_shift_utc_timestamps`
  converts `shift_date + start_time` once, using `shifts.timezone` (today always
  `Australia/Sydney`), and rolls the end to the next day when `end_time <= start_time`.
- A nonexistent local time (spring-forward gap) is silently moved forward, and an ambiguous one
  (fall-back overlap) resolves to the second occurrence. **proposed:** reject both at write time.
- A wall-clock span can be 7 h or 9 h of elapsed time across a change; all pay uses elapsed time.
- **today, inconsistent:** `check_in_shift`, `sm_handle_auto_clock_out` and `tr_lock_past_shifts`
  hardcode `Australia/Sydney` as a fallback, while the sweeps honour `shifts.timezone`.
  **proposed:** one source (`shifts.timezone`) everywhere.

## 4. Shift lifecycle FSM

The shift is the central entity. State is derived by `get_shift_fsm_state()` from six columns;
every governed change goes through `sm_apply_shift_op(shift_id, expected_version, op, payload,
idempotency_key)`: row lock, idempotency check, version compare-and-set, `fsm_op_is_legal`,
write, then an unconditional `shift_events` row.

### 4.1 Canonical states

| ID | Meaning | Alive? |
|---|---|---|
| S1 | Draft, unassigned | yes |
| S2 | Draft, assigned | yes |
| S3 | Published, offered (awaiting accept / decline) | yes |
| S4 | Published, confirmed | yes |
| S5 | Published, open for bidding | yes |
| S6 / S7 / S8 | bidding-urgent / emergency-assigned / bidding closed no winner | dead (enum tombstones) |
| S9 | Published, trade requested | yes |
| S10 | Published, trade accepted (awaiting manager) | yes |
| S11 | In progress | yes |
| S12 / S14 | In progress / completed (emergency) | dead |
| S13 | Completed | yes |
| S15 | Cancelled (wins over every other column) | yes |

State numbers are never reused or renumbered.

### 4.2 Transitions (verified against the live functions)

```mermaid
stateDiagram-v2
    [*] --> S1 : create
    S1 --> S2 : assign
    S2 --> S1 : unassign
    S1 --> S5 : publish, open bidding
    S2 --> S3 : publish, 4h or more to start, direct offer
    S2 --> S4 : publish, under 4h to start
    S3 --> S4 : employee accepts
    S3 --> S5 : employee rejects offer
    S3 --> S2 : offer expires, or 4h lockout
    S4 --> S5 : employee drops the shift
    S5 --> S4 : manager selects winner
    S5 --> S1 : bidding finds nobody by start minus 4h
    S3 --> S2 : manager unpublish
    S4 --> S2 : manager unpublish
    S5 --> S1 : manager unpublish
    S4 --> S9 : employee requests swap
    S9 --> S10 : requester accepts an offer
    S9 --> S4 : cancelled or expired
    S10 --> S4 : manager approves, rejects, or expiry
    S9 --> S2 : manager unpublish
    S10 --> S2 : manager unpublish
    S4 --> S11 : start reached, auto-start
    S11 --> S13 : clock-out, or end reached with no one clocked in
    S1 --> S15 : cancel or delete
    S2 --> S15 : cancel or delete
    S4 --> S15 : cancel or delete
```

**Doc drift found:** the older rulebook diagram (`07-state-machines.md` §1.1) draws
`S3 → S1` for unpublish (live: `S3 → S2`) and omits `S3 → S5` (reject offer) and `S4 → S5`
(employee drop). Fix it when this spec lands.

### 4.3 Operations (gateway `op`)

| op | Legal from | Notes |
|---|---|---|
| `publish` | S1, S2 | Unassigned and under 4 h to start: blocked (`PUBLISH_TOO_LATE`). Assigned and under 4 h: straight to S4. |
| `unpublish` | S3, S4, S5, S9, S10 | Cancels in-flight swaps. Assigned shifts land on S2, bidding shifts on S1. |
| `assign` / `unassign` | S1–S8 / S2 only | `assign` re-checks overlap at commit. |
| `select_winner` | S5, S6 | Rejects every other pending bid, lands on S4. |
| `approve_trade` / `reject_trade` | S10 / S9, S10 | |
| `delete`, `edit` | S1–S10 | Not legal once the shift has started. `delete` is a hard delete (`deleted_at` was dropped). |

Non-gateway writers (sweeps, `sm_emergency_assign`, `sm_reject_offer`, `sm_employee_drop_shift`,
`sm_clock_out_shift`, `check_in_shift`) rely on the capture trigger for their audit rows (§8).

### 4.4 Timed sweeps

One cron job, `shift-timer-sweep`, runs `process_shift_timers()` every minute, in this order:

1. offer expiry or 4 h lockout (S3 → S2)
2. bidding timeout (S5 → S1, unassigned only)
3. auto-start (S4 → S11, confirmed outcome only)
4. auto-complete (S11 → S13, **excluding employees still clocked in**)
5. swap expiry (S9 / S10 → S4)
6. No Show (shift ended, attendance `unknown`, **not inside approved leave**)
7. auto clock-out (`sm_handle_auto_clock_out`)

It fails loudly. Steps 6 and 7 follow the rules in §6; they are not a second copy of them.

### 4.5 Drafts

- **A Draft shows no status of any kind.** No planning label, no arrival, no departure.
- A Draft that reaches its start is **dead**: an internal flag, not a badge. A dead Draft is
  hidden by default and excluded from overlap, full-time one-per-day and hour totals. **today:**
  those triggers count every non-cancelled shift, including dead Drafts. It is never a No Show.
- **Why is it a Draft?** Derived, not stored. The reason is the latest revert event since the
  last publish. A Draft with no such event is simply new.

| Origin code | Path | Draft type | Employee stays? |
|---|---|---|---|
| `OFFER_UNANSWERED` (detail `EXPIRED` or `LOCKOUT`) | `fn_process_offer_expirations` | S2 | yes |
| `BIDDING_UNFILLED` | step 2 of the sweep | S1 | n/a |
| `MANAGER_UNPUBLISHED` | `sm_unpublish_shift` | S2 or S1 | yes if assigned |

Employee **reject** and **drop** do **not** create a Draft: both return the shift to bidding
(S5). Who gave it up is already kept in `last_rejected_by` / `last_dropped_by`.
**today:** only the offer expiry writes a typed event (`IGNORED`). The bidding timeout and the
unpublish leave free text. **proposed:** each writes a `reason_code`; no new column.

## 5. Code registry

| Group | Values |
|---|---|
| `lifecycle_status` | `Draft`, `Published`, `InProgress`, `Completed`, `Cancelled` |
| `assignment_status` | `assigned`, `unassigned` |
| `assignment_outcome` | `confirmed`, `emergency_assigned`, NULL |
| `bidding_status` | `not_on_bidding`, `on_bidding`, `on_bidding_normal`, `on_bidding_urgent`, `bidding_closed_no_winner` |
| `trading_status` | `NoTrade`, `TradeRequested`, `TradeAccepted` |
| `attendance_status` | `unknown`, `checked_in`, `late`, `no_show`, `excused`, `auto_clock_out` |
| `shift_events.event_type` | `OFFERED`, `ACCEPTED`, `REJECTED`, `IGNORED`, `ASSIGNED`, `UNASSIGNED`, `EMERGENCY_ASSIGNED`, `CANCELLED`, `LATE_CANCELLED`, `SWAPPED_OUT`, `SWAPPED_IN`, `CHECKED_IN`, `LATE_IN`, `EARLY_OUT`, `NO_SHOW`, `OP_APPLIED` |
| Planning label | `Standard`, `Urgent`, `Emergent` (Published shifts, before the start only) |
| Phase | `Live`, `Closed` |
| Arrival badge | `Scheduled`, `Awaiting Check-In`, `Missing`, `No Show`, `Early In`, `On Time In`, `Late In` |
| Departure badge | `Early Out`, `On Time Out`, `Late Out`, `Working Overtime`, `Auto Clock-Out` |
| `timesheets.status` | `draft`, `submitted`, `approved`, `rejected`, `no_show` (`locked` exists in TypeScript only) |
| Billable source | `manual`, `actual`, `scheduled`, `missing` — per field (§9) |
| Draft origin | `OFFER_UNANSWERED`, `BIDDING_UNFILLED`, `MANAGER_UNPUBLISHED` (none = new) |
| Hint / error codes | `SHIFT_STARTED`, `SHIFT_OVERLAP`, `FT_ONE_SHIFT_PER_DAY`, `PUBLISH_TOO_LATE`, `SHIFT_TIME_LOCKED`, `UNSUPPORTED_OP` |
| Punch errors (**proposed**, today free text) | `ATT_WINDOW_NOT_OPEN`, `ATT_WINDOW_CLOSED`, `ATT_NO_LOCATION`, `ATT_OUTSIDE_LOCATION`, `ATT_ALREADY_IN`, `ATT_NOT_IN`, `ATT_ALREADY_OUT` |

`excused` is in the enum; I found no path that writes it. Approved leave is handled by
*not* flagging No Show (the shift stays `unknown`).

## 6. The attendance engine (Live Rules, merged)

### 6.1 Inputs and outputs

Inputs: `lifecycle`, `assigned`, `cancelled`, `start`, `end`, `clockIn?`, `clockOut?`, `now`.
Outputs: `lane` (planning label, or `Live` / `Closed`, or none), `arrival`, `departure`,
`finished`, `reviewable`, and for Drafts `excluded`.
The attendance track exists only for a Published shift that has an assignee.

### 6.2 Which label a shift shows (evaluated top to bottom)

| Condition | Result |
|---|---|
| Draft (assigned or not) | no status; `excluded` once `now ≥ start` |
| Cancelled | `Closed`, no attendance badge |
| Outcome final (§6.5) | `Closed` |
| Clocked in, or `now ≥ start` | `Live` |
| `now < start`, TTS > 24 h | `Standard` |
| `now < start`, 4 h < TTS ≤ 24 h | `Urgent` |
| `now < start`, 0 < TTS ≤ 4 h | `Emergent` |

A Published, unassigned shift (on bidding) shows the planning label and no attendance badge.
After `start − 4 h` bidding reverts it to Draft, so that state does not exist later.

```mermaid
flowchart TD
    A["Shift"] --> B{"Draft?"}
    B -- yes --> C["No status shown"]
    C --> D{"Start time reached?"}
    D -- no --> E["Still being planned"]
    D -- yes --> F["Dead Draft: hidden, excluded from overlap, one-per-day and hours"]
    B -- no, Published --> G{"Cancelled?"}
    G -- yes --> H["Closed, no attendance badge"]
    G -- no --> I{"Clocked in, or start reached?"}
    I -- no --> J{"Time to start"}
    J -- "over 24h" --> K["Standard"]
    J -- "over 4h, up to 24h" --> L["Urgent"]
    J -- "4h or less" --> M["Emergent"]
    I -- yes --> N{"Outcome final?"}
    N -- no --> O["Live: attendance track"]
    N -- yes --> P["Closed"]
```

### 6.3 Arrival and departure

**Arrival, no clock-in:** `now < start − 60m` Scheduled · `start − 60m ≤ now ≤ start + G`
Awaiting Check-In · `start + G < now < end` Missing · `now ≥ end` No Show.
**Arrival, clocked in at `ci`:** `ci < start − G` Early In · `|ci − start| ≤ G` On Time In ·
`ci > start + G` Late In. Both ends of the on-time band are inclusive.
**Departure, clocked out at `co`:** `co < end − G` Early Out · `|co − end| ≤ G` On Time Out ·
`co > end + G` Late Out.
**Departure, clocked in, no clock-out:** `now ≤ end + G` none · then Working Overtime ·
at the auto clock-out time, Auto Clock-Out (`actual_end` stays NULL — nothing is invented).

```mermaid
stateDiagram-v2
    direction TB
    state "Scheduled" as Sch
    state "Awaiting Check-In" as Aw
    state "Missing" as Mis
    state "No Show" as NS
    state "Early In" as EI
    state "On Time In" as OI
    state "Late In" as LI
    state "Working" as Wk
    state "Early Out" as EO
    state "On Time Out" as OO
    state "Late Out" as LO
    state "Working Overtime" as OT
    state "Auto Clock-Out" as AC
    state "Review gate open" as RG

    [*] --> Sch
    Sch --> Aw : start minus 60m
    Aw --> EI : clock-in before start minus 7.5m
    Aw --> OI : clock-in within 7.5m of start
    Aw --> Mis : no clock-in by start plus 7.5m
    Mis --> LI : clock-in before end
    Mis --> NS : end reached, no clock-in
    EI --> Wk
    OI --> Wk
    LI --> Wk
    Wk --> EO : clock-out before end minus 7.5m
    Wk --> OO : clock-out within 7.5m of end
    Wk --> LO : clock-out after end plus 7.5m
    Wk --> OT : no clock-out by end plus 7.5m
    OT --> LO : clock-out
    OT --> AC : later of clock-in and start, plus 12.5h
    NS --> RG
    EO --> RG
    OO --> RG
    LO --> RG
    AC --> RG
    RG --> [*]
```

### 6.4 Mapping to stored columns

| Engine result | `attendance_status` | `lifecycle_status` | `actual_start` | `actual_end` |
|---|---|---|---|---|
| Awaiting / Missing | `unknown` | Published, then InProgress | NULL | NULL |
| Early / On Time In | `checked_in` | as above | set | NULL |
| Late In | `late` | InProgress | set | NULL |
| Any clock-out | unchanged | Completed | set | set |
| No Show | `no_show` | Completed | NULL | NULL |
| Auto Clock-Out | `auto_clock_out` | Completed | set | **NULL** |

`checked_in` vs `late` is decided by `ci ≤ start + G`.

### 6.5 Finished, and the manager review gate

A Published shift is **final** when it has a clock-out, a No Show, an Auto Clock-Out, or is
cancelled. A clocked-in employee past the end is **not** final: they are Working Overtime until
they clock out or the auto clock-out fires.
A manager may review (approve / reject / edit billable) only a No Show, a clock-out, or an Auto
Clock-Out. Drafts and cancelled shifts are never reviewable. **today:** enforced by the trigger
`enforce_timesheet_review_gate` using `is_shift_timesheet_reviewable`, and mirrored in
`isTimesheetReviewable` (TypeScript). Both must read the same fixtures.

## 7. Removing Time Rules

Time Rules (`getTimeRule`) answered "is this shift upcoming, live or closed?" with its own
"closed" test, which disagreed with Live Rules (it closed at the scheduled end even when the
employee was still clocked in). Everything it did moves into §6.

| Removed | Replaced by |
|---|---|
| `getTimeRule`, the `TimeRule` type, the Time Rules badge row | `lane` from the engine (§6.2) |
| `isShiftAttendanceFinished` | `finished` from the engine |
| `getLiveRule` (single-badge adapter) | `departure ?? arrival` computed by the caller, or dropped |
| The "Live" / "Closed" glow logic in `SmartShiftCard` | `lane` |

Kept: `getPayrollRuleBadges`, now sharing the classifier. **Consumers to migrate** (today):
`ShiftRuleHeader`, `SharedShiftCard`, `TimesheetRow`, `TimesheetMobileView`,
`TimesheetTable.utils`, `AttendancePage` (has its own local `getShiftTiming` — remove it or
rebuild it on the engine), plus `bulk-action-engine.test.ts`. Replace the `shift-ui.test.ts`
cases with the fixtures.

## 8. Actions and audits

### 8.1 Punch actions

| Action | Function | Allowed when | Writes |
|---|---|---|---|
| Clock in | `check_in_shift` | assignee, status `unknown`, `start − 60m ≤ now < end`, location valid | `actual_start`, status `checked_in` / `late` |
| Clock out | `sm_clock_out_shift` | status `checked_in` / `late`, no clock-out, before auto clock-out, location valid | `actual_end`, lifecycle Completed |
| Auto clock-out | `sm_handle_auto_clock_out` | `max(ci, start) + 12.5 h` reached, no clock-out | status `auto_clock_out`, lifecycle Completed |
| No Show | sweep step 6 | `now ≥ end`, status `unknown`, not on approved leave | status `no_show` |

**Location (both punches):** coordinates are required and must fall inside one of the
organization's active `allowed_locations` (ICC Sydney; UNSW while in development, marked
dev-only). **No configured location blocks the punch.** Clock-out uses the same check as
clock-in (today it checks only the organization venue). No offline punches; Bluetooth is a
separate scope.

**Protecting Actual:** **today** `authenticated` can UPDATE every column of `shifts` under
`shifts_update_own`, including `actual_*` and `attendance_status`. **proposed:** revoke
table-level UPDATE and re-grant only the safe columns (or add a guard trigger), plus
`CHECK (actual_end > actual_start)`.

### 8.2 Audit trail

| Event | Written by | Actor | Notes |
|---|---|---|---|
| `CHECKED_IN` / `LATE_IN` | capture trigger on `attendance_status` change | employee | `event_time = actual_start` |
| `NO_SHOW` | capture trigger | system | **today** stamped `now()` (sweep time); **proposed** stamp the shift end |
| `OP_APPLIED` op `clock_out`, or `EARLY_OUT` | `sm_clock_out_shift` | employee | payload has `departure`, `net_minutes` |
| `OP_APPLIED` op `auto_clock_out` | **proposed** (today none) | system | domain `attendance` |
| `IGNORED` | `fn_process_offer_expirations` | system | detail `EXPIRED` / `LOCKOUT` |
| `OP_APPLIED` op `bidding_unfilled` | **proposed** | system | `reason_code` |
| `OP_APPLIED` op `unpublish` | capture trigger | manager | **proposed** add `reason_code` |
| `ASSIGNED` / `UNASSIGNED` | capture trigger | manager / system | a direct A → B reassignment emits nothing, but it is blocked once the shift has started, so it is not needed |

Billable changes are audited in `timesheet_audit_log` (append-only; every insert, status change
and billable edit with before / after values and, on rejection, a reason). Optimistic concurrency
is `timesheets.version` (compare-and-set). **Not verified:** whether `shift_events` is protected
against UPDATE / DELETE. Check this in Phase 1; the audit trail must not be editable.

## 9. Billable and payroll

### 9.1 Pipeline

```mermaid
flowchart LR
    A["Actual: punches on shifts"] --> B["Billable: timesheet overlay, editable"]
    B --> C["Review gate: manager approves"]
    C --> D["Payroll pricing: gross pay"]
```

The timesheet row is created lazily on the first manager action. Until then, billable is
*resolved at read time* from Actual by one function, `resolveBillableSide`, shared by the
timesheet grid and the pay engine. It resolves only once the shift is final; before that nothing
is billable.

### 9.2 Derivation, per field

Each of the four fields — **start, end, break start, break end** — resolves independently and
records its source.

| Field | Order of precedence |
|---|---|
| Start / end | `manual` (manager) → `actual` (punch, snapped to the nearest 15 min) → `scheduled` (see fallback rule) → `missing` |
| Break start / end | `manual` → scheduled window **if the worked span covered it** → none (manager decides) |
| Net minutes | `end − start` (+24 h if end ≤ start) `− unpaid break`, never below 0 |
| Pay minutes | net minutes, raised to the minimum-engagement floor where it applies |

**Fallback rule (DECISION D1):** the *scheduled* time is used only for the missing side of a
shift that has the other punch. Example: an Auto Clock-Out has a start but no end, so the end is
the scheduled end. **today** the resolver does not do this — it returns `missing` and a manager
fills it (the file's header comment still says "scheduled fallback"; it is stale).

**Break rule (DECISION D2):** the scheduled break is deducted only when `[clock-in, clock-out]`
covers the whole break window. A clock-out in the middle of the break goes to the manager.
**today** the scheduled unpaid minutes are deducted every time, with no check. Actual breaks are
never recorded (`actual_break_start` / `actual_break_end` stay NULL).

### 9.3 Outcomes

| Outcome | Start | End | Break | Pay |
|---|---|---|---|---|
| Normal | actual | actual | scheduled if covered | worked time |
| Early In | actual or scheduled (D3) | actual | as above | |
| Late In | actual | actual | as above | |
| Late Out / Working Overtime | actual | actual | as above | overtime routed for approval |
| Auto Clock-Out | actual | **scheduled end** (D1) | as above | manager reviews |
| No Show | none | none | none | **0 h** |
| Manager override | manual | manual | manual | audited |

A No Show with a manual override gets the floor like any other resolved window — a manager may
legitimately pay verified off-system work on a shift flagged No Show.
**DECISION D3:** an early clock-in is paid from the actual punch today. The original brief said
"flagged for early-start review". Recommended: keep paying actual but flag it for review.

### 9.4 Rounding, variance and the floor

- Punches snap to the nearest 15 minutes, in Sydney wall-clock, seconds included. Scheduled
  values are not snapped.
- A billable edit that differs from the roster by more than **±7.5 min** requires a reason
  (**today** ±5 min in the docs; the code location is still to be found).
- The minimum-engagement floor is automatic and unconditional for non-full-time staff (the
  same helper prices the dollars). An unresolved window is never floored.
- Pricing is out of scope here; it reads these minutes. Casual loading is priced off
  `shifts.target_employment_type`.

### 9.5 Payroll Rules badges

`getPayrollRuleBadges` classifies the **billable** window with the same labels as Live Rules.
Live Rules answer "what happened?", Payroll Rules answer "what are we paying?". A side with no
billable time shows no badge; it is never invented.

## 10. Compliance and integrity

- Compliance enforces the 12.5 h shift cap; no new constraint is needed.
- Dead Drafts are excluded from the overlap and one-per-day triggers and from hour totals.
- `CHECK (actual_end > actual_start)`; grant lockdown on `actual_*` / `attendance_status`.
- Location configuration is required before any punch; UNSW rows are marked dev-only.

## 11. Differences from today

| # | Today | Spec |
|---|---|---|
| 1 | Grace ±5 min (DB `late`, badges, clock-out, docs) | ±7.5 min everywhere |
| 2 | Missing as soon as `now > start` | After `start + 7.5 min` |
| 3 | Clock-in allowed until `start + 12.5 h` | Until `end`, exclusive |
| 4 | Drafts count in overlap / hours after they die | Dead Drafts hidden and excluded |
| 5 | An assigned Draft can read Scheduled or No Show | A Draft shows nothing |
| 6 | Time Rule closes at the scheduled end; Live Rule says Working Overtime | One engine: Live until final |
| 7 | Working Overtime from `end` | From `end + 7.5 min` |
| 8 | Departure at 12.5 h labelled "Missing" | Auto Clock-Out |
| 9 | Clock-out checks the venue only | Allowed-locations array, like clock-in |
| 10 | No location configured: clock-in allowed | Blocked |
| 11 | Cancelled shift still shows an attendance badge | Closed, no badge |
| 12 | No Show: badge needs `now > end`, sweep uses `now ≥ end` | `now ≥ end` both |
| 13 | Scheduled unpaid break always deducted | Only if the worked span covers it |
| 14 | Missing billable side stays `missing` | Scheduled fallback for the missing side only |
| 15 | Any employee can write their own `actual_*` | Writable only by the punch functions |
| 16 | Auto clock-out leaves no audit event | `OP_APPLIED` op `auto_clock_out` |

## 12. Phases

| Phase | Scope | Touches |
|---|---|---|
| 0 | This spec and the fixtures | docs, tests |
| 1 | Integrity: grants lockdown, CHECK, `shift_events` protection check, auto-clock-out event, time-zone fallbacks, dead-Draft exclusion | database (migration files only until the database question is settled) |
| 2 | One grace value (7.5 min) | database + TypeScript |
| 3 | The engine; migrate consumers; remove Time Rules | TypeScript |
| 4 | Database mirrors: sweeps and review gate read the same rules; typed reason codes | database |
| 5 | Billable: per-field sources, break rule, fallback; payroll badges | TypeScript + database |
| 6 | Cleanup: docs, dead code, graph, memory | docs |

Order: 0 → (1, 2) → 3 → 4 → 5 → 6.

## 13. Test strategy

- Fixtures drive the TypeScript engine and a SQL parity test (same cases, both sides).
- Each phase adds a regression test that fails against the old behaviour (grant lockdown,
  exact ±7.5 min boundaries, clock-in rejected at `end`, location blocking, dead-Draft
  exclusion, billable fallback and break cases).
- Today 22 of 45 fixture cases disagree with the current engine; those are the Phase 3
  acceptance list.

## 14. Open decisions

| # | Question | Recommended |
|---|---|---|
| D1 | Scheduled fallback for the missing billable side | Missing side of a shift that has the other punch only; No Show stays 0 h |
| D2 | "Covered the break" means the whole window | Yes; partial goes to the manager |
| D3 | Early clock-in billing | Pay actual, flag for review |
| D4 | Do actual punches keep the 15-minute snap | Yes |
| D5 | Where the ±7.5 min variance-reason rule lives in code | Find, then change |
| D6 | Reject malformed local times at write time | Yes |
