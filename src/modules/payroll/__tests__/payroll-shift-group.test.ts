import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mapShiftRowToGrossPayInput } from '../data/grossPay.read.api';
import { buildShiftPayLedger } from '../data/shiftPayLedger';

describe('payroll reads shift groups from shift_subgroups -> shift_groups', () => {
  it('grossPay.read.api.ts and shiftPayLedger.ts never reference roster_subgroups or roster_groups', () => {
    for (const rel of [
      'src/modules/payroll/data/grossPay.read.api.ts',
      'src/modules/payroll/data/shiftPayLedger.ts',
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8');
      expect(src).not.toMatch(/roster_subgroup|roster_group/);
    }
    const readApi = readFileSync(resolve(process.cwd(), 'src/modules/payroll/data/grossPay.read.api.ts'), 'utf8');
    expect(readApi).toContain('shift_subgroup:shift_subgroups(');
  });

  it('mapShiftRowToGrossPayInput extracts groupName and subGroupName from shift_subgroup.shift_groups', () => {
    const mapped = mapShiftRowToGrossPayInput({
      id: 'shift-1',
      shift_date: '2026-11-10',
      start_time: '09:00:00',
      end_time: '17:00:00',
      unpaid_break_minutes: 30,
      paid_break_minutes: 15,
      assigned_employee_id: 'emp-1',
      lifecycle_status: 'Completed',
      assignment_status: 'assigned',
      roles: { id: 'role-1', name: 'Event Staff', remuneration_level: 3 },
      assigned_profiles: { first_name: 'Sam', last_name: 'Lee' },
      shift_subgroup: {
        id: 'sg-1',
        name: 'Sunset Bar',
        group_id: 'grp-1',
        shift_groups: { id: 'grp-1', name: 'Harbour Terrace', color: 'teal' },
      },
      _timesheet: { status: 'approved' },
      _attendance: { clock_in: '2026-11-09T22:00:00Z', clock_out: '2026-11-10T06:00:00Z' },
    } as any);

    expect(mapped).not.toBeNull();
    expect(mapped?.groupName).toBe('Harbour Terrace');
    expect(mapped?.subGroupName).toBe('Sunset Bar');
  });

  it('buildShiftPayLedger populates groupName and subGroupName from shift_subgroup.shift_groups', () => {
    const ledger = buildShiftPayLedger(
      [
        {
          id: 'shift-1',
          shift_date: '2026-11-10',
          start_time: '09:00:00',
          end_time: '13:00:00',
          unpaid_break_minutes: 0,
          paid_break_minutes: 15,
          assigned_employee_id: null,
          lifecycle_status: 'Published',
          assignment_status: 'unassigned',
          is_cancelled: false,
          roles: { id: 'role-1', name: 'Event Staff', remuneration_level: 3 },
          shift_subgroup: {
            id: 'sg-1',
            name: 'Sunset Bar',
            group_id: 'grp-1',
            shift_groups: { id: 'grp-1', name: 'Harbour Terrace', color: 'teal' },
          },
        } as any,
      ],
      { periodStart: '2026-11-09', periodEnd: '2026-11-15' },
    );

    expect(ledger).toHaveLength(1);
    expect(ledger[0].groupName).toBe('Harbour Terrace');
    expect(ledger[0].subGroupName).toBe('Sunset Bar');
  });
});
