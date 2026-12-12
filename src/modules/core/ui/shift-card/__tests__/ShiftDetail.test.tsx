import { describe, expect, it, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ShiftDetail } from '../ShiftDetail';
import { useShiftGroupStore } from '@/modules/shift-groups/state/shiftGroupStore';

function renderCard(props: Record<string, unknown> = {}) {
  return render(
    <ShiftDetail
      organization="ICC Sydney"
      department="Event Delivery"
      subDepartment="Set-up"
      group="Theatre"
      subGroup="AM Set"
      role="Team Leader"
      shiftDate="Thu, Aug 20, 2026"
      startTime="05:30"
      endTime="16:30"
      paidBreak={0}
      unpaidBreak={30}
      {...props}
    />,
  );
}

/** The value rendered under a given label in the identity grid. */
function cellValue(label: string) {
  const dt = screen.getByText(label);
  return dt.parentElement?.querySelector('dd')?.textContent?.trim();
}

describe('ShiftDetail — identity grid', () => {
  it('renders seven cells in a fixed order, the lone last one spanning its row', () => {
    renderCard({ employeeName: 'Kurry Admin' });

    expect(
      screen.getAllByRole('term').map((t) => t.textContent?.trim()),
    ).toEqual([
      'Org', 'Dept', 'Sub-Dept',
      'Group', 'Sub-Group', 'Role',
      'Employee',
    ]);
    expect(screen.getByText('Employee').parentElement?.className).toContain('col-span-3');

    expect(cellValue('Org')).toBe('ICC Sydney');
    expect(cellValue('Dept')).toBe('Event Delivery');
    expect(cellValue('Sub-Dept')).toBe('Set-up');
    expect(cellValue('Group')).toBe('Theatre');
    expect(cellValue('Sub-Group')).toBe('AM Set');
    expect(cellValue('Role')).toBe('Team Leader');
    expect(cellValue('Employee')).toBe('Kurry Admin');
  });

  it('leads with the identity grid: no heading, no old segmented box', () => {
    renderCard({ employeeName: 'Kurry Admin' });

    expect(screen.queryByRole('heading', { name: 'Team Leader' })).not.toBeInTheDocument();
    expect(screen.queryByText('DATES')).not.toBeInTheDocument();
    expect(screen.queryByText('TIMESHEET STATUS')).not.toBeInTheDocument();
  });

  it('says Unassigned — not a dash — when nobody holds the shift', () => {
    // An unfilled shift is a real state, not a missing value. The em-dash is
    // for facts the caller had nothing to say about.
    renderCard({
      employeeName: undefined,
      shiftData: { assigned_employee_id: null },
    });

    expect(cellValue('Employee')).toBe('Unassigned');
  });

  it('does not claim Unassigned when the caller simply never said', () => {
    // The swap pickers select no profile at all, so they know nothing about
    // who holds the shift — and asserting "Unassigned" there would be the same
    // lie the offers inbox used to tell its own recipient.
    renderCard({ employeeName: undefined, shiftData: {} });

    expect(cellValue('Employee')).toBe('—Not set');
  });

  it('shows no pay anywhere — pay is shown in Gross Pay alone', () => {
    // Even a caller still passing the old pay props gets no figure: the card
    // has no pay props, cells or lines any more (decision 2026-10-09).
    const legacyPay = {
      estimatedPay: '$412.50',
      estimatedPayBreakdown: [{ description: 'Ordinary', hours: 7.5, amount: 412.5 }],
      billablePay: '$398.20',
      actualPay: '$401.00',
    };
    const { container } = renderCard({
      sectionLayout: 'columns',
      clockIn: '05:28',
      clockOut: '16:31',
      ...legacyPay,
    } as Record<string, unknown>);

    expect(container.textContent).not.toMatch(/\$\d/);
    expect(container.textContent).not.toMatch(/(Sched\.|Est\.|Billable|Actual) Pay/);
    expect(screen.queryByRole('button', { name: /rate breakdown/i })).toBeNull();
  });

  it('falls back to shiftData for facts the caller did not spell out', () => {
    // Adoption on a new surface should be one boolean, not six prop rewrites.
    render(
      <ShiftDetail
        organization=""
        department=""
        role=""
        shiftDate="Thu, Aug 20, 2026"
        startTime="05:30"
        endTime="16:30"
        paidBreak={0}
        unpaidBreak={30}
        shiftData={{
          organizations: { name: 'ICC Sydney' },
          departments: { name: 'Event Delivery' },
          sub_departments: { name: 'Set-up' },
          group_type: 'theatre',
          sub_group_name: 'AM Set',
          roles: { name: 'Team Leader' },
        }}
      />,
    );

    expect(cellValue('Org')).toBe('ICC Sydney');
    expect(cellValue('Sub-Dept')).toBe('Set-up');
    expect(cellValue('Sub-Group')).toBe('AM Set');
    expect(cellValue('Role')).toBe('Team Leader');
  });

  afterEach(() => {
    useShiftGroupStore.getState().setGroups([]);
  });

  it('resolves Group and Sub-Group from live shift_subgroup / shiftGroupStore without fixed display maps', () => {
    const grpId = '33333333-3333-4333-8333-333333333333';
    useShiftGroupStore.getState().setGroups([
      {
        id: grpId,
        organizationId: 'org-1',
        name: 'Harbour Terrace',
        color: 'teal',
        sortOrder: 10,
        systemKey: null,
        archivedAt: null,
      },
    ]);

    renderCard({
      group: undefined,
      subGroup: undefined,
      shiftData: {
        subgroup_id: '44444444-4444-4444-8444-444444444444',
        shift_subgroup: {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Sunset Bar',
          group_id: grpId,
          shift_groups: { id: grpId, name: 'Old Name', color: 'blue' },
        },
      },
    });

    expect(cellValue('Group')).toBe('Harbour Terrace');
    expect(cellValue('Sub-Group')).toBe('Sunset Bar');
  });

  it('renders a dash with a spoken fallback for a missing value', () => {
    renderCard({ subGroup: '  ', group: '' });

    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Not set').length).toBeGreaterThanOrEqual(1);
  });

  it('renders only the named cells, in the order given', () => {
    // The roster drill-down states its org → sub-group scope once in the panel
    // header, so its cards carry only what differs between them.
    renderCard({
      identityFields: ['role', 'employee'],
      employeeName: 'Kurry Admin',
    });

    expect(
      screen.getAllByRole('term').map((t) => t.textContent?.trim()),
    ).toEqual(['Role', 'Employee']);
    expect(screen.queryByText('Org')).not.toBeInTheDocument();
    expect(screen.queryByText('Sub-Group')).not.toBeInTheDocument();
  });

  it('lays four cells out as 2×2 rather than leaving a ragged row', () => {
    const { container } = renderCard({
      identityFields: ['org', 'dept', 'role', 'employee'],
    });

    expect(container.querySelector('.grid-cols-2')).not.toBeNull();
    expect(container.querySelector('.grid-cols-3')).toBeNull();
  });

  it('marks each collapsible section as an expandable control', () => {
    renderCard({});

    const scheduled = screen.getByRole('button', { name: /scheduled/i });
    expect(scheduled).toHaveAttribute('aria-expanded');
    const panelId = scheduled.getAttribute('aria-controls');
    expect(panelId).toBeTruthy();

    const expanded = scheduled.getAttribute('aria-expanded') === 'true';
    expect(!!document.getElementById(panelId!)).toBe(expanded);
  });

  it('does not draw a border when embedded flat', () => {
    // `.dept-card-glass-base` sets `border` with !important and the group class
    // colours it, so a flat card used to show a coloured hairline tracking its
    // own radius inside the container's. The override class must be present.
    const { container } = renderCard({ isFlat: true });

    const card = container.firstElementChild as HTMLElement;
    expect(card.className).toContain('dept-card-glass-flat');
    expect(card.className).not.toMatch(/\bborder-border\//);
  });

});

describe('ShiftDetail — columns layout (Office expand dialog)', () => {
  const columns = () => renderCard({
    sectionLayout: 'columns',
    openSections: [],
  });

  it('opens every section and offers no toggle, whatever the defaults say', () => {
    const { container } = columns();
    expect(container.querySelectorAll('[aria-expanded]')).toHaveLength(0);
    for (const name of ['scheduled', 'actual', 'payroll', 'variance']) {
      expect(container.querySelector(`[role="region"][id$="-${name}"]`)).not.toBeNull();
    }
  });

  it('three equal panes in a row, Variance full width beneath', () => {
    const { container } = columns();
    const grid = container.querySelector('[role="region"][id$="-scheduled"]')!.parentElement!.parentElement!;
    expect(grid.className).toContain('sm:grid-cols-3');
    const panes = Array.from(grid.children) as HTMLElement[];
    expect(panes).toHaveLength(4);
    for (const pane of panes.slice(0, 3)) expect(pane.className).toContain('h-full');
    expect(panes[3].className).toContain('sm:col-span-3');
    expect(within(panes[3]).getByText('Variance')).toBeInTheDocument();
  });

  it('the stacked layout is unchanged: toggles', () => {
    const { container } = renderCard({ openSections: ['actual'] });
    expect(container.querySelectorAll('button[aria-expanded]').length).toBeGreaterThanOrEqual(4);
  });
});

describe('ShiftDetail — the date', () => {
  it('names the day in the Scheduled header, so a collapsed card still says when', () => {
    // Every identity-grid card (offers, bids, swaps, timesheets) used to show
    // no date at all: only the old segmented box printed it.
    renderCard({ shiftDate: '2026-08-20' });

    const header = screen.getByRole('button', { name: /scheduled/i });
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(within(header).getByText('Thu, Aug 20, 2026')).toBeInTheDocument();
  });
});

describe('ShiftDetail — sections', () => {
  it('shows only the panes named, opening the ones asked', () => {
    // The bids cards: Scheduled alone, open.
    renderCard({ sections: ['scheduled'], openSections: ['scheduled'] });

    expect(screen.getByRole('button', { name: /scheduled/i })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByText('Actual')).not.toBeInTheDocument();
    expect(screen.queryByText('Payroll')).not.toBeInTheDocument();
    expect(screen.queryByText('Variance')).not.toBeInTheDocument();
  });
});

describe('ShiftDetail — clicking the card', () => {
  it('a click on the card body calls onClick', () => {
    const onClick = vi.fn();
    renderCard({ onClick });

    fireEvent.click(screen.getByText('Team Leader'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a section toggle opens its section and is not a card click', () => {
    const onClick = vi.fn();
    renderCard({ onClick });

    // The card itself is a button too, named by all its text: match the toggle's own name.
    const scheduled = screen.getByRole('button', { name: /^Scheduled/ });
    fireEvent.click(scheduled);
    expect(scheduled).toHaveAttribute('aria-expanded', 'true');
    expect(onClick).not.toHaveBeenCalled();
  });

  it('a control in a slot is that control, not a card click', () => {
    const onClick = vi.fn();
    const onAction = vi.fn();
    renderCard({ onClick, footerActions: <button type="button" onClick={onAction}>Accept</button> });

    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('Enter on the focused card opens it; a card without onClick is not a button', () => {
    const onClick = vi.fn();
    const { container, unmount } = renderCard({ onClick });
    const card = container.firstElementChild as HTMLElement;
    expect(card).toHaveAttribute('role', 'button');
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(1);
    unmount();

    const plain = renderCard().container.firstElementChild as HTMLElement;
    expect(plain).not.toHaveAttribute('role');
    expect(plain).not.toHaveAttribute('tabindex');
  });
});

describe('ShiftDetail — the pay floor (#69)', () => {
  it('states the paid amount; Net stays the worked time', () => {
    renderCard({
      startTime: '10:00',
      endTime: '12:00',
      unpaidBreak: 0,
      clockIn: '10:00',
      clockOut: '12:00',
      wasToppedUpToMinEngagement: true,
      requiredEngagementMinutes: 180,
      openSections: ['payroll'],
      shiftData: { actual_end: '2026-08-20T02:00:00Z' },
    });

    expect(screen.getByText('Topped up to 3h')).toBeInTheDocument();
    expect(screen.queryByText(/Topped Up to Min/)).not.toBeInTheDocument();
    const payroll = document.querySelector('[role="region"][id$="-payroll"]') as HTMLElement;
    expect(payroll.textContent).toContain('Net: 2h');
  });
});
