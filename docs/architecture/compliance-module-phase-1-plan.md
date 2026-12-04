# Compliance module — Phase 1: one front door, no rule change

Part of [multi-organization.md §16](multi-organization.md#16-compliance-one-module-rules-per-country-decided-2026-12-04)
(decision M1: compliance is one module; the workflows call it and hold no rule).
Written 2026-12-04 from the code as it stands on `main`.

## Goal

Every workflow — roster create and publish, assignment, bidding, trading, the AutoScheduler —
checks compliance through **one function in one module**, and nothing outside
`src/modules/compliance` reaches past its public index.

Phases 2–4 (parameters, layers, a second country) change *what* the rules are. They can only
do that in one place if this phase has made it one place.

## Non-goals

- No rule, threshold or tier changes. ICC Sydney's 37 rules give the same verdicts afterwards.
- No change to **which engine** a stage uses (V8 orchestrator, `V8SwapEngine` or the
  `eba_check_assignment` RPC). The routing moves into one table and stays as it is; choosing
  one engine per stage is a Phase 2 decision.
- No SQL, no migration, no edge function. The database front door is Phase 2.
- No new rule kinds, rule sets or settings catalogue.

Two **deliberate behaviour fixes** are in scope (steps 6 and 7). Each gets its own commit and
a regression test that fails on the old code.

## Done when

1. `checkCompliance` is the only compliance entry point used outside the module.
2. A boundary test fails on any import of `@/modules/compliance/<path>` from outside the
   module, except the two public surfaces: `@/modules/compliance` and `@/modules/compliance/ui`.
3. The compliance module imports nothing from `@/modules/rosters`.
4. The characterisation suite (step 1) gives identical verdicts before and after every commit.
5. `npx tsc -p tsconfig.app.json --noEmit` is clean, `npx vitest run` is green, `npm run verify`
   passes, and `scripts/graphify/refresh.sh` + `check.py` pass.

## Where things stand (Verified 2026-12-04)

37 files outside the module import it, with about 90 imports past its index. Top deep imports:
`security-role` 16, `shape` 13, `v8/orchestrator/types` 10, `v8/types` 9,
`ordinary-hours-cycle` 8, `employee-context` 7.

### Call map: who checks what, with which engine

| Stage | Caller | Engine today |
|---|---|---|
| Create / edit (shape) | `rosters/api/shift-shape-gate.ts`, `templates/model/templateShape.ts`, shift form (`useShiftFormOrchestrator`, `BreaksEditor`, `useHardValidation`) | Shape layer; `runHardValidation` in the form |
| Create with an assignee | `shiftsCommands.createShift` (`shifts.commands.ts` ~L192) | RPC via `complianceService.validateShiftCompliance` |
| Publish | `shiftsCommands.bulkPublishShifts` (~L654), `validateBulkPublishCompliance` (~L993) | RPC via `complianceService` |
| Assign (manual, bid award, trade) | `rosters/domain/commands/assignShift.command.ts` → `runFullCompliancePreCheck` | V8 orchestrator, stage `PUBLISH` |
| Assign preview | `DndAssignModal`, shift form (`useComplianceRunner`, `ComplianceTabContent`) | V8 through `useCompliancePanel`; RPC in the runner and tab |
| Bid preview / award | `OpenBidsView`, `BidComplianceModal`, `EmployeeBids.page` | V8 + RPC |
| Trade accept / approve | `planning/swapping/api/swaps.api.ts` → `validateSwapCompliance` + `runSwapGuards` | `V8SwapEngine` (`swapEvaluator`) |
| Trade preview | `UnifiedSwapModal`, `ManagerComplianceApprovalModal` | RPC; V8 through `useCompliancePanel` |
| AutoScheduler commit | `scheduling/validation/engine/compliance-evaluator.ts`, `scenario-loader.ts`, `auto-scheduler.controller.ts` | `V8SwapEngine` (`assignmentEvaluator`), card thresholds via `v8ConfigFromLoadings` |
| Demand synthesiser | `rosters/services/shiftSynthesizer.orchestrator.ts` | Shape (exempt) + V8 skeleton input |

### Compliance code that lives outside the module

- `planning/unified/compliance/input-builder.ts`: `buildAssignInput`, `buildBidInput`,
  `buildSwapInputs`, `buildSkeletonInput`.
- `rosters/services/compliance.service.ts`: the RPC adapter and its local fallback.
- `scheduling/validation/engine/compliance-evaluator.ts`, `scenario-loader.ts`.

### Shared helpers that other modules use

Pay, leave, timesheets and availability use these. They are not compliance checks:

- `security-role` (16 importers: cost, payroll, leave, timesheets, cards, contract wizard).
- `ordinary-hours-cycle` (availability, scheduling, the swap modal, the shift form).
- Shape break helpers and types (`break-items`, timesheet types).

### The module imports from `rosters`

It imports `cost/loadings`, `cost/rate-schedule`, `cost/split-shift-eligibility` and
`domain/shift.entity`. `rosters` imports compliance too, so the two modules depend on each other.

## Target shape

```
src/modules/compliance/
├── index.ts            public API: checkCompliance, its types, shared helpers
├── api/
│   ├── checkCompliance.ts   the front door
│   ├── types.ts             Stage, ProposedChange, Verdict, VerdictHit
│   └── stage-policy.ts      stage → engine + operation type (today's routing, one table)
├── context/            loads what the engines need: employee context, shift history
│                       window, availability, contracts, qualifications (was
│                       employee-context.ts + the input builders)
├── engines/            v8/, shape/, server.ts (the RPC adapter, moved from rosters)
├── registry/           unchanged
└── ui/index.ts         public UI surface: CompliancePanel, useCompliancePanel, bucket-map
```

```ts
type Stage =
  | 'create' | 'edit' | 'template_save'        // shape only
  | 'create_assigned' | 'publish'              // RPC today
  | 'assign' | 'assign_preview'
  | 'bid_preview' | 'bid_award'
  | 'trade_preview' | 'trade_accept' | 'trade_approve'
  | 'autoschedule_commit' | 'synthesise';

interface ProposedChange {
  employeeId: string;
  gains: ShiftFacts[];      // shifts this person would hold
  loses: string[];          // shift ids this person would give up
}

interface CheckRequest {
  stage: Stage;
  changes: ProposedChange[];        // a trade is ONE request with both people
  proposedAt?: string;              // unused in Phase 1; reserved for notice-period rules
  consents?: Record<string, true>;  // unused in Phase 1; reserved for consent-gated rules
  thresholds?: ComplianceThresholds; // card thresholds; compliance's own type (step 3)
}

type VerdictStatus = 'PASS' | 'WARNING' | 'BLOCKING' | 'UNCHECKED';

interface Verdict {
  status: VerdictStatus;            // UNCHECKED = the engine never answered (step 6)
  hits: VerdictHit[];               // { ruleId, tier, message, details, employeeId, shiftIds }
  perEmployee: Record<string, VerdictStatus>;
  engine: 'v8' | 'swap-engine' | 'server' | 'shape';   // which path answered, for the audit
}
```

`stage-policy.ts` holds the routing from the call map above, word for word. It gains a
`layers` field in Phase 2; in Phase 1 it only says which engine runs.

## Steps

Each step is one commit on one branch. The gates (tsc, vitest, the characterisation suite)
run locally after every step. CI and the merge happen once, at the end.

### 1. Characterisation suite (before anything moves)

Pin today's verdicts so every later step can prove it changed nothing.

- New `src/modules/compliance/__tests__/characterisation/`, one file per workflow:
  assign, bid, trade, create/publish, AutoScheduler commit, shape gate, template save.
- Fixtures come from `eba-parity/scenarios.json` where they fit, plus cases each workflow
  reaches that the parity key does not: a trade with a security party, a bid on a
  public holiday, a salaried shift. Supabase and RPC calls are mocked with
  `src/test/ebaEngineRows.ts`.
- Assert on the outcome: status, the blocking rule ids, and the warning rule ids. Do not
  assert on message wording (memory: source-reading tests match comments).
- For the UI callers (`DndAssignModal`, `OpenBidsView`, `ManagerComplianceApprovalModal`,
  `ComplianceTabContent`), take a DOM dump of the compliance panel for fixed fixtures
  (memory: DOM-dump proof for no-change refactors).

**Verify:** the suite is green on today's code and covers every row of the call map.

### 2. Front door with today's routing

- Add `api/types.ts`, `api/stage-policy.ts` and `api/checkCompliance.ts`.
- `checkCompliance` loads context, builds the engine input and calls the engine
  `stage-policy` names. It is thin glue around existing code.
- Export it from `index.ts`.

**Verify:** each characterisation case also runs through `checkCompliance` and gives an
identical outcome.

### 3. Pull compliance code into the module; cut the `rosters` dependency

- Move these into `context/`: `input-builder.ts`; the context and history loading that
  `assignShift.command`, `swaps.api` and `scenario-loader` each do separately
  (`fetchV8EmployeeContext`, `fetchEmployeeShiftsV2`, availability); and the RPC adapter
  from `rosters/services/compliance.service.ts`.
- Leave `compliance.service.ts` as a re-export shim until step 5 empties it, then delete it.
- Replace the imports from `rosters`:
  - `RateCardLoadings` (a `Pick` of six fields) becomes a `ComplianceThresholds` type
    owned by compliance. `rosters` maps its card onto it.
  - `split-shift-eligibility`, `rate-schedule` and `shift.entity`: move the pure pieces
    compliance needs into it, or take them as input. Decide per import; none is large.

**Verify:** `grep -r "@/modules/rosters" src/modules/compliance` is empty; tsc is clean;
the characterisation suite is unchanged.

### 4. Public surfaces

- `index.ts` exports `checkCompliance` and its types, plus the shared helpers other modules
  legitimately use: `isSecurityRoleName` (marked for Phase 3, when it becomes a role
  attribute), `ordinary-hours-cycle` and the shape break helpers.
- Add `ui/index.ts` for the panel, its hook and the bucket map.
- Write the **boundary test** now (`__tests__/module-boundary.test.ts`). It greps `src/`
  for `@/modules/compliance/` imports outside the module, allowing only `@/modules/compliance`
  and `@/modules/compliance/ui`.

**Verify:** the boundary test fails (RED) listing the current deep imports. That list is
the work for step 5.

### 5. Move callers, one workflow per commit

In this order, least risk first:

1. **Shared helpers:** the 16 `security-role` importers and the others switch to the public
   index. Import paths only.
2. **Roster create / publish:** `shifts.commands.ts` (create, `bulkPublishShifts`,
   `validateBulkPublishCompliance`) calls `checkCompliance({ stage: 'create_assigned' | 'publish' })`.
   `engineReached` becomes `status !== 'UNCHECKED'`.
3. **Shape:** `shift-shape-gate.ts`, `templateShape.ts` and the shift form use stages
   `create`, `edit` and `template_save`.
4. **Assignment:** `assignShift.command.ts` (MANUAL, BID and TRADE contexts) and `DndAssignModal`.
5. **Bidding:** `OpenBidsView`, `BidComplianceModal`, `EmployeeBids.page`.
6. **Trading:** `swaps.api.ts` sends both parties in one request; `UnifiedSwapModal` and
   `ManagerComplianceApprovalModal` follow. `runSwapGuards` moves behind `trade_accept`
   and `trade_approve`.
7. **AutoScheduler:** `compliance-evaluator.ts`, `scenario-loader.ts` and the controller use
   `autoschedule_commit` and pass `thresholds` from the card. Their compliance-specific
   pieces move into the module.
8. **Synthesiser:** `shiftSynthesizer.orchestrator.ts` uses `synthesise`. The shape
   exemption (`shape_exempt_reason`) is unchanged.

**Verify after each:** tsc, vitest, an unchanged characterisation suite, and a shorter
boundary-test list. After the last one the boundary test is green.

### 6. Fix: "never answered" is never a pass

`validateCompliance` falls back to a local check that sees only past dates and zero-length
shifts. Create and publish refuse that (`engineReached`). Its six other callers read the
verdict directly: `ComplianceTabContent`, `useComplianceRunner`, `BidComplianceModal`,
`OpenBidsView`, `EmployeeBids.page` and `UnifiedSwapModal`.

- Through the front door, a fallback verdict is `UNCHECKED`, never `PASS`.
- Audit each of the six screens. Any that shows "compliant" on a fallback shows
  "not checked" instead.
- Regression test: mock the RPC to fail and assert `UNCHECKED` and the "not checked" label.
  It must fail on the old code (memory: verify a regression test fails on old code).

Display only: the database trigger already refuses at commit.

### 7. Fix: trading checks the same facts as assignment (M14)

`validateSwapCompliance` gives the swap engine no qualifications, contracts or shift
requirements, so qualification, employment-target and per-contract rules never fire in the
app for a trade. The database trigger catches them at commit, with a worse message and
after the employee has already accepted.

- Load both parties through `context/`, the loader assignment uses. Requirements come from
  the shift rows.
- Regression test: a trade where party B lacks a qualification the offered shift needs.
  The old code reports feasible; the new code reports BLOCKING `V8_QUALIFICATIONS`.

This changes what the app shows for a trade: it now refuses earlier, for something the
database already refused. Characterisation cases that encoded the gap are updated in the
same commit, with the reason in the commit message.

### 8. Remove what the move orphaned

- `compliance.service.ts`, the old builder location, and exports with zero importers once
  callers have moved (check `runRule` and `getRegisteredRules`).
- Every removal is confirmed with a repo-wide grep. Graphify's TS edges are incomplete, so a
  missing edge is not proof.

### 9. Close out

- Update `docs/rulebook/12-compliance-engine.md` §1.2. It still describes six entry points
  and the retired edge function.
- Run `scripts/graphify/refresh.sh` and `python3 scripts/graphify/check.py`.
- Run `npm run verify`, then open one PR for the branch and merge once CI is green.

## Risks

| Risk | Mitigation |
|---|---|
| A caller relied on a field of an engine-specific result (`solverResult.violations`, `V8OrchestratorResult.consolidated_groups`, the bucket map) | `Verdict` keeps a typed `raw` for one release where the step 1 DOM dumps show a screen needs it; remove in Phase 2 |
| Moving context loading changes **when** data is fetched (preview screens fetch per keystroke today) | The loader keeps the existing cache (`employee-context-cache.test.ts`); no new fetches per call |
| `assignShift.command` uses stage `PUBLISH` for every context | `stage-policy` keeps that mapping for `assign`; renaming stages is cosmetic and waits for Phase 2 |
| The boundary test blocks unrelated work mid-phase | It lands in step 4 as an allow-list of today's deep imports that shrinks each commit, and is empty by the end |
| A step changes a verdict nobody noticed | The characterisation suite runs after every commit; only steps 6 and 7 may change it, each in its own commit |

## Size

About 40 files: the 37 callers, the new `api/` and `context/` files, the boundary and
characterisation tests, and one doc. No database work.
