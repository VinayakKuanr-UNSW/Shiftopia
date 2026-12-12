// src/modules/templates/ui/components/__tests__/ShiftCard.test.tsx

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ShiftCard from '../ShiftCard';
import { TemplateShift } from '@/modules/templates/model/templates.types';

// No QueryClientProvider on purpose: the card used to call useSkills() and
// useLicenses() and throw the results away, subscribing every card to two
// queries. Rendering bare proves it no longer touches React Query.

describe('ShiftCard', () => {
  const mockShift: TemplateShift = {
    id: 'shift-1',
    name: 'Team Leader',
    roleName: 'Team Leader',
    remunerationLevel: 4,
    remunerationLevelName: 'Level 4',
    startTime: '05:30',
    endTime: '16:30',
    paidBreakDuration: 30,
    unpaidBreakDuration: 30,
    skills: [],
    licenses: [],
    siteTags: [],
    eventTags: [],
    sortOrder: 0,
    targetEmploymentType: 'FT',
  };


  // Regression: the 2026-08-17 a11y pass replaced the old icon button with an
  // aria-labelled one and deleted the <DropdownMenuTrigger asChild> wrapper with
  // it, leaving TooltipTrigger as the only wrapper. The button rendered, was
  // focusable and named — and opened nothing. Assert on the menu, not the button.
  it('opens the actions menu when the ... button is clicked', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();

    render(
      <ShiftCard
        shift={mockShift}
        isReadOnly={false}
        onEdit={onEdit}
        onDelete={vi.fn()}
        onClone={vi.fn()}
      />
    );

    const trigger = screen.getByRole('button', { name: /actions for/i });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');

    await user.click(trigger);

    const menu = await screen.findByRole('menu');
    expect(menu).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: /edit shift/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: /clone shift/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: /delete shift/i })
    ).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: /edit shift/i }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('renders role and remuneration level together on row 1', () => {
    render(
      <ShiftCard
        shift={mockShift}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText('Team Leader')).toBeInTheDocument();
    expect(screen.getByText('Level 4')).toBeInTheDocument();
  });

  it('renders timings and net hours on row 2', () => {
    render(
      <ShiftCard
        shift={mockShift}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText(/05:30 - 16:30/)).toBeInTheDocument();
    expect(screen.getByText('10.5h net')).toBeInTheDocument();
  });

  it('renders breaks on row 3', () => {
    render(
      <ShiftCard
        shift={mockShift}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText(/30m paid/i)).toBeInTheDocument();
    expect(screen.getByText(/30m unpaid/i)).toBeInTheDocument();
  });

  it('renders target employment type on row 4', () => {
    render(
      <ShiftCard
        shift={mockShift}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText('Full-Time')).toBeInTheDocument();
  });

  it('renders flexible part-time when targetRequiresFlexible is true', () => {
    const ptShift: TemplateShift = {
      ...mockShift,
      targetEmploymentType: 'PT',
      targetRequiresFlexible: true,
    };

    render(
      <ShiftCard
        shift={ptShift}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText('Flexible Part-Time')).toBeInTheDocument();
  });

  it('renders Casual for a casual template shift (never Full-Time)', () => {
    render(
      <ShiftCard
        shift={{ ...mockShift, targetEmploymentType: 'Casual' }}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.getByText('Casual')).toBeInTheDocument();
    expect(screen.queryByText('Full-Time')).not.toBeInTheDocument();
  });

  // Regression: v_template_full omitted targetEmploymentType, every shift
  // hydrated as null, and the card's `: 'Full-Time'` fallback showed FT on
  // templates that cannot hold FT rows. A missing target must be visible as
  // missing, not disguised as a real employment type.
  it('flags a missing target instead of falling back to Full-Time', () => {
    render(
      <ShiftCard
        shift={{ ...mockShift, targetEmploymentType: null }}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.queryByText('Full-Time')).not.toBeInTheDocument();
    expect(screen.getByText('Employment type not set')).toBeInTheDocument();
  });
  // Regression: the role, time and employment text spelled their light-mode
  // colour as a copy of the dark one (`text-slate-100 dark:text-slate-100`), so
  // on the light theme's near-white row the text was invisible.
  it('gives the role, time and employment text a readable light-theme colour', () => {
    const lightShade = (el: HTMLElement | null): number => {
      for (let node = el; node; node = node.parentElement) {
        const token = Array.from(node.classList).find((c) => /^text-slate-\d+$/.test(c));
        if (token) return Number(token.split('-')[2]);
      }
      throw new Error('no light-theme text colour on the element or its ancestors');
    };

    const { container } = render(
      <ShiftCard shift={mockShift} isReadOnly={false} onEdit={vi.fn()} onDelete={vi.fn()} />
    );

    expect(lightShade(container.querySelector('[title^="Team Leader"]'))).toBeGreaterThanOrEqual(500);
    expect(lightShade(screen.getByText('05:30 - 16:30'))).toBeGreaterThanOrEqual(500);
    expect(lightShade(screen.getByText('Full-Time'))).toBeGreaterThanOrEqual(500);
  });
});
