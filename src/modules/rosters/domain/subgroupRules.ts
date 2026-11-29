/**
 * Sub-group rules shared by the roster and the template editor.
 *
 * Every organisation has one locked system group, Office (`system_key = 'office'`),
 * and every sub-department has one locked system subgroup under it, Administration
 * (`system_key = 'administration'`). The database refuses adding, renaming or
 * archiving them; these helpers let the UI decide by `system_key` rather than by
 * matching group names.
 */

export const OFFICE_SYSTEM_KEY = 'office' as const;
export const ADMINISTRATION_SYSTEM_KEY = 'administration' as const;
export const OFFICE_SUBGROUP_NAME = 'Administration';

type WithSystemKey = { systemKey?: string | null; system_key?: string | null } | null | undefined;

/** Office's single sub-group cannot be added to, renamed or archived. */
export function hasFixedSubgroup(group: WithSystemKey): boolean {
  if (!group) return false;
  return (group.systemKey ?? group.system_key ?? null) === OFFICE_SYSTEM_KEY;
}

/** True for the locked Administration subgroup under Office. */
export function isLockedSubgroup(subgroup: WithSystemKey): boolean {
  if (!subgroup) return false;
  return (subgroup.systemKey ?? subgroup.system_key ?? null) === ADMINISTRATION_SYSTEM_KEY;
}
