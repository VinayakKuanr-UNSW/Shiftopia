import { describe, it, expect, vi } from 'vitest';
import { parseZonedDateTime } from '@/modules/core/lib/date.utils';
import { projectGroup } from '../../projections/projectors/group.projector';
import type { Shift } from '../../shift.entity';
import type { WorkerRosterStructureDTO, WorkerShiftDTO } from '../../projections/worker/protocol';
import { shiftToDTO } from '../../projections/worker/mappers';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const GRP_BALLROOM = '11111111-1111-1111-1111-111111111111';
const GRP_THEATRE = '22222222-2222-2222-2222-222222222222';
const GRP_OFFICE = '33333333-3333-3333-3333-333333333333';
const GRP_ARCHIVED = '44444444-4444-4444-4444-444444444444';

const SUB_AM_BALLROOM = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SUB_AM_THEATRE = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const SUB_AM_TEAM_B = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const SUB_ADMIN = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const SUB_OLD_DOCK = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

const orgStructure: WorkerRosterStructureDTO[] = [
  {
    groups: [
      {
        id: GRP_BALLROOM,
        name: 'Grand Ballroom',
        color: 'teal',
        sortOrder: 1,
        systemKey: null,
        subGroups: [
          { id: SUB_AM_BALLROOM, name: 'AM Base', sortOrder: 1, subDepartmentId: 'sd-a', subDepartmentName: 'Banquets', systemKey: null },
          { id: SUB_AM_TEAM_B, name: 'AM Base', sortOrder: 1, subDepartmentId: 'sd-b', subDepartmentName: 'Audio Visual', systemKey: null },
        ],
      },
      {
        id: GRP_THEATRE,
        name: 'Theatre',
        color: 'red',
        sortOrder: 2,
        systemKey: null,
        subGroups: [
          { id: SUB_AM_THEATRE, name: 'AM Base', sortOrder: 1, subDepartmentId: 'sd-a', subDepartmentName: 'Banquets', systemKey: null },
        ],
      },
      {
        id: GRP_OFFICE,
        name: 'Office',
        color: 'cyan',
        sortOrder: 3,
        systemKey: 'office',
        subGroups: [
          { id: SUB_ADMIN, name: 'Administration', sortOrder: 0, subDepartmentId: 'sd-a', subDepartmentName: 'Banquets', systemKey: 'administration' },
        ],
      },
    ],
  },
];

let _id = 0;
function makeShift(overrides: Partial<Shift> = {}): WorkerShiftDTO {
  _id++;
  return shiftToDTO(({
    id: `shift-${_id}`,
    organization_id: 'org-1',
    department_id: 'dept-1',
    sub_department_id: 'sd-a',
    created_by_user_id: null,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    version: 1,
    roster_id: null,
    shift_date: '2025-03-15',
    template_id: null,
    is_from_template: false,
    template_instance_id: null,
    subgroup_id: null,
    group_id: null,
    group_name: null,
    group_color: null,
    group_sort: null,
    subgroup_sort: null,
    group_system_key: null,
    subgroup_system_key: null,
    sub_group_name: null,
    display_order: 0,
    shift_group_id: null,
    shift_subgroup_id: null,
    role_id: 'role-1',
    remuneration_level: null,
    start_time: '09:00',
    end_time: '17:00',
    is_overnight: false,
    scheduled_length_minutes: null,
    paid_break_minutes: 0,
    unpaid_break_minutes: 0,
    net_length_minutes: 480,
    total_hours: 8,
    timezone: 'Australia/Sydney',
    assigned_employee_id: null,
    assigned_at: null,
    lifecycle_status: 'Published',
    assignment_status: 'unassigned',
    fulfillment_status: 'none',
    is_draft: false,
    is_cancelled: false,
    cancelled_at: null,
    bidding_status: 'not_on_bidding',
    trade_requested_at: null,
    required_skills: [],
    required_licenses: [],
    event_ids: [],
    tags: [],
    is_published: true,
    published_at: null,
    actual_start: null,
    actual_end: null,
    last_modified_by: null,
    last_modified_reason: null,
    notes: null,
    is_training: false,
    roles: { id: 'role-1', name: 'Stage Hand' },
    ...overrides,
  } as unknown as Shift));
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('projectGroup — dynamic organisation groups', () => {
  it('renders every active organisation group in sort order even with zero shifts', () => {
    const result = projectGroup([], { rosterStructures: orgStructure });
    expect(result.groups.map(g => ({ id: g.id, name: g.name, color: g.color, systemKey: g.systemKey }))).toEqual([
      { id: GRP_BALLROOM, name: 'Grand Ballroom', color: 'teal', systemKey: null },
      { id: GRP_THEATRE, name: 'Theatre', color: 'red', systemKey: null },
      { id: GRP_OFFICE, name: 'Office', color: 'cyan', systemKey: 'office' },
    ]);
    expect(result.groups.find(g => g.isUnassigned)).toBeUndefined();
  });

  it('omits unassigned when every shift carries a group_id', () => {
    const shifts = [makeShift({ group_id: GRP_BALLROOM, group_name: 'Grand Ballroom', group_color: 'teal', subgroup_id: SUB_AM_BALLROOM, sub_group_name: 'AM Base' })];
    const result = projectGroup(shifts, { rosterStructures: orgStructure });
    expect(result.groups.find(g => g.isUnassigned)).toBeUndefined();
  });

  it('includes an unassigned bucket only when a shift lacks group_id and subgroup_id', () => {
    const shifts = [makeShift({ group_id: null, subgroup_id: null })];
    const result = projectGroup(shifts, { rosterStructures: orgStructure });
    const unassigned = result.groups.find(g => g.isUnassigned);
    expect(unassigned).toBeDefined();
    expect(unassigned!.stats.totalShifts).toBe(1);
  });

  it('surfaces archived groups and subgroups when historical shifts still belong to them', () => {
    const shifts = [
      makeShift({
        id: 'hist-1',
        group_id: GRP_ARCHIVED,
        group_name: 'Legacy Pavilion',
        group_color: 'violet',
        group_sort: 9,
        subgroup_id: SUB_OLD_DOCK,
        sub_group_name: 'Loading Dock',
      }),
    ];
    const result = projectGroup(shifts, { rosterStructures: orgStructure });
    const archived = result.groups.find(g => g.id === GRP_ARCHIVED);
    expect(archived).toBeDefined();
    expect(archived!.name).toBe('Legacy Pavilion');
    expect(archived!.color).toBe('violet');
    expect(archived!.archived).toBe(true);
    expect(archived!.subGroups[0].id).toBe(SUB_OLD_DOCK);
    expect(archived!.subGroups[0].shiftsByDate['2025-03-15']).toHaveLength(1);
  });
});

describe('projectGroup — shift routing by groupId + subgroupId', () => {
  const shiftsIn = (result: ReturnType<typeof projectGroup>, groupId: string, subgroupId: string) =>
    Object.values(
      result.groups.find(g => g.id === groupId)?.subGroups.find(sg => sg.id === subgroupId)?.shiftsByDate ?? {},
    ).flat();

  it('keeps identical subgroup names in different groups AND different sub-departments completely separate', () => {
    const shifts = [
      makeShift({ id: 'b-a', group_id: GRP_BALLROOM, subgroup_id: SUB_AM_BALLROOM, sub_group_name: 'AM Base' }),
      makeShift({ id: 'b-b', group_id: GRP_BALLROOM, subgroup_id: SUB_AM_TEAM_B, sub_group_name: 'AM Base', sub_department_id: 'sd-b' }),
      makeShift({ id: 't-1', group_id: GRP_THEATRE, subgroup_id: SUB_AM_THEATRE, sub_group_name: 'AM Base' }),
      makeShift({ id: 't-2', group_id: GRP_THEATRE, subgroup_id: SUB_AM_THEATRE, sub_group_name: 'AM Base' }),
    ];

    const result = projectGroup(shifts, { rosterStructures: orgStructure });
    expect(shiftsIn(result, GRP_BALLROOM, SUB_AM_BALLROOM).map(s => s.id)).toEqual(['b-a']);
    expect(shiftsIn(result, GRP_BALLROOM, SUB_AM_TEAM_B).map(s => s.id)).toEqual(['b-b']);
    expect(shiftsIn(result, GRP_THEATRE, SUB_AM_THEATRE).map(s => s.id).sort()).toEqual(['t-1', 't-2']);
  });

  it('places a shift carrying only subgroup_id into its parent group from the structure', () => {
    const shifts = [makeShift({ id: 'sub-only', group_id: null, subgroup_id: SUB_ADMIN, sub_group_name: 'Administration' })];
    const result = projectGroup(shifts, { rosterStructures: orgStructure });
    expect(shiftsIn(result, GRP_OFFICE, SUB_ADMIN).map(s => s.id)).toEqual(['sub-only']);
  });
});

describe('projectGroup — stats & projected shift fields', () => {
  it('stats.totalShifts excludes cancelled shifts and rolls up hours by group', () => {
    const shifts = [
      makeShift({ group_id: GRP_THEATRE, subgroup_id: SUB_AM_THEATRE, assigned_employee_id: 'emp-1', net_length_minutes: 480, is_cancelled: false }),
      makeShift({ group_id: GRP_THEATRE, subgroup_id: SUB_AM_THEATRE, assigned_employee_id: null, net_length_minutes: 240, is_cancelled: false }),
      makeShift({ group_id: GRP_THEATRE, subgroup_id: SUB_AM_THEATRE, is_cancelled: true }),
    ];
    const result = projectGroup(shifts, { rosterStructures: orgStructure });
    expect(result.stats.totalShifts).toBe(2);
    expect(result.stats.assignedShifts).toBe(1);
    expect(result.stats.openShifts).toBe(1);

    const theatre = result.groups.find(g => g.id === GRP_THEATRE)!;
    expect(theatre.stats.totalShifts).toBe(3); // raw shifts in cells include cancelled
    expect(theatre.stats.assignedShifts).toBe(1);
  });

  it('correctly maps isUrgent and preserves dynamic groupColor on projected shifts', () => {
    const shiftStart = parseZonedDateTime('2025-03-15', '09:00').getTime();
    vi.spyOn(Date, 'now').mockReturnValue(shiftStart - 12 * 60 * 60 * 1000);
    try {
      const shifts = [
        makeShift({
          group_id: GRP_BALLROOM,
          group_name: 'Grand Ballroom',
          group_color: 'teal',
          subgroup_id: SUB_AM_BALLROOM,
          sub_group_name: 'AM Base',
          bidding_status: 'on_bidding_urgent',
        }),
      ];
      const result = projectGroup(shifts, { rosterStructures: orgStructure });
      const ballroom = result.groups.find(g => g.id === GRP_BALLROOM)!;
      const sg = ballroom.subGroups.find(s => s.id === SUB_AM_BALLROOM)!;
      const ps = Object.values(sg.shiftsByDate).flat()[0];
      expect(ps.isUrgent).toBe(true);
      expect(ps.isOnBidding).toBe(true);
      expect(ps.groupId).toBe(GRP_BALLROOM);
      expect(ps.subgroupId).toBe(SUB_AM_BALLROOM);
      expect(ps.groupColor).toBe('teal');
    } finally {
      vi.restoreAllMocks();
    }
  });
});
