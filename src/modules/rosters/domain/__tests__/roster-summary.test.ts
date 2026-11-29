/**
 * Client-built summary cells must read exactly like `get_roster_summary`'s, so
 * a filtered Group view and an unfiltered one agree on what a number means.
 */
import { describe, it, expect } from 'vitest';
import { buildRosterSummaryMap, rosterSummaryKey } from '../roster-summary';
import type { Shift } from '../shift.entity';

const GROUP_ID = '11111111-1111-1111-1111-111111111111';
const SUB_USHERS = '22222222-2222-2222-2222-222222222222';
const SUB_BAR = '33333333-3333-3333-3333-333333333333';
const SUB_USHERS_OTHER_TEAM = '44444444-4444-4444-4444-444444444444';

const mk = (over: Partial<Shift>): Shift => ({
    id: Math.random().toString(36),
    shift_date: '2026-10-05',
    group_id: GROUP_ID,
    group_name: 'Theatre',
    group_color: 'red',
    group_sort: 3,
    subgroup_id: SUB_USHERS,
    sub_group_name: 'Ushers',
    subgroup_sort: 1,
    lifecycle_status: 'Draft',
    assigned_employee_id: null,
    is_cancelled: false,
    net_length_minutes: 360,
    ...over,
} as unknown as Shift);

describe('rosterSummaryKey', () => {
    it('matches the key the summary hook and the grid use (date::group_id::subgroup_id)', () => {
        expect(rosterSummaryKey('2026-10-05', GROUP_ID, SUB_USHERS)).toBe(
            `2026-10-05::${GROUP_ID}::${SUB_USHERS}`,
        );
        expect(rosterSummaryKey('2026-10-05', null, null)).toBe('2026-10-05::unassigned::');
    });
});

describe('buildRosterSummaryMap — mirrors get_roster_summary', () => {
    it('counts each cell the way the RPC does', () => {
        const map = buildRosterSummaryMap([
            mk({ assigned_employee_id: 'e1', lifecycle_status: 'Published' }),
            mk({ assigned_employee_id: 'e1', lifecycle_status: 'InProgress' }),
            mk({ assigned_employee_id: 'e2', lifecycle_status: 'Completed' }),
            mk({ lifecycle_status: 'Draft' }),
            mk({ lifecycle_status: 'Cancelled', is_cancelled: true }),
        ]);

        expect(map.get(`2026-10-05::${GROUP_ID}::${SUB_USHERS}`)).toEqual({
            shift_date: '2026-10-05',
            group_id: GROUP_ID,
            group_name: 'Theatre',
            group_color: 'red',
            group_sort: 3,
            subgroup_id: SUB_USHERS,
            sub_group_name: 'Ushers',
            subgroup_sort: 1,
            total_shifts: 5,          // COUNT(*) — cancelled included, as in SQL
            assigned_shifts: 3,
            open_shifts: 2,
            published_shifts: 3,      // Published | InProgress | Completed
            draft_shifts: 1,
            cancelled_shifts: 1,
            total_net_minutes: 1800,
            unique_employees: 2,      // COUNT(DISTINCT assigned_employee_id)
        });
    });

    it('keeps each date and subgroup_id in its own cell, even when two sub-departments share a subgroup name', () => {
        const map = buildRosterSummaryMap([
            mk({}),
            mk({ subgroup_id: SUB_BAR, sub_group_name: 'Bar', subgroup_sort: 2 }),
            mk({ subgroup_id: SUB_USHERS_OTHER_TEAM, sub_group_name: 'Ushers', subgroup_sort: 1 }),
            mk({ shift_date: '2026-10-06' }),
        ]);

        expect([...map.keys()].sort()).toEqual([
            `2026-10-05::${GROUP_ID}::${SUB_USHERS}`,
            `2026-10-05::${GROUP_ID}::${SUB_BAR}`,
            `2026-10-05::${GROUP_ID}::${SUB_USHERS_OTHER_TEAM}`,
            `2026-10-06::${GROUP_ID}::${SUB_USHERS}`,
        ].sort());
    });
});
