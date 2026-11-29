# Templates and rosters

How organisation-owned shift groups (`shift_groups`), sub-department-owned subgroups (`shift_subgroups`), templates, and the Roster Planner fit together. The rules below are enforced by the database (`20261129012819_shift_group_catalogue`, `20261129031500_shift_group_writers`, `20261129050000_template_group_catalogue`, `20261129080000_retire_legacy_roster_groups`, `20261129100000_admin_only_group_catalogue`); the UI only explains them.

## Groups and subgroups are live lists, not per-day copies

- **`shift_groups`** — one list per **organisation**. Unlimited, named, ordered (`sort_order`), and coloured from a 14-token palette (`src/modules/shift-groups/domain/palette.ts`). Organisation admins (`org.manage`) manage them in Settings → Shift Groups.
- **`shift_subgroups`** — one list per **sub-department** under an organisation's group. Only organisation admins (`org.manage`, RLS `is_org_admin`) create, rename, reorder, archive, or (when unreferenced) delete them, in Settings → Subgroups. Managers work inside the list they are given: nothing on the Roster Planner or the Templates page adds, renames, archives, or deletes a group or subgroup, and no database path creates one on their behalf.
- **Shifts place directly by `subgroup_id`** (plus `shift_date` and composite tenancy FK `(subgroup_id, organization_id, sub_department_id)`). Per-day `rosters`, `roster_groups`, and `roster_subgroups` containers are retired; empty groups and subgroups appear in the Roster Planner automatically.
- **Rename relabels everywhere** (past and future shifts alike, plus templates via `v_template_full`).
- **Archive, don't delete** — archiving hides a group or subgroup from pickers while keeping historical shifts readable. Archiving is blocked while upcoming non-cancelled shifts exist (`GROUP_HAS_UPCOMING_SHIFTS` / `SUBGROUP_HAS_UPCOMING_SHIFTS`); hard-deleting any row referenced by a shift or template is refused by foreign keys.

## Office has one locked subgroup: Administration

Every organisation has exactly one locked system group, **Office** (`system_key = 'office'`), and every sub-department has exactly one locked subgroup under it, **Administration** (`system_key = 'administration'`):

- triggers seed Office on every new organisation and Administration on every new sub-department;
- Office can be recoloured and reordered, never renamed, archived, or deleted;
- Administration cannot be renamed, archived, or deleted, and no second subgroup can be created under Office (`OFFICE_ADMINISTRATION_ONLY`);
- shifts in Office must be Full-Time (`trg_shift_z_office_is_ft_only`), and templates cannot hold Full-Time shifts (`enforce_no_ft_template_shifts`).

## How templates connect to live groups

A template's structure is its sub-department's list — managers add shifts to it, never groups or subgroups. `internal.sync_template_structure` gives a template every active group of its organisation and every active subgroup of its sub-department that it lacks. It runs when the template is created (`fn_seed_fixed_template_groups`), whenever an admin adds or restores a group (`trg_shift_group_into_templates`) or subgroup (`trg_shift_subgroup_into_templates`), and ran once for every existing template. Archiving never removes a template row: the template keeps it (and its shifts), and apply skips it.

A template subgroup must name a subgroup on the list: `fn_template_subgroup_catalogue_link` refuses any other (`UNKNOWN_SUBGROUP`), so `save_template_full` cannot add one. Templates cannot be duplicated.

The structure is fixed for everyone: `trg_template_group_a_structure_fixed` / `trg_template_subgroup_a_structure_fixed` keep a template group or subgroup on any DELETE (silently, so a stale editor's `save_template_full` still saves) and pin its parent, list link and name on any UPDATE. Names always follow the list (`trg_shift_subgroup_rename_into_templates`). A structure row goes only with its template (FK cascade). Managers add, edit, clone and delete **shifts** inside it, nothing else. Applying to the template's own sub-department uses the subgroup the template holds (by id, so a renamed subgroup still lands); another sub-department matches by the subgroup's current name.

`v_template_full` joins every active group of the template's organisation (plus any archived group the template still holds) onto `template_groups` via `group_id`, returning live names, colours, `systemKey`, and `archived` state.

When applying a template (`apply_template_to_date_range_v2`) to a target sub-department and date range:

- each template group maps to its live `shift_groups.id`;
- each template subgroup resolves the `shift_subgroups` row of the same trimmed, case-insensitive name `(sub_department_id, group_id, lower(name))` in the target sub-department — it never creates one;
- a subgroup the target sub-department does not have (`SUBGROUP_NOT_IN_SUB_DEPARTMENT`), or an archived group or subgroup (`SUBGROUP_ARCHIVED`), is skipped and reported in `unlawful_instances`; the Templates dialog names them and points to Settings;
- "today" and shift-start times use the organisation's timezone (`organization_timezone` / `organization_today`);
- shifts are inserted straight onto `subgroup_id` + `shift_date` with uniqueness per `(sub_department_id, shift_date, template_instance_id)`.

## Applying a second template adds on top

Nothing is replaced. Applying template B over days that already have template A:

| B's subgroup | Result |
|---|---|
| Same name as one of A's (any case) | B's shifts go into the same `shift_subgroups` row, next to A's |
| A name the target sub-department's list lacks | Skipped and reported; an admin adds the subgroup in Settings first |

Re-applying the **same** template skips instances already on that `(sub_department_id, shift_date, template_instance_id)`. Before writing, the Templates dialog calls `preview_template_application` and confirms if shifts already exist on those days.

**Undo** (`undo_template_batch` via Templates dialog → Recent applications) deletes only that batch's unstarted shifts.

## What each Planner view shows

| View | Rows come from | Notes |
|---|---|---|
| Group → Bucket View (default) | Live `shift_groups` + `shift_subgroups` + `get_roster_summary` keyed by `(group_id, subgroup_id)` | Empty active groups/subgroups render; colours come from `groupToneStyle` |
| Group → DnD | Live `shift_groups` + `shift_subgroups` + shifts (hydrated via `get-roster-view` / `shiftsQueries`) | Moving a card updates `subgroup_id` via `sm_move_shift` / `sm_apply_shift_op` |
| Roles | Shifts, by role | Each shift carries its live `subgroup_id` and `shift_subgroup.shift_groups` |
| People / Day | Timeline by employee / hour | Colours resolved solely via `shiftGroupStore` (`findShiftGroup`) — never by department or role name |

## Subgroup actions (Settings only)

Group mode shows subgroups but offers no actions on them. In Settings → Subgroups, an organisation admin:

- **Adds** a subgroup to one sub-department's list (it appears in that sub-department's templates at once).
- **Renames** it; case-insensitive duplicates within `(sub_department_id, group_id)` are refused (`23505`).
- **Archives / restores** it via `archived_at` (archiving is blocked while upcoming shifts exist; restoring puts it back into templates that lack it).
- Office's locked **Administration** subgroup has no rename, archive, or delete actions.

The demand synthesiser places shifts only into existing subgroups; a sub-department with none outside Office is an error pointing to Settings.

## Where it lives

- Database: `supabase/migrations/20261129012819_shift_group_catalogue.sql`, `20261129031500_shift_group_writers.sql`, `20261129050000_template_group_catalogue.sql`, `20261129060000_synthesis_runs_nullable_roster.sql`, `20261129080000_retire_legacy_roster_groups.sql`, `20261129100000_admin_only_group_catalogue.sql`
- Shift groups domain, palette, API & store: `src/modules/shift-groups/`
- Template preview/undo API: `src/modules/rosters/api/rosterSubgroups.api.ts`
- Confirmation copy: `src/modules/rosters/ui/dialogs/rosterChangeCopy.ts`; dialog: `ImpactConfirmDialog.tsx`
- Shared rules (Office `systemKey`, name comparison): `src/modules/rosters/domain/subgroupRules.ts`
- Edge function BFF: `supabase/functions/get-roster-view/index.ts`
- SQL tests: `supabase/tests/shift_group_catalogue.sql`, `shift_group_writers.sql`, `template_group_catalogue.sql`, `retire_legacy_roster_groups.sql`, `admin_only_group_catalogue.sql`
- HTTP integration tests: `tests/integration/flows/template-roster-subgroups.int.test.ts`, `tests/integration/flows/roster-toolbar-db.int.test.ts`
