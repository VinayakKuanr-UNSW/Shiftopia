import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { indexGroups } from '@/modules/shift-groups/state/shiftGroupStore';
import { resolveBidShiftGroup } from '../bid-dept-styles';
import { groupOpenBids } from '../../views/OpenBidsView/open-bids-grouping';
import type { ManagerBidShift } from '../../views/OpenBidsView/types';

const GRP_CUSTOM = '11111111-1111-4111-8111-111111111111';
const SG_CUSTOM = '22222222-2222-4222-8222-222222222222';

describe('bidding dynamic shift groups', () => {
    it('resolves custom group name, subgroup name, and live recoloured badge from shift_subgroup', () => {
        const liveIndex = indexGroups([
            {
                id: GRP_CUSTOM,
                organizationId: 'org-1',
                name: 'Harbour Terrace',
                color: 'emerald',
                sortOrder: 10,
                systemKey: null,
                archivedAt: null,
            },
        ]);

        const shift = {
            subgroup_id: SG_CUSTOM,
            shift_subgroup: {
                id: SG_CUSTOM,
                name: 'Sunset Bar',
                group_id: GRP_CUSTOM,
                shift_groups: { id: GRP_CUSTOM, name: 'Grand Ballroom', color: 'teal' },
            },
            departments: { name: 'F&B' },
        };

        const resolved = resolveBidShiftGroup(shift, liveIndex);
        expect(resolved.groupId).toBe(GRP_CUSTOM);
        expect(resolved.groupName).toBe('Harbour Terrace');
        expect(resolved.subGroupName).toBe('Sunset Bar');
        expect(resolved.badgeClass).toContain('emerald');
    });

    it('falls back to embedded shift_groups color/name when store has not loaded yet', () => {
        const emptyIndex = indexGroups([]);
        const shift = {
            shift_subgroup: {
                id: SG_CUSTOM,
                name: 'Sunset Bar',
                group_id: GRP_CUSTOM,
                shift_groups: { id: GRP_CUSTOM, name: 'Grand Ballroom', color: 'teal' },
            },
        };

        const resolved = resolveBidShiftGroup(shift, emptyIndex);
        expect(resolved.groupId).toBe(GRP_CUSTOM);
        expect(resolved.groupName).toBe('Grand Ballroom');
        expect(resolved.subGroupName).toBe('Sunset Bar');
        expect(resolved.badgeClass).toContain('teal');
    });

    it('groupOpenBids groups by live shift.group name rather than legacy groupType', () => {
        const shift = {
            id: 's1',
            role: 'Barista',
            date: '2026-12-01',
            dayLabel: 'Tue, Dec 1',
            startTime: '08:00',
            endTime: '14:00',
            netHours: '6.0',
            paidBreak: 15,
            unpaidBreak: 0,
            department: 'F&B',
            subDepartment: 'Cafes',
            organization: 'ICC Sydney',
            bidCount: 2,
            biddingDeadline: '2026-12-01T08:00:00Z',
            stateId: 'S5',
            toggle: 'standard',
            isUrgent: false,
            groupId: GRP_CUSTOM,
            group: 'Grand Ballroom',
        } as ManagerBidShift;

        const buckets = groupOpenBids([shift], 'group');
        expect(buckets).toHaveLength(1);
        expect(buckets[0].label).toBe('Grand Ballroom');
    });

    it('bidding.api.ts selects shift_subgroups(shift_groups) and never roster_subgroups / roster_groups', () => {
        const src = readFileSync(
            resolve(process.cwd(), 'src/modules/planning/bidding/api/bidding.api.ts'),
            'utf8',
        );
        expect(src).toContain('shift_subgroup:shift_subgroups(');
        expect(src).not.toMatch(/roster_subgroups|roster_groups|external_id/);
    });
});
