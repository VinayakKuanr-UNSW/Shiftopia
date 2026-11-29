import { describe, expect, it } from 'vitest';
import type { TemplateShift } from '../templates.types';
import { generateTempId } from '../templates.types';

describe('template shift cloning property fidelity', () => {
  const sampleShift: TemplateShift = {
    id: 'orig-shift-1',
    name: 'AM Specialist',
    roleId: 'role-123',
    roleName: 'Event Setup Team Member',
    remunerationLevel: 2,
    remunerationLevelName: 'Level 2',
    startTime: '06:30',
    endTime: '14:00',
    netLength: 7,
    paidBreakDuration: 15,
    unpaidBreakDuration: 30,
    requiredStaff: 1,
    skills: ['Forklift', 'Rigging'],
    licenses: ['Driver C', 'Whitecard'],
    siteTags: ['Loading Dock', 'Hall 1'],
    eventTags: ['Major Event', 'Bump-in'],
    notes: 'Enter via loading dock 3',
    sortOrder: 0,
    dayOfWeek: 3, // Wednesday
    targetEmploymentType: 'PT',
    targetRequiresFlexible: true,
    breakStart: '12:00',
    breakEnd: '12:30',
  };

  describe('single shift cloning', () => {
    it('clones all properties faithfully and decouples arrays', () => {
      // Simulate shift cloning logic
      const { id: _unusedId, ...shiftData } = sampleShift;
      const existingShiftsCount = 3;

      const clonedShift: TemplateShift = {
        ...shiftData,
        id: generateTempId('shift'),
        name: shiftData.name || shiftData.roleName || 'New Shift',
        startTime: shiftData.startTime || '09:00',
        endTime: shiftData.endTime || '17:00',
        paidBreakDuration: shiftData.paidBreakDuration ?? 0,
        unpaidBreakDuration: shiftData.unpaidBreakDuration ?? 0,
        skills: [...(shiftData.skills || [])],
        licenses: [...(shiftData.licenses || [])],
        siteTags: [...(shiftData.siteTags || [])],
        eventTags: [...(shiftData.eventTags || [])],
        sortOrder: existingShiftsCount,
        dayOfWeek: shiftData.dayOfWeek !== undefined ? shiftData.dayOfWeek : null,
        targetEmploymentType: shiftData.targetEmploymentType ?? null,
        targetRequiresFlexible: shiftData.targetRequiresFlexible ?? false,
      };

      // ID must be fresh
      expect(clonedShift.id).not.toBe(sampleShift.id);
      expect(String(clonedShift.id)).toMatch(/^temp-shift-/);

      // Core properties must match
      expect(clonedShift.name).toBe(sampleShift.name);
      expect(clonedShift.roleId).toBe(sampleShift.roleId);
      expect(clonedShift.roleName).toBe(sampleShift.roleName);
      expect(clonedShift.remunerationLevel).toBe(sampleShift.remunerationLevel);
      expect(clonedShift.remunerationLevelName).toBe(sampleShift.remunerationLevelName);
      expect(clonedShift.startTime).toBe(sampleShift.startTime);
      expect(clonedShift.endTime).toBe(sampleShift.endTime);
      expect(clonedShift.netLength).toBe(sampleShift.netLength);
      expect(clonedShift.paidBreakDuration).toBe(sampleShift.paidBreakDuration);
      expect(clonedShift.unpaidBreakDuration).toBe(sampleShift.unpaidBreakDuration);
      expect(clonedShift.notes).toBe(sampleShift.notes);

      // Repeat / Schedule & Target Employment Type must NOT be lost or defaulted
      expect(clonedShift.dayOfWeek).toBe(3);
      expect(clonedShift.targetEmploymentType).toBe('PT');
      expect(clonedShift.targetRequiresFlexible).toBe(true);

      // Sort order must be set to the new index
      expect(clonedShift.sortOrder).toBe(existingShiftsCount);

      // Array references must be cleanly decoupled
      expect(clonedShift.skills).toEqual(sampleShift.skills);
      expect(clonedShift.skills).not.toBe(sampleShift.skills);

      expect(clonedShift.licenses).toEqual(sampleShift.licenses);
      expect(clonedShift.licenses).not.toBe(sampleShift.licenses);

      expect(clonedShift.siteTags).toEqual(sampleShift.siteTags);
      expect(clonedShift.siteTags).not.toBe(sampleShift.siteTags);

      expect(clonedShift.eventTags).toEqual(sampleShift.eventTags);
      expect(clonedShift.breakStart).toBe('12:00');
      expect(clonedShift.breakEnd).toBe('12:30');
      expect(clonedShift.eventTags).not.toBe(sampleShift.eventTags);
    });

    it('preserves Sunday (0) and wildcard (null) for dayOfWeek correctly', () => {
      const sundayShift = { ...sampleShift, dayOfWeek: 0 };
      const wildcardShift = { ...sampleShift, dayOfWeek: null };

      const clonedSunday: TemplateShift = {
        ...sundayShift,
        id: generateTempId('shift'),
        dayOfWeek: sundayShift.dayOfWeek !== undefined ? sundayShift.dayOfWeek : null,
      };
      expect(clonedSunday.dayOfWeek).toBe(0);

      const clonedWildcard: TemplateShift = {
        ...wildcardShift,
        id: generateTempId('shift'),
        dayOfWeek: wildcardShift.dayOfWeek !== undefined ? wildcardShift.dayOfWeek : null,
      };
      expect(clonedWildcard.dayOfWeek).toBeNull();
    });

    it('hydrates form day_of_week correctly for cloned wildcard shift (null)', () => {
      const clonedWildcard: TemplateShift = {
        ...sampleShift,
        id: generateTempId('shift'),
        dayOfWeek: null,
      };

      // In useShiftFormOrchestrator form hydration
      const hydratedDayOfWeek =
        (clonedWildcard as any).day_of_week !== undefined
          ? (clonedWildcard as any).day_of_week
          : clonedWildcard.dayOfWeek !== undefined
            ? clonedWildcard.dayOfWeek
            : undefined;

      expect(hydratedDayOfWeek).toBeNull();
    });

    it('resolves dayOfWeek correctly in handleShiftModalSave when editing to or from null', () => {
      // 1. User edited a shift to "Every day" (null)
      const shiftDataWithNull = { day_of_week: null };
      const editShiftWednesday = { ...sampleShift, dayOfWeek: 3 };

      const resolvedDayOfWeek1 =
        shiftDataWithNull.day_of_week !== undefined
          ? shiftDataWithNull.day_of_week
          : (shiftDataWithNull as any).dayOfWeek !== undefined
            ? (shiftDataWithNull as any).dayOfWeek
            : editShiftWednesday?.dayOfWeek !== undefined
              ? editShiftWednesday.dayOfWeek
              : null;

      expect(resolvedDayOfWeek1).toBeNull();

      // 2. User edited a shift to Sunday (0)
      const shiftDataWithSunday = { day_of_week: 0 };
      const resolvedDayOfWeek2 =
        shiftDataWithSunday.day_of_week !== undefined
          ? shiftDataWithSunday.day_of_week
          : (shiftDataWithSunday as any).dayOfWeek !== undefined
            ? (shiftDataWithSunday as any).dayOfWeek
            : editShiftWednesday?.dayOfWeek !== undefined
              ? editShiftWednesday.dayOfWeek
              : null;

      expect(resolvedDayOfWeek2).toBe(0);
    });
  });
});
