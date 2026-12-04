/**
 * Picking a bid winner. sm_select_bid_winner reports a refusal in the response
 * body ({ success: false, error }), not as a PostgREST error, so a caller that
 * only checks `error` tells the manager "Shift Assigned" while the shift is
 * still open for bidding. selectBidWinner must turn a refusal into a rejection.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/platform/supabase/client', () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

import { biddingApi } from '../bidding.api';

beforeEach(() => rpc.mockReset());

describe('biddingApi.selectBidWinner', () => {
    it('resolves when the database assigns the winner', async () => {
        rpc.mockResolvedValue({ data: { success: true, version: '4' }, error: null });

        await expect(biddingApi.selectBidWinner('shift-1', 'emp-1')).resolves.toBeUndefined();
        expect(rpc).toHaveBeenCalledWith('sm_select_bid_winner', { p_shift_id: 'shift-1', p_winner_id: 'emp-1' });
    });

    it('rejects when the database refuses the pick, so the UI cannot report success', async () => {
        rpc.mockResolvedValue({ data: { success: false, error: 'WINNER_NOT_PENDING' }, error: null });

        await expect(biddingApi.selectBidWinner('shift-1', 'emp-1'))
            .rejects.toMatchObject({ code: 'WINNER_NOT_PENDING', message: expect.stringMatching(/no longer pending/i) });
    });

    it('names the rule when the gateway refuses on compliance', async () => {
        rpc.mockResolvedValue({
            data: { success: false, error: 'WRITE_REJECTED', detail: { note: 'EBA_COMPLIANCE_BREACH', rule_id: 'V8_NO_OVERLAP' } },
            error: null,
        });

        await expect(biddingApi.selectBidWinner('shift-1', 'emp-1'))
            .rejects.toMatchObject({ code: 'WRITE_REJECTED', message: expect.stringContaining('V8_NO_OVERLAP') });
    });

    it('rejects on a transport or database error', async () => {
        rpc.mockResolvedValue({ data: null, error: { message: 'connection reset' } });

        await expect(biddingApi.selectBidWinner('shift-1', 'emp-1')).rejects.toMatchObject({ message: 'connection reset' });
    });
});
