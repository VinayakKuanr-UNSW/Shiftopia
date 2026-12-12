import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MyRosterShiftSummary } from '../MyRosterShiftSummary';
import { useAuth } from '@/platform/auth/useAuth';

vi.mock('@/platform/auth/useAuth', () => ({
  useAuth: vi.fn().mockReturnValue({
    user: { id: 'test-user-1', employmentType: 'Full-Time' },
    hasPermission: vi.fn().mockReturnValue(true),
  }),
}));

describe('MyRosterShiftSummary', () => {
  const sampleShiftData = {
    shift: {
      id: 'shift-101',
      start_time: '16:30:00',
      end_time: '21:30:00',
      paid_break_minutes: 15,
      unpaid_break_minutes: 0,
      break_minutes: 15,
      remuneration_level: 3,
      roles: { name: 'TM3' },
      target_employment_type: 'FT',
    } as any,
    groupName: 'Exhibition',
    groupColor: 'green',
    subGroupName: 'Operations',
  };

  it('renders role, remuneration level, timing, net hours, breaks, and employment type', () => {
    render(<MyRosterShiftSummary shiftData={sampleShiftData} />);

    // Row 1: Role & Level
    expect(screen.getByText('TM3')).toBeInTheDocument();
    expect(screen.getByText('Level 3')).toBeInTheDocument();

    // Row 2: Timing & Net hours badge
    expect(screen.getByText(/16:30 - 21:30/)).toBeInTheDocument();
    expect(screen.getByText('5h net')).toBeInTheDocument();

    // Row 3: Paid break
    expect(screen.getByText(/15m paid/)).toBeInTheDocument();

    // Row 4: Employment type
    expect(screen.getByText('Full-Time')).toBeInTheDocument();
  });

  it('triggers onClick on click or Enter key', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(<MyRosterShiftSummary shiftData={sampleShiftData} onClick={onClick} />);

    const card = screen.getByRole('button');
    await user.click(card);
    expect(onClick).toHaveBeenCalledTimes(1);

    card.focus();
    await user.keyboard('{Enter}');
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('marks a shift held in a trade (S6/S7), and nothing otherwise', () => {
    const { rerender } = render(
      <MyRosterShiftSummary shiftData={{ ...sampleShiftData, shift: { ...sampleShiftData.shift, trading_status: 'TradeRequested' } }} />,
    );
    expect(screen.getByText('Swap requested')).toBeInTheDocument();

    rerender(
      <MyRosterShiftSummary shiftData={{ ...sampleShiftData, shift: { ...sampleShiftData.shift, trading_status: 'TradeAccepted' } }} />,
    );
    expect(screen.getByText('Swap awaiting approval')).toBeInTheDocument();

    rerender(<MyRosterShiftSummary shiftData={sampleShiftData} />);
    expect(screen.queryByText(/^Swap /)).not.toBeInTheDocument();
  });

  // A drawer shows the card for reference only: it used to announce itself as a
  // button that did nothing.
  it('is a button only when it does something', () => {
    const { rerender } = render(<MyRosterShiftSummary shiftData={sampleShiftData} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    rerender(<MyRosterShiftSummary shiftData={sampleShiftData} onClick={vi.fn()} />);
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it("falls back to the viewer's own employment type, and flags a shift naming neither", () => {
    const shift = { ...sampleShiftData.shift, target_employment_type: null };
    const { rerender } = render(<MyRosterShiftSummary shiftData={{ ...sampleShiftData, shift }} />);
    expect(screen.getByText('Full-Time')).toBeInTheDocument();

    vi.mocked(useAuth).mockReturnValue({ user: { id: 'test-user-1' } } as ReturnType<typeof useAuth>);
    rerender(<MyRosterShiftSummary shiftData={{ ...sampleShiftData, shift: { ...shift, id: 'shift-102' } }} />);
    expect(screen.queryByText('Full-Time')).not.toBeInTheDocument();
    expect(screen.getByText('Employment type not set')).toBeInTheDocument();
  });
});
