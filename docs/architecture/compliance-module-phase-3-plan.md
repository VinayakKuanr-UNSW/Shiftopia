# Compliance module — Phase 3: layers, lifecycle, and rules that fit any country

Part of [multi-organization.md §16](multi-organization.md#16-compliance-one-module-rules-per-country-decided-2026-12-04).
Follows [Phase 2](compliance-module-phase-2-plan.md) (merged as PR #95, migrations
`20261204140000`–`20261204180000` applied 2026-12-05). Written 2026-12-05.

The product is planned for every Legends Global APAC venue, so it will run under several
countries' laws. Phase 2 made ICC Sydney's rules the first rule set: data, not code. Phase 3
makes rule sets **stack** (law, then agreement, then venue policy), **resolve per shift**,
and **change safely** (draft, then publish, and a published set never changes).

## Read this first: how to work in this repo

These rules applied to Phase 2 and still apply. Breaking one means stopping to report, not
working around it.

1. **Never run `supabase db push`.** The user is away during Phase 3 and has authorised you to
   use the **Supabase MCP**, project `srfozdlphoempdattvtx`, for reads, dry runs **and applying
   migrations**. Apply one migration at a time, in version order, and only after its dry run
   passed:
   - Run the file's SQL through `execute_sql`. In the same transaction, insert its row into
     `supabase_migrations.schema_migrations` with the **file's** version and name. Check that
     table's columns first. The version must match the file, or the drift check and the
     version order break.
   - Afterwards, check that every function the migration defines byte-matches the file
     (`pg_get_functiondef` against the file) and that the row is present.
   - If an apply fails, stop. Never hand-patch the live database to make it fit. Write a
     follow-up migration instead.
2. **Dry runs:** the migrations plus probe queries inside `BEGIN; … ROLLBACK;`. Before a dry
   run, hash every function and table you will touch. Afterwards, hash again and byte-compare.
   They must be identical ("LIVE UNCHANGED"). The database is shared with a stakeholder demo,
   so nothing may leak out of a dry run.
3. Supabase is the **dev database and the only database**. There is no local DB.
4. A migration's version must **sort after every existing migration**. Check `ls supabase/migrations | tail`.
5. Base every function rewrite on the **live** definition (`pg_get_functiondef`), not the
   last migration file. Record its md5 in the migration header, as `20261204180000` does.
6. `CREATE OR REPLACE VIEW` drops `security_invoker`. Re-set it when you replace a view.
7. **The Phase 1 characterisation suite keeps every expected result** (`*.characterisation.test.ts`).
   Setup and mock edits are allowed (D7). If a snapshot or assertion would have to change,
   leave that part undone, record which one and why in a flag row, and continue (rule 14).
8. Every regression test must **fail on the old code**. Prove it by running the test against
   the old file from `git show main:<path>` written to a temp path. **Never `git stash`.**
9. **No ICC literal fallback** in any engine. A missing rule or parameter throws `RuleSetError`
   (TS) or raises (SQL), and the verdict is `UNCHECKED`. The single allowed default is the
   solver's `CompliancePolicy`, which `solver-threshold-parity.test.ts` pins to the ICC seed.
10. Every parameter you add needs a **liveness test** in every engine that implements it:
    under a non-ICC set it must change a verdict. See `parameter-liveness.test.ts` and
    `optimizer-service/tests/test_compliance_policy.py`.
11. Navigate with graphify before broad grep: `python3 scripts/graphify/ask.py brief <entity>`,
    then `impact`, `surface` and `owns`. After code changes, run `scripts/graphify/refresh.sh`
    and `python3 scripts/graphify/check.py`.
12. A bug you find but do not fix becomes a row in `docs/things-we-flag.md`.
13. Commits: conventional (`feat:`, `fix:`, …), no `Co-Authored-By`. Work on **one branch**,
    run local gates after each step, then do one CI run at the end. When every gate passes,
    push and open the PR so CI runs. **Do not merge it**; the user reviews it on return.
14. **The user is away, so do not block on questions.** Where this plan says "ask the user",
    take the default it gives, record the choice in `docs/things-we-flag.md`, and carry on.
    One rule has no default: **never change an expected ICC verdict**. If a step would do
    that, leave that part undone, record it in a flag row, and continue with the rest.

**Gates** (all must pass before you report a step done):

- `npx tsc -p tsconfig.app.json --noEmit` (the root `tsconfig.json` compiles nothing)
- `npx vitest run`
- `npm run verify`
- `cd optimizer-service && ../.venv/bin/python -m pytest -q -p no:cacheprovider`
- The SQL parity run: `node scripts/gen-eba-parity-sql.mjs`, then run the output in a dry run.
  Only a `TOTAL` row may come back.
- The pay fingerprint (below) must equal the step 0 value.
- graphify check

**Pay fingerprint.** Record these over `shifts` in step 0 and compare at the end: count,
count priced, sum of cost, and md5 of `id:cost:shift_pay_terms` ordered by id. The value on
2026-12-05 was 920 / 920 / 20051.56, md5 `a5ade5eef73123d71635a190e7c3e450`. Data may have
changed since, so take your own baseline.

**Known CI behaviour.** The "Repo rebuilds the deployed database" check fails until the user
has applied the PR's migrations, because it compares the repo with the live database. That
failure is expected. Re-run the check after the migrations are applied.

## Goal

1. **Three layers.** Each rule set belongs to one layer: *Statute* (a jurisdiction's law,
   owned by the platform), *Agreement* (an enterprise agreement or award, owned by the
   platform) or *Policy* (a venue's own choices, owned by the tenant). Where two layers set
   the same parameter, **the stricter value wins** (M5). Platform invariants stay in code,
   always on.
2. **Resolution per shift** (M6, Q1). Statute comes from the organization's jurisdiction.
   The agreement is the one named by the shift's governing contract, falling back to the
   organization's default. Policy comes from the organization.
3. **Lifecycle** (M8, E1). A set is either `draft` or `published`. Only a draft can be
   edited, and a published set is immutable. A new version supersedes the old one from a
   date. Publishing an Agreement or Policy set that is weaker than Statute for the same
   parameter is refused.
4. **Enable, disable and retier**, within the owner's rights (M4, Q4). A tenant may turn off
   or retier only Policy rules. Statute and Agreement rules change only through a new
   published version of their set. The config builders currently *refuse* any disabled or
   retiered rule (`config-builders.ts`). After this phase, every engine honours both.
5. **Authoring UI** for Policy sets (Administrator only, matching the shift-group catalogue),
   plus a read-only view of the Statute and Agreement sets in force, with citations.
6. **Employment types per jurisdiction, and security as a role attribute** (M9). Rules stop
   keying on the four ICC names, and the Schedule 3 overlay stops depending on a role-name match.
7. **Close Phase 2's open flags** (listed under step 8).

## Non-goals

- No other country's law. Phase 4 adds the first non-AU Statute set and the rule kinds it needs
  (Vietnam's overtime cap, consent-gated hours, Hong Kong's "468" threshold).
- No completion-stage check on actual worked hours (Q5): Phase 4.
- No workflow-settings catalogue (M7: casual-only trading, the 24h late-cancel threshold, the
  trade time lock, and similar). It is a separate track.
- **No change to any ICC verdict.** ICC becomes an Agreement set over an AU Statute set. Under
  stricter-wins, every ICC verdict must stay the same: AU statute is never stricter than ICC
  on any parameter seeded today. Verify that claim rather than assuming it.
- Pay is untouched (D6).

## Decisions (decided by the user, 2026-12-05)

| # | Question | Decision |
|---|---|---|
| D1 | Q1: which agreement governs a shift? | The contract's agreement, else the organization's default. Step 1 finds where a contract names its instrument (contracts are views over `hr`, `user_contracts`; pay already resolves a rate card per contract). BCEC's agreement **excludes** some staff (managers, high earners, some coordinators in their first year, cl 1.3), so a contract with no agreement must be possible: it gets Statute and Policy only. |
| D2 | Q2: what runs for BCEC? | **BCEC runs on its own 2009 agreement** (see "BCEC's agreement" below), published and mapped. This replaces the interim ICC mapping (H8). **BCEC's verdicts will change, and the user accepts that.** The point is to test compliance properly with a second real agreement. If BCEC's rules change later, a new version of the set replaces this one. |
| D3 | Q4: may a tenant retier an Agreement rule? | No. Only Policy rules. |
| D4 | Who authors Statute and Agreement sets? | The platform, through migrations or the service role. The UI only shows them. |
| D5 | Flag #41: delete `v8ConfigFromLoadings` and `shapeConfigFromLoadings`? | **Yes.** Delete them and their cap fields, and update the two characterisation files that call them (`autoscheduler.characterisation`, `front-door-parity.characterisation`). Change only the setup; leave every expected result alone. |
| D6 | Flag #44: pay's own copy of the 3h split-shift gap | **Leave it.** It stays pinned to the seed by `compliance-threshold-parity`. Revisit when a second country needs a different number. |
| D7 | Characterisation-test *setup* changes (passing a rule set) that change no result | **Accepted**, as a pattern: edits to setup or mocks are allowed when no expected verdict, snapshot or assertion changes. Say which files changed in the PR. |

## Where things stand (Verified 2026-12-05)

| What | Where |
|---|---|
| Tables | `compliance_rule_sets` (`code`, `name`, `instrument`, `jurisdiction`), `compliance_rule_set_rules` (`enabled`, `tier`, `params`, `citation`), `organization_compliance_rule_sets` (org → set, `valid_from`/`valid_to`, no overlap). 38 rules seeded for ICC; ICC and BCEC are both mapped to it. |
| SQL resolver | `internal.compliance_rule_set_for(org, date)`. Cached per transaction in settings `compliance.rs_org/rs_from/rs_to/rs_json`. Helpers: `compliance_rule_param_int/num`, `compliance_rule_citation`, `compliance_require_rules`. |
| SQL engines | `internal.eba_evaluate(facts, shifts, params)`, `eba_check_assignment`, the shape guard triggers `trg_zz_shift_shape_guard` and `trg_zz_template_shift_shape_guard`, `fn_shift_ft_one_per_day`, `shift_break_window_breach` and `shift_day_typed_shortfall` (both take `p_rules`). |
| Front door | `internal.compliance_check(stage, changes)` and the guarded `public.compliance_check`. Stage policy is in `internal.compliance_stage_policy`, mirrored by `DATABASE_STAGE_POLICY` and pinned by `database-stage-policy-parity.test.ts`. `sm_place_bid` and the commit trigger ask a stage. |
| TS | `registry/param-schemas.ts` (zod, per rule), `registry/icc-seed.ts` (`ICC_SEED`), `registry/config-builders.ts` (`v8ConfigFromRuleSet`, `shapeConfigFromRuleSet`, which refuse disabled or retiered rules), `engines/server.ts` (still calls `eba_check_assignment`, flag #40). |
| Solver | `CompliancePolicy` (27 fields) in `model_builder.py` and `CompliancePolicyReq` in `ortools_runner.py`. The AutoScheduler sends `compliance_policy` built by `solverCompliancePolicy(ruleSet)`. |
| Security | `public.shift_is_security_role(role_id)` (SQL), `is_security_role` on the solver's employee, `isFtSecurity` in V8. All of them match on the role name. |
| Employment types | `FT`, `PT`, `FPT`, `Casual`, hardcoded across the TS, SQL and Python engines. |

## BCEC's agreement (the second Agreement set)

Source: [`docs/agreements/bcec-union-collective-agreement-2009-AC327781.pdf`](../agreements/bcec-union-collective-agreement-2009-AC327781.pdf).
This is the *Brisbane Convention & Exhibition Centre Union Collective Agreement 2009*,
published with Fair Work Commission decision [2023] FWCFB 213.

> **Treated as in force (user decision, 2026-12-05).** The Commission extended this
> agreement to 30 April 2024 (FWCFB 213, order PR768381), and a replacement may since have been
> approved. The user has decided to use the 2009 text anyway: it is a real second agreement
> whose shape differs from ICC's, which is what testing needs, and the set can be versioned
> later. Map it **open-ended** (`valid_to` NULL), **not** ending on 2024-04-30: an end date
> in the past would leave BCEC with no agreement today. Cite it as "BCEC UCA 2009 cl …".
>
> **A rule with no BCEC clause is disabled in BCEC's set, never copied from ICC.** Examples:
> 20 in 28, the casual engagement cap and the split-shift gap. Statute and platform invariants
> still apply to BCEC through their own layers.

Read the PDF; the table is a guide, not a substitute. "Fits" says whether today's rule kinds
can hold it.

| Topic | BCEC (clause) | ICC today | Fits |
|---|---|---|---|
| Full-time ordinary hours | Average 38h a week over a 1–4 week cycle (4.1(1)) | Same family | Parameters |
| Full-time day | At least 7.6h (less if the employee volunteers), at most **10 ordinary** hours (4.1(1)). Hours past 10 are overtime, not forbidden, so this is **not** the daily cap. | FT minimum 456 | Parameters (minimum only) |
| Full-time, one shift a day | Worked continuously except meal breaks (4.1(2)) | `FT_ONE_SHIFT_PER_DAY` = 1 | Same |
| Full-time consecutive days | At most 5 in a Monday–Sunday week, up to 10 by agreement; on average 2 consecutive days off a week (4.1(2)) | 20 in 28 | **No**: a new kind or new parameters. Record it in a flag row. |
| Part-time | At least 12h a week on average, at most 38 (3.1(2), 4.2(2)). More than one engagement a day only by express agreement, each at least 3h, at most 10h in total (4.2(4)) | — | Partly (minimum engagement and daily total) |
| Flexible part-time | At least 624h a year (4.3(2)). 3–12 ordinary hours a day (4.3(4)). Engagements each at least 3h, at most 12h a day in total (4.3(7)). At most 10 consecutive days; one more if under 80h in the last 10 days, never past 21, at most 6 times a year (4.3(6)) | FPT streak 10 | Streak: parameters. The "+1 day" exception: **no**, record it in a flag row. |
| Casual | At most 12 ordinary hours a day (4.4(1)). Minimum engagement 3h, each engagement stands alone (4.4(4)). Any number of shifts a day (4.4(5)). Consecutive days as for flexible part-time (4.4(2)) | Casual engagements ≤ 2 a day | **Disable** the engagement cap. |
| Public holiday | Minimum engagement 4h, or pay for it (5.10(1)) | PH minimum 240 | Parameters |
| Meal break | Full-time: 30–60 min unpaid per 7.6h (4.6(1)). Part-time and casual over 6h: 30 min (4.6(2)). The employer "endeavours" to stop work going past 6h without a break, but operations may push it later (4.6(3)) | 300 min, BLOCKING | Parameters: threshold 360. **Tier WARNING**, because 4.6(3) is an endeavour. |
| Rest pauses | 10 min paid after 4 consecutive ordinary hours, another 10 min after 7.6h. The two may combine into 20 min, but not next to the meal break (4.7(1)) | 15 min at 240 and 480 | Parameters (240 / 456, 10 min), if the kind takes a list |
| Rest between shifts | 10h; shorter by written agreement (4.10). Multi-hire: 8h (2.4(e)) | 600 / 480 | Same |
| Split shift | Spread at most 12h (4.11); **no maximum gap** | Spread 720, gap 180 | Spread: same. **Disable** the gap rule. |
| Weekend days | 52 a year (1 July–30 June); past that, only with the employee's consent (4.13) | — | **No**: a consent-gated count, Phase 4. Record it in a flag row. |
| Roster notice | Posted 6 days ahead and at least 7 days long. Changes: permanent staff 6 days (24h in an emergency), flexible part-time 2 days, casual 2 hours (4.8) | — | **No**: a notice-period kind (`proposedAt`, M2), Phase 4. Record it in a flag row. |
| Security (MOA, prevails over the agreement) | 12h continuous rotating shifts, average 40.25 ordinary hours a week, half days and half nights, 30 min unpaid meal break in each shift | Sch 3 overlay: 42h over 8 weeks | The security overlay, with BCEC's numbers. This confirms M9: overlays are per agreement. |
| Employment types | Full-time, part-time, flexible part-time, casual, **temporary / fixed-term** (2.2(1)) | Four types | Step 5: map the fifth local type to a basis. |

Pay-only, not compliance: wages (3.3), overtime at 1.5× (4.5), public holidays at 2.5×,
night 20% (4.14), split-shift and meal allowances, casual loading 23%, and security's
annualised salary with a 27% loading.

## Data model (proposal; confirm in step 1)

```
compliance_rule_sets
  + layer         'statute' | 'agreement' | 'policy'
  + status        'draft' | 'published'
  + version int, supersedes uuid NULL, published_at, published_by
  -- trigger: a published set and its rules cannot be updated or deleted

compliance_rule_set_rules
  + citation_variants jsonb NULL   -- per-branch citation (flag #34), e.g. { "security": "Sch 3 §3.1" }

organization_compliance_rule_sets
  + layer          -- one agreement default and one policy set per org per period
  -- statute is NOT mapped here: it comes from organization_jurisdiction(org)

jurisdiction_statute_rule_sets (jurisdiction, rule_set_id, valid_from, valid_to)

contract → agreement: wherever D1 finds the contract's instrument
```

- **Strictness is metadata on the parameter**, defined once beside each zod schema in
  `param-schemas.ts`: `{ key, stricter: 'lower' | 'higher' }`. For example, a max daily
  minutes is stricter when lower, and a min rest gap is stricter when higher. A parameter with
  no direction cannot be merged, and the build fails. The SQL side reads the same metadata from
  a generated table or function. Write a parity test like `database-stage-policy-parity`.
- **The merged set** is `internal.compliance_rules_for_shift(org, contract, date)`. It returns
  the same JSON shape as today plus, per rule, `layer` and `decided_by` (set code and version),
  so a verdict can say which layer decided it (M2). Cache per (org, agreement, date) range, as
  the current resolver does.
- **Tier and enabled under merge:** BLOCKING beats WARNING. A rule enabled in any binding layer
  is enabled, and a tenant can disable only Policy rules.

## Steps

### 0. Baselines and housekeeping
- Take the pay fingerprint, the parity total, and timings for a bulk publish and a template
  apply of a few hundred shifts (Phase 2 measured about 977 ms for 290 shifts and 192 ms
  for publish).
- **Flag #38:** regenerate `src/platform/supabase/types.ts`. Use `npm run db:types` (it needs
  `npx supabase login`) or the Supabase MCP `generate_typescript_types`. The file is generated,
  so never hand-edit it. Regeneration also brings in older drift and surfaces **two existing
  type errors**: `rosters/api/demandTensor.queries.ts:49` (`explanation` may be null) and
  `settings/hooks/useSettings.ts:72`. Fix both in the same commit. Flag #38's text gives the
  path as `src/types/supabase.ts`; correct it.

### 1. Answer D1 from the data
Trace how a contract reaches its rate card and instrument (`ask.py brief user_contracts`,
`surface rate_card`). Write the finding into this doc before designing the contract →
agreement link.

**Finding (Verified 2026-12-05 against live DB `srfozdlphoempdattvtx` and graphify):**
- `public.user_contracts` is a `security_invoker = on` view over `hr.user_contracts` (46 columns).
  `public.shifts.user_contract_id` links each shift to its governing `hr.user_contracts` row.
- Pay does **not** map a contract to its own rate card (`multi-organization.md` §11 R5 deferred
  per-contract cards): `internal.shift_pay_terms(s)` resolves the rate card per organization and
  date via `public.organization_rate_card(s.organization_id, s.shift_date)`, then reads
  `hr.user_contracts` (and `hr.contract_pay_terms`) for `pay_basis` (`eba_level` / `salary`),
  `remuneration_level`, `annual_salary`, `employment_status`, `contracted_weekly_hours`, and
  apprentice/trainee/SWS flags.
- Live `hr.user_contracts` holds 522 rows: ICC has 454 `eba_level` and 67 `salary` rows (all 67
  carry `eba_exclusion_reason = 'above_threshold'`); BCEC has 1 `eba_level` row. Under ICC,
  `pay_basis = 'salary'` contracts still evaluate under ICC's agreement with salaried-advisory
  downgrades (pinned by parity scenarios #6 and #19), so `pay_basis = 'salary'` cannot be
  overloaded to mean "no agreement".
- **Contract → agreement link design:** Add two columns to `hr.user_contracts` (re-exposed on
  `public.user_contracts` with `security_invoker = on`):
  1. `agreement_rule_set_id uuid NULL REFERENCES public.compliance_rule_sets(id) ON DELETE RESTRICT`
     — explicit published Agreement set governing this contract (`NULL` = fall back to the
     organization's default Agreement mapping for the shift date).
  2. `agreement_excluded boolean NOT NULL DEFAULT false` — when `true`, no Agreement applies to
     this contract (e.g. BCEC cl 1.3 exclusions); the shift resolves **Statute ∘ Policy only**.
  3. Invariant: `CHECK (NOT (agreement_excluded AND agreement_rule_set_id IS NOT NULL))`, plus a
     trigger ensuring any non-null `agreement_rule_set_id` references a `published` set in layer
     `'agreement'`. Existing rows default to `(NULL, false)`, leaving every ICC verdict unchanged.

### 2. Layers, lifecycle and merge in SQL (migrations)
Tables and columns as above. Add the immutability trigger and `publish_compliance_rule_set(id)`,
which refuses a set that is weaker than Statute and records who published it. Seed an AU
Statute set from `jurisdictions` (today: only the student-visa limit) and re-layer ICC's set
as an Agreement. Add `compliance_rules_for_shift`, and switch every SQL reader from
`compliance_rule_set_for` to it. The dry run must show parity and an identical pay fingerprint.

Also seed **BCEC's agreement as a draft Agreement set**, from the table above. Leave out
the rules that need a new kind, and record them in a flag row. Keep it a draft in this step:
the engines cannot honour disabled rules until step 3, and the TS config builders would throw
`RuleSetError` for BCEC today. Step 3 publishes it and switches BCEC over.

### 3. Merge in TS and the solver
Make the same merge, using the same strictness metadata, in `compliance/registry`. Then delete
the refusals in `config-builders.ts`. Every engine must honour `enabled=false` and a changed
tier. Add one liveness row per engine for disabling a rule and one for retiering it. The
solver is still sent one merged `compliance_policy`; it never sees layers.

**Then switch BCEC over (D2).** Do this in its own migration, after the engines honour
disabled rules:
- Before switching, run a read-only report: how many of BCEC's existing shifts would breach
  BCEC's set, by rule. Put the counts in the PR. Existing rows are not rechecked, because
  triggers fire only on writes, but the next edit to a breaching shift will be refused, and
  the user should know which ones.
- Publish BCEC's set. End the interim ICC mapping for BCEC and map BCEC's set from BCEC's
  earliest shift date, open-ended.
- Tests, in every engine: under BCEC's set, at least one verdict differs from ICC's. Cover a
  third casual shift in a day (allowed at BCEC, refused at ICC), a split shift with a gap
  over 3h (allowed at BCEC), and a 5h30 shift with no meal break (no breach at BCEC, a
  breach at ICC). Also prove that ICC's verdicts did not change.

### 4. Per-branch citations and messages
Do flags #34, #37 and #46. Each engine's messages take their citation from the merged rule
(`citation_variants` where a branch has its own clause). No "ICC EBA" text may remain in TS,
SQL or Python, and a source-reading test, run with comments stripped, enforces it.

### 5. Security as a role attribute; employment types per jurisdiction
- Add a role attribute (for example `roles.compliance_overlays text[]`, holding `security`)
  and set it for today's security roles. Then `shift_is_security_role`, `isFtSecurity` and
  the solver's `is_security_role` read the attribute, not the name. Under ICC, verdicts must
  not change.
- Add a jurisdiction-scoped employment-type catalogue that maps each local type to the basis
  the rules key on. Rules keep their four bases, and AU maps one to one. This is the minimum
  that lets Phase 4 add a country without renaming FT, PT, FPT and Casual.

### 6. The front door, end to end
Do flag #40: `engines/server.ts` calls `compliance_check(stage, changes)`. This changes what
the Phase 1 characterisation suite mocks. That is allowed under D7 if no expected result
changes; if one would, stop that part and record it in a flag row. Then put
`FT_ONE_SHIFT_PER_DAY` into the labour layer (flag #47), so the Add Shift pre-check reads
`max_shifts` from the set instead of assuming one. The database already refuses the same
writes, so the app only shows the refusal earlier. Describe that in the PR.

### 7. Authoring UI
Build it on the page-layout contract (`docs/` and the memory "page layout contract"). Do not
restyle existing screens. It lists the sets in force for the organization by layer, each with
its citation and version. Administrators can edit a **draft Policy set**: enable, disable,
retier, and change parameters, validated by the zod schemas. They can publish it with an
effective date, and the server refuses anything weaker than Statute. Writes go through a
definer RPC guarded like the other definer RPCs (the memory "72 guarded"), never a direct
table grant.

### 8. Remaining Phase 2 flags
- #35: the rest-gap label in `ComplianceTabContent`. Changing it changes a characterisation
  snapshot, so **leave it** and keep the flag open.
- #39: casual event security's 4h minimum. Either choice changes a verdict, so **leave it**
  and keep the flag open.
- #41, #44: as decided under D5 and D6.
- #45: the AutoScheduler capacity pre-check reads the run's set (720 vs 600).

### 9. Close out
Run every gate, the parity check and the pay fingerprint. Run the graphify refresh and check.
Update `multi-organization.md` §16 (M4–M9 and Q1–Q4 as implemented) and the flag rows. Push
and open the PR, wait for CI and fix anything red. **Do not merge.** Then report to the user
with:
- the migrations applied, in order, and the proof each one matches its file;
- every default you took because the user was away (rule 14);
- what the graph showed;
- what changed;
- the checks run and their results;
- the remaining risks.

## Done when

1. A set can be drafted, published, superseded and never edited after publishing. Publishing
   an Agreement or Policy set that is weaker than Statute is refused (SQL test).
2. Every engine resolves per shift: Statute ∘ Agreement(contract or org default) ∘ Policy,
   with stricter-wins, and a verdict names the layer and the set version that decided it.
3. Disabling and retiering are honoured everywhere they are allowed and refused everywhere
   else. Each has a liveness row in TS, SQL and the solver.
4. ICC: the 47-scenario parity and the characterisation suite are unchanged, or every change
   was approved by the user. Pay fingerprint identical.
5. No "ICC" text and no role-name match for security remain in any engine.
5a. BCEC resolves to its own published 2009 set, and tests in every engine show BCEC and ICC
   giving different verdicts where their agreements differ.
6. Flags #34, #35, #37–#41, #44–#47 are closed or re-recorded with a decision.
7. All gates pass.

## Risks

| Risk | Mitigation |
|---|---|
| The merge changes an ICC verdict because statute is wrongly seeded as stricter | Run parity and the characterisation suite after step 2; a test asserts that ICC's merged set equals today's `ICC_SEED`. |
| Per-contract resolution makes every trigger look up the contract | Cache per (org, agreement, date). Re-time against the step 0 baselines. |
| A tenant weakens a rule through Policy | Strictness is enforced at publish (SQL) and again at merge. A Policy value weaker than Statute or the Agreement never wins, because the merge takes the stricter value. |
| Two engines merge differently | One strictness table, generated into SQL and read by TS. A parity test like `database-stage-policy-parity`. |
| BCEC changes behaviour (D2) | Intended. Report the breaching existing shifts before switching (step 3). The switch is its own migration, so it can be reverted by mapping ICC back. |
| An applied migration is wrong | Dry run first, byte-compare after. Never hand-patch live; write a forward migration. |
