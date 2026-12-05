# Multiple Organizations — Decisions and Assumptions

**Status:** Living. Started 2026-11-26, when Brisbane Convention & Exhibition Centre (BCEC)
became the second organization.
**Scope:** everything that had to change for the platform to hold more than one
organization: tenant isolation, holidays, pay, and choosing an organization in the app.

Every entry is tagged:

- **Decided** — the product owner chose it (date given).
- **Assumed** — chosen during implementation; holds until someone says otherwise.
- **Open** — waiting on a decision; no code depends on it yet.
- **Verified** — checked against live data or code (date given).

When an entry turns out wrong, change its tag and say what replaced it. Do not delete
it: why the code looks the way it does is the point of this file.

---

## 1. Tenancy

| ID | Statement | Tag | Where it lives |
|---|---|---|---|
| T1 | The platform holds several organizations. Supersedes decision 9 of [access-suites-plan.md](access-suites-plan.md) ("one organization"). | Decided 2026-11-25 | — |
| T2 | `public.organizations / departments / sub_departments` is the canonical org tree. All three duplicate `hr.*` mirrors (`hr.organizations`, `hr.departments`, `hr.subdepartments`) are retired; `hr.roles` and `public.role_ml_class_map` RLS policies now reference `public.sub_departments` / `public.departments` (§14). | Built 2026-11-28 | `20261125192153_organizations_hardening`, `20261125200241_drop_hr_organizations`, `20261128093400_org_tree_departments_unification` |
| T3 | Administrator (zeta) is the administrator of **its own organization**: the one on the contract that carries it. No level reaches across organizations. | Decided 2026-11-25 | `20261125192142_tenant_isolation_foundation` |
| T4 | Work across organizations (creating one, support) uses the service role, not an in-app level. There is no in-app "create organization". | Assumed (follows T3) | foundation migration drops `organizations_insert` |
| T5 | A person is a member of an organization if they hold any contract there, in any status, so people keep seeing the organization their past records belong to. | Assumed | `public.is_org_member` |
| T6 | Reference data (pay rates, allowances, venue catalogue, skills, licences, work rules, cancellation reasons, system config) belongs to one organization. Universal data (public holidays by jurisdiction, the RBAC action list) stays global. | Decided 2026-11-25 | per-table reviews |
| T7 | `pay_periods`, `system_config`, `work_rules`, `demand_templates`, `employee_performance_metrics`, `employee_performance_snapshots`, `roster_templates` (+ child template tables), `broadcasts` (+ child tables and `broadcast-attachments` storage), and `get_employee_shift_window` are now org-scoped (`organization_id` added to the four config/template/pay-period tables; zero remaining RLS policies reference global `is_zeta()`/`is_admin()`/`holds_action()`/`is_broadcast_system_manager()`/`auth_can_manage_templates()`). | Built 2026-12-05 | `20261205190000_tenant_isolation_t7_closeout.sql` |

## 2. BCEC

| ID | Statement | Tag |
|---|---|---|
| B1 | Name "Brisbane Convention & Exhibition Centre", code `BCEC`, jurisdiction `AU-QLD`, website bcec.com.au. Address, phone and email left for its Administrator. | Decided 2026-11-26 |
| B2 | Starter structure: Administration › Management with one "Administrator" role, written to both org-tree copies under the same ids. The real structure is built in the app. | Decided 2026-11-26 |
| B3 | Its first Administrator is the existing ICC Sydney Administrator (account "Kurry Admin"), read as the account the product owner uses ("me"). | Assumed |
| B4 | That access rides on a **zero-hour Casual contract at EBA level 1**. The contract guardrails forbid a second Full-Time position, or any Part-Time one, beside the existing Full-Time contract; Casual adds no hours, no annual or personal leave, and no pay unless shifts are rostered. | Assumed |

## 3. Public holidays

| ID | Statement | Tag | Where it lives |
|---|---|---|---|
| H1 | The 205 AU-NSW rows are exactly `date-holidays` AU/NSW, type `public`, 2024–2040. | Verified 2026-11-26 | — |
| H2 | AU-QLD uses the same source and range (201 rows), without Christmas Eve: Queensland observes it from 6pm only and the table stores whole days. | Decided 2026-11-26 | live data + `supabase/seeds/reference.sql` |
| H3 | A date can be a holiday in several jurisdictions: the key is `(holiday_date, jurisdiction)`. | Assumed (forced by H2) | `20261125193848_public_holidays_multi_jurisdiction` |
| H4 | TOIL absence credit counts only holidays of the jurisdictions where the person holds a Full-Time or Part-Time contract that week. | Assumed | same migration |
| H5 | The client holiday table (`core/lib/holidays.ts`) and all client callers (cost/award engines, payroll, V8 compliance, shift-shape gate, templates, leave, timesheets, AutoScheduler, and every calendar/roster UI surface) now resolve the shift's or organization's jurisdiction (`organizations.jurisdiction`), falling back to `DEFAULT_JURISDICTION = 'AU-NSW'` only when no org context exists. `holidays-db-parity.test.ts` compares every jurisdiction day by day against `supabase/seeds/reference.sql`. | Built 2026-11-28 | `src/modules/core/lib/holidays.ts`, `jurisdiction-registry.ts`, `organizationJurisdiction.ts`, `useJurisdiction.ts` |
| H6 | **Ekka** (Royal Queensland Show day) is a public holiday in Brisbane only, held on its own jurisdiction `AU-QLD-BNE` under `AU-QLD` (§5). 17 rows, 2024–2040. | Built 2026-11-28 | `20261127235949_jurisdictions_hierarchy` + seed |
| H7 | The shift-shape trigger and template application used to call `shift_day_typed_shortfall` without a jurisdiction (so `'AU-NSW'`); both now pass the shift's organization's jurisdiction, and the function has no default. | Built 2026-11-28 | same migration |
| H8 | Until BCEC's instrument is known (B6), its shifts are checked with the ICC Sydney EA's day-typed rules, so a refusal cites "ICC EBA cl 56.2". | Assumed — interim |

## 4. Pay: rate cards

### 4.1 What is wrong today (Verified 2026-11-26)

- `eba_rate`, `eba_allowance` and `eba_trainee_schedule` have no organization: every
  organization would be paid ICC Sydney's enterprise agreement.
- The rates exist twice: the database tables, and embedded TypeScript copies
  (`rate-schedule.ts` `RATE_SCHEDULE`, `trainee_matrix.ts`, `apprentice_matrix.ts`) that the
  authoritative TypeScript engine reads because it runs in a worker without database
  access. The rate admin screens only read the database, so every rate change is made
  twice by hand.
- `fn_eba_estimate_shift_cost` prices public holidays against `'AU-NSW'`, and the client
  holiday table is NSW (H5).
- Penalty, overtime, night and minimum-engagement rules are code — TypeScript, plus the
  SQL port described in [pay-cost-engine.md](pay-cost-engine.md) — written for the ICC
  Sydney EA.

### 4.2 The idea: rate cards

Borrowed in spirit from venue-management price lists — one list per context, the price
lives on the item, lists are copied and retired rather than edited in place — adapted to
wages. Names and behaviour are ours.

| Price-list idea | Rate card here |
|---|---|
| A price list | A **rate card**: one pay agreement (an EA or award) for one organization, e.g. "ICC Sydney EA 2025". |
| Unique code | `code`, unique within the organization. |
| Currency | `currency`, `AUD` by default. |
| Start / end date (informational) | The agreement's nominal term, informational. Rates inside a card stay effective-dated, so a CPI step is a new version of the card's rates, not a new card. |
| Organization default (only one) | `is_default`, one per organization. |
| Price class limiting which lists an account may use | A contract may name a card; otherwise its organization's default applies. |
| Items carrying price and cost | **Rate lines** (classification × employment basis → ordinary and paid hourly rate), **allowances** (code → amount, unit), the **trainee and apprentice matrices**. |
| Markup over a base price | The existing CPI step: the next version = the previous × (1 + %). |
| Copy a list / copy items | Copy a card, with or without its rates — e.g. to start a new organization from an existing agreement. |
| Retire instead of delete | `retired_at`: not offered for new contracts; history stays. Deleting is refused once anything was priced from it. |
| A privilege for changing lists | New action `payroll.manage` (Administrator, organization scope); reading stays `payroll.view`. |

### 4.3 Assumptions

| ID | Statement | Tag |
|---|---|---|
| P1 | A rate card holds what people are **paid** (cost). A charge-out price to clients is not modelled until client billing exists. | Assumed |
| P2 | The rules (penalties, overtime, nights, minimum engagement) stay in code. A card holds the numbers and names the rule set it is paid under; today there is one, `icc_sydney_ea`. A second agreement with different rules is a code change, reviewed like any pay change. | Decided 2026-11-26 |
| P3 | The database is the single writable source of rates. The embedded TypeScript copies go; the worker receives the rates of the card(s) it prices. | Assumed |
| P4 | An organization with no default card is not priced: the engines say "no rate card" rather than fall back to another organization's rates. BCEC stays unpriced until its agreement is entered. | Decided 2026-11-26 |
| P5 | The tables keep their `eba_*` names and gain `rate_card_id`; renaming is a later, cosmetic change. | Decided 2026-11-26 |
| P6 | Holidays for pricing come from the shift's organization's jurisdiction (§5), in both engines and in the client table (H5). | Assumed |

### 4.4 Phases

1. **Database.** `pay_rate_cards` (organization, code, name, currency, term, default, rule
   set, retired); `rate_card_id` on the three rate tables, backfilled to one ICC Sydney card;
   optional `user_contracts.rate_card_id`; readers resolve contract card → organization
   default; holidays by the shift's jurisdiction; RLS by organization.
2. **Client.** Rate admin per organization: list, create, copy, retire, set default, edit
   rates (writable through `payroll.manage`). The worker gets its rates from the database;
   the embedded copies and their sync tests go. The client holiday table becomes
   per-jurisdiction (H5) and the parity test compares every jurisdiction again.
3. **BCEC.** Its card, once its agreement's rates are known.

## 5. Jurisdictions below the state (Ekka)

| ID | Statement | Tag |
|---|---|---|
| J1 | `public.jurisdictions` with a parent: `AU` → `AU-NSW`, `AU-QLD` → `AU-QLD-BNE`. A holiday applies to its jurisdiction and every jurisdiction under it (`jurisdiction_lineage`); an organization names its most specific one. Foreign keys replaced the CHECK that called `jurisdiction_is_known()`. National days stay on the state rows; `AU` holds none. | Built 2026-11-28 |
| J2 | BCEC's jurisdiction is `AU-QLD-BNE`. | Built 2026-11-28 |
| J3 | Ekka is the Wednesday of the Royal Queensland Show, which starts on the first Friday of August, or the second Friday when the first falls before 5 August. This reproduces the gazetted dates for 2024–2026 (14 Aug 2024, 13 Aug 2025, 12 Aug 2026). Later years are derived from the rule; the Queensland government can move the day (it did in 2021 and 2022), so check each year when it is gazetted. | Assumed — built (DB 2024–2040, client 2024–2075) |

## 6. Choosing an organization in the app

| ID | Statement | Tag |
|---|---|---|
| S1 | Nothing lets a person with access in two organizations choose between them: `setActiveCertificateId` has no caller, so the app uses whichever highest-level certificate comes first. | Verified 2026-11-26 |
| S2 | An "Organization" choice appears in the account menu (sidebar) only when a person's certificates span more than one organization. Choosing one makes their highest certificate in that organization active. | Assumed — built (`organizationChoice.ts`, `SidebarUser.tsx`) |
| S3 | The choice is remembered per browser (`localStorage`, per person); a first visit opens the organization of the oldest highest-level certificate (ICC Sydney for the current Administrator). Certificates are now fetched oldest first so this is deterministic. | Assumed — built |
| S4 | The switcher sets `accessScope`, which three things read: the Settings page (which organization it edits), branding, and `OrgSelectionContext` (My Roster, Labour Demand, Manager Swaps — its department choice now resets on a switch). Pages on `GlobalScopeFilter` have their own organization picker built from the scope tree ("All Venues" or one venue) and do not follow the switcher. Not yet checked: pages that list data without either (e.g. the Users page reads every contract RLS admits, so an Administrator of two organizations sees both). | Verified 2026-11-26 — partial; rest Open |

## 7. Order of work

Decided 2026-11-26: (1) the organization switcher (§6), (2) the jurisdiction hierarchy,
Ekka and the per-jurisdiction client holiday table (§5, H5), (3) pay rate cards (§4),
database then client. Each lands as its own PR through CI.

## 8. Follow-ups outside these three fixes

- ~~Apply the `hr.organizations` drop~~ (done, PR #68 / `20261125200241_drop_hr_organizations`).
- ~~Retire the `hr.departments / hr.subdepartments` mirrors (Wave 2 review)~~ (done, §14 / `20261128093400_org_tree_departments_unification`).

## 9. Global expansion (scoped 2026-11-28)

Venues in North America and Europe are being considered. The scope, with evidence and
the order of work, is [global-expansion-scope.md](global-expansion-scope.md).

| ID | Statement | Tag |
|---|---|---|
| B5 | BCEC's timezone is `Australia/Brisbane` (no daylight saving). `shifts.timezone` defaults to `Australia/Sydney` and organizations have no timezone, so a BCEC shift would be an hour wrong from October to April. No BCEC shift exists yet. | Verified 2026-11-28 — fix with §3.1 of the scope |
| J4 | Fix 2 (jurisdictions table, Ekka) is built but **not applied**, and is paused: jurisdiction codes must follow ISO 3166-2 (digits allowed, e.g. `PT-13`) with country-level parents (`AU`, `US`, `GB`, …) before it goes in. | Assumed |
| P2 | Revisit: per-agreement code paths do not scale to dozens of collective agreements; a rule-set catalogue (values per agreement) is proposed. For this run: keep rules as code, behind a rule-set interface the engines call by name (G5). | Decided 2026-11-28 (this run) |
| G0 | **This run builds for Australia only** (APAC scope, no other APAC country). North America and Europe stay scoped, not built. | Decided 2026-11-28 |
| G1 | Which venue types are in scope (rostering vs hospitality/commercial partnerships). | Deferred (no non-Australian venue this run) |
| G2 | No operator/group level this run: venue = organization; people at several venues hold a contract at each; the switcher moves between them. | Decided 2026-11-28 (this run) |
| G3 | One database, Supabase `ap-southeast-1`, for this run (all data is Australian). | Decided 2026-11-28 (follows G0) |
| G4 | English only this run; dates and numbers in `en-AU`. | Decided 2026-11-28 (follows G0) |
| G5 | Rules stay code for this run, behind a rule-set seam so a catalogue can replace them later without touching callers. | Decided 2026-11-28 |
| G6 | AUD only this run; rate cards still carry a currency. | Decided 2026-11-28 (follows G0) |
| G7 | No non-Australian pilot this run. | Deferred |
| B6 | BCEC's industrial instrument (its own EA or a modern award) is unknown; BCEC stays unpriced (P4) until its terms and rates are provided. | Decided 2026-11-28 |

### Order of work for this run (supersedes §7)

1. **Fix 2, adjusted:** jurisdictions with ISO 3166-2 codes and a country parent (`AU` → `AU-NSW`, `AU-QLD` → `AU-QLD-BNE`), Ekka, per-jurisdiction client holidays.
2. **Time foundation:** `organizations.timezone` (BCEC `Australia/Brisbane`), every hardcoded `'Australia/Sydney'` (38 SQL functions, ~45 client files) replaced by the shift's or organization's timezone, scheduled jobs by local time.
3. **Pay:** the rule-set seam (ICC EA as its first entry), then rate cards.

## 10. Venue time (built 2026-11-28)

| ID | Statement | Tag |
|---|---|---|
| V1 | Instants are stored in UTC (`timestamptz`); a shift is authored as the venue's wall clock (`shift_date` + `start_time`) plus the venue's IANA zone; `start_at`/`end_at` are derived from them (`trg_recalc_shift_utc_timestamps`). | Verified (existing model) |
| V2 | `organizations.timezone` (IANA, required, validated on write). ICC Sydney `Australia/Sydney`, BCEC `Australia/Brisbane`. | Built |
| V3 | A shift's timezone is always its organization's (trigger `trg_01_shift_timezone_from_organization`, ahead of every trigger that reads it); whatever a caller sends is replaced. The column keeps its old default only for trigger-less test sessions. | Built |
| V4 | "Today" is the venue's date (`organization_today(org)`): contract lifecycle and pay terms, the first-aid history guard, the casual-fairness nightly run. Start, lock and delete checks use the shift's own zone. | Built |
| V5 | A shift belongs to the date it starts (day divide = start day). An overnight shift across a daylight-saving change is paid by elapsed hours, because `end_at` is derived from the wall clock in the venue's zone. | Assumed (existing behaviour) |
| V6 | Scheduled jobs keep their fixed UTC schedules; only their date logic follows the venue. Fine while every venue is in Australia; venues 10+ hours apart would need jobs grouped by region. | Decided 2026-11-28 |
| V7 | Deferred, because their Sydney date only errs safe (Sydney is never behind Brisbane, so they treat Brisbane's last hour of the day as past): `apply_template_to_date_range_v2` (its `start_at` is recomputed by the trigger anyway), `preview_template_application`, `add/delete/rename_roster_subgroup_*`. Also deferred: the TOIL helpers (salaried staff, ICC only), the `COALESCE(timezone, 'Australia/Sydney')` fallbacks (dead once every shift has its zone), and the client's Sydney helpers (display already uses the naive wall clock; its "has it started" checks are advisory — the database decides). | Deferred |
| V8 | Moving a shift to another organization by changing only `organization_id` re-stamps its zone but does not recompute `start_at`; shifts do not move between organizations today. | Known limitation |
## 11. Pay rate cards — phase 1, database (built 2026-11-28)

| ID | Statement | Tag |
|---|---|---|
| R1 | `public.pay_rate_cards`: organization, code (unique per organization), name, currency (`AUD`), `rule_set` (only `icc_sydney_ea`), informational term, `is_default` (one per organization), `retired_at`. Members read their organization's cards; only the service role writes. | Built |
| R2 | `eba_rate`, `eba_allowance`, `eba_trainee_schedule` carry `rate_card_id` (required); their keys and lookups lead with it. Every existing rate belongs to ICC Sydney's card `ICC-EA`. Rates are readable by members of the card's organization (were readable by everyone). | Built |
| R3 | Pricing (`internal.shift_pay_terms`, `internal.shift_cost`) uses the shift's organization's default card and jurisdiction; the inner functions take them as parameters and refuse to run without them. | Built |
| R4 | No default card → `shift_pay_terms` returns nothing and `fn_eba_shift_cost` returns NULL, not 0 (P4). BCEC is unpriced until its card exists (B6). | Built |
| R5 | Deferred (YAGNI): a contract naming its own card; writes from the app (`payroll.manage`); the client engine and rate admin (phase 2 — the embedded `RATE_SCHEDULE` copies and the CPI wizard's SQL snippet, which still emits the old `ON CONFLICT` key). Holiday confirmation status / year-end close: not decided. | Deferred |

### 11.1 Cards per period, the rate-card API, multipliers and holidays (decided 2026-11-28)

The user asked for: no CPI wizard, an API instead; a card per financial year; multipliers on base rates; holidays automated rather than confirmed by hand. Built in that order; R6–R9 built, R10–R11 next.

| ID | Statement | Tag |
|---|---|---|
| R6 | A card is one agreement's rates for one **period** (normally a financial year): `valid_from`, `valid_to` (NULL = until the next card), `status` `draft` → `published`, `derivation`, `published_at` / `published_by`. Lines lost `effective_from`: the card's period is the only date. Replaces R1's `is_default` / `retired_at` / term. ICC Sydney's two rate sets became `ICC-EA-2025` (2025-01-01 → 2026-07-05) and `ICC-EA-2026-27` (from 2026-07-06, open-ended). Codes name the period explicitly (`2026-27` = 1 July 2026 – 30 June 2027) because some older names (e.g. migration `eba_rate_fy2026`) use "FY2026" for the year *starting* July 2026, while the ATO convention names a financial year by the year it ends. | Built |
| R7 | A shift is priced from the **published** card of its organization whose period covers the shift date (`organization_rate_card(org, date)`); none → unpriced (NULL), as R4. Published periods of one organization never overlap (exclusion constraint). Drafts price nothing. | Built |
| R8 | The API, replacing the CPI wizard (which only printed SQL for an engineer): `roll_rate_card_forward(source, code, name, valid_from, multiplier)` → a **draft** with every rate, allowance and trainee figure × multiplier, each rounded to cents (`…Pct` keys, e.g. the Cert IV uplift, carry through); `publish_rate_card(card)` closes the open-ended predecessor at `valid_from − 1`; `discard_rate_card(card)`, drafts only. Gate: new action `payroll.manage`, zeta (Administrator) at ORG scope. Multiplier in (0, 2]. The agreement-specific formula (cl 25.1: 1 + (CPI + 0.5)/100) is the caller's, not the API's. Backdated publishing is allowed: costs are computed when read, so the agreement's rate is applied from the date the agreement says. | Built |
| R9 | Visibility: published cards and their lines to every member of the organization; drafts to `payroll.manage` only (`can_read_rate_card`). The rate admin screen reads the active organization's published cards. | Built |
| R10 | **Multipliers on the card** (§12): the loadings that are numbers — weekend / public-holiday penalties, night loadings, annual leave loading, overtime tiers, casual loading, minimum engagement, higher-duties minimum, meal trigger — live in `public.pay_rate_card_loadings` (1:1 per card) and are read by both SQL and client engines (`standard.ts`, `security.ts`, `min-engagement-floor.ts`). The rule *structure* (cl 41.4 non-cumulative maximum, the conclusion-day night rule, midnight split, 22:00–06:00 night window) stays code; a differently-shaped agreement is a new `rule_set`. | Built |
| R11 | **Holidays automated, no manual confirm step** (§13): generated from rules as today, then a monthly scheduled job checks official government lists (`data.gov.au`, `nsw.gov.au`, `qld.gov.au`), marks matching/added rows `gazetted`, keeps unconfirmed `table_only` rows for human review, and notifies active Administrators of affected organizations once per new discrepancy. Corrections reprice live (costs are computed when read). | Built |
| R12 | Deferred: rate admin UI for drafts (review, publish, discard); a published card's lines are not locked by a trigger (only the service role can write them, and the API never touches a published card's lines); wiring the worker projection pipeline to pass live DB cards instead of `ICC_SYDNEY_EA_LOADINGS` / `RATE_SCHEDULE` (phase 2). | Superseded by §15 |

## 12. Rate card loadings (built 2026-11-28)

| ID | Statement | Tag |
|---|---|---|
| L1 | `public.pay_rate_card_loadings` (1:1 with `pay_rate_cards`, PK/FK `rate_card_id` `ON DELETE RESTRICT`, RLS via `can_read_rate_card`, `updated_at` trigger) stores the 20 numeric multipliers/thresholds for `rule_set = 'icc_sydney_ea'`: casual, Saturday/Sunday/PH penalties, night (Mon–Thu / Fri / Sat–Sun), annual leave loading, OT tiers & PH floor, daily & security ordinary caps, minimum engagements (default / Sunday / PH / training), higher-duties minimum, and meal-allowance trigger. Keeping them in a 1:1 table keeps `pay_rate_cards` narrow and rule-set-agnostic. | Built |
| L2 | Casual night rates (45/50/75%) are NOT stored separately: under cl 43.2 they equal permanent night (20/25/50%) + casual loading (25%), and both engines already carry the casual loading in the base multiplier. Storing only the loading over base eliminates a 3NF contradiction risk. | Built |
| L3 | `fn_eba_penalty_loading`, `fn_eba_night_multiplier`, `fn_eba_min_engagement_minutes`, `fn_eba_estimate_shift_cost`, and `internal.shift_cost` all read `pay_rate_card_loadings`. A card with no loadings row prices as `NULL` (unpriced, matching R4/P4) and `publish_rate_card` refuses to publish it. Old hardcoded helper signatures are dropped. | Built |
| L4 | Card API: `roll_rate_card_forward` copies loadings unchanged (the multiplier scales money, not percentages/hours/minutes); `discard_rate_card` deletes them; new RPC `update_rate_card_loadings(card, jsonb)` patches a DRAFT card's loadings (gated by `payroll.manage` in the card's org; rejects published cards, non-objects, unknown/read-only keys, and out-of-range values via CHECK constraints). | Built |
| L5 | Client engines (`standard.ts`, `security.ts`, `min-engagement-floor.ts`) accept `loadings?: RateCardLoadings` via `CostCalculatorOptions` or `AwardContext`, falling back to `ICC_SYDNEY_EA_LOADINGS`. `getEbaRateSchedule` reads `pay_rate_card_loadings` alongside `eba_rate` / `eba_allowance`. `rate-card-loadings.test.ts` guards `ICC_SYDNEY_EA_LOADINGS` against `supabase/seeds/reference.sql` and verifies exact SQL ⇄ TS parity on custom non-ICC loadings. | Built |

## 13. Automated public holiday verification (built 2026-11-28)

| ID | Statement | Tag |
|---|---|---|
| C1 | `public.public_holidays` gains `source` (`'rule' \| 'gazetted'`, default `'rule'`), `gazetted_at` (non-null iff `source = 'gazetted'`), `created_at NOT NULL`, and `updated_at` with trigger. No manual year-end confirm step. | Built |
| C2 | `public.public_holiday_checks` (PK `(jurisdiction, year)`, counts & bounds CHECKs) and `public.public_holiday_discrepancies` (PK `(jurisdiction, holiday_date, kind)`, `official_only` / `table_only` / `name_differs`, `first_seen_at` + `last_seen_at`) record each check. Both have RLS enabled (`SELECT` for `authenticated`, writes `service_role` only). | Built |
| C3 | `public.reconcile_public_holidays(jsonb)` (`service_role` only, `pg_try_advisory_xact_lock(hashtext('reconcile_public_holidays'))`) reconciles covered jurisdiction-years: inserts missing official dates as `'gazetted'` (live repricing), marks matches `'gazetted'`, keeps unconfirmed `table_only` rows for human review (demoted to `'rule'`), and notifies active `zeta` Administrators of every active organization whose `jurisdiction_lineage` includes newly seen `official_only` / `table_only` findings. Re-runs are idempotent and send zero duplicate notifications. | Built |
| C4 | `scripts/holidays/official-holidays.mjs` fetches `data.gov.au` (2021–2025 CSV, marked inactive after 2025), `nsw.gov.au`, and `qld.gov.au`, excludes NSW Bank Holiday & QLD part-day Christmas Eve, routes Brisbane Ekka to `AU-QLD-BNE`, normalizes CSV apostrophe mojibake, and parses HTML strictly (failing loudly if a page changes structure). `.github/workflows/public-holidays-check.yml` runs it monthly against `SUPABASE_DB_URL`. | Built |
| C5 | Initial comparison of official lists (2024–2029: NSW 2024–2027, QLD & Brisbane 2024–2029) against live `public_holidays` matched 125/125 dates (`0` official-only, `0` table-only; only wording differences such as "additional day" vs "substitute day"). | Verified 2026-11-28 |

## 14. Wave 2 org-tree unification (built 2026-11-28)

| ID | Statement | Tag |
|---|---|---|
| O1 | `hr.departments` and `hr.subdepartments` mirrors dropped without `CASCADE` (`20261128093400_org_tree_departments_unification`), closing their cross-tenant `SELECT USING (true)` read leak and eliminating mirror drift against `public.departments` / `public.sub_departments`. | Built |
| O2 | `public.departments` and `public.sub_departments` hardened: `anon` grants revoked; `is_active`, `sort_order`, `created_at`, `updated_at` set `NOT NULL`; blank-string, non-negative `sort_order`, and hex `color` CHECK constraints added; partial unique `(organization_id, code)` / `(department_id, code)` indexes added; redundant `idx_departments_organization_id` dropped. | Built |
| O3 | `hr.roles.roles_subdepartment_id_fkey` repointed to `public.sub_departments(id) ON DELETE CASCADE`, and `public.role_ml_class_map` write RLS policies repointed to join `public.sub_departments` / `public.departments`. | Built |
| O4 | Remaining application callers (`get-roster-view` v20, retired 2026-12-01; `src/modules/users/ui/hooks/useReferenceData.ts`, `src/modules/rosters/api/shifts.queries.ts`) switched to `public.departments` / `public.sub_departments`. | Built |

## 15. Rate cards end to end (built 2026-11-29)

One published card per organization per period is now what SQL, Gross Pay, the AutoScheduler and the CP-SAT solver all price from. Decided with the plan: pay/cost only (no client charge-out rates); one published card per organization per period (no price classes).

| ID | Statement | Tag |
|---|---|---|
| E1 | **Published cards are immutable** (`*_rate_card_published_lock`): triggers refuse any write to a published card's `eba_rate` / `eba_allowance` / `eba_trainee_schedule` / `pay_rate_card_loadings` lines, any delete of a published card, and any change to it except closing its open-ended period at the day before another card of the organization starts (what `publish_rate_card` does). Break-glass `SET pay.rate_card_lock = 'off'` for the generated seed and test clean-up only. Owner-only gaps: `TRUNCATE`, `session_replication_role = replica`. | Built |
| E2 | **Authoring API** (`*_rate_card_authoring`, draft-only, `payroll.manage` in the card's organization, 42501 / 22023 / 55000): `create_rate_card` (blank, the rule set's default loadings), `update_rate_card_meta`, `upsert_rate_card_rates`, `upsert_rate_card_allowances`, `delete_rate_card_items`, `update_rate_card_trainee_schedule`, `bulk_adjust_rate_card_rates`, `copy_rate_card` (into any organization the caller manages), `copy_rate_card_items`. Casual paid = ordinary × (1 + casual_loading), within 2¢, unless `is_manual_override`. New columns: card `notes`, `award_floor_checked_at` (cl 25.3); line `notes`, `is_manual_override`; loadings `sws_min_weekly` (Sch 6). | Built |
| E3 | **Rate Card Studio** (Payroll → Pay Rates → Versions): New card (blank or copy); per draft Details, Base rates (inline edit, bulk %, add/remove, copy lines), Allowances, Loadings & rules, Apprentices & trainees, and a cost sandbox pricing one shift on the draft and the covering published card through `fn_eba_estimate_shift_cost`; Review diffs rates, allowances and changed loadings. | Built |
| E4 | **Gross Pay** (`rate-card-resolver.ts`): each shift, leave day and TOIL payout prices from its own organization's card covering the date — rates, allowances, loadings, Schedule 5 set, minimum-engagement lengths and the organization's public-holiday jurisdiction (e.g. Ekka in AU-QLD-BNE). No card ⇒ `unpriced` / ledger "No rate card", never another organization's or ICC's rates. ICC's seeded cards reproduce the embedded schedule exactly. | Built |
| E5 | **AutoScheduler + solver + V8 lockstep**: rates, the split-shift allowance, public-holiday jurisdiction, and `pricing_policy` (all 16 numeric loadings and operational thresholds — penalties, night, OT tiers, daily ordinary & security caps, and all four minimum-engagement floors; ICC defaults when omitted) come from the card in force at the window's start; an organization without one is refused. The solver's cl 41 / 43 tables, casual loading, SC-5 overtime tiers, `employee_eligible`, `/audit`, HC-6 daily cap, greedy fallback, V8 `maxDailyHoursRule`, and Shape `evaluateShiftShape` all read the same card thresholds in lockstep (pinned by `solver-threshold-parity.test.ts` and `test_pricing_policy.py`); the reported cost is the priced cost. | Built |
| E6 | **Remaining follow-ups**: roster-grid projections and budgets still call the engine without a schedule (embedded `RATE_SCHEDULE`, kept as their fallback), so `scripts/gen-eba-rate-schedule.mjs` and the static schedule are not retired yet. A window crossing a card boundary is priced on the card at its start (unchanged rule). | Deferred |

## 16. Compliance: one module, rules per country (decided 2026-12-04)

Prompted by the question "what if Hong Kong or Vietnam uses it?". Their labour law differs from the ICC Sydney EA in kind as well as in numbers: Vietnam caps overtime per month and per year and requires 12 hours between shifts; Hong Kong has almost no hours law but a "468" continuous-contract threshold. This section resolves G5 and the P2 revisit **for compliance**. G0 is unchanged: this run builds for Australia; the design must simply not assume it. The first phase is planned in [compliance-module-phase-1-plan.md](compliance-module-phase-1-plan.md).

### 16.1 Decisions

| ID | Statement | Tag |
|---|---|---|
| M1 | **Compliance is one module.** Assignment, bidding, trading, cancellation and completion are the same workflows in every country; they call compliance and never hold a rule themselves. | Decided (user) 2026-12-04 |
| M2 | **One front door**, `checkCompliance({ stage, changes, proposedAt, consents })`. Every workflow reduces to "person P gains / loses these shifts": assign and bid award = gain; trade = one call with both parties; un-cancel = gain back; completion = actual hours. The verdict carries per hit `ruleId`, tier, message, citation and layer, plus the rule-set versions that decided it. `proposedAt` and `consents` exist so notice-period laws and consent-gated overtime can be added without changing callers. | Built (Phases 1–4): `checkCompliance` and `public.compliance_check` carry all 15 stages (including `completion`), `proposedAt` + `timezone`, and `consents` (`public.compliance_consents`); verdicts carry `ruleId`, `tier`, `citation`, `layer`, `decidedBy`, and `consentId`. |
| M3 | **Rules are kinds plus parameters.** A rule kind (`rest_gap`, `max_hours_in_window`, `max_consecutive_days`, `meal_break_after`, `overtime_cap`, …) is code; a rule set is rows of (kind, parameters, tier, applies-to, citation). A new country is data unless its law needs a kind no agreement has used (Vietnam's overtime cap, consent-gated hours, Hong Kong's threshold warning). | Built (Phases 2–4): 45 registered rules (15 shape, 30 labour) including `V8_OVERTIME_CAP`, `V8_WEEKLY_REST`, `V8_CONTINUOUS_CONTRACT`, `V8_NIGHT_MEAL_BREAK`, `V8_WEEKEND_DAYS_CAP`, `V8_ROSTER_CHANGE_NOTICE`, and `V8_CONSECUTIVE_DAYS`, implemented in TS and SQL (plus solver `overtime_cap` and `weekly_rest`) and seeded for AU (ICC, BCEC v2), VN, and HK. |
| M4 | **Four origins**, which decide who may change a rule. *Platform invariant* (overlap, approved leave, qualifications, employment target, valid range, break inside the shift): code, never off. *Statute*, per jurisdiction (today only the student-visa limit): platform-owned, never off. *Agreement* (23 of today's rules, plus the Schedule 3 security overlays): the agreement record, never off by a tenant. *Org policy* (spread guardrail, availability): tenant admin, may be turned off or retiered. | Built (Phase 3): `internal.compliance_platform_invariant_rules()` / `compliance_policy_editable_rule()`; the authoring RPCs refuse invariants and non-policy changes. |
| M5 | Where two layers set the same kind, **the stricter value wins** — an agreement may improve on statute, never undercut it. Publishing an agreement or policy set that is weaker than statute for the same kind is refused. | Built (Phase 3): SQL `internal.compliance_merge_rule_layers`, TS `mergeRuleLayers`, one strictness table; `publish_compliance_rule_set` refuses a set weaker than Statute. |
| M6 | **Resolution is per shift**: organization jurisdiction → Statute set; the shift's governing contract → its agreement (organization default as fallback); organization → policy set. Per contract, not per organization, because one venue can employ classifications under different instruments. | Built (Phase 3): resolved per shift; the contract's `agreement_rule_set_id` overrides the organization default (Q1). |
| M7 | **Workflow settings are not compliance.** Casual-only trading, the trade time lock, the 24-hour late-cancel threshold, bid exclusions, full-time shifts being closed to bidding, trading and hand-cancelling (`fn_full_time_shift_rules`), the clock-out geofence and auto clock-out at +12.5h are ICC choices hardcoded per workflow; they move to a per-organization settings catalogue, separate from the rule sets. | Recommended — not part of Phase 3. |
| M8 | Statute sets are **platform-owned** and follow the rate-card lifecycle (draft → published → immutable, effective-dated, E1). A tenant does not type in its own country's law. | Built (Phase 3): draft → published → immutable, effective-dated; only the platform publishes Statute and Agreement sets. |
| M9 | Employment types and the Schedule 3 "security" overlay become per jurisdiction / a role attribute. Today rules key on FT / PT / FPT / Casual, and security is a match on the role name. | Built (Phase 3): role `compliance_overlays` and `jurisdiction_employment_types`. |

### 16.2 State found (Verified 2026-12-04)

| ID | Statement | Tag |
|---|---|---|
| M10 | 37 rules in `compliance/registry/rules.ts` (15 shape, 22 labour). The SQL core `internal.eba_evaluate` implements 17 of the labour rules; the deferred trigger `trg_shift_eba_compliance` enforces their BLOCKING tier at commit. | Verified |
| M11 | **The seam is partial.** `shapeConfigFromLoadings` and `v8ConfigFromLoadings` map six card thresholds (shift and daily caps, four minimum-engagement floors) into the engines, but only the AutoScheduler passes a card; `shapeConfigFromLoadings` has no production caller. The shape gate, templates, assignment, bidding, trading, the SQL core and the `shifts_shape_*` CHECKs all use ICC values. | Resolved (Phase 2) — every engine reads the organization's rule set; the card carries pay only. The two mappers remain unused, pinned by the characterisation suite (things-we-flag #41). |
| M12 | The module has no front door: 37 files outside it import it, about 90 of those imports reach past its index, and its input builders live in `planning/unified/compliance/` and `scheduling/validation/engine/`. It also imports `rosters` (cost loadings, rate schedule, shift entity), so the two modules depend on each other. | Verified |
| M13 | Three engine paths in the app: the V8 orchestrator (assign, shift form, bid preview), `V8SwapEngine` (trading, AutoScheduler commit) and the `eba_check_assignment` RPC through `rosters/services/compliance.service.ts` (create, publish, bid and swap screens), whose local fallback sees only past dates and zero-length shifts. Create and publish refuse an unreached engine (`engineReached`); its other six callers read the verdict directly. | Verified |
| M14 | Trading's app check (`validateSwapCompliance`) is given no qualifications, contracts or shift requirements, so qualification, employment-target and per-contract rules cannot fire in the app for a trade; the database trigger refuses at commit. | Verified — fixed in Phase 1 |
| M15 | `sm_place_bid` hardcodes the five rule ids it pre-filters on. | Resolved (Phase 2) — it asks `internal.compliance_check('bid_place', …)`; the stage policy names the rules. |
| M16 | No compliance SQL reads the rate card: `internal.eba_evaluate` and `eba_check_assignment` carry about 15 ICC literals (600 / 480 rest, 720 daily, 20 in 28, streak 10, 48h visa, 38 / 42 weekly, …) and "ICC EBA cl …" message text; the `shifts_shape_*` CHECKs carry six more. A card with non-ICC thresholds would be half-obeyed (things-we-flag #28). | Verified — Phase 2 |
| M17 | `fn_shift_ft_one_per_day` enforces cl 39.1 (one shift a day for FT) and was **not in the 37-rule registry**. `fn_full_time_shift_rules` (FT cannot be bid on, traded or hand-cancelled) is workflow policy (M7). | Resolved — rule 38 `FT_ONE_SHIFT_PER_DAY`; the trigger reads `max_shifts` and its citation from the set (`20261204180000`). The second is listed under M7. |
| M18 | Pay's and compliance's shared-looking numbers are **different parameters that coincide under ICC**: pay's `ordinary_daily_cap_hours` is where overtime starts; compliance's daily limit is the most anyone may work (Vietnam: 8h ordinary, 12h total). So compliance parameters cannot live on the rate card — Q3 revised. | Verified |

### 16.3 Open questions

| ID | Question | Recommendation |
|---|---|---|
| Q1 | Which agreement governs a shift? | Its governing contract's; organization default as fallback (M6). Implemented in Phase 3: `hr.user_contracts.agreement_rule_set_id` (null = organization default; `agreement_excluded` = Statute and Policy only). |
| Q2 | What runs for an organization with no agreement (BCEC today, H8)? | Platform + Statute only, with "agreement rules not configured" shown. Borrowing ICC's rules cites clauses BCEC is not bound by; blocking stops the tenant rostering. **Superseded 2026-12-05 (Phase 3, D2):** BCEC runs its own published BCEC UCA 2009 set, mapped open-ended. |
| Q3 | Where do agreement parameters live? | **Revised 2026-12-04:** in their own tables (`compliance_rule_sets`, `compliance_rule_set_rules`), not on the rate card. The six numbers pay and compliance seem to share are different parameters that coincide under ICC (M18), and Statute sets have no rates. The first recommendation (beside `pay_rate_card_loadings`) is withdrawn. Implemented in Phase 2 (`20261204140000`). |
| Q4 | May a tenant retier an Agreement rule (e.g. rest pauses, whose BLOCKING tier the registry already questions)? | No; only through the agreement record. Org policy rules only. Implemented in Phase 3: Settings → Compliance lets the Administrator retier policy-editable rules only; the database refuses the rest. |
| Q5 | Is a completion-stage check on actual worked hours in scope? | Yes, as warnings into timesheet review — nothing checks actuals today. **Implemented in Phase 4 (`20261205180000`):** stage `completion` evaluates actual worked times (manual billable > punches > rostered) through the shared `normalizeShiftRow` → `actualShiftToComplianceFacts` path, downgrades every hit to a non-blocking `WARNING` (D3), and surfaces them in timesheet review. |

### 16.4 Phases

1. **Front door, no rule change** — [plan](compliance-module-phase-1-plan.md).
2. **Parameters** — [plan](compliance-module-phase-2-plan.md). ICC's values become the first rule set, read by TS, SQL and the solver; the shape CHECKs shrink to platform invariants; the database gets the same front door (`compliance_check(stage, changes)`), and `sm_place_bid` sends a stage instead of rule ids.
3. **Layers** — Statute / Agreement / Policy, stricter wins, authoring lifecycle; per-jurisdiction employment types; security as a role attribute. Built 2026-12-05 — [plan](compliance-module-phase-3-plan.md).
4. **First other country** — Vietnam (`vn_labour_code_2019`) and Hong Kong (`hk_employment_ordinance`) Statute sets, 7 new rule kinds across TS/SQL (plus solver overtime cap and weekly rest), BCEC v2, employee/manager consents (`compliance_consents` + evidence bucket + UI), notice periods (`proposedAt`), and the non-blocking `completion` stage in timesheet review. Built 2026-12-05 — [plan](compliance-module-phase-4-plan.md).

**Blocking dependencies before onboarding a live Vietnam or Hong Kong tenant:**

1. **Multi-tenancy (`zeta` global access):** **Resolved 2026-12-05** (`20261205190000_tenant_isolation_t7_closeout.sql`) — T7 closed across all remaining global-admin tables, broadcast storage, and `get_employee_shift_window` (`docs/things-we-flag.md` #60).
2. **Per-venue timezone:** **Resolved 2026-12-05** — `public.organizations.timezone`, `organization_timezone()`, `trg_01_shift_timezone_from_organization`, and `venueZone()`/`shiftZone()` are live; all remaining hardcoded `'Australia/Sydney'` runtime sites under `src/modules/rosters/` were replaced with `venueZone(...)` and guarded by `no-hardcoded-sydney-tz.test.ts` (`docs/things-we-flag.md` #60).
3. **Non-AU public holidays and official-text legal sign-off:** `public_holidays` holds AU dates only (`things-we-flag.md` #55), and VN/HK statute numbers whose official hosts were unreachable must be verified before go-live (`things-we-flag.md` #52–#53, [compliance-phase-4-law-sources.md](compliance-phase-4-law-sources.md)).

The workflow-settings catalogue (M7) runs alongside and does not depend on these phases.
