# Things we flag

Bugs and loose ends found while building something else. If a fix fits inside
the work in hand, we fix it there and record it as **Fixed**. Otherwise it
goes here as **Open** with enough detail to pick it up cold.

| # | Found | While | Status | What |
|---|-------|-------|--------|------|
| 1 | 2026-11-29 | Dynamic groups, phase 2 | Fixed (phase 2) | `apply_template_to_date_range_v2` and `preview_template_application` used `'Australia/Sydney'` for "now"/"today", so a Brisbane (BCEC) template apply judged "already started" and "from today" on Sydney time. They now use `organization_timezone` / `organization_today`. |
| 2 | 2026-11-29 | Dynamic groups, phase 1 | Open (local env) | iCloud Drive writes `name 2.js` conflict copies into `dist/`, and `vite build` then fails with `ENOTEMPTY`. Workaround: `rm -rf dist` before building. Lasting fix: keep the repo out of iCloud, or mark `dist/` as not synced. |
| 3 | 2026-11-29 | Dynamic groups, phase 2 | Open (by design, revisit) | Undoing a template application deletes its unstarted shifts but no longer deletes subgroups. Subgroups are now the sub-department's own list, so one that a template created in a *target* sub-department stays after undo (empty, archivable). |
| 5 | 2026-11-29 | Dynamic groups, phase 2 | Fixed (phase 2) | `get_roster_summary` was granted EXECUTE to `anon`. Harmless in practice (invoker rights, so shifts RLS returned nothing to anon), but no anonymous caller needs it. Re-created with `authenticated` + `service_role` only. |
| 6 | 2026-11-29 | Dynamic groups, phase 4 | Fixed (phase 4) | Swap, offer and bid screens picked a shift's colour by matching words in the DEPARTMENT name (`name.includes('theatre')`, `d.includes('convention')` in UnifiedSwapModal, ViewOffersModal, EmployeeSwaps, bid-dept-styles), so a "Theatre Services" department coloured unrelated shifts red. Colour now comes only from the shift's group (findShiftGroup); a guard in office-group.test.ts fails on any `.includes('<venue>')`. |
| 4 | 2026-11-29 | Dynamic groups, phase 2 | Fixed (phase 8) | `tests/integration/flows/template-roster-subgroups.int.test.ts` (and `roster-toolbar-db.int.test.ts`) migrated off the retired per-day subgroup RPCs (`add_roster_subgroup_range`, `rename/delete_roster_subgroup_v2`) onto live `shift_groups` / `shift_subgroups` + `subgroup_id`. |
| 7 | 2026-11-29 | Dynamic groups, phase 6 | Fixed (phase 8) | `20261129060000_synthesis_runs_nullable_roster.sql` drops `NOT NULL` on `synthesis_runs.roster_id`, and `LaborDemandForecastingPage.tsx` no longer calls `rostersApi.resolveRoster` (retired). |
| 8 | 2026-11-29 | Dynamic groups, phase 6 | Open (follow-up) | `EnhancedAddShiftModal` (`useShiftFormOrchestrator.ts`) sends `subgroup_id` in `applyShiftOp('edit')` (step 1) before `target_employment_type` in `updateShift` (step 3). Changing a shift between Office (`FT`) and a non-Office group (`PT`/`Casual`) in a single edit save trips `trg_shift_z_office_is_ft_only` unless `_apply_shift_op_write` accepts `target_employment_type` / `target_requires_flexible` in `edit`. |
| 9 | 2026-11-29 | Dynamic groups, phase 7 | Fixed (phase 8) | Retired `NO_TEMPLATE` ("Create empty rosters"), `useEnsureRosters`, `useRostersLookup`, `shiftsQueries.getRosters`, and `rosters.api.ts` from `RosterTemplatesDialog.tsx` so zero frontend code references `public.rosters`. |
