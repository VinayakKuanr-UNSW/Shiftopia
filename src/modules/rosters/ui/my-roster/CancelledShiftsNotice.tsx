import { useQuery } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { CalendarX2 } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { text } from '@/modules/core/ui/typography';
import { formatClockTime, todayISO } from '@/modules/core/lib/date.utils';
import { shiftsQueries, type CancelledShiftNotice } from '@/modules/rosters/api/shifts.queries';
import { shiftKeys } from '@/modules/rosters/api/queryKeys';
import { formatWindowEnd } from '@/modules/core/lib/time-window';

type Props = { employeeId: string };

/**
 * Upcoming shifts of yours that a manager cancelled, with their note. The
 * calendar only shows live shifts, so without this a cancelled shift simply
 * disappeared; the `shift_cancelled` notification was the only trace.
 */
export function CancelledShiftsNotice({ employeeId }: Props) {
  const fromDate = todayISO();
  const { data: shifts = [] } = useQuery({
    queryKey: shiftKeys.cancelledForEmployee(employeeId, fromDate),
    queryFn: () => shiftsQueries.getEmployeeCancelledShifts(employeeId, fromDate),
  });

  if (shifts.length === 0) return null;

  const summary = shifts.length === 1
    ? '1 upcoming shift was cancelled'
    : `${shifts.length} upcoming shifts were cancelled`;

  return (
    <details className="mb-2 rounded-2xl border border-red-500/30 bg-red-500/5 px-3 py-2">
      <summary className={cn(text.label, 'flex min-h-11 cursor-pointer items-center gap-2 text-red-700 dark:text-red-300')}>
        <CalendarX2 className="h-4 w-4 shrink-0" aria-hidden="true" />
        {summary}
      </summary>
      <ul className="mt-1 space-y-2 pb-1">
        {shifts.map((s) => <CancelledRow key={s.id} shift={s} />)}
      </ul>
    </details>
  );
}

function CancelledRow({ shift }: { shift: CancelledShiftNotice }) {
  const when = `${format(parseISO(shift.shiftDate), 'EEE d MMM')}, ${formatClockTime(shift.startTime) ?? shift.startTime.slice(0, 5)}–${formatWindowEnd(formatClockTime(shift.endTime) ?? shift.endTime.slice(0, 5))}`;
  return (
    <li className={text.body}>
      <span className="line-through decoration-red-500/60">{when}</span>
      {shift.roleName && <span className="text-muted-foreground"> · {shift.roleName}</span>}
      {shift.reason && <p className={text.caption}>Reason: {shift.reason}</p>}
    </li>
  );
}
