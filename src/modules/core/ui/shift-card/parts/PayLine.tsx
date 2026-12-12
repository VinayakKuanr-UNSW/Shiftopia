import React from 'react';
import { fmtToil } from '@/modules/toil/domain/toil-rules';
import { formatHours, formatMins, grossMinutes } from './format';

/** "Topped up to 3h": the paid amount, when the minimum is known. Net above it stays the worked time (#69). */
export const toppedUpText = (requiredMinutes?: number | null): string =>
    requiredMinutes ? `Topped up to ${formatMins(requiredMinutes)}` : 'Topped up to min';

interface PayLineProps {
    start?: string | null;
    end?: string | null;
    unpaidBreak: number;
    /** False while the side has no times yet (a shift not clocked): both values read "--". */
    available?: boolean;
}

/**
 * "Gross: 8h · Net: 7h 30m" for one side of the timecard (scheduled, actual or
 * billable), each derived from that side's own times so two sides never agree
 * by sharing a value.
 */
export const PayLine: React.FC<PayLineProps> = ({ start, end, unpaidBreak, available = true }) => {
    if (!available) return <>Gross: -- · Net: --</>;
    const gross = grossMinutes(start, end);
    return <>Gross: {formatMins(gross)} · Net: {formatMins(Math.max(0, (gross || 0) - unpaidBreak))}</>;
};

const PAY_BADGE = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold font-mono tracking-tight uppercase border w-fit';

interface PayFloorBadgesProps {
    wasToppedUp?: boolean;
    /** The EBA minimum (minutes) that applied. */
    requiredMinutes?: number | null;
    /** Time in lieu the day earned, in minutes. */
    toilMinutes?: number;
}

/** The pay adjustments under the billable line: topped up to the EBA minimum, TOIL banked. */
export const PayFloorBadges: React.FC<PayFloorBadgesProps> = ({ wasToppedUp, requiredMinutes, toilMinutes }) => (
    <>
        {wasToppedUp && (
            <div
                className={PAY_BADGE}
                style={{ color: '#0891B2', backgroundColor: '#0891B210', borderColor: '#0891B220' }}
                title={`Clocked hours were below the EBA minimum engagement${requiredMinutes ? ` (${formatHours(requiredMinutes)})` : ''} — pay was automatically topped up to the guaranteed minimum.`}
            >
                {toppedUpText(requiredMinutes)}
            </div>
        )}
        {(toilMinutes ?? 0) > 0 && (
            <div
                className={`${PAY_BADGE} text-emerald-700 bg-emerald-500/10 border-emerald-500/20 dark:text-emerald-300`}
                title="Billable time over 7.6h on this day, banked as time in lieu (salaried contract). Weekly top-ups are in the TOIL ledger."
            >
                +{fmtToil(toilMinutes ?? 0)} TOIL
            </div>
        )}
    </>
);
