/**
 * Regression guard for the Phase 2 `get_roster_summary` RPC contract:
 * parses the dynamic group/subgroup columns (including bigint string coercion
 * for `total_net_minutes`) and rejects legacy `group_type`-only payloads.
 */
import { describe, it, expect } from 'vitest';
import { RosterSummaryCellSchema } from '../rosterSummary.queries';

describe('RosterSummaryCellSchema', () => {
    const validRow = {
        shift_date: '2026-10-05',
        group_id: '11111111-1111-1111-1111-111111111111',
        group_name: 'Theatre',
        group_color: 'red',
        group_sort: 3,
        subgroup_id: '22222222-2222-2222-2222-222222222222',
        sub_group_name: 'Ushers',
        subgroup_sort: 1,
        total_shifts: 5,
        assigned_shifts: 3,
        open_shifts: 2,
        published_shifts: 3,
        draft_shifts: 1,
        cancelled_shifts: 1,
        total_net_minutes: '1800', // bigint can arrive as string from PostgREST
        unique_employees: 2,
    };

    it('parses the Phase 2 get_roster_summary row shape and coerces bigint minutes', () => {
        const parsed = RosterSummaryCellSchema.parse(validRow);
        expect(parsed).toEqual({
            ...validRow,
            total_net_minutes: 1800,
        });
    });

    it('rejects a legacy group_type-only row missing group_id / subgroup_id', () => {
        const legacyRow = {
            shift_date: '2026-10-05',
            group_type: 'theatre',
            sub_group_name: 'Ushers',
            total_shifts: 5,
            assigned_shifts: 3,
            open_shifts: 2,
            published_shifts: 3,
            draft_shifts: 1,
            cancelled_shifts: 1,
            total_net_minutes: 1800,
            unique_employees: 2,
        };
        expect(() => RosterSummaryCellSchema.parse(legacyRow)).toThrow();
    });
});
