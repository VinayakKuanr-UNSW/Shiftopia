/**
 * Templates read their groups from the organisation's list (v_template_full,
 * dynamic groups phase 5): each group carries its list id, the Office lock and
 * whether it is archived, and a group the template has never stored comes back
 * as 'temp-group-<id>'. Saving must send the list id back, or a new group
 * would be stored without one.
 */
import { describe, expect, it } from 'vitest';
import { dbTemplateToFrontend, frontendToDbGroups } from '../templates.types';

const view = {
    id: 't1', name: 'November', organization_id: 'org', department_id: 'd', sub_department_id: 's',
    groups: [
        {
            id: 'tg-office', groupId: 'g-office', name: 'Office', color: 'cyan', sortOrder: 5,
            systemKey: 'office', archived: false,
            subGroups: [{ id: 'tsg-admin', subgroupId: 'x-admin', name: 'Administration', sortOrder: 0, systemKey: 'administration', shifts: [] }],
        },
        { id: 'temp-group-g-hall', groupId: 'g-hall', name: 'Hall A', color: 'teal', sortOrder: 6, systemKey: null, archived: false, subGroups: [] },
        { id: 'tg-old', groupId: 'g-old', name: 'Old Hall', color: 'rose', sortOrder: 7, systemKey: null, archived: true, subGroups: [] },
    ],
};

describe('template groups come from the organisation list', () => {
    const t = dbTemplateToFrontend(view);

    it('keeps the list id, the Office lock and the archived state', () => {
        expect(t.groups.map((g) => [g.groupId, g.systemKey, g.archived])).toEqual([
            ['g-office', 'office', false],
            ['g-hall', null, false],
            ['g-old', null, true],
        ]);
        expect(t.groups[0].subGroups[0]).toMatchObject({ subgroupId: 'x-admin', systemKey: 'administration' });
        expect(t.groups[1].color).toBe('teal');
    });

    it('sends the list id back on save, for stored and never-stored groups alike', () => {
        const payload = frontendToDbGroups(t.groups);
        expect(payload.map((g) => [g.id, g.groupId])).toEqual([
            ['tg-office', 'g-office'],
            ['temp-group-g-hall', 'g-hall'],
            ['tg-old', 'g-old'],
        ]);
    });

    it('reads an old row without the new fields as a plain group', () => {
        const legacy = dbTemplateToFrontend({ ...view, groups: [{ id: 'x', name: 'Theatre', sortOrder: 1, subGroups: [] }] });
        expect(legacy.groups[0]).toMatchObject({ systemKey: null, archived: false, color: 'blue' });
        expect(frontendToDbGroups(legacy.groups)[0].groupId).toBeNull();
    });
});
