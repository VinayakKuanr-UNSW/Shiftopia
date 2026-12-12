import React from 'react';
import { timeRangeText } from './format';

interface TimeRangeProps {
    start?: string | null;
    end?: string | null;
    /** ' – ' by default; the My Roster and template cards use ' - '. */
    separator?: string;
}

/** "09:00 – 17:00": a missing side reads `--:--`, a closing midnight 24:00. Text only; the card styles it. */
export const TimeRange: React.FC<TimeRangeProps> = ({ start, end, separator }) => (
    <>{timeRangeText(start, end, separator)}</>
);
