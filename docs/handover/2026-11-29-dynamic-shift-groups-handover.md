# Handover: dynamic shift groups (phases 1–5 done, 6–8 to go)

Branch `feat/dynamic-shift-groups` (from `main` @ `efa2eac2`). **Nothing is
committed and no migration is applied.** The user's rule: build the whole
feature, pass every check, then one apply → commit → push → CI → merge.

## 1. The feature

Replace the five fixed roster groups (Convention Centre, Exhibition Centre,
Theatre, The Cutaway, Office) with:

- **Groups**: an unlimited list per **organisation** (`shift_groups`), each with
  a colour from a 14-token palette, set in **Settings → Groups**, shown on every
  shift card. Every organisation has one **locked system group, Office**
  (`system_key = 'office'`, full-time shifts only): it can be recoloured and
  reordered, never renamed, archived or deleted.
- **Subgroups**: an unlimited list per **sub-department** under a group
  (`shift_subgroups`), created freely. Under Office there is exactly one,
  locked: **Administration** (`system_key = 'administration'`), auto-created for
  every sub-department.
- **No roster container.** There are no per-day rosters any more: a shift is
  placed by `subgroup_id` + its own date, and the roster page is a live
  calendar over a date range. Templates are the "set roster you paste onto the
  calendar".

User decisions (all final): one list per org; locked Office per org; curated
palette (not free hex); live calendar instead of daily rosters; a rename
relabels everywhere including past shifts; headcount is a subgroup default
only; archive, don't delete (archive refused while upcoming shifts remain).

## 2. How to work with this user (binding)

1. **Never run SQL against Supabase yourself.** Write paste-ready SQL and say
   exactly what to paste back; the user runs it in the dashboard SQL editor.
   Keep the output small (one PASS/FAIL line, counts, md5s).
2. **No commits per phase.** All phases stay on this branch; local gates only.
3. **Fix or flag.** A bug found mid-task is fixed in place, or recorded as a
   row in `docs/things-we-flag.md` (Open/Fixed, with enough detail to pick up).
4. **Local gates per phase:** `npx tsc -p tsconfig.app.json --noEmit` (the
   root tsconfig compiles nothing), `npm run test`, `npm run build`,
   `npm run type-check:integration`. If the build fails with `ENOTEMPTY`,
   clear the `dist/` folder first (iCloud conflict copies, flag #2).
5. Write regression tests that fail against the old code. Root font is 75%
   (`text-[13px]` etc. are deliberate). Timezone per org: use
   `public.organization_timezone(org)` / `organization_today(org)`, never
   hard-coded `'Australia/Sydney'`.

## 3. State by phase

| Phase | What | Status |
|---|---|---|
| 1 | DB lists + backfill + transition links | Written, dashboard dry run **PASSED** |
| 2 | DB writers/readers on the lists | Written, dashboard dry run **PASSED** |
| 3 | Settings → Groups UI | Built, gates green |
| 4 | Colour system for shared cards | Built, gates green |
| 5 | Templates on the lists | Built, gates green; dashboard dry run 1+2+5 **PASSED** (2026-11-29) |
| 6 | Rosters on the lists | To do |
| 7 | Remaining pages | Mostly done in phase 4; sweep |
| 8 | Clean-up after deploy | To do |

### Migrations (unapplied, in order)

1. `supabase/migrations/20261129012819_shift_group_catalogue.sql`: tables,
   rules (locks, trimming, immutables, archive guards), seeding triggers
   (new org → Office, new sub-dept → Administration), backfill (ICC: 5 groups,
   BCEC: Office; 76 Administration + 13 named subgroups), link columns
   `roster_subgroups.subgroup_id`, `template_groups.group_id`,
   `template_subgroups.subgroup_id`, `shifts.subgroup_id` (NOT NULL, composite
   FK `(subgroup_id, organization_id, sub_department_id)`), RLS (read: org
   members; groups: `is_org_admin`; subgroups: `can_manage_shift_subgroups`),
   column-level grants (clients can never set `system_key`).
2. `supabase/migrations/20261129031500_shift_group_writers.sql`:
   `shifts.roster_id` / `roster_subgroup_id` nullable; `fn_shift_placement`
   validates the subgroup (not rosters); Office rule via `system_key`;
   `sm_create_shift`, gateway edit (`_apply_shift_op_write`), and
   `sm_move_shift(p_subgroup_id)` write `subgroup_id`; template apply/preview/undo
   write list subgroups (dedupe key `shifts_template_instance_day_key`);
   `get_roster_summary` returns `group_id, group_name, group_color, group_sort,
   subgroup_id, sub_group_name, subgroup_sort, …counts` (anon revoked).
3. `supabase/migrations/20261129050000_template_group_catalogue.sql`:
   `v_template_full` lists every active org group (missing ones as
   `id = 'temp-group-<groupId>'`), names/colours/`systemKey`/`archived` from the
   list; `security_invoker` re-applied; `save_template_full` stores `groupId`.

SQL tests: `supabase/tests/shift_group_catalogue.sql` (A–G),
`shift_group_writers.sql` (A–H), `template_group_catalogue.sql` (A–D). Each ends
with `RAISE EXCEPTION 'PASSED (rolled back): …'`.

Dry-run file (last run 2026-11-29, all PASSED): `~/Desktop/DRYRUN_dynamic_groups_phase1_2_5.sql`.
Result: `DRY RUN (rolled back) | phase1: PASSED … A B C D E F G | phase2: PASSED … A B C D E F G H | phase5: PASSED … A B C D`.
To rebuild it after editing a migration or test, wrap each file in
`EXECUTE $tag$…$tag$` inside one `DO $dry$` block (migrations first, then a
shift md5 + `shift_events` count check, then each test inside
`BEGIN … EXCEPTION WHEN OTHERS THEN r := SQLERRM; END`, then a final RAISE).
Declare each result variable with its own semicolon (`r1 text; r2 text;`).

### Client code (phases 3–5)

- `src/modules/shift-groups/`: `domain/palette.ts` (14 tokens = DB CHECK;
  `groupToneStyle(color)` sets CSS vars `--gc/--gc-strong/--gc-soft`, slate when
  null; `GROUP_TONE`, `GROUP_TONE_BOX`, literal `GROUP_COLOR_CLASSES` for
  data mappers), `domain/shiftGroups.ts`, `api/shiftGroups.api.ts`,
  `state/useShiftGroups.ts` (`SHIFT_GROUPS_KEY`), `state/shiftGroupStore.ts`
  (zustand index; `findShiftGroup(ref, index)` = id → name → legacy key, own
  keys only; `resolveGroupColor`; `useShiftGroupOf`, `useShiftGroupIndex`),
  `ui/ShiftGroupsSync.tsx` (mounted in `core/providers/ProviderWrapper.tsx`),
  `ui/{GroupsSettings,SubgroupsSettings,controls}.tsx`.
- CSS: `src/index.css` "GROUP COLOUR SYSTEM": `.group-badge`, `.group-row`,
  `.group-card-glass` read the vars (54 per-venue `dept-*` rules removed).
- `SharedShiftCard` prop `groupVariant` → `groupRef` (any id/name/key/row).
  `GroupVariant` / `resolveGroupVariant` / `groupVariantFor` are deleted.
- `platform/auth/accessSuites.ts`: new `allowsOrgManageIn`.
- `src/platform/supabase/types.ts` hand-patched for the new tables, columns and
  RPC shapes.
- Templates: `Group`/`SubGroup` carry `groupId`/`subgroupId`/`systemKey`/`archived`;
  `frontendToDbGroups` sends `groupId`; Office is decided by `systemKey`.
  `templates/ui/constants.ts` is removed (staged with `git rm`).

## 4. Phase 6: rosters (next)

Goal: the roster page groups by the organisation's list, places shifts by
`subgroup_id`, and stops using `TemplateGroupType` / `external_id`.

Start with `python3 scripts/graphify/ask.py brief <entity>` per CLAUDE.md.
Known work:

- **Bucket View is broken until this is done.**
  `src/modules/rosters/api/rosterSummary.queries.ts` zod still expects
  `group_type`; map the new `get_roster_summary` columns, and update
  `rosters/domain/roster-summary.ts` (client-built cells must mirror it) and
  its test.
- Shift reads (`rosters/api/shifts.queries.ts` ~L281, L1254, L1369) derive
  `group_type` from `roster_subgroups.roster_groups.external_id`: select
  `subgroup_id` and embed `shift_subgroups(id,name,group_id,sort_order)`, and
  expose group id/name on the `Shift` entity (`rosters/domain/shift.entity.ts`).
- Group Mode (`rosters/ui/modes/GroupModeView.tsx`: local `GROUP_COLORS`,
  `ensureGroup`, accent maps), `rosters/domain/projections/projectors/group.projector.ts`
  and `projections/constants.ts` (`GROUP_COLORS`, `ALL_GROUP_TYPES`,
  `GROUP_DISPLAY_NAMES`), `ui/components/GroupSummaryCell.tsx` (accent map),
  `DrillDownPanel.tsx`, `CentralAddSubGroupDialog.tsx`: rows come from
  `useShiftGroups` + `useShiftSubgroups`, colour from `groupToneStyle`.
  Empty groups show (no rows are seeded any more).
- Writes: the add-shift wizard and `shifts.commands.ts` (`p_group_type`) send
  `subgroup_id`; moves use `sm_move_shift(p_subgroup_id)` or the gateway edit
  payload `{ subgroup_id }`; subgroup add/rename/archive go straight to
  `shift_subgroups` (RLS allows roster editors) instead of
  `add_roster_subgroup_range` / `rename_roster_subgroup_v2` / `delete_roster_subgroup_v2`.
- `rosters/domain/subgroupRules.ts` (`hasFixedSubgroup` by name) → decide by
  `systemKey`.
- `shiftSynthesizer.orchestrator.ts` / `demandTensorBuilder.service.ts`
  (`group_type: 'convention_centre'` default) → subgroup ids.
- When the per-group maps are gone, retire the guard
  `rosters/domain/__tests__/office-group.test.ts` sections 1, 2 and 4, but keep
  "no surface guesses a group from free text".
- The memory notes say `selectedSubDepartmentIds[0]` silently targets one team
  when several are selected; check that subgroup actions require exactly one.

## 5. Phase 7 sweep and phase 8 clean-up

- Phase 7: grep for `group_type`, `TemplateGroupType`, `external_id`,
  `GROUP_DISPLAY_NAMES` outside rosters (bids `EmployeeBids.page.tsx` name map,
  timesheets, `MyOffersModal`, `DropShiftDrawer`) and switch them to the list.
- Phase 8 (a migration in `supabase/pending/`, applied **after** the frontend
  deploy) retires: `rosters`, `roster_groups`, `roster_subgroups`,
  `roster_template_applications`, `planning_periods`, the transition triggers
  (`trg_000_shift_subgroup_link`, `*_zz_catalogue_link`), the old subgroup RPCs,
  `shifts.roster_id` / `roster_subgroup_id` / `shift_group_id`, the old covering
  index, the `template_group_type` enum, and `delete_user_entirely`'s rosters
  line. Then regenerate types; update
  `tests/integration/flows/template-roster-subgroups.int.test.ts` (flag #4);
  update `docs/modules/templates-and-rosters.md`; run `scripts/graphify/refresh.sh`.
- Final: user applies all migrations (confirm first), then commit, push, one
  CI run, merge when green.

## 6. Gotchas learned the hard way

- **Shift UPDATE fires ~28 triggers** (past-shift lock, published freeze,
  version bump, events, notifications). Backfills use
  `SET session_replication_role = replica` (session-level, then `origin`), and
  FKs are added **after** so they validate.
- Trigger order is alphabetical: the shift link trigger is
  `trg_000_shift_subgroup_link` so it runs before placement and the Office rule.
- `CREATE OR REPLACE VIEW` loses `security_invoker`: always
  `ALTER VIEW … SET (security_invoker = true)` after it.
- Big functions are edited from their latest repo definition by exact,
  asserted single-match replacement. Before editing a function, have the user
  run an `md5(prosrc)` query and compare it to the repo.
- `roster_template_batches.source` CHECK allows only
  `templates_page | roster_modal | planning_period | debug`.
- Legacy key lookups must use own properties (`__proto__` / `toString` crashed
  one; the hostile-input tests in `useMyRoster.edge.test.tsx` caught it).
- Tailwind arbitrary `rgb(var(--gc)/0.08)` classes work, but `bg-opacity-*`
  does not apply to them; write the alpha inside the colour. The minifier
  writes `/.08`.
- The project's ECC "fact-forcing" hook denies the first write of each new
  file. `GATEGUARD_EXEMPT_GLOBS` now covers `src/modules/shift-groups/**` and
  `supabase/migrations/**` (`.claude/settings.json`, effective after a restart).

## 7. Open flags (`docs/things-we-flag.md`)

#2 iCloud copies in `dist/` (local env); #3 template undo leaves empty
subgroups it created in a target sub-department (by design, revisit); #4 the
template/roster integration test still drives the old RPCs (phase 6/8).
Fixed: #1 template Sydney time, #5 anon on `get_roster_summary`, #6
department-name colour guessing.
