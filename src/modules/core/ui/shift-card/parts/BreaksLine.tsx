import React from 'react';
import { breakLedgerText } from './format';

interface BreaksLineProps {
    paid: number;
    unpaid: number;
    /**
     * `ledger`: "Paid 15m · Unpaid 30m (12:00–12:30)" (the timecard).
     * `split`: "15m paid + 30m unpaid", the paid side in green (My Roster's summary card).
     */
    variant: 'ledger' | 'split';
    windowStart?: string | null;
    windowEnd?: string | null;
}

/** A shift's breaks. Text, or text with toned spans; the card supplies the wrapper. */
export const BreaksLine: React.FC<BreaksLineProps> = ({ paid, unpaid, variant, windowStart, windowEnd }) => {
    if (variant === 'ledger') return <>{breakLedgerText(paid, unpaid, windowStart, windowEnd)}</>;
    return (
        <>
            {paid > 0 && <span className="text-emerald-600 dark:text-emerald-400">{paid}m paid</span>}
            {paid > 0 && unpaid > 0 && ' + '}
            {unpaid > 0 && <span>{unpaid}m unpaid</span>}
        </>
    );
};
