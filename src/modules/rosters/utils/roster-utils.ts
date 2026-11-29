import { Shift } from '../domain/shift.entity';
import { parseZonedDateTime } from '@/modules/core/lib/date.utils';
import { shiftZone } from '@/modules/core/lib/venue';
import { isShiftLocked as isShiftLockedUtil, LockContext } from '../domain/shift-locking.utils';

/**
 * Resolve the shift status (Locked vs Past) using centralized logic.
 * Use this in all roster modes to ensure consistent behavior.
 */
export function resolveShiftStatus(
    shift: Shift | any,
    context: LockContext = 'roster_management',
): { isPast: boolean; isLocked: boolean } {
    const rawShift = shift.rawShift || (shift.id ? shift : null);
    if (!rawShift) return { isPast: false, isLocked: false };

    const { shift_date, start_time } = rawShift;
    if (!shift_date || !start_time) return { isPast: false, isLocked: false };

    const now = new Date();
    const zone = shiftZone(rawShift);
    const shiftStartAt = parseZonedDateTime(shift_date, start_time, zone);

    const isPast = now >= shiftStartAt;
    const isLocked = isShiftLockedUtil(shift_date, start_time, context, zone);

    return { isPast, isLocked };
}
