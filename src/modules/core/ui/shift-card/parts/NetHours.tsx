import React from 'react';
import { formatHours, formatMins } from './format';

interface NetHoursProps {
    minutes: number;
    /** `hours`: "7.5h" (summary cards). `hm`: "7h 30m" (the timecard). */
    format?: 'hours' | 'hm';
    /** Decimal places for `hours`. */
    decimals?: number;
}

/** A length of time as a card prints it. Text only; the card styles it. */
export const NetHours: React.FC<NetHoursProps> = ({ minutes, format = 'hours', decimals }) => (
    <>{format === 'hm' ? formatMins(minutes) : formatHours(minutes, decimals)}</>
);
