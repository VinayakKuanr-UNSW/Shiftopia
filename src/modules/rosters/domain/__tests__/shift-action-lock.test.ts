import { describe, it, expect } from 'vitest';
import { resolveActionLockReason, tradeChipLabel, type ActionLockInput } from '../shift-action-lock';

const base: ActionLockInput = {
  isOnline: true,
  tradingStatus: 'NoTrade',
  hasLiveSwapRequest: false,
  isOfferedInSwap: false,
  isPendingOffer: false,
};

describe('tradeChipLabel', () => {
  it('labels S6 and S7', () => {
    expect(tradeChipLabel('TradeRequested')).toBe('Swap requested');
    expect(tradeChipLabel('TradeAccepted')).toBe('Swap awaiting approval');
  });

  it('returns null outside a trade', () => {
    expect(tradeChipLabel('NoTrade')).toBeNull();
    expect(tradeChipLabel(null)).toBeNull();
    expect(tradeChipLabel(undefined)).toBeNull();
  });
});

describe('resolveActionLockReason', () => {
  it('returns null when nothing needs explaining', () => {
    expect(resolveActionLockReason(base)).toBeNull();
  });

  it('explains an S6 trade', () => {
    expect(resolveActionLockReason({ ...base, tradingStatus: 'TradeRequested' })).toMatch(/swap request/);
  });

  it('explains a live swap request even before trading_status catches up', () => {
    expect(resolveActionLockReason({ ...base, hasLiveSwapRequest: true })).toMatch(/swap request/);
  });

  it('explains an S7 trade as awaiting approval', () => {
    expect(resolveActionLockReason({ ...base, tradingStatus: 'TradeAccepted', hasLiveSwapRequest: true }))
      .toMatch(/manager approval/);
  });

  it('explains a shift offered in someone else’s swap', () => {
    expect(resolveActionLockReason({ ...base, isOfferedInSwap: true })).toMatch(/offered this shift/);
  });

  it('explains an unanswered offer', () => {
    expect(resolveActionLockReason({ ...base, isPendingOffer: true })).toMatch(/Accept or decline/);
  });

  it('puts offline first: nothing else can be acted on without a connection', () => {
    expect(resolveActionLockReason({ ...base, isOnline: false, tradingStatus: 'TradeRequested' }))
      .toMatch(/offline/);
  });
});
