# Compliance module — Phase 2: the numbers leave the code

Part of [multi-organization.md §16](multi-organization.md#16-compliance-one-module-rules-per-country-decided-2026-12-04).
Follows [Phase 1](compliance-module-phase-1-plan.md), which must be finished first: Phase 2
changes what the engines read, and Phase 1 is what makes that one place.
Written 2026-12-04 from the code and the live database as they stand on `main`.

## Goal

ICC Sydney's rules become **the first rule set**: rows in the database that every engine
reads — the app (V8 and shape), the SQL core and its trigger, the CHECK backstop and the
CP-SAT solver. After this phase, a second rule set with different numbers is a data change,
and nothing outside the seed carries an ICC threshold.

The database also gets the front door Phase 1 gave the app: `compliance_check(stage, changes)`.

## Non-goals

- **No change to any ICC verdict.** Same rules, same tiers, same answers. BCEC keeps ICC's
  rules, as decision H8 already says.
- No layers (Statute / Agreement / Policy), no "stricter wins", no per-contract resolution.
  Phase 2 maps **one rule set per organization**; Phase 3 adds the rest.
- No authoring UI and no draft → publish lifecycle. Rule sets are written by migration and
  the service role, like the first rate cards were.
- No new rule kinds (Vietnam's overtime cap and the rest are Phase 4).
- No per-jurisdiction employment types; rules still key on FT / PT / FPT / Casual.
- Pay is untouched. `pay_rate_card_loadings` keeps its columns and pay keeps reading them.

## Assumptions to confirm before starting

| # | Assumption | Why |
|---|---|---|
| A1 | **Compliance numbers live in their own tables, not on the rate card.** This revises Q3. | The fields pay and compliance share mean different things. Pay's `ordinary_daily_cap_hours` is where overtime starts; compliance's daily limit is the most anyone may work. ICC sets both to 12h; Vietnam's would be 8h ordinary and 12h total. Statute sets (Phase 3) also have no rates, so cannot be rate cards. |
| A2 | Phase 2 resolves **one rule set per organization and date**. Per contract (Q1) is Phase 3. | ICC has one agreement. Nothing needs more until a second one exists. |
| A3 | BCEC maps to ICC's rule set, recorded as the interim H8 already describes. Q2 is decided in Phase 3. | Changing what BCEC runs is a behaviour change, and its alternative (Statute only) needs Phase 3's layers to exist. |

## Done when

1. **Every parameter is proven live in every engine that implements it.** For each
   parameter, a scenario under a non-ICC rule set gives a different verdict than under ICC,
   in TS, SQL and (where modelled) the solver, and the engines agree. A threshold still
   hardcoded somewhere passes the ICC parity check silently; this is the test that catches it.
2. The 47-scenario parity key (`eba-parity/scenarios.json`) gives the same answers in TS and
   SQL, and the Phase 1 characterisation suite is unchanged.
3. No compliance code (TS, SQL, Python) reads `pay_rate_card_loadings`.
   `shapeConfigFromLoadings` and `v8ConfigFromLoadings` are gone.
4. The only CHECK constraints left on `shifts` / `template_shifts` for compliance are platform
   invariants: valid range and break within the shift.
5. `sm_place_bid` names no rule ids; it asks `compliance_check` for stage `bid_place`.
6. Pay is unchanged: the pay fingerprint taken before the phase matches after it.
7. tsc, vitest, `npm run verify`, pytest, the SQL parity run and the graphify check all pass.

## Where the numbers live today (Verified 2026-12-04)

| Engine | Where | What |
|---|---|---|
| App, V8 | `DEFAULT_V8_CONFIG` (`v8/types.ts`) | averaging cycle and weekly limit (4 wk / 38h; security 8 wk / 42h), daily cap 12h, rest gap 600 min, student visa 48h |
| App, V8 | Constants in the rule files | 20-in-28 (`consecutive-days.ts`), FPT streak 10, daily meal break 300 / 30 (`daily-meal-break.ts`), spread 720 and casual-security engagement 180 (`daily-spread.ts`), casual engagements 2, split gap 180 (`split-shift.ts`, also `rosters/.../split-shift-eligibility.ts`) |
| App, shape | `DEFAULT_SHAPE_CONFIG` (`shape/types.ts`) | FT minimum 456, max shift 720 (security 720), spread 720, minimum engagements 180 / 240 Sunday / 240 PH / 120 training, meal break 300 / 30 / 60 / latest 300, rest pauses at 240 and 480 of 15 min |
| App, card | `shapeConfigFromLoadings`, `v8ConfigFromLoadings` | six of the above from the rate card's loadings, **AutoScheduler only** |
| SQL core | `internal.eba_evaluate` | about 15 literals: 600 / 480 rest, 720 daily, 2 engagements, 180 short-shift floor, 720 spreads, 180 split gap, 300 / 30 meal, 20 in 27+1 days, streak 10, 48h in 14 days, 38 / 42 weekly; plus "ICC EBA cl …" text in every message |
| SQL backstop | CHECKs on `shifts` | `ft_min_day` 456, `max_duration` 720, `min_engagement_floor` 120, `pt_min_engagement` 180, `rest_pause` 240 / 480 → 15 / 30, `rest_pause_increment` 15 |
| SQL backstop | Functions behind triggers and CHECKs | `shift_day_typed_shortfall` (Sunday / public-holiday floors), `shift_break_window_breach` (30–60 min, 15-minute steps) |
| SQL trigger | `fn_shift_ft_one_per_day` | an FT employee works one shift a day (cl 39.1). **Not in the 37-rule registry.** |
| Solver | `model_builder.py` | about 25 module constants mirroring the above; `min_rest_minutes` arrives in the request, set to 600 by `auto-scheduler.controller.ts` |
| Pay | `pay_rate_card_loadings` | its own 20 fields; six coincide with compliance values today |

**Latent divergence (things-we-flag #28):** a rate card whose daily cap or
minimum-engagement floors differ from ICC's would be obeyed by pay, the AutoScheduler and the
solver, and ignored by the shape gate, assignment, bidding, trading, the trigger and the CHECKs.
All cards carry ICC's values today, so nothing has diverged yet. This phase removes the
coupling instead of extending it.

## Data model

```
public.compliance_rule_sets
  id, code (unique, e.g. 'icc_sydney_ea_2025'), name, instrument (citation root),
  jurisdiction (nullable; Phase 3 uses it), created_at

public.compliance_rule_set_rules
  rule_set_id, rule_id  (PK together; rule_id must exist in the registry)
  enabled   boolean
  tier      'BLOCKING' | 'WARNING'
  params    jsonb        -- this rule's parameters, shape fixed per rule_id
  citation  text         -- "ICC EBA cl 40.1", used in messages

public.organization_compliance_rule_sets
  organization_id, rule_set_id, valid_from, valid_to (NULL = open)
  -- one row per org per period; no overlap (exclusion constraint)

internal.compliance_rule_set_for(org uuid, on_date date) → jsonb
  -- { rule_id: { enabled, tier, params, citation }, … } for the set in force
```

- **Reads:** any authenticated member of an organization using the set (rule sets are not
  secret; statute is public law). **Writes:** service role only in Phase 2.
- **Parameter shapes** are defined once, per rule id, as zod schemas next to the registry. A
  test validates every seeded row against them. SQL reads keys by name and fails loudly on a
  missing key; it never falls back to a literal.
- **The seed** is ICC's current values, generated from the Phase 1 constants by a script, so
  the seed and the old code cannot differ by a typo. ICC and BCEC are mapped from their
  earliest shift date, open-ended.

## Steps

One branch; local gates after each step; migrations applied by the usual protocol (version
sorts last, live `pg_get_functiondef` as the base for every function rewrite, hash before and
byte-compare after, never `supabase db push`); one CI run and merge at the end.

### 0. Fingerprints and baselines

- Pay fingerprint: count / count priced / sum / md5 of `id:cost:shift_pay_terms` over shifts,
  as recorded for the rate-card work.
- The 47-scenario SQL parity total, via `node scripts/gen-eba-parity-sql.mjs`.
- Timing for a bulk publish and a template apply of a few hundred shifts. The trigger work in
  step 4 must not make these noticeably slower.

### 1. Tables, resolver and ICC seed

- Migration: the three tables, RLS, grants, `internal.compliance_rule_set_for`.
- Seed ICC: one row per registered rule (37), plus the unregistered FT one-shift-per-day rule
  as rule 38 (step 7). Map ICC and BCEC.
- Tests: the registry and the seed list the same rule ids (both directions, like
  `registry-parity.test.ts`); every row's `params` passes its schema; every `tier` equals the
  registry's tier.

**Verify:** `compliance_rule_set_for(icc, today)` returns 38 rules; the TS seed test passes.

### 2. App engines read the rule set

- The Phase 1 `context/` loader resolves the rule set for the shift's organization and date.
  Cache it the way the employee context is cached: cache the promise, never a failure.
- `checkCompliance` builds `V8Config` and the shape config from the set and passes them in.
  The rule-file constants become parameter reads.
- Hit messages take the citation from the set instead of an "ICC EBA" string.
- `DEFAULT_V8_CONFIG` and `DEFAULT_SHAPE_CONFIG` stop being runtime defaults. They survive as
  `ICC_SEED`, the input to the seed generator and to tests. An engine called without a rule
  set throws; it does not fall back to ICC. A missing rule set is a bug, not a default.

**Verify:** characterisation suite unchanged. New liveness tests: for each parameter, a
synthetic rule set that changes it changes the TS verdict (for example `rest_gap.min = 720`
flags an 11-hour gap that ICC passes).

### 3. SQL core reads the rule set

- `internal.eba_evaluate(p_facts, p_shifts, p_params jsonb)`. The literals become reads from
  `p_params`, and the messages use its citations.
- `internal.eba_check_assignment` resolves the set for the shift's organization and date and
  passes it on.
- **Back-compat while the app deploys:** `p_params` defaults to NULL, which resolves the
  organization's set inside the function. It never means "use literals".

**Verify:** the SQL parity run still reports 47/47. Extend `gen-eba-parity-sql.mjs` with the
step 2 liveness scenarios: TS and SQL must agree under the synthetic sets too.

### 4. The CHECK backstop becomes a trigger that reads the set

CHECKs cannot read a table, so the ICC-valued ones move into one BEFORE trigger,
`fn_shift_shape_guard`, on `shifts` and `template_shifts`. `shift_day_typed_shortfall` and
`shift_break_window_breach` take their numbers from the set.

- **Ported exactly, including what the backstop deliberately cannot see.** Memory
  `compliance-consolidation-shipped`: a backstop that refuses a shift the app accepts is an
  outage. No strengthening in this step.
- Kept as CHECKs (platform invariants): `shifts_shape_valid_range`,
  `shifts_shape_break_within_shift`.
- Dropped as CHECKs, now in the trigger: `ft_min_day`, `max_duration`, `min_engagement_floor`,
  `pt_min_engagement`, `rest_pause`, `rest_pause_increment`, `break_window`, and the two
  `template_shifts` equivalents.

**Verify:** the five rollback-only DO-block probes from the original backstop (accept a lawful
8h casual; refuse a 13h shift, an FT 2h day, an 8h with no break, a 90-minute casual) give the
same answers before and after. Add one probe per liveness parameter under a synthetic set. Then
the step 0 timings.

### 5. The database front door

- `public.compliance_check(p_stage text, p_changes jsonb)` returns the same row shape as
  `eba_check_assignment` plus `layer` and `citation`. Guard: `sm_request_is_system()` or
  `can_view_employee_schedule`; anon revoked (the definer-RPC rules).
- `internal.compliance_stage_policy(stage)` says which rules and tiers a stage runs. It mirrors
  the Phase 1 TS `stage-policy.ts`, and a test reads both and compares them.
- `sm_place_bid` calls `compliance_check('bid_place', …)` (M15). The five rule ids move into
  the stage policy.
- `trg_shift_eba_compliance` calls it with stage `commit`.
- `public.eba_check_assignment` stays as a thin wrapper for one release. The Phase 1
  `engines/server.ts` adapter switches to `compliance_check` in the same branch.

**Verify:** a bid that fails one of the five rules is still refused with the same rule id. The
trigger refuses the same parity scenarios. The stage-policy parity test passes.

### 6. The solver receives the rule set

- The request gains `compliance_policy`, a Pydantic model carrying every threshold
  `model_builder.py` uses (about 25). The module constants become reads from it.
- The controller sends the resolved set's values and stops hardcoding `min_rest_minutes: 600`.
- `v8ConfigFromLoadings` and `shapeConfigFromLoadings` are deleted. The AutoScheduler's V8 and
  shape configs come from the set like everyone else's. `pricing_policy` keeps carrying pay
  numbers only.
- Back-compat: `compliance_policy` is optional, and its absence means the ICC seed values.
  That is the one place an ICC default survives, and only until the controller always sends one.
- `solver-threshold-parity.test.ts` is rewritten. Today it reads Python source for literals;
  afterwards it checks that the ICC seed equals `compliance_policy`'s defaults, field by field.

**Verify:** pytest, including a liveness test (a 12-hour `min_rest` changes the solution). The
optimizer's test environment is the known-awkward one: venv without pip, and a possibly stale
image (memory `optimizer-service-test-env`).

### 7. Register what was unregistered

- `fn_shift_ft_one_per_day` (cl 39.1) becomes registry rule 38,
  `FT_ONE_SHIFT_PER_DAY`, with `params: { max_shifts: 1 }`. It stays database-enforced, as
  today; showing it in the app earlier would be a behaviour change and waits for Phase 3.
- `fn_full_time_shift_rules` (FT cannot be bid on, traded or cancelled by hand) is workflow
  policy (M7), not compliance. Record it in the workflow-settings inventory; do not move it.

### 8. Remove and record

- Delete the two mappers, the runtime defaults, the "ICC EBA" literals in SQL messages and
  the duplicate split-gap constant in `rosters`.
- Mark things-we-flag #28 fixed. Update §16: M11 and M15 resolved, Q3 revised (A1).

### 9. Close out

- Run the graphify refresh and check, `npm run verify`, pytest and the SQL parity run.
- Compare the pay fingerprint with step 0.
- Open one PR and merge once CI is green. Apply the migrations by the protocol.

## Risks

| Risk | Mitigation |
|---|---|
| Trigger cost: the rule-set lookup now runs on every shift write | Resolve once per transaction and organization, cached in a transaction-local setting (the `eba.checked` pattern). Step 0 timings gate step 4. |
| Triggers do not run under `session_replication_role = replica`; CHECKs do. Seed loads and replica-mode fixtures skip the moved rules. | Accept and record it: those paths load already-validated data. The two invariant CHECKs still apply. |
| Mixed versions during deploy (new SQL, old app; new app, old solver) | Every new parameter is optional and resolves the organization's set, never a literal. The old app keeps calling `eba_check_assignment`, which still works. |
| A rule set missing a key | Engines throw and the verdict is `UNCHECKED`; they never use a default. Seed rows are schema-checked in CI. |
| The seed differs from the old constants | The seed is generated from `ICC_SEED`, which is the old constants moved, not retyped. The 47-scenario parity and the characterisation suite run against it. |
| Someone edits ICC's live rule set by hand | Service-role writes only in Phase 2. The Phase 3 lifecycle makes published sets immutable, like rate cards (E1). |

## Size

Five or six migrations: tables and seed; the SQL core; the shape-guard trigger with its CHECK
drops; the front door with `sm_place_bid` and the trigger; plus registry rule 38. On the app
side: the loader, two configs, about 10 rule files, the controller, and the solver's
`model_builder.py` and `ortools_runner.py`. Tests: liveness (TS, SQL, Python), seed and
registry parity, stage-policy parity, and the rewritten solver parity.
