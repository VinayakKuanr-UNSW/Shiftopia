import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mapToUIModel } from '../manager-swap-view';

/**
 * The manager swap view states each side's hours and the requester's change
 * in hours. It states no pay — a shift's pay is shown in Gross Pay alone
 * (decision 2026-10-09), even when the API row still carries pay terms.
 */
const shift = (o: Record<string, unknown>) => ({
  shift_date: '2026-10-08', start_time: '09:00', end_time: '12:00',
  shiftDate: '2026-10-08', startTime: '09:00', endTime: '12:00',
  net_length_minutes: 180, netLength: 180, unpaid_break_minutes: 0,
  roles: { name: 'F&B Team Member' },
  ...o,
});

const swap = (requestedShift: Record<string, unknown>) => ({
  id: 'swap-1',
  status: 'MANAGER_PENDING',
  reason: null,
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-01T00:00:00Z',
  original_shift_id: 'own',
  requested_by_employee_id: 'requester',
  swap_with_employee_id: 'holder',
  offered_shift_id: 'theirs',
  originalShift: shift({ id: 'own' }),
  requestedShift: shift({ id: 'theirs', ...requestedShift }),
  requestorEmployee: { fullName: 'Requester' },
  targetEmployee: { fullName: 'Holder' },
  swap_offers: [],
}) as any;

describe('manager swap view model', () => {
  it('states the requester’s change in hours', () => {
    const ui = mapToUIModel(swap({ net_length_minutes: 300, netLength: 300 }));
    expect(ui.requestor.durationNum).toBe(3);
    expect(ui.recipient!.durationNum).toBe(5);
    expect(ui.hoursDiff).toBe(2);
  });

  it('carries no pay figure, whatever the row carries', () => {
    const ui = mapToUIModel(swap({ requester_pay_terms: { base_rate: 43.12 }, shift_pay_terms: { base_rate: 44.92 } }));
    const keys = [...Object.keys(ui), ...Object.keys(ui.requestor), ...Object.keys(ui.recipient!)];
    expect(keys.filter((k) => /pay|rate/i.test(k))).toEqual([]);
  });

  it('propagates live shift_subgroup groupId, groupName, and subGroupName on both direct and open-market swaps', () => {
    const grpA = '11111111-1111-4111-8111-111111111111';
    const grpB = '22222222-2222-4222-8222-222222222222';
    const ui = mapToUIModel({
      ...swap({}),
      originalShift: shift({
        id: 'own',
        group_id: grpA,
        group_name: 'Grand Ballroom',
        sub_group_name: 'Banquets',
      }),
      requestedShift: null,
      targetEmployee: null,
      swap_offers: [
        {
          id: 'offer-1',
          status: 'SELECTED',
          offerer_id: 'emp-2',
          offered_shift_id: 'theirs',
          offerer: { first_name: 'Sam', last_name: 'Lee' },
          offered_shift: shift({
            id: 'theirs',
            group_id: grpB,
            group_name: 'Harbour Deck',
            sub_group_name: 'Bar',
          }),
        },
      ],
    } as any);

    expect(ui.requestor.groupId).toBe(grpA);
    expect(ui.requestor.groupName).toBe('Grand Ballroom');
    expect(ui.requestor.subGroupName).toBe('Banquets');
    expect(ui.recipient?.groupId).toBe(grpB);
    expect(ui.recipient?.groupName).toBe('Harbour Deck');
    expect(ui.recipient?.subGroupName).toBe('Bar');
  });

  it('swaps.api.ts embeds shift_subgroups(shift_groups) instead of legacy group_type', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/modules/planning/swapping/api/swaps.api.ts'),
      'utf8',
    );
    expect(src).toContain('shift_subgroup:shift_subgroups(');
    expect(src).not.toMatch(/\bgroup_type\b|roster_subgroups|roster_groups/);
  });
});
