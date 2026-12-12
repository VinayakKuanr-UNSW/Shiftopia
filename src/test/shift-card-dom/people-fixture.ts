/**
 * People mode's employees for the shift-card dumps and perf bench: the REAL
 * projector, then a COPY of useRosterProjections' re-hydration (attach the row
 * as `raw` and `rawShift`).
 */
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import type { PeopleModeEmployee } from '@/modules/rosters/ui/modes/people-mode.types';
import type { WorkerEmployeeDTO } from '@/modules/rosters/domain/projections/worker/protocol';
import { shiftsToDTO } from '@/modules/rosters/domain/projections/worker/mappers';
import { projectPeople } from '@/modules/rosters/domain/projections/projectors/people.projector';
import { NOW } from './fixtures';

export function toPeopleEmployees(shifts: Shift[], employees: WorkerEmployeeDTO[]): PeopleModeEmployee[] {
    const projected = projectPeople(shiftsToDTO(shifts), { employees, nowIso: NOW.toISOString(), rangeDays: 7 });
    const byId = new Map(shifts.map((s) => [s.id, s]));
    return projected.employees.map((emp) => ({
        ...emp,
        shifts: Object.fromEntries(Object.entries(emp.shifts).map(([date, list]) => [
            date,
            (list as Array<{ id: string }>).map((ps) => ({ ...ps, raw: byId.get(ps.id), rawShift: byId.get(ps.id) })),
        ])),
    })) as unknown as PeopleModeEmployee[];
}
