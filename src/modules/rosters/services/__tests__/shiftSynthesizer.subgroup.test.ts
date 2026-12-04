import { describe, it, expect, vi, beforeEach } from 'vitest';
import { seedIccRuleSet } from '@/modules/compliance/testing';

const mockFrom = vi.fn();
const mockCreateShift = vi.fn();

vi.mock('@/platform/supabase/client', () => ({
  supabase: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

vi.mock('../../api/shifts.commands', () => ({
  shiftsCommands: {
    createShift: (...args: unknown[]) => mockCreateShift(...args),
    bulkDeleteShifts: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../../api/workRules.queries', () => ({
  fetchSupervisoryRatios: vi.fn().mockResolvedValue([]),
  fetchMinimumStaffRules: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/modules/core/lib/organizationJurisdiction', () => ({
  fetchOrganizationJurisdiction: vi.fn().mockResolvedValue('AU-NSW'),
}));

import {
  resolveSynthesizerSubgroupId,
  synthesizeAndInsertShifts,
} from '../shiftSynthesizer.orchestrator';
import { computeExistingCoverage } from '../demandTensorBuilder.service';
import type { Shift } from '../../domain/shift.entity';
import type { DemandSlot } from '../../domain/shiftSynthesizer.policy';

const ORG_ID = 'org-1';
const DEPT_ID = 'dept-1';
const SUBDEPT_ID = 'subdept-1';
const GRP_OFFICE = 'grp-office';
const GRP_BALLROOM = 'grp-ballroom';
const GRP_THEATRE = 'grp-theatre';
const SG_ADMIN = 'sg-admin';
const SG_BANQUETS = 'sg-banquets';

/** Helper that builds a chainable PostgREST-like query mock. */
function queryChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const methods = ['select', 'eq', 'in', 'is', 'order', 'single', 'maybeSingle'];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  chain.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(onFulfilled, onRejected);
  return chain;
}

describe('shiftSynthesizer dynamic shift-group placement', () => {
  beforeEach(() => {
    mockFrom.mockReset();
    mockCreateShift.mockReset();
    seedIccRuleSet([ORG_ID]);
  });

  it('places FT shifts into the locked Office / Administration subgroup even when Office is renamed', async () => {
    const tablesHit: string[] = [];
    mockFrom.mockImplementation((table: string) => {
      tablesHit.push(table);
      if (table === 'shift_groups') {
        return queryChain({
          data: [
            { id: GRP_BALLROOM, name: 'Grand Ballroom', system_key: null, sort_order: 10 },
            { id: GRP_OFFICE, name: 'Head Office', system_key: 'office', sort_order: 20 },
          ],
          error: null,
        });
      }
      if (table === 'shift_subgroups') {
        return queryChain({
          data: [
            { id: SG_BANQUETS, name: 'Banquets', group_id: GRP_BALLROOM, system_key: null, sort_order: 10 },
            { id: SG_ADMIN, name: 'Administration', group_id: GRP_OFFICE, system_key: 'administration', sort_order: 10 },
          ],
          error: null,
        });
      }
      throw new Error(`Unexpected table queried: ${table}`);
    });

    const id = await resolveSynthesizerSubgroupId({
      organizationId: ORG_ID,
      subDepartmentId: SUBDEPT_ID,
      isFullTime: true,
    });

    expect(id).toBe(SG_ADMIN);
    expect(tablesHit).not.toContain('roster_groups');
    expect(tablesHit).not.toContain('roster_subgroups');
  });

  it('reuses an existing non-Office subgroup matching preferredGroupHint before falling back', async () => {
    const sgTheatre = 'sg-theatre-foh';
    mockFrom.mockImplementation((table: string) => {
      if (table === 'shift_groups') {
        return queryChain({
          data: [
            { id: GRP_OFFICE, name: 'Office', system_key: 'office', sort_order: 0 },
            { id: GRP_BALLROOM, name: 'Grand Ballroom', system_key: null, sort_order: 10 },
            { id: GRP_THEATRE, name: 'Theatre', system_key: null, sort_order: 20 },
          ],
          error: null,
        });
      }
      if (table === 'shift_subgroups') {
        return queryChain({
          data: [
            { id: SG_ADMIN, name: 'Administration', group_id: GRP_OFFICE, system_key: 'administration', sort_order: 0 },
            { id: SG_BANQUETS, name: 'Banquets', group_id: GRP_BALLROOM, system_key: null, sort_order: 10 },
            { id: sgTheatre, name: 'FOH', group_id: GRP_THEATRE, system_key: null, sort_order: 10 },
          ],
          error: null,
        });
      }
      throw new Error(`Unexpected table queried: ${table}`);
    });

    const id = await resolveSynthesizerSubgroupId({
      organizationId: ORG_ID,
      subDepartmentId: SUBDEPT_ID,
      isFullTime: false,
      preferredGroupHint: 'theatre',
    });

    expect(id).toBe(sgTheatre);
  });

  it('never creates a subgroup: none outside Office is an error naming Settings', async () => {
    const insert = vi.fn();
    mockFrom.mockImplementation((table: string) => {
      if (table === 'shift_groups') {
        return queryChain({
          data: [
            { id: GRP_OFFICE, name: 'Office', system_key: 'office', sort_order: 0 },
            { id: GRP_BALLROOM, name: 'Grand Ballroom', system_key: null, sort_order: 10 },
          ],
          error: null,
        });
      }
      if (table === 'shift_subgroups') {
        const readChain = queryChain({
          data: [
            { id: SG_ADMIN, name: 'Administration', group_id: GRP_OFFICE, system_key: 'administration', sort_order: 0 },
          ],
          error: null,
        });
        readChain.insert = insert;
        return readChain;
      }
      throw new Error(`Unexpected table queried: ${table}`);
    });

    await expect(resolveSynthesizerSubgroupId({
      organizationId: ORG_ID,
      subDepartmentId: SUBDEPT_ID,
      isFullTime: false,
    })).rejects.toThrow(/no active subgroups outside Office.*Settings/);
    expect(insert).not.toHaveBeenCalled();
  });

  it('falls back from a hinted group with no subgroups to one that has them', async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'shift_groups') {
        return queryChain({
          data: [
            { id: GRP_OFFICE, name: 'Office', system_key: 'office', sort_order: 0 },
            { id: GRP_THEATRE, name: 'Theatre', system_key: null, sort_order: 5 },
            { id: GRP_BALLROOM, name: 'Grand Ballroom', system_key: null, sort_order: 10 },
          ],
          error: null,
        });
      }
      if (table === 'shift_subgroups') {
        return queryChain({
          data: [
            { id: SG_ADMIN, name: 'Administration', group_id: GRP_OFFICE, system_key: 'administration', sort_order: 0 },
            { id: SG_BANQUETS, name: 'Banquets', group_id: GRP_BALLROOM, system_key: null, sort_order: 10 },
          ],
          error: null,
        });
      }
      throw new Error(`Unexpected table queried: ${table}`);
    });

    const id = await resolveSynthesizerSubgroupId({
      organizationId: ORG_ID,
      subDepartmentId: SUBDEPT_ID,
      isFullTime: false,
      preferredGroupHint: 'theatre',
    });

    expect(id).toBe(SG_BANQUETS);
  });

  it('synthesizeAndInsertShifts writes subgroup_id and none of the retired roster/group columns', async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'shift_groups') {
        return queryChain({
          data: [
            { id: GRP_OFFICE, name: 'Office', system_key: 'office', sort_order: 0 },
            { id: GRP_BALLROOM, name: 'Grand Ballroom', system_key: null, sort_order: 10 },
          ],
          error: null,
        });
      }
      if (table === 'shift_subgroups') {
        return queryChain({
          data: [
            { id: SG_ADMIN, name: 'Administration', group_id: GRP_OFFICE, system_key: 'administration', sort_order: 0 },
            { id: SG_BANQUETS, name: 'Banquets', group_id: GRP_BALLROOM, system_key: null, sort_order: 10 },
          ],
          error: null,
        });
      }
      throw new Error(`Unexpected table queried: ${table}`);
    });

    mockCreateShift.mockResolvedValue({ id: 'created-shift-1' });

    const res = await synthesizeAndInsertShifts({
      organizationId: ORG_ID,
      departmentId: DEPT_ID,
      shiftDate: '2026-12-01',
      enableTemplateBuilder: false,
      enforceSupervisorRatios: false,
      enforceMinimumStaff: false,
      demandTensors: [
        {
          roleId: 'role-1',
          subDepartmentId: SUBDEPT_ID,
          targetEmploymentType: 'Casual',
          slots: [
            { slotStart: 540, slotEnd: 570, requiredHeadcount: 1, residualHeadcount: 1, residualHeadcountInt: 1 },
            { slotStart: 570, slotEnd: 600, requiredHeadcount: 1, residualHeadcount: 1, residualHeadcountInt: 1 },
            { slotStart: 600, slotEnd: 630, requiredHeadcount: 1, residualHeadcount: 1, residualHeadcountInt: 1 },
            { slotStart: 630, slotEnd: 660, requiredHeadcount: 1, residualHeadcount: 1, residualHeadcountInt: 1 },
            { slotStart: 660, slotEnd: 690, requiredHeadcount: 1, residualHeadcount: 1, residualHeadcountInt: 1 },
            { slotStart: 690, slotEnd: 720, requiredHeadcount: 1, residualHeadcount: 1, residualHeadcountInt: 1 },
          ],
        },
      ],
    });

    expect(res.createdCount).toBe(1);
    expect(mockCreateShift).toHaveBeenCalledTimes(1);
    const payload = mockCreateShift.mock.calls[0][0];
    expect(payload.subgroup_id).toBe(SG_BANQUETS);
    expect(payload).not.toHaveProperty('roster_id');
    expect(payload.group_type).toBeUndefined();
    expect(payload.shift_subgroup_id).toBeUndefined();
  });

  it('computeExistingCoverage counts dynamic-group shifts without legacy group_type', () => {
    const slots: DemandSlot[] = [
      { slotStart: 540, slotEnd: 570, requiredHeadcount: 2, residualHeadcount: 2, residualHeadcountInt: 2 },
    ];
    const shifts = [
      {
        id: 's1',
        role_id: 'role-1',
        sub_department_id: SUBDEPT_ID,
        subgroup_id: SG_BANQUETS,
        group_type: null,
        lifecycle_status: 'Draft',
        start_time: '09:00',
        end_time: '13:00',
      } as unknown as Shift,
    ];

    const coverage = computeExistingCoverage(slots, shifts, 'role-1', SUBDEPT_ID);
    expect(coverage).toEqual([1]);
  });
});
