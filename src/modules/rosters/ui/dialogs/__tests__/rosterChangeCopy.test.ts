import { describe, expect, it } from 'vitest';
import {
  describeTemplateStacking,
  describeTemplateUndo,
  formatRange,
} from '../rosterChangeCopy';
import type {
  TemplateApplicationPreview,
  TemplateUndo,
} from '../../../api/rosterSubgroups.api';

describe('formatRange', () => {
  it('shows one day once and a span as a range', () => {
    expect(formatRange('2026-12-02', '2026-12-02')).toBe('Wed 2 Dec');
    expect(formatRange('2026-12-02', '2026-12-06')).toBe('Wed 2 Dec – Sun 6 Dec');
  });
});

describe('describeTemplateStacking', () => {
  const preview = (over: Partial<TemplateApplicationPreview> = {}): TemplateApplicationPreview => ({
    fromDate: '2026-12-02', toDate: '2026-12-06', existingTemplates: [], manualShifts: 0,
    wouldCreate: 10, alreadyApplied: 0, duplicates: 0, ...over,
  });

  it('applies without asking when the days are empty', () => {
    expect(describeTemplateStacking(preview(), 'Weekend').needsConfirmation).toBe(false);
  });

  it('names what is already there and says nothing is replaced', () => {
    const s = describeTemplateStacking(preview({
      existingTemplates: [{ templateId: 't1', name: 'Weekday', shifts: 12, firstDate: '2026-12-02', lastDate: '2026-12-04', isThisTemplate: false }],
      manualShifts: 2,
      duplicates: 3,
    }), 'Weekend');
    expect(s.needsConfirmation).toBe(true);
    expect(s.lines).toEqual([
      '“Weekday” already has 12 shifts here (Wed 2 Dec – Fri 4 Dec).',
      '2 shifts were added by hand.',
      '“Weekend” adds up to 10 shifts on top. Nothing already there is replaced or removed.',
    ]);
    expect(s.warnings).toEqual(['3 new shifts duplicate one already here: same sub-group, same times, same role.']);
    expect(s.confirmLabel).toBe('Add on top');
  });

  it('asks before re-applying the same template, and says its shifts are skipped', () => {
    const s = describeTemplateStacking(preview({
      existingTemplates: [{ templateId: 't2', name: 'Weekend', shifts: 10, firstDate: '2026-12-05', lastDate: '2026-12-06', isThisTemplate: true }],
      wouldCreate: 0,
      alreadyApplied: 10,
    }), 'Weekend');
    expect(s.needsConfirmation).toBe(true);
    expect(s.lines).toContain('“Weekend” has nothing new to add on these days.');
    expect(s.lines).toContain('10 of its shifts are already here from an earlier apply and will be skipped.');
  });
});

describe('describeTemplateUndo', () => {
  const undo = (over: Partial<TemplateUndo> = {}): TemplateUndo => ({
    batchId: 'b', templateId: 't', startDate: '2026-12-02', endDate: '2026-12-06',
    shiftsDeleted: 8, assigned: 0, published: 0, shiftsKept: 0, ...over,
  });

  it('removes only this application, and says other sources are untouched', () => {
    const s = describeTemplateUndo(undo({ shiftsKept: 2 }));
    expect(s.lines).toEqual([
      'Removes the 8 shifts this application created (Wed 2 Dec – Sun 6 Dec), and any sub-groups that leaves empty.',
      'Shifts from other templates and shifts added by hand are not touched.',
      '2 shifts have already started and stay.',
    ]);
    expect(s.confirmLabel).toBe('Remove 8 shifts');
  });

  it('needs an acknowledgement when assigned shifts would go', () => {
    expect(describeTemplateUndo(undo({ assigned: 1 })).needsAcknowledgement).toBe(true);
  });

  it('blocks when every shift has already started', () => {
    const s = describeTemplateUndo(undo({ shiftsDeleted: 0, shiftsKept: 8 }));
    expect(s.blocked).toBe('There is nothing left to remove from this application.');
    expect(s.lines).toEqual(['All 8 shifts from this application have already started, so they stay.']);
  });
});
