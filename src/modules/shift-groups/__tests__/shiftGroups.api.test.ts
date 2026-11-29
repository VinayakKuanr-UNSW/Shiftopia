import { describe, expect, it, vi } from 'vitest';

vi.mock('@/platform/supabase/client', () => ({ supabase: {} }));

import { shiftGroupErrorMessage, toShiftGroup } from '../api/shiftGroups.api';

describe('shiftGroupErrorMessage', () => {
    it('explains a duplicate name for groups and subgroups', () => {
        expect(shiftGroupErrorMessage({ code: '23505', message: 'duplicate key' }, 'group'))
            .toMatch(/already has a group with that name/);
        expect(shiftGroupErrorMessage({ code: '23505' }, 'subgroup'))
            .toMatch(/already has a subgroup with that name/);
    });

    it("passes the rule triggers' own sentence through", () => {
        const msg = 'The Office group is locked: it can be recoloured and reordered, not renamed or archived.';
        expect(shiftGroupErrorMessage({ code: '23514', message: msg })).toBe(msg);
    });

    it('turns a refused or silent write into who may do it', () => {
        expect(shiftGroupErrorMessage({ code: '42501' }, 'group')).toMatch(/Administrator/);
        expect(shiftGroupErrorMessage({ code: 'PERMISSION_DENIED' }, 'subgroup')).toMatch(/Administrator can change its subgroups/);
    });

    it('never returns an empty message', () => {
        expect(shiftGroupErrorMessage(undefined)).toMatch(/could not be saved/);
    });
});

describe('toShiftGroup', () => {
    it('keeps only known system keys and colours', () => {
        const g = toShiftGroup({
            id: '1', organization_id: 'o', name: 'Office', color: '#06b6d4', sort_order: 5,
            system_key: 'office', archived_at: null,
        });
        expect(g.color).toBe('blue');
        expect(g.systemKey).toBe('office');
        expect(toShiftGroup({ ...{ id: '2', organization_id: 'o', name: 'X', color: 'teal', sort_order: 1, archived_at: null }, system_key: 'weird' }).systemKey).toBeNull();
    });
});
