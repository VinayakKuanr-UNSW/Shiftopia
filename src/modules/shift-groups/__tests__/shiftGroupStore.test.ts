/**
 * Which group (and so which colour) a shift is in. The group decides, and only
 * the group: by id when the row carries one, else by systemKey or live group name.
 * Department and role names never decide it ("Box Office" is not Office),
 * and a shift in none of the organisation's groups is neutral.
 */
import { describe, expect, it } from 'vitest';
import { findShiftGroup, indexGroups, resolveGroupColor } from '../state/shiftGroupStore';
import { groupToneStyle } from '../domain/palette';
import type { ShiftGroup } from '../domain/shiftGroups';

const g = (id: string, name: string, color: ShiftGroup['color'], systemKey: ShiftGroup['systemKey'] = null): ShiftGroup =>
    ({ id, organizationId: 'org', name, color, sortOrder: 1, systemKey, archivedAt: null });

const index = indexGroups([
    g('conv', 'Convention Centre', 'blue'),
    g('office', 'Office', 'cyan', 'office'),
    g('hall', 'Hall A', 'teal'),
]);

describe('findShiftGroup', () => {
    it('uses the group id first, wherever the row carries it (including array embeds)', () => {
        expect(findShiftGroup({ group_id: 'hall', group_name: 'Office' }, index)?.id).toBe('hall');
        expect(findShiftGroup({ subgroup: { group_id: 'hall' } }, index)?.id).toBe('hall');
        expect(findShiftGroup({ shift_subgroup: [{ group_id: 'hall' }] }, index)?.id).toBe('hall');
        expect(findShiftGroup({ shift_subgroup: { shift_groups: [{ id: 'conv', name: 'Old' }] } }, index)?.id).toBe('conv');
        expect(findShiftGroup('hall', index)?.id).toBe('hall');
    });

    it('falls back to systemKey or live group name on rows without a matching group id', () => {
        expect(findShiftGroup({ shift_subgroup: { shift_groups: { name: 'Convention Centre' } } }, index)?.id).toBe('conv');
        expect(findShiftGroup({ group_name: 'Convention Centre' }, index)?.id).toBe('conv');
        expect(findShiftGroup('office', index)?.id).toBe('office');
        expect(findShiftGroup('  hall a ', index)?.id).toBe('hall');

        // systemKey matches the Office group even after an org renames it.
        const renamed = indexGroups([g('office', 'Headquarters', 'cyan', 'office')]);
        expect(findShiftGroup('office', renamed)?.id).toBe('office');
        expect(findShiftGroup({ system_key: 'office' }, renamed)?.id).toBe('office');
    });

    it('never decides by department or role name', () => {
        expect(findShiftGroup({ roles: { name: 'Box Office' } }, index)).toBeNull();
        expect(findShiftGroup({ departments: { name: 'Convention Services' } }, index)).toBeNull();
        expect(findShiftGroup({ group_id: 'office', departments: { name: 'Convention Services' } }, index)?.id).toBe('office');
        expect(findShiftGroup({ group_name: 'Theatre', roles: { name: 'Box Office' } }, index)).toBeNull();
    });

    it("does not mistake an object's own machinery for a group key", () => {
        for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
            expect(findShiftGroup({ group_name: key }, index)).toBeNull();
            expect(findShiftGroup(key, index)).toBeNull();
        }
    });

    it('finds nothing for an unknown group or an empty value', () => {
        expect(findShiftGroup({ group_id: 'elsewhere' }, index)).toBeNull();
        expect(findShiftGroup(null, index)).toBeNull();
        expect(findShiftGroup('', index)).toBeNull();
    });
});

describe('resolveGroupColor', () => {
    it('lets an explicit palette token win, then the named group, then the shift', () => {
        expect(resolveGroupColor('violet', { group_id: 'conv' }, index)).toBe('violet');
        expect(resolveGroupColor('Hall A', { group_id: 'conv' }, index)).toBe('teal');
        expect(resolveGroupColor(undefined, { group_id: 'conv' }, index)).toBe('blue');
        expect(resolveGroupColor('nope', { roles: { name: 'Box Office' } }, index)).toBeNull();
    });

    it('follows a recolour: the colour comes from the list, not from the shift', () => {
        const recoloured = indexGroups([g('conv', 'Convention Centre', 'rose')]);
        expect(resolveGroupColor(undefined, { group_id: 'conv' }, recoloured)).toBe('rose');
        expect(resolveGroupColor(undefined, { group_name: 'Convention Centre' }, recoloured)).toBe('rose');
    });
});

describe('groupToneStyle', () => {
    it('gives neutral slate, never a group colour, when there is no group', () => {
        expect(groupToneStyle(null)['--gc']).toBe('100 116 139');
        expect(groupToneStyle('purple')['--gc']).toBe('100 116 139');
        expect(groupToneStyle('teal')['--gc']).toBe('20 184 166');
    });
});
