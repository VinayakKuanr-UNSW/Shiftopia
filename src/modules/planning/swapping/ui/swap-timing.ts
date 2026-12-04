import { parseZonedDateTime } from '@/modules/core/lib/date.utils';
import { venueZone, shiftZone } from '@/modules/core/lib/venue';
import { calculateTimeRemaining, formatTimeRemaining } from '@/modules/planning/bidding/ui/views/OpenBidsView/utils';

// Countdown to the trade closing: it expires at shift start (fn_set_swap_expires_at), in the venue's time
export const getSwapTimer = (now: Date, startAt?: string, shiftDate?: string, startTime?: string, tzIdentifier?: string) => {
    if (!startAt && (!shiftDate || !startTime)) return null;

    // Safety: ensure startTime is only HH:mm if it contains seconds
    const cleanStartTime = startTime?.includes(':') ? startTime.split(':').slice(0, 2).join(':') : startTime;

    const shiftStartUtc = startAt
        ? new Date(startAt)
        : parseZonedDateTime(shiftDate as string, cleanStartTime as string, tzIdentifier || venueZone());

    if (isNaN(shiftStartUtc.getTime())) {
        console.warn('[Timer] Invalid shift start date/time:', { shiftDate, startTime, cleanStartTime });
        return null;
    }

    const diffMs = shiftStartUtc.getTime() - now.getTime();

    if (diffMs <= 0) return 'Expired';

    const totalMinutes = Math.floor(diffMs / (1000 * 60));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    if (hours > 0) {
        return `Expires in ${hours}h ${minutes}m`;
    }
    return `Expires in ${minutes}m`;
};

/** B may withdraw while the trade is open (S6) or in manager review (S7). */
export const isWithdrawable = (offerStatus: string, swapStatus: string): boolean =>
    (offerStatus === 'SUBMITTED' && swapStatus === 'OPEN')
    || (offerStatus === 'SELECTED' && swapStatus === 'MANAGER_PENDING');

/**
 * Resolve the true offer-close moment for a swap card: shift START.
 * Timezone-correct: naive shift_date/start_time is interpreted in the shift's tz (Sydney by default)
 * via parseZonedDateTime — NEVER via `new Date(`${date}T${time}`)` which parses in the browser tz.
 * Returns isClosed (shift has started) and the formatted countdown to close (null when closed/unknown).
 */
export const getSwapClose = (
    shift: any,
    now: Date,
): { closeAt: Date | null; isClosed: boolean; timerText: string | null } => {
    const start: Date | null = shift?.start_at
        ? new Date(shift.start_at)
        : (shift?.shift_date && shift?.start_time
            ? parseZonedDateTime(shift.shift_date, shift.start_time, shift.tz_identifier ?? shiftZone(shift))
            : null);

    if (!start || isNaN(start.getTime())) {
        return { closeAt: null, isClosed: false, timerText: null };
    }

    // Swap window stays active right up to scheduled start
    const closeAt = start;
    const isClosed = now.getTime() >= closeAt.getTime();
    const timerText = isClosed ? null : formatTimeRemaining(calculateTimeRemaining(closeAt.toISOString()));

    return { closeAt, isClosed, timerText };
};
