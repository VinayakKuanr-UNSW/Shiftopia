import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import MyRosterShift from '../MyRosterShift';

/**
 * A shift is a half-open range, and an end of 00:00 is the midnight that closes
 * the day. Labels show it as 24:00 (core/lib/time-window.ts), the same as
 * availability, so "18:00 - 00:00" never reads as ending at the day's start.
 */
const shift = (start_time: string, end_time: string) => ({
    id: 's1',
    shift_date: '2026-09-18',
    start_time,
    end_time,
    lifecycle_status: 'Published',
    roles: { name: 'Steward' },
}) as never;

// The range is shown in the tall Day/Week layout (height > 30); Month shows the start only.
const renderPill = (start: string, end: string) =>
    render(
        <MyRosterShift
            data={{ shift: shift(start, end), groupName: 'Theatre', groupColor: 'theatre', subGroupName: 'Stage' } as never}
            dateKey="2026-09-18"
            height={120}
        />,
    );

describe('My Roster tile time label', () => {
    it('shows a shift ending at midnight as ending at 24:00', () => {
        renderPill('18:00:00', '00:00:00');
        expect(screen.getByText('18:00 - 24:00')).toBeInTheDocument();
    });

    it('leaves an overnight end (past midnight) as the wall-clock time', () => {
        renderPill('22:00:00', '06:00:00');
        expect(screen.getByText('22:00 - 06:00')).toBeInTheDocument();
    });

    it('leaves a shift that STARTS at midnight starting at 00:00', () => {
        renderPill('00:00:00', '08:00:00');
        expect(screen.getByText('00:00 - 08:00')).toBeInTheDocument();
    });
});
