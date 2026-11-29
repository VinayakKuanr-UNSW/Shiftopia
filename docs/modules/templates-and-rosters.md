# Templates and rosters

How organisation-owned shift groups (`shift_groups`), sub-department-owned subgroups (`shift_subgroups`), templates, and the Roster Planner fit together. The rules below are enforced by the database (`20261129012819_shift_group_catalogue`, `20261129031500_shift_group_writers`, `20261129050000_template_group_catalogue`, and the post-deploy retirement in `supabase/pending/20261129080000_retire_legacy_roster_groups.sql`); the UI only explains them.

## Groups and subgroups are live lists, not per-day copies

- **`shift_groups`** — one list per **organisation**. Unlimited, named, ordered (`sort_order`), and coloured from a 14-token palette (`src/modules/shift-groups/domain/palette.ts`). Organisation admins (`org.manage`) manage them in Settings → Shift Groups.
- **`shift_subgroups`** — one list per **sub-department** under an organisation's group. Anyone with `roster.edit` or `template.manage` in that sub-department can create, rename, reorder, archive, or (when unreferenced) delete them.
- **Shifts place directly by `subgroup_id`** (plus `shift_date` and composite tenancy FK `(subgroup_id, organization_id, sub_department_id)`). Per-day `rosters`, `roster_groups`, and `roster_subgroups` containers are retired; empty groups and subgroups appear in the Roster Planner automatically.
- **Rename relabels everywhere** (past and future shifts alike, plus templates via `v_template_full`).
- **Archive, don't delete** — archiving hides a group or subgroup from pickers while keeping historical shifts readable. Archiving is blocked while upcoming non-cancelled shifts exist (`GROUP_HAS_UPCOMING_SHIFTS` / `SUBGROUP_HAS_UPCOMING_SHIFTS`); hard-deleting any row referenced by a shift or template is refused by foreign keys.

## Office has one locked subgroup: Administration

Every organisation has exactly one locked system group, **Office** (`system_key = 'office'`), and every sub-department has exactly one locked subgroup under it, **Administration** (`system_key = 'administration'`):

- triggers seed Office on every new organisation, Administration on every new sub-department, and Office → Administration on every new template;
- Office can be recoloured and reordered, never renamed, archived, or deleted;
- Administration cannot be renamed, archived, or deleted, and no second subgroup can be created under Office (`OFFICE_ADMINISTRATION_ONLY`);
- shifts in Office must be Full-Time (`trg_shift_z_office_is_ft_only`), and templates cannot hold Full-Time shifts (`enforce_no_ft_template_shifts`).

## How templates connect to live groups

`v_template_full` joins every active group of the template's organisation (plus any archived group the template still holds) onto `template_groups` via `group_id`, returning live names, colours, `systemKey`, and `archived` state. Groups not yet saved on the template appear with `temp-group-<group_id>` and are persisted when `save_template_full` saves.

When applying a template (`apply_template_to_date_range_v2`) to a target sub-department and date range:

- each template group maps to its live `shift_groups.id`;
- each template subgroup resolves (or creates) a `shift_subgroups` row by trimmed, case-insensitive name `(sub_department_id, group_id, lower(name))` in the target sub-department;
- archived groups or subgroups are skipped and reported;
- "today" and shift-start times use the organisation's timezone (`organization_timezone` / `organization_today`);
- shifts are inserted straight onto `subgroup_id` + `shift_date` with uniqueness per `(sub_department_id, shift_date, template_instance_id)`.

## Applying a second template adds on top

Nothing is replaced. Applying template B over days that already have template A:

| B's subgroup | Result |
|---|---|
| Same name as one of A's (any case) | B's shifts go into the same `shift_subgroups` row, next to A's |
| A new name | A new `shift_subgroups` row is created in that sub-department under that group |

Re-applying the **same** template skips instances already on that `(sub_department_id, shift_date, template_instance_id)`. Before writing, the Templates dialog calls `preview_template_application` and confirms if shifts already exist on those days.

**Undo** (`undo_template_batch` via Templates dialog → Recent applications) deletes only that batch's unstarted shifts. Subgroups created in the target sub-department remain in the sub-department's list (archivable when unused).

## What each Planner view shows

| View | Rows come from | Notes |
|---|---|---|
| Group → Bucket View (default) | Live `shift_groups` + `shift_subgroups` + `get_roster_summary` keyed by `(group_id, subgroup_id)` | Empty active groups/subgroups render; colours come from `groupToneStyle` |
| Group → DnD | Live `shift_groups` + `shift_subgroups` + shifts (hydrated via `get-roster-view` / `shiftsQueries`) | Moving a card updates `subgroup_id` via `sm_move_shift` / `sm_apply_shift_op` |
| Roles | Shifts, by role | Each shift carries its live `subgroup_id` and `shift_subgroup.shift_groups` |
| People / Day | Timeline by employee / hour | Colours resolved solely via `shiftGroupStore` (`findShiftGroup`) — never by department or role name |

## Subgroup actions in Group mode

From a subgroup's menu in Group mode (or Settings → Subgroups):

- **Add subgroup** inserts directly into `shift_subgroups` (requires exactly one department and sub-department in scope, or an explicit sub-department pick).
- **Rename** updates `shift_subgroups.name` directly; case-insensitive duplicates within `(sub_department_id, group_id)` are refused (`23505`).
- **Archive / Restore** sets or clears `shift_subgroups.archived_at` (blocked while upcoming shifts exist).
- Office's locked **Administration** subgroup exposes no rename, archive, or delete actions.

## Where it lives

- Database: `supabase/migrations/20261129012819_shift_group_catalogue.sql`, `20261129031500_shift_group_writers.sql`, `20261129050000_template_group_catalogue.sql`, `20261129060000_synthesis_runs_nullable_roster.sql`, and post-deploy retirement `supabase/pending/20261129080000_retire_legacy_roster_groups.sql`
- Shift groups domain, palette, API & store: `src/modules/shift-groups/`
- Template preview/undo API: `src/modules/rosters/api/rosterSubgroups.api.ts`
- Confirmation copy: `src/modules/rosters/ui/dialogs/rosterChangeCopy.ts`; dialog: `ImpactConfirmDialog.tsx`
- Shared rules (Office `systemKey`, name comparison): `src/modules/rosters/domain/subgroupRules.ts`
- Edge function BFF: `supabase/functions/get-roster-view/index.ts`
- SQL tests: `supabase/tests/shift_group_catalogue.sql`, `shift_group_writers.sql`, `template_group_catalogue.sql`, `retire_legacy_roster_groups.sql`
- HTTP integration tests: `tests/integration/flows/template-roster-subgroups.int.test.ts`, `tests/integration/flows/roster-toolbar-db.int.test.ts`
