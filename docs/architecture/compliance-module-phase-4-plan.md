# Compliance module — Phase 4: the first other countries

Part of [multi-organization.md §16](multi-organization.md#16-compliance-one-module-rules-per-country-decided-2026-12-04).
Follows [Phase 3](compliance-module-phase-3-plan.md), which must be merged first. Written
2026-12-05, **while Phase 3 was still being built**, so step 0 checks this plan against what
Phase 3 actually shipped before anything else.

The product is for every Legends Global APAC venue. Phases 1–3 built one front door, rule
sets held as data, and layers (Statute, Agreement, Policy) with stricter-wins. All of it is
still exercised by Australian rules only. Phase 4 adds the first non-Australian law. That law
needs **rule kinds no Australian agreement uses**, plus the **consents**, **notice times** and
**completion-stage check** that §16 (M2, Q5) designed the front door to take.

## Read this first: how to work in this repo

Phase 3's ["Read this first"](compliance-module-phase-3-plan.md#read-this-first-how-to-work-in-this-repo)
applies in full: rules 1–14, the gates, the pay fingerprint and the CI note. One difference:

- **Rule 1 (applying migrations through the Supabase MCP) and rule 14 (take defaults
  instead of asking) were granted while the user was away during Phase 3.** Before Phase 4
  starts, ask the user whether both still apply. Until they say yes, write migration files
  and dry-run them only, and ask the decisions below rather than defaulting.

Two rules matter more here than before:

- **Law is not invented.** Every Statute parameter must cite an article and be checked against
  the **official text** of the law, not a law-firm summary. If you cannot confirm a number
  from the official text, do not seed it. Leave the rule out and record it in a flag row.
  The sources at the end are where to start, not proof.
- **Every new rule kind is built in TS and SQL**, with a parity scenario key like
  `eba-parity/scenarios.json`. The database refuses BLOCKING breaches at commit, so a kind
  that exists only in the app is a kind the database never enforces. The solver models the
  kind where it can (step 4). Where it cannot, the solver says so and the AutoScheduler
  re-checks its output.

## Goal

1. **New rule kinds**: overtime caps over a day, a calendar month and a calendar year; normal
   hours as distinct from total hours; weekly rest; a threshold that changes someone's status;
   rules that apply only under that status; and night variants of meal breaks.
2. **Consents** (M2). Some laws and agreements allow something only with the employee's
   agreement: Vietnamese overtime, and at BCEC the 53rd weekend day, extra consecutive days
   and a shorter rest gap agreed in writing. A rule can now say "BLOCKING unless consented",
   and consents are recorded, scoped and can be withdrawn.
3. **Notice times** (M2 `proposedAt`). Rules that depend on *when* a change is made, such as
   BCEC's roster-change notice (cl 4.8).
4. **Vietnam's and Hong Kong's Statute sets**, effective-dated, each parameter cited.
5. **BCEC's deferred rules** (Phase 3 flag rows), as a new version of BCEC's set: weekend
   days, roster notice, full-time consecutive days and the "+1 day" extension.
6. **The completion stage** (Q5). After a shift is worked, check the *actual* hours against
   the rules and show the result as WARNINGs in timesheet review. It never blocks.

## Non-goals

- **No tenancy work.** A real Vietnamese or Hong Kong venue needs multi-tenancy (the memory
  "MULTI-TENANT planned"; zeta access is global today) and a per-venue timezone. Phase 4 tests
  other countries with fixtures, not live tenants.
- **No translation.** Messages and citations stay in English ("VN Labour Code 2019 Art 107").
- No pay. Vietnamese and Hong Kong pay (overtime premiums, minimum wage) belong to the pay
  engine and its rate cards.
- No workflow-settings catalogue (M7). It is a separate track.
- No change to any ICC verdict, and no change to BCEC's beyond the deferred rules in goal 5.

## Decisions to confirm with the user before starting

| # | Question | Recommendation |
|---|---|---|
| D1 | Which countries first? | **Vietnam and Hong Kong together.** Vietnam exercises the most new kinds (overtime caps over three windows, consent, 12h rest, weekly rest). Hong Kong is small but exercises the status threshold and a rule that applies only under it. If the user names a country where a Legends Global venue actually is, that country comes first. |
| D2 | Who records a consent? | The employee, in the app (accepting an overtime offer, agreeing to an extra day). A manager may record a consent given on paper, with an attachment, and the record shows who entered it. Withdrawal is always possible for future shifts. |
| D3 | At the completion stage, may anything block? | No. WARNINGs into timesheet review only (Q5). Actual hours have already been worked; blocking the timesheet would only stop the employee being paid. |
| D4 | Where do the Vietnamese and Hong Kong tests run? | In TS fixtures and inside dry-run transactions only. **No persistent test organization** in the database: it is the only database and doubles as a stakeholder demo. |
| D5 | Without a recorded consent, may the solver plan overtime for a Vietnamese employee? | No. Treat the cap as zero for anyone without a standing consent. Overtime offered after publication goes through the consent flow. |

## Step 0 findings to check first (Phase 3 may have built these differently)

- How layers, stricter-wins and the merged rule JSON are represented (`compliance_rules_for_shift`
  or whatever Phase 3 named it), and how strictness metadata is declared per parameter. New
  kinds must declare strictness the same way.
- The jurisdiction-scoped employment-type catalogue (Phase 3 step 5). Vietnam has no "casual":
  the 2019 Labour Code abolished seasonal contracts under 12 months. Hong Kong has no
  statutory employment types at all.
- The security role attribute (Phase 3 step 5). Nothing in Phase 4 should match on role names.
- Whether `checkCompliance` already accepts `proposedAt` and `consents` (Phase 1 designed
  them; check whether anything passes them).
- **Timezones.** The app interprets wall-clock times as Australia/Sydney (`parseToMs`, the
  timers; the memory "Timezone AEST/AEDT"). Calendar-month and calendar-year windows can be
  counted from the naive local `shift_date`, which is safe as long as every shift in a
  window belongs to one venue. Anything that compares a time with "now" (`proposedAt`,
  notice periods) needs the venue's timezone. **Add no new Sydney assumption.** Where a
  rule needs the venue's timezone and none exists yet, take it as a parameter, and record
  the missing per-venue timezone as a blocking dependency in a flag row and in
  `multi-organization.md`.

## The new rule kinds

| Kind | Parameters (example) | Used by | Notes |
|---|---|---|---|
| `normal_hours_cap` | per day 480, per week 2880; or, when the employer counts by the week, per day 600 | VN Art 105 | Defines what counts as overtime *for compliance*. This is not pay's overtime threshold (M18), even where the numbers match. |
| `overtime_cap` | daily overtime ≤ 50% of normal daily hours; normal + overtime ≤ 720 a day; ≤ 2400 a calendar month; ≤ 12000 a calendar year (18000 for the sectors the law lists) | VN Art 107, Decree 145/2020 | Calendar windows, counted in the venue's local dates. Consent-gated: overtime without a recorded consent is BLOCKING. The annual 300-hour exception is per sector and needs notice to the authority, so it is an org-level parameter, not a default. |
| `weekly_rest` | at least 1440 consecutive minutes in each week; fallback: on average at least 4 rest days a month | VN Art 111 | New. Not the same as ICC's days-off-in-window rules. |
| `rest_day_in_period` | at least 1 rest day in every 7 days | HK EO s 17 | Applies only under continuous-contract status (see the next two rows). |
| `status_threshold` | `status: 'continuous_contract'`; reached by ≥ 17h in a week, **or** ≥ 68h over that week and the three before it; effective from 2026-01-18 | HK EO (468 rule) | Not a prohibition. It reports a WARNING when a roster change makes someone reach the status or lose it, because the status brings statutory entitlements. It is not retrospective: the 418 test (≥ 18h in each of 4 weeks) applies before 2026-01-18. Seed only the 468 version unless a Hong Kong shift before that date exists. |
| `applies_when` (a modifier, not a kind) | `{ status: 'continuous_contract' }` | HK s 17 | Any rule can carry it. The status comes from `status_threshold`, computed over the same window. |
| `meal_break_after` + night variant | after 360 min: 30 min; for night work: 45 min; night = 22:00–06:00 | VN Art 109 (night figure: **check the official text**; secondary sources disagree) | Extends the existing kind with `night_window` and `night_min_minutes`. |
| `rest_gap` (exists) | 720 min | VN (12h between shifts; **confirm the article and its scope** from the official text) | Parameters only. |
| `count_in_period` | max 52 weekend days in a period running 1 July – 30 June; past that, only with consent | BCEC cl 4.13 | Consent-gated. |
| `notice_period` | a change to a published shift needs: permanent staff 6 days, flexible part-time 2 days, casual 2 hours; in an emergency 24h | BCEC cl 4.8 | Uses `proposedAt`. "Emergency" is a flag on the change, recorded with a reason. |
| `consecutive_days` with extension | full-time: at most 5 in a Monday–Sunday week, extendable to 10 by agreement. Flexible part-time and casual: at most 10; +1 day if under 80h in the last 10 days, never past 21, at most 6 times a year | BCEC cl 4.1(2), 4.3(6), 4.4(2) | The extension is consent-gated and counted per year. |

Every kind gets a zod parameter schema with strictness metadata, a registry entry, TS and SQL
implementations, parity scenarios, and one liveness row per parameter per engine.

## Consents

```
compliance_consents
  id, employee_id, organization_id
  kind          'overtime' | 'extra_consecutive_day' | 'weekend_over_cap' | 'shorter_rest_gap' | …
  scope         jsonb   -- { shift_ids: [...] } or { from, to }; a standing consent has a range
  given_at, given_by (user), method 'in_app' | 'recorded_by_manager', evidence_path NULL
  withdrawn_at NULL, withdrawn_by NULL
```

- **Reading:** the front door loads the consents that apply to the change and passes them as
  `consents`. A consent-gated rule with a matching, unwithdrawn consent passes, and the verdict
  names the consent's id.
- **Writing:** through guarded definer RPCs only, never a table grant. An employee writes
  their own consents; a manager in scope records one on the employee's behalf. RLS: the
  employee sees their own consents, and managers see those in their scope.
- **Withdrawal** applies to future shifts only. A shift already worked keeps the consent it
  relied on.
- **Existing written agreements.** ICC already allows an 8h rest gap "by written agreement"
  (the label in flag #35), and BCEC cl 4.10 does too. Find how ICC records that agreement
  today and move it onto consents, with no change to any ICC verdict.

## Steps

### 0. Reconcile with Phase 3, and take the baselines
Check every point under "Step 0 findings" against merged `main`, and correct this plan where
Phase 3 differs. Take the pay fingerprint, the parity totals (ICC and BCEC) and the timings
from Phase 3's step 0.

### 1. Consents and `proposedAt` through the front door
Build the table, the RPCs and the RLS. Wire `consents` and `proposedAt` through
`checkCompliance`, `internal.compliance_check` and the commit trigger. Move ICC's existing
written-agreement mechanism onto consents. Tests: a consent-gated rule passes with a consent,
fails without one, and fails after the consent is withdrawn. ICC parity is unchanged.

### 2. The new kinds, TS and SQL
Build them one kind at a time, each with its parameter schema, strictness, engines, parity
scenarios and liveness. Calendar windows need the employee's earlier worked and rostered
minutes in the month or year: measure the cost against the step 0 timings and add an index
if it is needed. The completion stage (step 6) uses the same windows with actual hours.

### 3. BCEC v2
Make a new published version of BCEC's set that adds `count_in_period`, `notice_period` and
the `consecutive_days` extension, superseding v1 from a date. Published sets are immutable,
so v1 is not edited. Close the Phase 3 flag rows that deferred these rules.

### 4. The solver
Add the new kinds to `CompliancePolicy`, `CompliancePolicyReq` and `SolverCompliancePolicy`.
Update `solver-threshold-parity` and the Python liveness tests.
- **Model these:** the monthly and annual overtime caps (overtime minutes per period, plus the
  minutes already worked as constants), weekly rest as at least one full day off in each
  7-day window, and the 12h rest gap through `min_rest_minutes`.
- **Consents:** follow D5. Without a standing consent, the cap is zero.
- **Do not model these, and re-check them instead:** `status_threshold` (a warning, not a
  constraint) and `notice_period` (the solver plans drafts, which have no notice).
  The AutoScheduler re-checks its proposals through the front door. Say which kinds the solver
  does not model in `solver-threshold-parity`, so the list cannot grow silently.

### 5. Vietnam's and Hong Kong's Statute sets
- Add the `VN` and `HK` rows to `jurisdictions` if they are missing. Check that the existing
  public-holiday source covers both, and do not add a fourth holiday source (the memory
  "calendar consolidation").
- Seed each Statute set with an effective date, one row per rule, and the article in each
  citation. Map the employment types in Phase 3's catalogue.
- **Every number** comes from the official text. Put the article and the source URL in the
  migration comment beside each row.

Fixture tests (D4): a Vietnamese employee with and without an overtime consent across a month
boundary; a Hong Kong part-timer crossing 468 in both directions; a Hong Kong continuous-contract
employee rostered 7 days running. TS and SQL must agree on every scenario.

### 6. The completion stage
- Add stage `completion` to the stage policy, in TS and in `internal.compliance_stage_policy`.
  It covers all rules, but every hit is reported as a WARNING (D3).
- Its facts are **actual** times: clock-in and clock-out, breaks, and manual adjustments.
  Read them through the same path Live Rules uses (`normalizeShiftRow`; the memory "Live
  Rules two-badge"). Do not build a third copy of the timesheet-to-shift mapping.
- Run it when a timesheet is submitted, and show its warnings in timesheet review.
  Calendar-window caps count actual hours for the past and rostered hours for the future.

### 7. Minimal UI
Build to the page layout contract, without restyling anything.
- **Employee:** accept or decline an overtime offer or an extra day, with the rule and the
  citation shown, and see and withdraw their own consents.
- **Manager:** record a consent given on paper, with an attachment, and see the consents in
  their scope.
- **Timesheet review:** the completion warnings.

### 8. Close out
- Run every gate, the ICC and BCEC parity runs, the new country scenario keys, the pay
  fingerprint, and the graphify refresh and check.
- Update `multi-organization.md` §16: M2, M3 and Q5 as implemented, plus the tenancy and
  timezone dependencies.
- Record any remaining legal uncertainty as flag rows.
- Report what Phase 3's report covered, plus the list of law numbers that could not be
  confirmed from the official text.

## Done when

1. Each new kind exists in TS and SQL, with parity scenarios and liveness, and in the solver
   where step 4 says so. The solver's list of kinds it does not model is pinned by a test.
2. Consents are recorded, scoped, withdrawable and named in verdicts. ICC's written-agreement
   rest gap uses them, with ICC parity unchanged.
3. Vietnam's and Hong Kong's Statute sets are seeded and effective-dated, every parameter cites
   an article, and the fixture scenarios pass in both engines.
4. BCEC v2 is published and supersedes v1, and its deferred flag rows are closed.
5. Timesheet review shows completion warnings computed from actual hours, and nothing at that
   stage blocks.
6. ICC's results are unchanged, BCEC's change only in what goal 5 adds, and the pay fingerprint
   is identical. All gates pass.

## Risks

| Risk | Mitigation |
|---|---|
| A wrong number of law, seeded with confidence | Official text only, an article on every row, and the source in the migration. Rows that cannot be confirmed are left out and flagged. |
| Calendar-window rules are slow (a year of history on every write) | Cache per employee and period inside the transaction, as the rule-set resolver does. Add indexes, and re-time against step 0. |
| Consent becomes a rubber stamp | Each consent is scoped and attributed, the paper path needs an attachment, and the verdict names the consent. Withdrawal is always possible. |
| Sydney time leaks into another country's rules | No new Sydney assumption. The per-venue timezone is recorded as a blocking dependency for real tenants. |
| The solver over-promises on overtime | D5: without a consent the cap is zero. The AutoScheduler re-checks proposals through the front door. |
| The completion stage disagrees with Live Rules | One mapping path (`normalizeShiftRow`); a test feeds both from the same timesheet. |

## Sources to start from (secondary; confirm against the official text)

- Vietnam, overtime (Art 107) and its sector exception: [Vietnam Briefing — overtime regulations](https://www.vietnam-briefing.com/news/overtime-regulations-compensation-vietnam.html/), [ASEAN Briefing — working hours and overtime](https://www.aseanbriefing.com/news/working-hours-and-overtime-regulations-in-vietnam-what-foreign-employers-must-know/), [Lawnet — Article 107 notes](https://lawnet.vn/thong-tin-phap-luat/en/lao-dong-tien-luong/labor-code-2019-notes-on-employment-of-employees-for-overtime-work-in-vietnam-155688.html).
- Vietnam, breaks (Art 109): [Lawnet — rest breaks](https://lawnet.vn/ngan-hang-phap-luat/en/tu-van-phap-luat/lao-dong--tien-luomg/is-it-compulsory-to-arrange-rest-breaks-during-overtime-in-vietnam-1035153). The sources disagree on the night figure.
- Vietnam, official text: Labour Code No. 45/2019/QH14 and Decree 145/2020/ND-CP, from the national legal database.
- Hong Kong, the 468 rule: [Labour Department — Employment (Amendment) Ordinance 2025](https://www.labour.gov.hk/eng/news/EAO2025.htm), [Labour Department FAQ](https://www.labour.gov.hk/common/public/lrd/Frequently_asked_questions_with_answers_EAO2025_en.pdf).
- Hong Kong, official text: Employment Ordinance (Cap. 57), from Hong Kong e-Legislation.
