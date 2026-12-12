import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PlannerShiftTile } from '../PlannerShiftTile';
import type { Shift } from '../../../domain/shift.entity';

const shift = (over: Partial<Shift> = {}) => ({
    id: 's1',
    shift_date: '2026-12-20',
    start_time: '09:00:00',
    end_time: '17:00:00',
    lifecycle_status: 'Draft',
    assignment_status: 'unassigned',
    roles: { id: 'r1', name: 'Bartender' },
    ...over,
}) as Shift;

describe('PlannerShiftTile', () => {
    it('shows the range, the role and who holds the shift', () => {
        const { rerender } = render(<PlannerShiftTile shift={shift()} />);
        expect(screen.getByText('09:00 - 17:00')).toBeInTheDocument();
        expect(screen.getByText('Bartender')).toBeInTheDocument();
        expect(screen.getByText('Unassigned')).toBeInTheDocument();

        rerender(<PlannerShiftTile shift={shift({ assigned_employee_id: 'e1', employeeName: 'Sam Lee' } as Partial<Shift>)} />);
        expect(screen.getByText('Sam Lee')).toBeInTheDocument();
    });

    // The old row put a "Shift actions" button on every unlocked tile without a
    // menu (bulk mode, Roles mode): a focusable control that did nothing.
    it('renders no actions button when the caller gives it no menu', () => {
        render(<PlannerShiftTile shift={shift()} onClick={vi.fn()} />);
        expect(screen.queryByRole('button', { name: /shift actions/i })).not.toBeInTheDocument();
    });

    it('opens its menu without also activating the tile, and never nests a button in a button', async () => {
        const user = userEvent.setup();
        const onClick = vi.fn();
        const onMenu = vi.fn();
        render(
            <PlannerShiftTile
                shift={shift()}
                onClick={onClick}
                headerAction={<button type="button" aria-label="Shift actions" onClick={onMenu} />}
            />,
        );

        const menu = screen.getByRole('button', { name: /shift actions/i });
        expect(menu.parentElement?.closest('button')).toBeNull();

        await user.click(menu);
        expect(onMenu).toHaveBeenCalledTimes(1);
        expect(onClick).not.toHaveBeenCalled();

        await user.click(screen.getByText('Bartender'));
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('ignores clicks on a past or locked tile', async () => {
        const user = userEvent.setup();
        const onClick = vi.fn();
        const { rerender } = render(<PlannerShiftTile shift={shift()} isPast onClick={onClick} />);
        await user.click(screen.getByText('Bartender'));

        rerender(<PlannerShiftTile shift={shift()} isLocked onClick={onClick} />);
        await user.click(screen.getByText('Bartender'));

        expect(onClick).not.toHaveBeenCalled();
    });

    it('names a cut-off role on hover', () => {
        render(<PlannerShiftTile shift={shift({ roles: { id: 'r1', name: 'Senior Bartender Supervisor' } } as Partial<Shift>)} />);
        expect(screen.getByText('Senior Bartender Supervisor')).toHaveAttribute('title', 'Senior Bartender Supervisor');
    });
});
