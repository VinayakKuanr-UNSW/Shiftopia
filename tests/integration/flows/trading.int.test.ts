/**
 * Trading FSM invariants (docs/design/shift-trading/01-trading-fsm.md). Runs each
 * supabase/tests/trading_t*.sql after trading_fixture.sql in one session
 * (BEGIN … ROLLBACK) and compares its result NOTICE — the outcome its header
 * documents. The fixture builds its own employees and shifts, so these run on
 * any database; on dev they used to SKIP for want of data (flag #22).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { stack } from '../support/clients';
import { resetFixtures, sqlFilesNotices } from '../support/stack';

const FIXTURE = 'supabase/tests/trading_fixture.sql';

const CASES: ReadonlyArray<readonly [name: string, expected: string]> = [
    ['trading_t1_offer_integrity',
        'post-S3 INVALID_STATE; offer ok; second-offer OFFER_EXISTS; drop-held TRADE_IN_PROGRESS; '
        + 'post-held TRADE_IN_PROGRESS; offer-held SHIFT_ALREADY_OFFERED; decline ok; held-after-decline false; '
        + 'reoffer ok; withdraw ok; held-after-withdraw false; direct-insert REFUSED; giveaway REFUSED'],
    ['trading_t2_lifecycle',
        'target-from-offer true; other-offer REJECTED; other-held false; both S7 true; expiry-least true; '
        + 'reject REJECTED/REJECTED; reject-held false; repost ok; withdraw-S7 CANCELLED/WITHDRAWN; '
        + 'withdraw-states S4/S4; cancel-S7 CANCELLED/CANCELLED; cancel-held false; '
        + 'expire EXPIRED S4/S4; lapse EXPIRED/OPEN; approve APPROVED/ACCEPTED; swapped true; approve-held false'],
    ['trading_t3_cascades',
        'unpublish-offered CANCELLED/OPEN; cancel-requester CANCELLED S4; delete-target A=S4; '
        + 'unpublish-requester CANCELLED/CANCELLED; leave-offerer CANCELLED/OPEN'],
    ['trading_t4_published_frozen',
        'time REFUSED; notes REFUSED; order REFUSED; date REFUSED; reassign REFUSED; drop ok; fill ok; '
        + 'unpublish-then-edit ok; legal edit S1,S2; legal assign S1,S2,S5'],
    ['trading_t5_hardening',
        'ST-091 insert REFUSED update REFUSED delete REFUSED; ST-018 TRADE_IN_PROGRESS; ST-014 COMPLIANCE_REQUIRED; '
        + 'ST-035 FORBIDDEN; ST-034 OFFER_NOT_FOUND; ST-033 FORBIDDEN; ST-019 TRADE_IN_PROGRESS; ST-030 SWAP_NOT_OPEN; '
        + 'ST-031 OFFER_NOT_SUBMITTED; ST-059 MANAGER_PENDING; ST-100 TIME_LOCKED; ST-102 SWAP_NOT_OPEN; '
        + 'ST-032 OFFER_NOT_WITHDRAWABLE; ST-090 NoTrade/NoTrade'],
    ['trading_t6_casual_only',
        'post-PT CASUAL_ONLY; post-casual ok; offer-PT CASUAL_ONLY; offer-casual ok'],
];

beforeAll(() => resetFixtures(stack().dbContainer));

describe('trading FSM (SQL harnesses)', () => {
    it.each(CASES)('%s reports its documented outcome', (name, expected) => {
        const notices = sqlFilesNotices(stack().dbContainer, [FIXTURE, `supabase/tests/${name}.sql`]);
        // The harness's result is its LAST notice; functions it calls may raise their own first.
        expect(notices.at(-1)?.trimEnd()).toBe(expected);
    });
});
