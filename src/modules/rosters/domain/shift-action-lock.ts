/**
 * Employee-facing explanations for the My Roster shift actions.
 *
 * The details dialog hides Swap/Drop for several reasons. Some are self-evident
 * (the shift has started, finished or been cancelled) and need no words. The
 * rest — a live trade, a shift offered in someone's swap, an unanswered offer,
 * being offline — left the buttons simply missing with no reason given.
 */

type TradingStatus = 'NoTrade' | 'TradeRequested' | 'TradeAccepted' | null | undefined;

/** Short chip text for a shift held in a peer trade (S6/S7), or null. */
export function tradeChipLabel(tradingStatus: TradingStatus): string | null {
  if (tradingStatus === 'TradeRequested') return 'Swap requested';
  if (tradingStatus === 'TradeAccepted') return 'Swap awaiting approval';
  return null;
}

export interface ActionLockInput {
  isOnline: boolean;
  tradingStatus: TradingStatus;
  /** An OPEN or MANAGER_PENDING swap that names this shift. */
  hasLiveSwapRequest: boolean;
  /** This shift is offered in another person's swap. */
  isOfferedInSwap: boolean;
  /** S3: offered to this employee, not yet accepted. */
  isPendingOffer: boolean;
}

/**
 * Why Swap/Drop are unavailable, for the reasons an employee could not work
 * out from the card itself. Null when there is nothing to explain.
 */
export function resolveActionLockReason(input: ActionLockInput): string | null {
  if (!input.isOnline) return 'You’re offline. Swapping and dropping need a connection.';
  if (input.isPendingOffer) return 'Accept or decline this offer first.';
  if (input.tradingStatus === 'TradeAccepted') {
    return 'This shift is in a swap waiting for manager approval. Withdraw it on My Swaps to swap or drop it.';
  }
  if (input.hasLiveSwapRequest || input.tradingStatus === 'TradeRequested') {
    return 'This shift is in a swap request. Withdraw it on My Swaps to swap or drop it.';
  }
  if (input.isOfferedInSwap) {
    return 'You’ve offered this shift in a swap. Withdraw the offer on My Swaps to swap or drop it.';
  }
  return null;
}
