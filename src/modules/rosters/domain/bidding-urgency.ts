/**
 * Time-to-start and "on bidding" helpers. There is no urgency tier: bids, swaps
 * and drops stay open until the shift starts.
 *
 * "On bidding" is any bidding_status other than 'not_on_bidding' and 'bidding_closed_no_winner'.
 */

import { parseZonedDateTime } from '@/modules/core/lib/date.utils';
import { venueZone } from '@/modules/core/lib/venue';

/**
 * Returns milliseconds until shift start. Negative if shift has already started.
 *
 * The naive `${shiftDate}T${startTime}` string carries no UTC offset, so
 * `new Date(...)` would interpret it in the BROWSER's local timezone — wrong on
 * any non-Sydney machine. We instead resolve the wall-clock shift start in the
 * roster's timezone (Sydney by default) so TTS is tz-independent.
 * `tz` may be overridden for multi-region rosters. Parse failures are treated
 * as far-future (Infinity) so a bad row never spuriously locks a shift.
 */
export function computeTTS(shiftDate: string, startTime: string, tz: string = venueZone()): number {
  try {
    const start = parseZonedDateTime(shiftDate, startTime, tz); // interprets wall-clock in `tz`
    return start.getTime() - Date.now();
  } catch {
    return Infinity; // treat parse errors as far-future
  }
}

/**
 * Returns true if a shift row is currently in an active bidding state.
 */
export function isOnBidding(biddingStatus: string): boolean {
  return biddingStatus !== 'not_on_bidding' && biddingStatus !== 'bidding_closed_no_winner';
}
