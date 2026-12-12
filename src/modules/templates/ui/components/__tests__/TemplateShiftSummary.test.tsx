// src/modules/templates/ui/components/__tests__/TemplateShiftSummary.test.tsx

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TemplateShiftSummary from '../TemplateShiftSummary';
import { TemplateShift } from '@/modules/templates/model/templates.types';

// No QueryClientProvider on purpose: the card used to call useSkills() and
// useLicenses() and throw the results away, subscribing every card to two
// queries. Rendering bare proves it no longer touches React Query.

describe('TemplateShiftSummary', () => {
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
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
      <TemplateShiftSummary
        shift={{ ...mockShift, targetEmploymentType: null }}
        isReadOnly={false}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    expect(screen.queryByText('Full-Time')).not.toBeInTheDocument();
    expect(screen.getByText('Employment type not set')).toBeInTheDocument();
  });
  // Regression: the old row spelled its light-theme text colour as a copy of the
  // dark one (`text-slate-100 dark:text-slate-100`), so on the light theme the
  // role was invisible. The summary card takes its text colours from the theme.
  it('gives the role, time and employment text no dark-only colour', () => {
    const paleOnLight = (el: HTMLElement | null): string[] => {
      const found: string[] = [];
      for (let node = el; node; node = node.parentElement) {
        found.push(...Array.from(node.classList).filter((c) => /^text-(slate|white|gray)-(50|100|200|300)$/.test(c)));
      }
      return found;
    };

    render(<TemplateShiftSummary shift={mockShift} isReadOnly={false} onEdit={vi.fn()} onDelete={vi.fn()} />);

    expect(paleOnLight(screen.getByText('Team Leader'))).toEqual([]);
    expect(paleOnLight(screen.getByText('05:30 - 16:30'))).toEqual([]);
    expect(paleOnLight(screen.getByText('Full-Time'))).toEqual([]);
  });

  // The menu sits inside the card, which edits on click: choosing Delete must
  // delete, not also open the editor.
  it('runs a menu action without also activating the card', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<TemplateShiftSummary shift={mockShift} isReadOnly={false} onEdit={onEdit} onDelete={onDelete} />);

    await user.click(screen.getByRole('button', { name: /actions for/i }));
    await user.click(await screen.findByRole('menuitem', { name: /delete shift/i }));

    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('opens the shift on click, and shows no menu when read-only', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(<TemplateShiftSummary shift={mockShift} isReadOnly onEdit={onEdit} onDelete={vi.fn()} />);

    expect(screen.queryByRole('button', { name: /actions for/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /team leader/i }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
