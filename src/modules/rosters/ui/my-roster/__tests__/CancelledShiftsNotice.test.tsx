import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CancelledShiftsNotice } from '../CancelledShiftsNotice';
import { shiftsQueries } from '@/modules/rosters/api/shifts.queries';

vi.mock('@/modules/rosters/api/shifts.queries', () => ({
  shiftsQueries: { getEmployeeCancelledShifts: vi.fn() },
}));

const getCancelled = vi.mocked(shiftsQueries.getEmployeeCancelledShifts);

function renderNotice() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CancelledShiftsNotice employeeId="11111111-1111-1111-1111-111111111111" />
    </QueryClientProvider>,
  );
}

describe('CancelledShiftsNotice', () => {
  beforeEach(() => getCancelled.mockReset());

  it('lists a cancelled shift with the manager’s reason', async () => {
    getCancelled.mockResolvedValue([{
      id: 's1', shiftDate: '2026-11-10', startTime: '09:00:00', endTime: '17:00:00',
      reason: 'Event called off', roleName: 'TM3',
    }]);
    const user = userEvent.setup();
    renderNotice();

    await user.click(await screen.findByText('1 upcoming shift was cancelled'));
    expect(screen.getByText(/Tue 10 Nov/)).toBeInTheDocument();
    expect(screen.getByText('Reason: Event called off')).toBeInTheDocument();
  });

  it('renders nothing when no shift was cancelled', async () => {
    getCancelled.mockResolvedValue([]);
    const { container } = renderNotice();
    await vi.waitFor(() => expect(getCancelled).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
