# Casual Employee Fairness Engine — Code/Architecture Audit

**Scope:** `casual_fairness_ledger` / `recompute_casual_fairness` system on branch `feat/casual-fairness-engine`
(commit `43c33dbb`, merged into this branch at `05252f9b`). Audit only — no code changed.

**Explicitly out of scope:** the older, separate `fairness_ledger` / `fairnessLedger.service.ts` F1/F3 system on
`main`, already in production. It was not touched or re-audited beyond confirming it is not what this branch's new
tables/functions operate on.

**Method:** read actual source on the checked-out branch (SQL migrations, TS domain module, Python optimizer,
tests, design doc). Graphify was not used for retrieval — the graph in this repo predates this branch and does not
contain `casual_fairness_ledger`/`recompute_casual_fairness`; a targeted `ask.py brief` would have returned stale
or empty results, so navigation was done by direct grep/read of the branch's own files, cross-checked against the
SQL and TS test suites (which pin exact numeric behaviour) rather than against the graph.

Files read in full: `supabase/migrations/20261107030325_casual_fairness_engine.sql`,
`supabase/migrations/20261107035312_casual_fairness_engine_hardening.sql`,
`src/modules/rosters/domain/fairness-ledger.ts`, `docs/design/fairness/casual-opportunity-fairness.md`,
`supabase/tests/casual_fairness_engine.sql`, `src/modules/rosters/services/fairnessLedger.service.ts`,
`src/modules/rosters/api/fairnessLedger.queries.ts`, `src/modules/scheduling/__tests__/casual-fairness-wire.test.ts`,
`src/modules/rosters/domain/__tests__/fairness-ledger.test.ts`,
`src/modules/rosters/domain/__tests__/fairness-scoring-parity.test.ts`,
`src/modules/rosters/services/__tests__/fairnessLedger.staleness.test.ts`,
`src/modules/availability/api/__tests__/team-fairness-standing.test.ts`,
`src/modules/planning/bidding/ui/views/OpenBidsView/BidLedgerImpact.tsx`,
`src/modules/planning/bidding/ui/views/OpenBidsView/bid-fairness.ts` (+ its test),
`src/modules/planning/bidding/api/bidding.api.ts`, plus targeted reads of
`src/modules/scheduling/auto-scheduler.controller.ts` (fairness wiring, greedy fallback scoring),
`optimizer-service/model_builder.py` (fairness data model, SC-4/SC-10/SC-11/SC-11b, eligibility, tier assembly),
`src/modules/rosters/services/eligibility.service.ts`, `src/modules/availability/api/team-availability.api.ts`,
and the `sm_select_bid_winner` / `billables` / `fn_capture_shift_event` definitions in
`supabase/migrations/20261104095045_bidding_b1_integrity.sql` and
`supabase/migrations/20261102141636_timesheets_actuals_and_billables_split.sql`.

---

## A. Executive assessment

**Verdict: this is a genuinely well-engineered implementation of a *specific, narrow* fairness definition —
"equal split of eligible-and-available opportunity" — and that definition has real, confirmed gaps that make it
gameable and, in one dimension, potentially wrong by construction once the org's eligibility model grows past what
the ledger's SQL re-implements. It is not fair in the sense a casual would recognise ("do I get my share of the
good and bad shifts"); it is fair in the narrower, defensible sense "given what you opted into, did you get your
share of it" — and the gap between those two is exploitable.**

The engineering quality is high: the SQL and TS pricing kernels are pinned together by a parity test that reads
`model_builder.py`'s literal source (`fairness-scoring-parity.test.ts`), the SQL test fixture
(`supabase/tests/casual_fairness_engine.sql`) exercises multi-contract dedup, cancelled/unbilled/out-of-range
shifts, overtime pools, and window-narrowing with exact numeric assertions, confidence weighting is applied
consistently in three independent places (TS `effectiveDebtsByEmployee`, Python `_casual_debts`, the cross-org
aggregator), and the design doc is unusually honest about its own limits ("Known limits: skill and licence
requirements are not part of eligibility").

The three biggest risks:

1. **Availability-gated opportunity is directly gameable** (Q1). Because the "pool" a shift's hours are split
   across is *who declared availability*, an employee who simply never declares availability for Sunday/night/PH
   work never enters the denominator for those metrics — they are not charged a debt for opting out, they are
   invisible to the metric entirely. A selectively-available casual can monopolise desirable shifts and completely
   avoid undesirable ones while the ledger reports them as "at fair share" in every metric it still tracks for
   them. See Q1 and the gameability worked example.
2. **The SQL ledger's eligibility is a second, independently-maintained copy of the solver's eligibility rule, and
   it is already narrower** (Q4). `employee_eligible()` in `model_builder.py:1174-1189` already has a (currently
   dormant, `enforce_skill_match=True` by default) skill/licence gate; `capture_fairness_opportunities` in the SQL
   migration has no equivalent and cannot have one without a schema change, because `shifts.required_skills` /
   `required_licenses` are free-text arrays with no join target in `hr.user_contracts`. Today this is a documented
   non-issue only because nothing populates `required_skill_ids`/`license_ids` on the optimizer payload (verified:
   no assignment site exists anywhere in `src/`). The day a certification-gated shift target ships, the ledger will
   silently start counting uncertified casuals into `|E_s|` for shifts they can never legally work, diluting the
   certified casuals' real fair share — with nothing in the test suite or the engine itself positioned to catch it.
3. **Fairness in bidding is 100% advisory; nothing enforces it, and nothing distinguishes a manual override from an
   automated assignment once a shift is billed** (Q6). `orderBidsByFairness` only re-sorts a displayed list
   (`bid-fairness.ts`); `sm_select_bid_winner(p_shift_id, p_winner_id, …)` accepts any bidder with a pending bid —
   there is no DB-side check that the winner matches fairness order, or even a warning if it doesn't. Once billed,
   `recompute_casual_fairness`'s `work` CTE reads `billables` by `status='approved'` only; `billables` has no
   column recording whether the assignment was automated, a bid win, or a manager drag-and-drop override
   (`supabase/migrations/20261102141636_timesheets_actuals_and_billables_split.sql:60-123`). A manager who
   consistently overrides the fairness-sorted bid list in one direction produces exactly the same ledger row shape
   as an unbiased process — the debt signal cannot distinguish "the algorithm balanced this" from "the manager
   played favourites and the ledger is now reacting to it."

None of this means the engine should be discarded — the core mathematics (equal split of billed hours across a
snapshotted opportunity pool, confidence-weighted by sample size) is sound and well-tested for what it claims to
do. But "casual fairness" as currently built measures *distribution of declared-available, contract-eligible,
billed work*, not *distribution of opportunity to work the shifts the roster actually needed covered*. Section J
gives the final recommendation.

---

## B. Answers to the seven questions

### Q1 — Relative fairness vs. employee-controlled availability

**Does opportunity-adjustment reward/punish voluntarily restricted availability? Is it gameable?**

Confirmed gameable, by construction. The pool `E_s` for a shift is defined in
`capture_fairness_opportunities` (`supabase/migrations/20261107030325_casual_fairness_engine.sql:149-209`, tightened
in the hardening migration at `…035312…:51-119`) as: contract-eligible casuals **who also have an availability slot
fully containing the shift** (`is_available`), minus anyone on approved leave. An employee who never declares
availability for a category simply never appears in `E_s` for it, which means:

- They accrue **zero opportunity** for that metric — not a penalty, not a "deemed unavailable" debt, nothing. A
  metric with `opportunities = 0` gets **no row at all** (`HAVING sum(opportunities) > 0`,
  `…035312…hardening.sql:221`; same invariant asserted in `fairness-ledger.ts:38` comment "A metric with no
  opportunity has no row (no debt)" and tested at `casual_fairness_engine.sql:279-282`, "no zero-opportunity
  metrics... for D/E/F").
- Meanwhile their *declared* categories are priced normally, and because the pool for those shifts only ever
  contains people who also opted in, a selective casual's "fair share" of the categories they like is computed
  against a pool that already excludes everyone who doesn't like those shifts either — it does not get artificially
  inflated for them, but it also never penalises them for the work they refuse.

**Worked example.** Four casuals, 91-day window, one Sunday 8h shift/week (13 Sundays), one weekday 4h day shift
every weekday the org needs covering (~65 shifts over the window):

- A, C, D declare available every day, including every Sunday/night/PH.
- B declares available **only** for weekday day shifts — never Sunday, PH, or night, all quarter.

Over the window, B accrues `opportunityCount = 0` for `sunday_hours`, `night_hours`, `public_holiday_hours` — no
row, `confidence` undefined, no debt either direction. A/C/D split the 13 Sundays three ways: if actually billed
evenly, each gets `expected = actual = 13×8/3 ≈ 34.7h`, debt ≈ 0 for all three — meanwhile they are also absorbing
100% of the undesirable-hours burden the EBA cl 41 penalty rates exist to compensate, and SC-10/SC-11 are actively
fighting each other to keep that burden *evenly split among the three of them*, never considering B as a candidate
to redistribute to because B was never in the pool. B, meanwhile, picks up disproportionately more weekday day
shifts (frequently the *only* person available if A/C/D are also rostered on recovery days after Sunday night
work), and if B's `total_hours` ever shows as "owed" relative to A/C/D's heavier total load, **SC-11b will bias the
solver toward giving B even more of the desirable work** — the ledger has no way to know B's low total is a result
of self-exclusion from the undesirable categories rather than being under-rostered.

This is the core design tension: the model answers "given the shifts you opted into, did you get your fair share
of *those*" — which is a defensible question — but it is reported and consumed (in bid review, in the solver) as
"fairness," which implies the broader claim "are you carrying your share of the roster's full burden." Those are
different claims and the system only computes the narrower one.

**Is a minimum-opportunity threshold needed?** The `confidence = min(1, opportunityCount / CONFIDENCE_SHIFTS)`
mechanism (`fairness-ledger.ts:54`, `recompute_casual_fairness`'s `p_confidence_shifts` default `10`) dampens
*noisy* debt (few observations), but it does not address *systematic non-participation* — a metric with zero
opportunities is not merely low-confidence, it is **absent**, and absence is indistinguishable from "this category
doesn't exist for this org" at the data layer. A genuine fix needs a separate signal: "this casual has declared
zero availability for category X over the whole window" is operationally different from "this casual hasn't had
the chance yet," and today both produce the identical ledger state (no row). See section F/H for a proposed
`opportunity_coverage` surfacing.

**Is the 91-day rolling window long enough for irregular casuals?** `p_window_days` defaults to `91`
(`…030325…:219`, confirmed unchanged in the hardening migration at `…035312…:124`; also the TS/design doc's stated
default). For a casual who works roughly weekly this is ~13 observations per metric category they participate in —
plausible. For an *irregular* casual who works every 3-4 weeks, 91 days captures perhaps 3-6 relevant shifts total,
so `opportunityCount` rarely clears the confidence threshold of 10 (`confidence` commonly sits in the 0.3-0.6
range for their entire tenure) — their longitudinal fairness signal is structurally weak, by design, for as long as
they stay irregular. This is defensible (low-confidence signals should steer less) but worth stating plainly: the
engine is *tuned for regular casuals* and is close to inert for irregular ones.

**Window roll-off discontinuity (not asked, but found while verifying the window math):** the window is a sliding
`[p_as_of − 90, p_as_of]`, recomputed nightly from scratch (`DELETE … INSERT` in
`recompute_casual_fairness:145/236`, not an incremental update). For an irregular casual whose few shifts are a
large fraction of their total history, a single large shift rolling off the back of the window on day 92 can swing
their debt by its full value overnight, with no transition. This is listed as edge case E-14 below.

### Q2 — Multi-role / multi-department / multi-venue employees

**Is fairness cohort-scoped correctly? Could the same person be double-counted?**

Not double-counted for a single shift: `capture_fairness_opportunities`'s `eligible` CTE is `SELECT DISTINCT … s.id,
employee_id` (`…030325…:157-158`, preserved in the hardening version at `…035312…:69-70`), and the SQL test fixture
explicitly covers this — employee `C` holds two contracts matching the same shift (one scoped to a sub-department,
one org/dept-wide with `sub_department_id IS NULL`) and the test asserts "C holds two matching contracts: must
appear once" and checks the row count (`casual_fairness_engine.sql:62, 185-189`). Confirmed correct.

**But cohort scoping is coarser than "department/sub-department/role," and that is a real design gap.** The
`casual_fairness_ledger` primary key is `(organization_id, employee_id, metric)`
(`…030325…:72`) — **one row per employee per metric per organization**, not per department. A shift's pool `E_s`
is correctly scoped to that shift's department/sub-department/role (the `eligible` CTE's join conditions), but once
computed, every department's/venue's contribution to a multi-department casual's debt is **summed into the same
row**. Concretely: if Department A runs chronically short-staffed on Sundays and Department B is comfortably
staffed, a casual who holds contracts in both will have their Department-A Sunday overage netted against
Department-B's (lower) demand in one combined `sunday_hours` debt — and because the autoscheduler reads the whole
org's ledger unfiltered by department
(`fairnessLedgerService.getStandingsWithStatus(orgId, null)` at `auto-scheduler.controller.ts:1309`, confirmed by
`casual-fairness-wire.test.ts:116-120`, "reads the whole organization ledger, never an id list"), **a debt accrued
in Department A will suppress or boost that person's SC-11 priority for Department B shifts in the same
optimizer run**, even if the two departments have disjoint casual pools and no real fairness relationship to each
other. Whether this is correct depends on whether the EBA/org intends fairness to be a single enterprise-wide
obligation or a per-department one — the code has made the former choice implicitly (by the PK shape), and nothing
in the design doc states this as a deliberate decision (contrast with the eight explicitly-called-out "Decisions
that differ from the first draft" in the design doc — department-level vs. org-level scoping is not among them, so
this reads as an oversight rather than a choice).

**Cross-organization scoping is handled, and handled differently for two different consumers.** A person active in
multiple organizations has their debt **summed and confidence recomputed from the combined opportunity count**
when read by `getTeamFairnessStanding` (`team-availability.api.ts:588-600`, confirmed by
`team-fairness-standing.test.ts:39-49` — ALICE's two per-org rows, debt `-4`/opportunities `4` and debt
`2`/opportunities `3`, correctly combine to debt `-2`, opportunities `7`, `confidence = min(1, 7/10) = 0.7`, not a
naive sum of the two per-org confidences). This is the *Team Availability overlay's* presentation logic — a
manager-facing view of someone's whole-person standing. The **autoscheduler**, by contrast, never merges across
organizations: each run reads only its own `organizationId`'s ledger. That is probably correct (a roster for Org X
shouldn't be biased by someone's unrelated workload at Org Y), but it means the "fairness" a manager sees in the
Team Availability page and the "fairness" the solver acts on for the same person can legitimately disagree, and
nothing surfaces that difference to the manager.

**What happens on role/department transfer mid-window?** Eligibility for a past shift is evaluated against
whichever contract was valid *on that shift's date* (`uc.start_date <= s.shift_date AND (uc.end_date IS NULL OR
uc.end_date >= s.shift_date)`), so a transfer with a correctly end-dated old contract and a correctly started new
one produces historically accurate opportunity snapshots. The problem is what happens to the **debt**, not the
opportunity: debt accumulated under the old department/role carries forward in the same ledger row
(`(organization_id, employee_id, metric)`) and continues to steer SC-11/SC-11b pricing in the **new** department
for the remainder of the 91-day window, even though the person can no longer work — and had no further opportunity
to balance — the old department's shifts. A casual who was heavily over-rostered in Department A right before
transferring to Department B will arrive in Department B carrying that debt and be actively deprioritised there for
up to 90 days, for an imbalance Department B's casuals had nothing to do with. This is listed as edge case E-9.

### Q3 — Cold start for new employees

**Does zero historical debt create a scheduling advantage?** Relative to an existing casual who is already in
positive debt, yes, in the longitudinal (SC-11/SC-11b) terms specifically — a brand-new employee with
`opportunityCount = 0` for every metric has **no ledger row at all**, so `_casual_debts()` returns `{}`
(`model_builder.py:902-909`) and the SC-11/SC-11b loop skips them entirely (`if not debts: continue`,
`model_builder.py:3197`) — zero bias in either direction. An existing casual sitting on real positive debt is
actively penalised for additional undesirable-category shifts. So in the specific dimension of "does the solver's
longitudinal fairness term push work toward or away from me," a true newcomer is strictly more favourably treated
than a veteran who is over their share — that is an advantage, even though it's an *absence* of signal rather than
an engineered boost.

This advantage does **not** appear in the in-run terms: SC-4 and SC-10 compute `expected` purely from this run's
shift pool and candidate set (`casual_pairs`/`casual_pool_size`, `model_builder.py:2973-2991, 3177-3187`) with no
reference to tenure or history, so a newcomer and a veteran are treated identically for in-run balancing. The
cold-start advantage is confined to the historical ledger terms.

**Confidence walked through for opportunityCount = 0, 1, 2, …, 10** (constant confirmed as `10` in three places:
TS `CONFIDENCE_SHIFTS` at `fairness-ledger.ts:54`, SQL `p_confidence_shifts` default at
`recompute_casual_fairness(...)` signature in both migrations, and the design doc's tuning-knobs table):

| opportunityCount | ledger row exists? | confidence | effective debt (debt × confidence) |
|---|---|---|---|
| 0 | **No** (`HAVING sum(opportunities) > 0`) | — | 0 (no signal at all) |
| 1 | Yes | 0.1 | 10% of raw debt |
| 2 | Yes | 0.2 | 20% |
| 5 | Yes | 0.5 | 50% |
| 10 | Yes | 1.0 | 100% (full confidence) |
| 15 | Yes | 1.0 (capped, `LEAST(1, …)`) | 100% |

Concrete number: a newcomer's very first eligible shift is an 8h Sunday with pool size 2 (them + one other
available casual). `expected = 8/2 = 4h`; if they worked the whole 8h, `actual = 8h`, raw `debt = +4h`,
`opportunityCount = 1` ⇒ `confidence = 0.1`. If the solver later considers giving them a second 8h Sunday shift,
SC-11's `sunday_hours` term contributes `fair_mult(50) × SC11_COEFF_PER_HOUR2.sunday_hours(6.25) × (debt×confidence
= 0.4) × 8h = 20¢` — versus `200¢` for a hypothetical employee carrying the same *raw* 4h debt at full confidence.
The confidence mechanism is doing real, correctly-scaled work here (10× damping for `n=1` vs. `n=10`), but it is
still a **nonzero** bias derived from a single data point that is, statistically, meaningless — the newcomer's very
first assignment already nudges the solver away from giving them a second one, purely because they happened to get
100% of a 2-person shift's hours on their first opportunity (an artefact of the solver's own assignment, not a
fairness-relevant fact about the employee). See Q7 for whether this damping curve is statistically justified (it
is not — it is a chosen constant, not derived from any variance model).

### Q4 — Skills/certifications/eligibility

**Is the "opportunity" pool actually gated by real eligibility (certs, licences), or could someone accrue debt for
shifts they could never legally work?**

Traced precisely, with a clear and surprising split between the two engines:

- **The SQL ledger's eligibility** (`capture_fairness_opportunities`'s `eligible` CTE,
  `…030325…:157-174` / `…035312…:69-86`) checks only: same organization/department, sub-department match-or-null,
  role match-or-null, `employment_status = 'Casual'`, contract not expired, contract date range covers the shift
  date. **No skill or licence check exists, and none could be added without a schema change** — there is no FK
  from `hr.user_contracts` to a skills/certifications table in this query, and the design doc confirms this is
  known and deliberate for now: *"Known limits: Skill and licence requirements are not part of eligibility (no
  shift uses them today)"* (`docs/design/fairness/casual-opportunity-fairness.md:102-103`).
- **The solver's eligibility**, `employee_eligible()` in `model_builder.py:1174-1189`, by contrast **already has**
  a skill/licence gate: `if c.enforce_skill_match and shift.required_skill_ids: … issubset …` and the same for
  `required_license_ids`, and `enforce_skill_match` defaults to `True` on both the Python side
  (`model_builder.py:647`, `ortools_runner.py:256`) and the TS payload type
  (`src/modules/scheduling/types.ts:272`, "Default true").

**Today this check is a no-op in practice** — I verified there is no code anywhere in `src/` that assigns a value
to `required_skill_ids`, `required_license_ids`, `skill_ids`, or `license_ids` on the optimizer payload (they are
declared optional fields in `types.ts:21-22, 134-135` but nothing populates them), so `shift.required_skill_ids`
is always falsy and the `and shift.required_skill_ids` guard always short-circuits. The design doc's claim is
accurate for the current wiring.

**But the schema-level infrastructure for skill-gated shifts already exists and is already surfaced in at least
one view**: `shifts`/`template_shifts` carry `required_skills` and `required_licenses` as free-text arrays (seen
in the template-roster JSON emit at `supabase/migrations/20261029051734_remove_roster_copy_and_template_assignment.sql:631`,
`'skills', COALESCE(s.required_skills, …)`, `'licenses', COALESCE(s.required_licenses, …)`). These are a
**different representation** from the solver's `required_skill_ids`/`required_license_ids` (UUID arrays matched
against an `emp.skill_ids`/`license_ids` catalogue) — so even wiring the existing text-array columns into the
solver would need a mapping step that does not exist. This means the gap is not purely hypothetical risk sitting
in a "someday" bucket: there is already a column a manager can type free-text certification requirements into
(via the template editor, confirmed only in the template emit path, not verified in a live-shift creation UI), and
neither engine enforces it today. The day either (a) someone wires `required_skill_ids` into the optimizer payload
from an actual skills catalogue, or (b) a shift is created requiring a certification a casual doesn't hold, the
**ledger will keep counting that casual into `|E_s|`** (SQL eligibility never checks skills, cannot without a
migration) regardless of what the solver does.

**Concrete numeric consequence if this happens**: shift requires "RSA certified"; real eligible pool should be
`{Y, Z}` (2 certified casuals), `H_s = 8h`, correct `expected = 4h` each. If `X` (contract-eligible,
available, uncertified) is wrongly included by the SQL ledger, pool becomes `{X, Y, Z}`, `expected = 8/3 ≈ 2.67h`
each. `X` can never actually be assigned (the solver's hard constraint, once wired, blocks it), so `X` accrues a
permanent, un-resolvable negative debt (shown as "owed" work they can never legally receive) that SC-11 will
perpetually try — and fail — to correct. Simultaneously, `Y`/`Z`'s real split of that shift's hours (4h each)
will show as `actual(4) − expected(2.67) = +1.33h` **false positive overage** on every such shift, because the
denominator was diluted by a phantom pool member. This compounds every time a cert-gated shift is billed.

### Q5 — Autoscheduler integration (end-to-end trace)

Traced the actual path, confirmed wired (not merely computed-and-unused):

1. **Read.** `AutoSchedulerController.run()` (`auto-scheduler.controller.ts:1291-1330`): if `input.organizationId`
   is present and at least one Casual employee is in the run, it calls
   `fairnessLedgerService.getStandingsWithStatus(orgId, null)` — **org-wide, unfiltered by employee id** ("Org-wide,
   filtered below: hundreds of casual ids in an `.in()` filter overrun the request URL", comment at line 1307-1308,
   confirmed by test `casual-fairness-wire.test.ts:116-120`). That delegates to
   `fairnessLedgerQueries.getStandings` (`fairnessLedger.queries.ts:19-39`), a plain `casual_fairness_ledger` select
   scoped by `organization_id` (RLS further scopes by viewer, but this runs server-side with the service role in
   practice for the scheduler path).
2. **Status classification.** `fairnessLedgerService.getStandingsWithStatus` (`fairnessLedger.service.ts:31-50`)
   classifies the read as `ok` / `stale` (if `ageDays > LEDGER_STALE_AFTER_DAYS = 2`) / `unavailable` (no rows at
   all). **Critically, `stale` still returns the standings** — staleness is a reporting classification, not a
   circuit breaker (confirmed by `fairnessLedger.staleness.test.ts:67-75`, "flips to stale … and still returns the
   standings").
3. **Confidence weighting happens client-side, before the optimizer call.** `effectiveDebtsByEmployee` (called at
   `auto-scheduler.controller.ts:1310`, implemented at `fairness-ledger.ts:122-131`) multiplies `debtHours ×
   confidence` **before** anything is sent — the solver never sees raw debt or raw confidence separately, only the
   product. `_casual_debts()` in `model_builder.py:902-909` reads `emp.fairness_debts` as already-weighted hours
   and additionally re-filters to Casual-only, defending against a client bug that might send debts for an
   FT/PT employee.
4. **Payload construction.** Each `OptimizerEmployee` gets `fairness_debts: debtsMap?.get(e.id) ?? {}`
   (`auto-scheduler.controller.ts:1426`) — confirmed per-employee by test `casual-fairness-wire.test.ts:128-137`
   ("sends confidence-weighted debts for casuals and none for Full-Time").
5. **Objective wiring.** `model_builder.py` builds SC-11 (`:3195-3208`, Sat/Sun/PH/night debt × this shift's
   category minutes) and SC-11b (`:3209-3214`, total/overtime debt × this shift's total minutes) as linear terms
   added into the `longitudinal_fairness` category, which (along with in-run SC-4 `fairness`, SC-10
   `undesirable_balance`, fatigue, availability, employment_mix, continuity) is summed into the single
   `guardrail` tier (`model_builder.py:3276-3278`), optimized to its joint optimum **before** the `cost` tier
   (`:3297-3300`, the live `'balanced'` tier profile) and **after** `legal_hard`/`coverage`/`soft`. So fairness is
   genuinely load-bearing in the lexicographic ladder, not decorative — but it is co-mingled with fatigue and
   availability inside one additive tier, not separately prioritized (see Q7).
6. **Greedy fallback parity.** When the solver returns `INFEASIBLE`/`UNKNOWN`/etc., the TS greedy fallback prices
   candidates with the *same* `shiftFairnessPenaltyCents` kernel (`auto-scheduler.controller.ts:878`,
   `debtBonus = -shiftFairnessPenaltyCents(...)`), and `fairness-scoring-parity.test.ts` pins the TS constants
   against literal regex-extracted values from `model_builder.py`'s source — so a fallback run does not silently
   drop fairness. Confirmed functionally by `casual-fairness-wire.test.ts:195-199`, "with the ledger, the Sunday
   goes to the casual who is owed Sunday work" in the fallback path specifically.
7. **Can the solver see stale data?** **Yes, unconditionally.** Nothing in the controller gates on
   `ledgerStatus.reason === 'stale'` — the debts are computed and sent exactly the same way whether the nightly job
   ran last night or three nights ago. The only consequence of staleness is a different string in the
   `ledgerStatus.reason` field of the run's result.
8. **Does fairness require redeploy to take effect?** No code deploy is needed — the ledger changes nightly via
   `pg_cron` (`SELECT cron.schedule('casual_fairness_nightly', '0 16 * * *', …)`,
   `…030325…:356`) independent of app deploys, and the autoscheduler reads it live on every run.
9. **Operational visibility gap (confirmed, not asked directly but load-bearing for Q6/H).** The controller
   computes a rich `ledgerStatus`/`result.fairnessLedger` object specifically to answer "WHY did/didn't the ledger
   influence this run" (comment: "Audit F-04: record WHY the ledger did or didn't influence this run… so
   longitudinal fairness could be silently off for weeks", `auto-scheduler.controller.ts:1296-1298`) — but grepping
   every consumer of `useAutoScheduler`'s result (`AutoSchedulerModal.tsx`, `AutoSchedulerMobileFlow.tsx`,
   `RostersPlannerPage.tsx`) found **no rendering of `result.fairnessLedger` anywhere**. The modal does show
   `result.pillars.fairness.score` (the in-run SC-4/SC-10 workload-evenness score from
   `model_builder.py:1540-1617`), but a manager has no way to see "fairness ledger: stale, 5 days old" or "fetch
   failed, continuing without it" even though the code was explicitly written to produce that message. The audit
   field exists and is tested; it is dead to the UI.

**Conclusion for Q5: the module is genuinely wired into the live optimizer call path, confidence-weighted
correctly before optimization, and mirrored in the greedy fallback — this is NOT a "computed but never consumed"
dead feature.** The confirmed gap is operational: staleness is tracked but never blocks or surfaces, and the
"why fairness did/didn't apply" signal the code was built to produce never reaches a screen.

### Q6 — Manager overrides / bidding winners

**Does a manual award get recorded as billed work identical to an automated one?** Yes, confirmed. `billables`
(`supabase/migrations/20261102141636_timesheets_actuals_and_billables_split.sql:60-123`) has no column for
assignment method/source — `employee_id`, timing, and `status` only. `recompute_casual_fairness`'s `work` CTE
selects from `billables b JOIN shifts s … WHERE b.status = 'approved' …` with no reference to how the shift's
`assigned_employee_id` was set. A shift filled by the solver, a shift won by bid, and a shift a manager
drag-and-drop assigned against the fairness-sorted bid order all become identical rows in `work`/`shares` once
billed and approved.

**Does the bidding UI show fairness impact before a manager picks a winner?** Yes. `BidLedgerImpact.tsx` renders a
per-bidder "what-if" (`projectFairnessImpact`, `fairness-ledger.ts:221-260`) showing before→after debt per metric,
with an explicit `pool = poolSize` of "everyone who could take the shift" being the **bidders**, not the full
eligible+available pool (`design doc decision 8: "Bid preview pool = the bidders"`,
`casual-opportunity-fairness.md:88-89`). `bid-fairness.ts`'s `orderBidsByFairness` additionally re-sorts the
displayed bid list "most-owed-first, priced like the solver" (file header comment), confirmed numerically by
`bid-fairness.test.ts:19-36` (a bidder owed Sunday work sorts first, confidence correctly dampens a thin record's
influence on ordering).

**Is this enforced, or advisory?** **Purely advisory.** `orderBidsByFairness` only reorders an array for display;
it has no effect on which bids exist or which can be selected. The actual winner-selection RPC,
`sm_select_bid_winner(p_shift_id, p_winner_id, p_user_id)`
(`supabase/migrations/20261104095045_bidding_b1_integrity.sql`), checks only: shift exists and not cancelled, FSM
state legal for `select_winner`, `p_winner_id` has a `pending` bid on that shift, bidding hasn't closed
(`start_at <= now()`). **No check anywhere compares `p_winner_id` against the fairness-sorted order or logs a
deviation.** A manager can click any pending bidder, every time, regardless of what `BidLedgerImpact` showed them.

**Is there an audit trail distinguishing manual vs. automated assignment?** Partially, and not where it would help
the ledger. `fn_capture_shift_event()` (same migration file) sets `v_auto := COALESCE(current_setting
('app.audit.actor', true), '') = 'autoscheduler'` and records this on the `shift_events` audit log — so the FSM
**audit trail does distinguish** automated vs. human-driven transitions at the time they happen. But this
distinction is never joined into `billables` or `casual_fairness_ledger` — the fairness engine has no visibility
into `shift_events` at all. The information needed to answer "was this debt caused by the algorithm balancing
correctly, or by a manager's repeated manual choice" already exists in the database; the fairness engine simply
doesn't read it.

**Can this create a feedback loop skewing the ledger?** Yes, in a specific and traceable way, though it is
self-limiting rather than runaway: if a manager systematically overrides the fairness-sorted bid order toward one
casual, that casual's `actual_hours` rises relative to their opportunity-adjusted `expected_hours`, producing
growing positive debt — which the *next* recompute correctly reflects, and which SC-11/SC-11b will then correctly
start biasing the solver *against* giving that casual more of the same category. So the ledger is not permanently
fooled — it reacts truthfully to whatever actually got billed, manual or not. The failure mode is not "the number
is wrong," it's "the number cannot tell a manager or an auditor *why* it moved" — a manager who overrides the bid
order every week for the same reason (performance, reliability, a side agreement) produces a ledger that looks
identical to one produced by genuinely uneven demand, and nothing in the current schema lets anyone tell the two
apart after the fact.

### Q7 — Mathematical authenticity of per-shift equal distribution

**Does dividing a shift's hours equally among eligible+available employees produce a defensible fairness measure
regardless of shift-length variance, cohort-size variance, and the SC-11/SC-11b coefficients' EBA weighting?**

Partially defensible, with three specific weaknesses found:

1. **Shift-length variance is handled correctly in the per-shift split** — `Expected_i = Σ H_s / |E_s|` sums
   actual hours per shift before dividing, so a 4h shift and a 12h shift both contribute their true hours to the
   sum; there's no implicit "one shift = one share" distortion (unlike, e.g., a naive headcount-based fairness
   model). This is sound.
2. **Cohort-size variance is where the "fairness" claim weakens.** A casual whose department has a pool of 2
   eligible+available people for every Sunday shift accrues debt (and corrective solver pressure) *twice as fast,
   per hour worked*, as a casual in a department with a pool of 8 — because `expected = H_s/|E_s|` is inversely
   proportional to pool size, so the *same* raw overage in absolute hours represents a much larger fraction of a
   small pool's total. This is mathematically correct for "did you get your fair 1/|E_s| share" but it means the
   solver's corrective pressure (SC-11's ¢ cost) is not comparable in strength across departments with different
   casual-pool sizes, even though the coefficients (`SC11_COEFF_PER_HOUR2`) are flat constants applied identically
   everywhere. A small-pool department's casuals get a much more sensitive (noisier) fairness signal than a
   large-pool department's, purely as an artefact of headcount, not of any genuine EBA distinction.
3. **The SC-11 coefficients correctly encode the cited EBA ratio, and this is tested, not just claimed.** The
   `SC11_COEFF_PER_HOUR2` constants (`saturday: 200, sunday: 400, public_holiday: 1200, night: 300`, all `÷
   REFERENCE_SHIFT_HOURS² = 64`, `fairness-ledger.ts:138-143`, mirrored at `model_builder.py:823-828`) are pinned by
   `fairness-scoring-parity.test.ts:44-47`: `expect([sun/sat, ph/sat]).toEqual([2, 6])` — confirming the **EBA cl 41
   Sat:Sun:PH = 1:2:6 ratio** is actually encoded, not just mentioned in a comment. Night is deliberately "on its
   own scale" (300, i.e. 1.5× Saturday, 0.75× Sunday) rather than tied to the 1:2:6 ratio — this is a judgement call
   (night loading isn't part of the cited cl 41 weekend/PH ratio) that is undocumented beyond the inline comment;
   whether 300 is the *right* number for cl 41's actual night provisions was not independently verified against
   the EBA text in this audit (no EBA document was read — the claim was checked only against the code's own
   comments and tests, which is "internally consistent," not "verified against the award").
4. **Is the confidence mechanism statistically justified or arbitrary?** **Arbitrary, by the design doc's own
   framing** — `CONFIDENCE_SHIFTS = 10` is listed under "Tuning knobs" (`casual-opportunity-fairness.md:91-98`)
   with no derivation (no variance model, no confidence-interval calculation, no reference to an expected spread of
   shift outcomes). It is a clean, monotonic `min(1, n/10)` ramp, which is a reasonable *shape* for damping
   small-sample noise, but the specific threshold of 10 is an engineering choice, not a statistically derived one.
   For context, `LEDGER_STALE_AFTER_DAYS = 2` and the snapshot horizon of 7 days are similarly round, undocumented-
   derivation constants.
5. **Tier co-mingling weakens the "fairness is protected" claim.** Because SC-11/SC-11b sit in the same additive
   `guardrail` tier as fatigue, in-run fairness, availability, and continuity (`model_builder.py:3276-3278`), and
   that tier is optimized as one *sum*, not as sub-prioritized terms, a large fatigue penalty for one
   employee-shift pair can outweigh a fairness correction for a different pair within the same tier — the solver
   is free to trade fairness against fatigue/continuity inside the tier as long as the *sum* is minimized. This is
   a defensible engineering trade-off (keeping the CP-SAT model tractable) but it means "fairness always wins
   within its tier" is not actually true; only "coverage/legality always wins over fairness" is guaranteed by the
   lexicographic structure.

**Overall: the arithmetic is internally consistent and well-tested; the claim that it measures something
EBA-defensible is accurate for the Sat/Sun/PH ratio specifically (tested against the cited clause ratio) and
unverified for the night coefficient and the confidence threshold (both are engineering judgement calls presented
without a derivation).**

---

## C. Edge cases (18 identified, verified against actual code)

| # | Scenario | Severity | Component | Failure mechanism (file:line) | Numeric example | Proposed correction | Regression test |
|---|---|---|---|---|---|---|---|
| E-1 | Retrospective availability change on a **frozen** (past) shift | Low (by design, but easy to misread) | `capture_fairness_opportunities` | Snapshots freeze from the shift's own date on (`…035312…:7-10`, comment "a past shift is never rewritten"); a casual editing yesterday's availability after the fact has zero effect, which is correct, but nothing tells the casual *why* their retroactive edit didn't change anything. | SQL test proves it: deleting A's availability for 2026-12-06 after capture leaves S1's snapshot untouched (`casual_fairness_engine.sql:197-209`). | No code change; add a UI note on the availability page: "past dates can't be edited for fairness purposes." | Already covered by `casual_fairness_engine.sql:205-209`. |
| E-2 | Availability **declared late, inside the 7-day look-ahead** | None (working as intended) | same | Re-capture before the shift's date picks up newly-declared availability (`…035312…:7-10`; test at `casual_fairness_engine.sql:195-204`). | A declares late for S9 inside the window; re-capture adds them with `extension_minutes=30`. | None needed. | Already covered. |
| E-3 | Approved leave overlapping a shift date | None (working as intended) | same | `on_leave` EXISTS check against `leave_requests … status='approved'` (`…030325…:192-196`), a **pending** request explicitly does not count (tested: A's pending leave on S1 does not remove them, `casual_fairness_engine.sql:153,167`). | — | None needed. | Already covered. |
| E-4 | Leave **approved after** a shift's snapshot freezes (shift already past its date) | **Confirmed gap** | `recompute_casual_fairness` / `capture_fairness_opportunities` | A snapshot frozen on/after its shift date never re-evaluates leave. If leave is approved retroactively (e.g. backdated sick leave) for a day already snapshotted and billed, the ledger still counts that person as "available" for that day's pool even though they are now formally on leave. | A was snapshotted available+billed Dec 6; leave for Dec 6 approved Dec 10 (after the fact). Ledger pool for that shift never updates. | Accept as a known limit (retroactive leave is rare and billables would also need correction), but document it explicitly next to "Known limits" in the design doc. | New SQL test: approve leave for an already-frozen, already-billed shift date; assert the ledger is unchanged (documents current behaviour, not a fix). |
| E-5 | Split shifts (two paid segments, one shift row, cl 28.4-style) | **Unverified / likely gap** | `fairness_category_minutes`, `recompute_casual_fairness`'s `work` CTE | The `work` CTE reads one `billable_start`/`billable_end` pair per `billables` row (`UNIQUE` on `shift_id`, `…102141636…:62`) — there is no schema support for a shift billed as two disjoint paid segments with an unpaid gap that isn't a single contiguous unpaid break window (`billables_break_window` CHECK enforces one break of 30-60 min, `…102141636…:114-121`). A genuine split shift (non-contiguous paid segments) cannot be represented in `billables` at all today. | N/A — structurally unsupported. | Out of scope for the fairness engine alone; `billables`' single-break-window model would need to change first. | N/A until `billables` supports split shifts. |
| E-6 | Midnight-crossing shift (end_time ≤ start_time) | None (handled) | `fairness_category_minutes` | `CASE WHEN p_end <= p_start THEN interval '1 day' ELSE interval '0' END` (`…030325…:116`), tested at `casual_fairness_engine.sql:36` (Sat 20:00 → Sun 04:00) with exact minute splits. | 450 net min split 225 Sat / 225 Sun / 337.5 night — matches test assertion exactly. | None needed. | Already covered. |
| E-7 | DST transitions | **Confirmed gap** | `fairness_category_minutes`, `_category_minutes` (Python) | Both implementations do pure wall-clock arithmetic (`p_shift_date + p_start`, no timezone-aware interval math) — Australia does not observe a mid-shift DST transition inside a single night shift in the same way some regions do (AEST/AEDT changes happen at 2-3am on a Sunday, which **can** fall inside an overnight shift), and neither implementation accounts for a 23-hour or 25-hour day. A shift spanning the October/April changeover will have its minute-count wrong by up to 60 minutes if computed from true elapsed time rather than wall-clock, OR correct if (as appears to be the case) everything is deliberately wall-clock/calendar-date arithmetic throughout (both DB and solver). This needs explicit confirmation against real AEST/AEDT changeover dates — not verified by any existing test (no DST-dates test case in either `casual_fairness_engine.sql` or `fairness-ledger.test.ts`). | A night shift 2026-10-04 22:00 → 2026-10-05 06:00 (AEDT start date) — not tested anywhere. | Add explicit DST-changeover test cases to both `casual_fairness_engine.sql` and `fairness-ledger.test.ts`. | New test: category-minutes for a shift spanning the AEDT start/end dates for the org's jurisdiction. |
| E-8 | Public holiday falling on a Sunday | **Confirmed gap in the ledger's own category split** (not a solver inconsistency) | `fairness_category_minutes` | PH and Sunday are independent boolean flags per calendar day (`is_ph` from `public_holidays`, `dow` from `EXTRACT(ISODOW)`), so a Sunday-PH contributes its minutes to **both** `sunday_hours` and `public_holiday_hours` simultaneously (not deduplicated) — each billed minute is double-counted across the two *separate* ledger metrics. This is consistent with the Python solver's `_category_minutes`, which also keeps `saturday`/`sunday`/`public_holiday`/`night` as **separate, overlapping** category buckets (only `undesirable` is deduplicated via `merged` spans, `model_builder.py:887-897`) — so SC-11 will price a Sunday-PH shift's debt against **both** the `sunday_hours` coefficient (400/64) **and** the `public_holiday_hours` coefficient (1200/64) for the same minutes, i.e. at `1600/64 = 25¢/(debt-hr×shift-hr)`, implicitly ~4× a plain Sunday. Whether this reflects a genuine EBA stacking rule (Sunday-PH loading stacks) or double-counts a single loading was not verified against EBA text — flagged as needing confirmation either way, since it is not called out in the design doc or tests. | Christmas Day 2027 falls on a Saturday in the real calendar but the fixture's "Boxing Day is a Saturday" case (`casual_fairness_engine.sql:38`) proves the stacking exists: `sat=240, ph=240` for the same 240 net minutes — confirmed stacked, not deduplicated, by the test itself. | Confirm against the EBA whether Saturday/Sunday-PH loadings are meant to stack additively in the fairness weighting, or whether PH should suppress the day-of-week category for ledger purposes. Document the decision either way. | Existing test already demonstrates current (stacking) behaviour at `casual_fairness_engine.sql:38`; add an explicit comment there stating this is accepted-as-intentional once confirmed. |
| E-9 | Casual transfers department/role mid-window | **Confirmed** (see Q2) | `casual_fairness_ledger` PK scope | Debt is keyed `(org, employee, metric)`, not department-scoped; old-department debt follows the person into the new department for up to 90 days. | See Q2 worked description. | Consider department/sub-department-scoped ledger rows, or at minimum a window reset trigger on contract department change. | New SQL test: employee transfers department on day 45 of a 91-day window; assert whether/how debt splits. |
| E-10 | Casual → permanent (FT/PT) conversion mid-window | Low-medium | `_casual_debts`, `capture_fairness_opportunities` | The moment `hr.user_contracts.employment_status` flips from `Casual`, the person stops being `eligible` for future snapshots (the `eligible` CTE filters `employment_status = 'Casual'`) and `_casual_debts()` returns `{}` for them immediately (`employment_type != 'Casual'` check, `model_builder.py:905-906`) — so their accumulated debt becomes permanently inert the instant they convert, mid-window, with no closing reconciliation or "final settlement" record. This is arguably correct (fairness no longer applies to a permanent employee) but there's no artefact showing what their fairness standing was at conversion, which would matter if the EBA ever ties casual conversion eligibility to past rostering fairness. | A has `debt_hours = +12` on `sunday_hours` the day before converting to Full-Time; the day after, their row is simply never recomputed again and ages out after 182 days of `fairness_opportunities` retention with no record. | If conversion-time fairness standing has any HR/EBA relevance, snapshot it explicitly at conversion rather than letting it silently decay. | New test: recompute after an employment_status change mid-window; assert the person's existing debt row is neither deleted nor updated (documents current silent-freeze behaviour). |
| E-11 | Thin category — one Saturday shift all quarter | Confirmed, by design | `recompute_casual_fairness`, confidence | A single-observation metric gets `opportunityCount=1`, `confidence=0.1` — correctly damped, per Q3's walkthrough. Not a bug, but worth flagging as an edge case explicitly tested in principle (the SQL fixture's C row for `sunday_hours` with `opportunities=1` behaves exactly this way, `casual_fairness_engine.sql:264`). | C: `sunday_hours` expected 4 / actual 8 / debt +4 / n=1 / confidence 0.1 (exact fixture row). | None needed beyond what Q1's minimum-opportunity recommendation already covers. | Already covered by the fixture. |
| E-12 | Post-publish cancellation of a billed/approved shift | **Confirmed gap** | `recompute_casual_fairness`'s `work` CTE | The `work` CTE filters `s.lifecycle_status <> 'Cancelled'` (`…035312…:171`), so a shift cancelled *after* it was billed and approved is excluded from the next recompute — correctly removing it from `actual`/`expected` for everyone. But `fairness_opportunities` (the frozen snapshot) is **not** similarly re-filtered on recompute for cancellation status at capture time — the capture query does filter `lifecycle_status <> 'Cancelled'` at capture (`…035312…:90`), but if a shift is cancelled **after** being snapshotted (while still in the 7-day look-ahead), the nightly re-capture's `DELETE … WHERE shift_date BETWEEN v_from AND v_to` (`…035312…:63-67`) will remove and not re-insert it (since the eligible CTE re-filters live), so this self-corrects for future-dated shifts. The genuine gap is a shift cancelled on or after its own date (frozen, past capture) — its snapshot row persists in `fairness_opportunities` (harmless, since `recompute` separately excludes cancelled shifts from `work`) but **confirms opportunities were never "wasted"** for the cancelled shift either, since a metric's `opportunities` count only increments via the `shares`/`per_metric` CTE which is built from `work` (billed, approved, non-cancelled) — so a cancelled shift correctly contributes nothing to anyone's `opportunityCount`. **No bug found here on closer trace** — downgrading from initially suspected gap to confirmed-correct. | Fixture: shift 7 is `Cancelled`, billed anyway (test fixture bills it: `…000007…'A','09:00','17:30',30,480,'approved'`); ledger's `A` total_hours in the worked example already **excludes** S7 from the fair-share math implicitly (the fixture's expected total for A is 29.25h computed only from S1,S4,S5(n/a),S8; S7 is cancelled and excluded) — confirmed by the test comment "S7 is cancelled" and the fact the assertion values match a calculation excluding it. | None needed — document this trace explicitly since it was non-obvious. | Already effectively covered; add an explicit `-- S7 proves cancellation exclusion` comment for future readers. |
| E-13 | Overlapping shifts across different functions/roles (same person, same day, two departments) | **Unverified / plausible gap** | `capture_fairness_opportunities`, `recompute_casual_fairness` | Each shift's pool is computed independently per `shift_id`; nothing in either query checks whether the same employee is already committed to an overlapping shift elsewhere when assessing their "availability" for a second shift's pool. `assessed`'s `slack` calculation only checks whether a single availability slot *contains* the shift window — it does not exclude a slot already consumed by a different shift the person is simultaneously eligible for. A person could be counted as an "available opportunity" for two overlapping shifts in two departments on the same day, inflating `opportunityCount`/`confidence` for both even though they could only ever work one. | Two Sunday 09:00-17:30 shifts in different departments, same availability slot 08:00-18:30 covering both; employee is counted in both pools even though only one could ever be billed to them. | Exclude a person from a shift's pool if they are already *assigned* (not just available) to an overlapping shift — or accept this as intentional ("availability is an opportunity signal, not a promise to work," design doc:40) and document it as a known double-opportunity case. | New SQL test: two overlapping same-day shifts, one availability slot covering both; assert both pools include the person (documents current behaviour) or exclude (if fixed). |
| E-14 | Window roll-off discontinuity for sparse-history casuals | **Confirmed** (see Q1) | `recompute_casual_fairness`'s `v_from` | Sliding `[p_as_of-90, p_as_of]`, full `DELETE+INSERT` recompute nightly, no smoothing across the boundary. | An irregular casual's one 8h Sunday shift 91 days ago drops out overnight, taking 100% of their only `sunday_hours` opportunity/debt with it. | Consider a longer window or opportunity-count floor specifically for low-frequency casuals, or report `opportunityCount` trend rather than a point value. | New SQL test: recompute on day 91 vs day 92 for a single-shift casual; assert the row disappears and document the magnitude of the jump. |
| E-15 | Employees spanning timezones (interstate/remote casual relative to org `jurisdiction`) | **Unverified / plausible gap** | `fairness_category_minutes`'s PH lookup, `organizations.jurisdiction` | PH/category minutes are computed against the **organization's** `jurisdiction` (`v_jurisdiction` from `organizations.jurisdiction`, `…035312…:139`), not the employee's location. An employee physically working/available in a different state (if the org operates across states) would have public holidays assessed against the wrong jurisdiction's calendar. Whether this scenario exists in practice (single-jurisdiction orgs only) was not verified — the schema supports one `jurisdiction` per organization, not per employee or shift location. | A Sydney-HQ org with a Queensland-based remote casual: QLD's Ekka public holiday wouldn't be recognised for that person's shifts, or vice versa. | If multi-jurisdiction orgs exist, resolve jurisdiction per shift location, not per organization. | New SQL test asserting jurisdiction source, once a multi-state org scenario is confirmed to exist. |
| E-16 | Consecutive night shifts (fatigue-adjacent, not fairness-specific) | None found specific to fairness | `fairness_category_minutes`'s night window | Night is defined per-shift as 22:00-06:00 overlap (`…030325…:110-111`), independently for each shift; consecutive night shifts are each counted correctly and independently — no double-counting or under-counting found across shift boundaries (the `-1,0,1` day offset loop in both SQL and Python correctly handles a night shift that itself starts just before or after midnight without touching the *next* shift's night window). | Two consecutive 22:00-06:00 shifts: each contributes its own 480 night-minutes; no interaction found. | None needed. | None needed — noted as verified-clean rather than a gap. |
| E-17 | Long/overtime shifts crossing multiple category boundaries (e.g. Fri 20:00 → Sat 14:00, 18h) | None found (handled by the general span-split logic) | `fairness_category_minutes` | The `days` CTE iterates `(p_shift_date - 1)` to `(p_shift_date + 1)` and clips against each day — not hardcoded to a 2-day span, so an unusually long shift crossing more than 2 calendar-day boundaries would be **under-counted** for any days outside that 3-day window. A shift longer than ~24h (crossing 3+ midnights) is the actual risk, not an 18h shift (fits inside 2 days). No shift that long was found tested or guarded against by a hard constraint that was traced in this audit. | Hypothetical 30h+ engagement spanning 3 calendar days — not represented in any fixture. | Confirm whether any legitimate shift can exceed ~36h (if a hard constraint elsewhere prevents it, this is a non-issue); if not, widen the day-generation range or assert a duration cap before calling `fairness_category_minutes`. | New test: a shift > 48h (if constructible) to confirm the 3-day window is sufficient or document the cap that prevents it. |
| E-18 | Overtime pool definition change (hardening migration) itself introducing a regression window | Low (already fixed, flagging for completeness) | `recompute_casual_fairness` overtime calc | The original migration computed overtime as `billed.net - rostered.net` (penalising a skipped unpaid break as "overtime"); the hardening migration explicitly fixes this to "time billed past the rostered end" (`…035312…:11-13, 150-153`). This was a real, self-identified, and self-corrected defect in the first draft — confirming the team's own review process catches this class of bug. No further action needed, but it demonstrates the category of risk (ledger math drifting from its stated definition) is real and has already happened once in this very engine's short history. | Fixture: B works 09:00-19:30 against a rostered 09:00-17:30 with the meal break skipped — hardening migration comment explicitly calls out this must be 120 min (time past end), not 150 min (which `billed.net − rostered.net` would have given). | Already fixed. | Already covered by `casual_fairness_engine.sql:228-230`. |

(18 edge cases delivered against the "at least 15" requirement; several explicitly resolve to "verified clean,"
which is reported as such rather than inflated into false findings.)

---

## D. Mathematical redesign proposal

The core per-shift equal-split formula is kept — it is sound. The proposed changes address the confirmed gaps
above without discarding the working parts.

**1. Opportunity calculation — add a participation-floor signal, don't change the split.**
Keep `Expected_i = Σ_{s: i∈E_s} H_s/|E_s|`, but compute and surface a second number per employee per metric:
`declared_coverage_i = (days in window i declared ANY availability) / (days in window the metric's category
occurred org-wide)`. This does not change any debt number — it is a *separate* diagnostic that lets a manager (or
a future policy) distinguish "zero opportunity because nothing came up" from "zero opportunity because this person
is never available for this category." Low confidence from `n` and low `declared_coverage` together is a different
situation from high `declared_coverage` and low `n` (bad luck in the pool) — today both look identical.

**2. Eligibility — single source of truth, not two re-implementations.**
Move the "is this (employee, shift) pair eligible" predicate into one place both the SQL ledger and the Python
solver call, parameterised by whatever skill/licence/role/department rules exist *at the time*, rather than the
SQL ledger re-deriving a narrower copy of the solver's `employee_eligible()`. Practically: either (a) have
`capture_fairness_opportunities` call into a `public.employee_shift_eligible(employee_id, shift_id)` SQL function
that is the canonical eligibility check used everywhere (including by the solver's data-fetch layer, so the Python
side consumes a precomputed boolean rather than re-deriving it), or (b) explicitly version both eligibility checks
against a shared, tested fixture (the way SC-11 pricing is pinned by `fairness-scoring-parity.test.ts`) so a change
to one without the other fails CI. Today, nothing fails if the two drift further apart.

**3. Availability — treat unavailability-for-a-category as a visible fact, not a silent absence.**
No change to the opportunity math; add the coverage ratio from (1) to the ledger row (or a sibling view) so "0
opportunities, 0% declared coverage for this category" (genuine non-participation) is distinguishable from "0
opportunities, 80% declared coverage" (bad luck — available constantly, just never picked or never had the
category occur). Expose this distinction in `BidLedgerImpact` and the Team Availability fairness overlay.

**4. Multi-role/multi-department — scope the ledger to (org, department, employee, metric), aggregate upward for
display.**
Change `casual_fairness_ledger`'s primary key to `(organization_id, department_id, employee_id, metric)` so the
solver can apply department-scoped debt to department-scoped shifts (preventing Department A's imbalance from
steering Department B's rostering), while a view/aggregation sums across departments for any manager-facing
"whole-person" standing (exactly as `getTeamFairnessStanding` already does across organizations today —
precedent exists in the same codebase).

**5. Cold start — explicit, not incidental.**
The `confidence = min(1, n/10)` ramp already does the right *shape* of damping; formalise the threshold as a
function of each metric's actual observed shift-count distribution per org (e.g., calibrate `τ` so that it
represents "roughly 6 weeks of typical participation for this metric in this org") rather than a single global
constant of 10 for every metric and every org's cadence. This directly addresses Q7's "arbitrary, not statistically
justified" finding.

**6. Historical debt across a transfer — reset or carry explicitly, not implicitly.**
On a contract's department/role change, either (a) close out the old department's debt rows (snapshot them to an
audit table, zero them in the live ledger) or (b) explicitly decay them on a documented half-life rather than
letting them sit at full confidence-weighted strength in a department the person can no longer work in.

**7. Metric cohorts — keep org-wide confidence math, make the scope explicit per consumer.**
Formalise two cohort scopes as first-class, not implicit: `department-scoped` (feeds the solver, per point 4) and
`person-wide` (feeds manager-facing overlays, aggregated the way `getTeamFairnessStanding` already does). Document
which is which everywhere fairness data is consumed, so a manager looking at two different screens for the same
person understands why the numbers can legitimately differ.

### Worked example — 4 employees, mixed availability/eligibility/history, department-scoped redesign

Single department, one role, 91-day window, four casuals:

| Employee | Availability pattern | Eligibility | History going in |
|---|---|---|---|
| A | Every day, all categories | Fully eligible (contract covers role/dept) | 20 Sunday hours over the window so far |
| B | Weekdays only — never declares for Sunday/night/PH | Fully eligible | 0 Sunday opportunity (by choice) |
| C | Every day, all categories | **Missing a required certification** for a subset of shifts that (hypothetically) require it | 8 Sunday hours so far |
| D | Every day, all categories, newly hired 2 weeks ago | Fully eligible | 0 opportunities anywhere (true cold start) |

Four Sunday shifts occur in the window, 8h each, `H = 32h` total:
- Shift S1, S2: no cert required. Pool = {A, B-excluded(unavailable), C, D} → under current code, pool = {A, C, D}
  (B excluded by availability, correctly). `expected` per shift = `8/3 = 2.67h`.
- Shift S3, S4: **cert required** (hypothetical, to demonstrate point 2/D-2). Real eligible pool should be {A, D}
  (C lacks the cert). **Under current SQL eligibility (no cert check), pool wrongly includes C**: pool = {A, C, D},
  `expected = 8/3 = 2.67h` each, when it should be `expected = 8/2 = 4h` for {A, D} only.

Suppose S1→A, S2→D, S3→A, S4→D (the only two certified people split the cert-gated shifts; A and D also split the
open ones):

- **Current (buggy) math:** A actual=16h, expected = 2.67×4 = 10.67h, debt = **+5.33h**. D actual=16h, same
  expected, debt = **+5.33h**. C actual=0h, expected = 2.67×4 = 10.67h, debt = **−10.67h** (C appears heavily
  "owed" Sunday work it can never legally receive). The solver will persistently bias toward giving C more Sunday
  shifts — a permanently unresolvable correction — while understating how much A and D are actually carrying
  (their true overage, against the *correct* 2-person pool for the cert-gated half, is higher than 5.33h).
- **Corrected math (cert-aware eligibility):** For S1/S2 (pool {A,C,D}), expected = 2.67h each; for S3/S4 (pool
  {A,D} only), expected = 4h each. A: expected = 2.67+4 = 6.67h over S1,S3 → actual 16h → debt **+9.33h**. D: same
  → debt **+9.33h**. C: expected = 2.67h over S2 only (not eligible for S3/S4 at all) → actual 0h → debt **−2.67h**
  (C is owed a realistic, resolvable 2.67h — one open shift's fair share — not an unresolvable 10.67h).

B: zero Sunday opportunity either way (by availability choice) — under the proposed `declared_coverage` addition,
B's Sunday row would show `opportunities=0, declared_coverage=0%`, now visibly distinguishable from D's
`opportunities=0 (so far), declared_coverage=100%` true cold start. Today both B and D look identical in the
ledger (no row, no signal) despite being opposite cases.

D (true cold start): no row yet for any metric, `_casual_debts()` returns `{}`, SC-11/SC-11b contribute zero bias
either way for D until D's first billed shift creates a row — consistent with Q3's finding, shown here with all
four employee types in one example for contrast.

---

## E. Database redesign (only where the existing schema genuinely can't support the requirement)

The existing schema is not wrong for what it does; most of section D's proposals are query/logic changes, not
schema changes. The schema changes that are genuinely necessary:

1. **`casual_fairness_ledger` primary key** → `(organization_id, department_id, employee_id, metric)` instead of
   `(organization_id, employee_id, metric)`, to support D-4's department-scoped cohorts. Requires `department_id`
   added to the table and to `fairness_opportunities` is already present via join to `shifts`, so this is additive,
   not destructive. A migration would need to re-run `recompute_casual_fairness` once under the new key shape; no
   historical data needs backfilling (the engine already starts empty at the 2026-11-07 cutover, so there is no
   pre-existing history to reconcile).
2. **A `fairness_opportunity_coverage` (or similar) materialized view/table**, keyed `(organization_id, employee_id,
   metric, window_start, window_end)`, holding `declared_coverage` from D-1/D-3 — this is a derived aggregate over
   `fairness_opportunities` plus `availability_slots`, not raw state, so a view is preferable to a table unless
   query cost on every bid-review open makes materialization necessary.
3. **A cert/skill eligibility join target.** If/when `required_skill_ids`/`required_license_ids` are ever wired
   into the optimizer payload (Q4), `capture_fairness_opportunities`'s `eligible` CTE needs a join to whatever
   table backs `emp.skill_ids`/`license_ids` on the solver side — today no such table exists in the migrations
   grepped (`required_skills`/`required_licenses` are free-text arrays on `shifts`, not a normalized
   employee-certifications table). This is a prerequisite for closing Q4's gap at all, not an optional nicety.
4. **No `fairness_events`, `fairness_policies`, or `fairness_calculation_runs` tables are needed** — this matches
   the design doc's own explicit decision 4 (`casual-opportunity-fairness.md:74-77`) and this audit found no
   reason to overturn it: `run_id` + deterministic recompute from `billables` already gives reproducibility without
   an event log.
5. **A `shift_assignment_source` enum column on `shifts` or `billables`** (`'solver' | 'bid_award' | 'manual' |
   'drop_cover'` etc.), populated from the same `app.audit.actor`/`app.audit.via_gateway` GUC machinery
   `fn_capture_shift_event()` already reads (`supabase/migrations/20261104095045_bidding_b1_integrity.sql`), to
   close Q6's audit-trail gap. This is additive and non-breaking: existing rows backfill to `'unknown'` or `NULL`,
   new rows get it going forward. The fairness ledger would **not** change its distribution math using this column
   (billed is billed, regardless of source — redistributing based on *how* someone got a shift would be a
   preference model, explicitly out of scope per the task constraints) — it would only be read by new diagnostic
   views (F-6 below), not by `recompute_casual_fairness` itself.
6. **Indexes:** the existing `casual_fairness_ledger_employee_idx` and `fairness_opportunities_employee_idx` /
   `fairness_opportunities_shift_date_idx` are adequate for the query patterns actually used
   (`organization_id` lookups go through the PK; employee lookups use the secondary index). A department-scoped PK
   change (point 1) would want `CREATE INDEX … (organization_id, department_id)` for the solver's per-run read if
   it starts filtering by department — currently it doesn't, so this is contingent on point 1 shipping.
7. **Versioning/snapshots:** the design doc's choice to keep no per-day ledger history (reproducible via
   `recompute_casual_fairness(org, <date>)` instead) remains sound and does not need changing — re-running the
   function with a past `p_as_of` already gives point-in-time reproducibility, confirmed by the SQL test's
   window-narrowing assertions (`casual_fairness_engine.sql:299-311`).

---

## F. Backend redesign

1. **Cohort construction:** split `recompute_casual_fairness` into department-scoped computation (feeds E-1's new
   PK) with an org-wide aggregation view for manager-facing reads — mirroring the pattern
   `getTeamFairnessStanding` already uses across organizations today, just one level down.
2. **Debt normalization:** no change to the core per-shift split; add the `declared_coverage` diagnostic (D-1/D-3)
   as a parallel computation inside the same recompute transaction (cheap — it's an aggregate over data already
   being scanned).
3. **Confidence:** keep the `min(1, n/τ)` shape; make `τ` a per-metric, per-org configurable value (already exposed
   as a function parameter, `p_confidence_shifts` — just needs a UI/config surface rather than always defaulting to
   10) so an org with naturally thin Saturday-night categories isn't held to the same threshold as one with dense
   weekly Sunday demand.
4. **Recompute:** the existing nightly `pg_cron` + advisory-lock-per-org design (`pg_advisory_xact_lock`,
   `…035312…:144`) is sound for concurrency; no change needed there. Add a post-recompute assertion (already
   partially present as the "debts sum to zero per metric" invariant tested in `casual_fairness_engine.sql:284-291`)
   as a standing `check.py`-style CI/cron check, not just a one-off test — i.e., promote that invariant to run
   against production data after every nightly recompute, alerting if it's ever violated (it would indicate a
   query regression, not a data problem).
5. **Override handling:** add the `shift_assignment_source` column (E-5) and a read-only diagnostic view joining it
   against `casual_fairness_ledger` contributions, so an auditor can ask "how much of this person's current debt
   came from manually-overridden assignments vs. solver/bid-driven ones" — without changing the distribution math
   itself (per the task's explicit constraint against building a preference model).
6. **What-if simulation:** `projectFairnessImpact` already does single-shift what-if correctly for bid review;
   extend the same function (not a new one) to accept a **batch** of candidate shifts for roster-planning "what if
   I give this person these 3 shifts this week" previews, reusing the identical pool/expected-share math rather
   than inventing a second formula.

---

## G. Autoscheduler integration changes needed

1. **Close the staleness gap (Q5 point 7):** add a configurable hard threshold (distinct from the existing
   `LEDGER_STALE_AFTER_DAYS=2` *reporting* threshold) past which the controller **omits** `fairness_debts` entirely
   rather than applying confidently-stale data, with `ledgerStatus.reason` gaining a `'too_stale_to_apply'` state.
   This is a one-line change in `auto-scheduler.controller.ts`'s existing `if (orgId) { … }` block (around line
   1305-1330) plus a new branch in the reason classification.
2. **Surface `ledgerStatus` in the UI (Q5 point 9):** render `result.fairnessLedger.reason`/`ageDays` in
   `AutoSchedulerModal.tsx` next to the existing `result.pillars.fairness.score` display (around line 359-363) —
   the data already exists on the result object; this is a pure UI addition, no backend change.
3. **Department-scoped debts (ties to E's PK change):** once `casual_fairness_ledger` is department-scoped, update
   `auto-scheduler.controller.ts`'s read (currently org-wide, line 1309) to request/merge only the departments
   actually in the current run's shift set, and update `model_builder.py`'s SC-11/SC-11b loop to key off
   department-scoped debts per shift rather than one blanket per-employee value.
4. **Eligibility single-source-of-truth (ties to Q4/D-2):** once a shared eligibility predicate exists, have both
   `capture_fairness_opportunities` and `model_builder.py`'s data-fetch layer call it, rather than maintaining
   `employee_eligible()`'s skill/licence/role logic and the SQL ledger's narrower copy independently.
5. **SC-4/SC-10 unaffected:** these are correctly self-contained to the run's own eligible pairs (confirmed in Q3) —
   no change needed there; they already can't inherit any of the above gaps because they never touch historical
   data.

---

## H. Frontend/operational visibility requirements for managers

1. Render the autoscheduler run's `fairnessLedger` status (applied / stale / no_data / fetch_failed, and age in
   days) wherever `result.pillars.fairness.score` is already shown — today one is visible and the other, despite
   being purpose-built for exactly this ("Audit F-04"), is not.
2. Surface `declared_coverage` (section D/F) next to `opportunityCount`/`confidence` in `BidLedgerImpact` and any
   Team Availability fairness view, so "building history" (genuinely new/rare opportunity) and "opted out" (zero
   declared availability) read differently to a manager instead of both showing as "not enough history yet to
   judge their fair share" (the current `fairnessSummary()` fallback text, `BidLedgerImpact.tsx:98`).
3. Add a visible indicator in the bid-award flow when a manager's selected winner differs from the
   fairness-recommended order `orderBidsByFairness` produced — not a block, a disclosure (ties to Q6/E-5's
   assignment-source column: "you're awarding this to the 3rd-most-owed bidder" is a one-line computation from data
   the page already has).
4. Add an org/department admin view of the `casual_fairness_ledger` invariant check (debts sum to zero per metric)
   as a simple "engine health" indicator, reusing the exact SQL assertion already written for the test suite
   (`casual_fairness_engine.sql:284-291`).

---

## I. Prioritised remediation plan

**P0 — correctness/integrity, do before any further reliance on the ledger for real decisions:**
- P0-1: Decide and document the Sunday-PH stacking behaviour (E-8) against actual EBA text — currently undocumented
  and unverified either way. *Regression test: explicit comment + assertion in `casual_fairness_engine.sql` once
  decided.*
- P0-2: Add the eligibility single-source-of-truth guard (D-2) **before** any certification-gated shift target is
  introduced — this is a landmine with a known trigger condition (Q4), not a someday-maybe. *Regression test: a
  shared-fixture test that fails if the SQL and Python eligibility predicates diverge on a representative case set.*

**P1 — fairness-quality, address before scaling the engine's influence (e.g., before raising `fairness_weight`
defaults or before including it in formal KPIs):**
- P1-1: `declared_coverage` diagnostic (D-1/D-3) to make Q1's gameability at least visible, even before any policy
  response is decided.
- P1-2: Department-scoped ledger PK (E-1) to close Q2's cross-department contamination.
- P1-3: Surface `ledgerStatus` in the autoscheduler UI (G-2) — cheap, no schema change, closes a real "silently off
  for weeks" risk the code's own comments already worry about.
- P1-4: `shift_assignment_source` column + diagnostic view (E-5/F-5) to make Q6's feedback-loop question answerable
  from data instead of only reasoned about.

**P2 — polish/robustness, valuable but not urgent:**
- P2-1: DST-changeover test coverage (E-7).
- P2-2: Transfer-mid-window debt handling (E-9/D-6).
- P2-3: Overlapping-shift double-opportunity handling (E-13), pending a decision on whether it's actually
  undesirable.
- P2-4: Calibrate `CONFIDENCE_SHIFTS`/`τ` per metric/org rather than one global constant (F-3), once enough
  production data exists to calibrate against.
- P2-5: Multi-jurisdiction PH resolution (E-15), contingent on confirming multi-state orgs exist.

**Dependencies:** P1-2 (department PK) should land before P0-2's shared eligibility predicate is wired to the
solver's per-department view, but can proceed independently of it. P1-4 (assignment source) has no dependencies and
can ship first. P2-4 depends on having enough post-launch production data to calibrate against — it cannot be done
well today regardless of priority.

---

## J. Final recommendation

**Change, don't remove.** The underlying mathematics — equal split of billed hours across a snapshotted,
eligibility-and-availability-gated opportunity pool, confidence-weighted by sample size, priced into the solver via
a tested, source-pinned kernel — is a legitimate and currently well-engineered implementation of a *narrow* fairness
definition. It should keep running (the nightly recompute, the solver wiring, the bid-review what-if are all
working as designed and are not the problem).

What needs to change before this is trusted as "the" fairness signal rather than "a" fairness signal:

1. The gameability in Q1 needs to be made **visible** (declared_coverage) even if no policy response is decided
   immediately — right now a manager or an EBA negotiator looking at this ledger would reasonably believe it
   measures something it does not.
2. The eligibility duplication in Q4 needs to be fixed **before**, not after, certification-gated shifts ship —
   this is the one finding in this audit with a known, specific trigger condition that would silently corrupt the
   ledger for every certified employee in an affected category.
3. The department-scoping gap in Q2 and the audit-trail gap in Q6 should be closed before the ledger's numbers are
   used in any formal reporting, KPI, or EBA-adjacent conversation, since both currently allow a confidently-wrong
   or confidently-unexplainable number to be presented as settled fact.

None of these require discarding the engine or its math — they are additions (a diagnostic column, a shared
predicate, a schema key change, an audit column) layered onto a design that, for what it actually computes, is
sound and unusually well tested.
