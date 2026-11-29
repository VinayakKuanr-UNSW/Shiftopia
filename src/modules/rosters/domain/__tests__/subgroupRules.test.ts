import { describe, expect, it } from 'vitest';
import {
  hasFixedSubgroup,
  isLockedSubgroup,
  OFFICE_SUBGROUP_NAME,
} from '../subgroupRules';

describe('hasFixedSubgroup', () => {
  it('decides strictly by systemKey / system_key, never by group name', () => {
    expect(hasFixedSubgroup({ systemKey: 'office' })).toBe(true);
    expect(hasFixedSubgroup({ system_key: 'office' })).toBe(true);
    expect(hasFixedSubgroup({ systemKey: null })).toBe(false);
    expect(hasFixedSubgroup({ system_key: null })).toBe(false);
    expect(hasFixedSubgroup({ name: 'Office', systemKey: null } as any)).toBe(false);
    expect(hasFixedSubgroup(null)).toBe(false);
    expect(hasFixedSubgroup(undefined)).toBe(false);
  });

  it('names the one sub-group the database allows', () => {
    expect(OFFICE_SUBGROUP_NAME).toBe('Administration');
  });
});

describe('isLockedSubgroup', () => {
  it('is true only for the system Administration subgroup', () => {
    expect(isLockedSubgroup({ systemKey: 'administration' })).toBe(true);
    expect(isLockedSubgroup({ system_key: 'administration' })).toBe(true);
    expect(isLockedSubgroup({ systemKey: null })).toBe(false);
    expect(isLockedSubgroup(undefined)).toBe(false);
  });
});
