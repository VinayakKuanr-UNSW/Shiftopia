/**
 * Auto-assigning one open shift. sm_auto_assign_shift walks the pending bids
 * first come, first served on the server and reports a refusal in the body
 * ({ success: false, error }), so autoAssignShift must surface both outcomes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/platform/supabase/client', () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

import { biddingApi } from '../bidding.api';

beforeEach(() => rpc.mockReset());

describe('biddingApi.autoAssignShift', () => {
    it('returns the winner the database chose', async () => {
        rpc.mockResolvedValue({ data: { success: true, winner_id: 'emp-2', tried: 2 }, error: null });

        await expect(biddingApi.autoAssignShift('shift-1')).resolves.toEqual({ assigned: true, winnerId: 'emp-2', tried: 2 });
        expect(rpc).toHaveBeenCalledWith('sm_auto_assign_shift', { p_shift_id: 'shift-1' });
    });

    it('reports a shift nobody could take as not assigned, with the reason code', async () => {
        rpc.mockResolvedValue({ data: { success: false, error: 'NO_COMPLIANT_BIDDER', tried: 3 }, error: null });

        await expect(biddingApi.autoAssignShift('shift-1'))
            .resolves.toEqual({ assigned: false, code: 'NO_COMPLIANT_BIDDER', tried: 3 });
    });

    it('rejects on a transport or database error', async () => {
        rpc.mockResolvedValue({ data: null, error: { message: 'connection reset' } });

        await expect(biddingApi.autoAssignShift('shift-1')).rejects.toMatchObject({ message: 'connection reset' });
    });
});
