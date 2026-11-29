/**
 * What the confirmation dialogs say, built from the dry-run counts the database
 * returns (see api/rosterSubgroups.api.ts). Pure, so each sentence is tested.
 *
 * Every summary answers the same three questions: what changes, what stays the
 * same, and whether anyone already relies on what is about to go.
 */

import { format, parseISO } from 'date-fns';
import type {
  TemplateApplicationPreview,
  TemplateUndo,
} from '../../api/rosterSubgroups.api';

export interface ChangeSummary {
  /** What will happen, in order. */
  lines: string[];
  /** Things a manager should weigh before confirming. */
  warnings: string[];
  /** Set when the action cannot go ahead; the dialog shows it instead of a confirm button. */
  blocked: string | null;
  /** Confirming requires ticking an acknowledgement (shifts staff already rely on). */
  needsAcknowledgement: boolean;
  confirmLabel: string;
}

const formatDay = (iso: string) => format(parseISO(iso), 'EEE d MMM');

export function formatRange(fromIso: string, toIso: string): string {
  return fromIso === toIso ? formatDay(fromIso) : `${formatDay(fromIso)} – ${formatDay(toIso)}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Shifts that staff already rely on: assigned to someone, or published. */
function reliedOnWarnings(assigned: number, published: number): string[] {
  const warnings: string[] = [];
  if (assigned > 0) {
    warnings.push(`${plural(assigned, 'shift is', 'shifts are')} assigned to staff. They lose ${assigned === 1 ? 'it' : 'them'} and are not notified.`);
  }
  if (published > 0) {
    warnings.push(`${plural(published, 'shift is', 'shifts are')} published, so staff can already see ${published === 1 ? 'it' : 'them'}.`);
  }
  return warnings;
}

/**
 * Applying a template adds on top of whatever is already there; nothing is
 * replaced. `needsConfirmation` is false only when the days are empty.
 */
export function describeTemplateStacking(
  p: TemplateApplicationPreview,
  templateName: string,
): ChangeSummary & { needsConfirmation: boolean } {
  const others = p.existingTemplates.filter(t => !t.isThisTemplate);
  const needsConfirmation = others.length > 0 || p.manualShifts > 0 || p.alreadyApplied > 0;
  const lines: string[] = [];

  for (const t of others) {
    lines.push(`“${t.name}” already has ${plural(t.shifts, 'shift')} here (${formatRange(t.firstDate, t.lastDate)}).`);
  }
  if (p.manualShifts > 0) {
    lines.push(`${plural(p.manualShifts, 'shift was', 'shifts were')} added by hand.`);
  }
  lines.push(
    p.wouldCreate > 0
      ? `“${templateName}” adds up to ${plural(p.wouldCreate, 'shift')} on top. Nothing already there is replaced or removed.`
      : `“${templateName}” has nothing new to add on these days.`,
  );
  if (p.alreadyApplied > 0) {
    lines.push(`${plural(p.alreadyApplied, 'of its shifts is', 'of its shifts are')} already here from an earlier apply and will be skipped.`);
  }

  const warnings: string[] = [];
  if (p.duplicates > 0) {
    warnings.push(
      `${plural(p.duplicates, 'new shift duplicates', 'new shifts duplicate')} one already here: same sub-group, same times, same role.`,
    );
  }

  return {
    lines,
    warnings,
    blocked: null,
    needsAcknowledgement: false,
    needsConfirmation,
    confirmLabel: p.wouldCreate > 0 ? 'Add on top' : 'Apply anyway',
  };
}

export function describeTemplateUndo(u: TemplateUndo): ChangeSummary {
  const range = formatRange(u.startDate, u.endDate);

  if (u.shiftsDeleted === 0) {
    return {
      lines: u.shiftsKept > 0
        ? [`All ${plural(u.shiftsKept, 'shift')} from this application have already started, so they stay.`]
        : [],
      warnings: [],
      blocked: 'There is nothing left to remove from this application.',
      needsAcknowledgement: false,
      confirmLabel: 'Undo',
    };
  }

  const lines = [
    `Removes the ${plural(u.shiftsDeleted, 'shift')} this application created (${range}), and any sub-groups that leaves empty.`,
    'Shifts from other templates and shifts added by hand are not touched.',
  ];
  if (u.shiftsKept > 0) {
    lines.push(`${plural(u.shiftsKept, 'shift has', 'shifts have')} already started and ${u.shiftsKept === 1 ? 'stays' : 'stay'}.`);
  }

  const warnings = reliedOnWarnings(u.assigned, u.published);
  return {
    lines,
    warnings,
    blocked: null,
    needsAcknowledgement: warnings.length > 0,
    confirmLabel: `Remove ${plural(u.shiftsDeleted, 'shift')}`,
  };
}
