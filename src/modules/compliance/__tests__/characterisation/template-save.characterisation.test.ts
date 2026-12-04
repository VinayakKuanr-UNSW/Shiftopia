/**
 * Characterisation suite — Template save & template application.
 *
 * Pins today's verdicts (status + blocking/warning rule ids) for:
 *   - evaluateTemplateShiftShape
 *   - validateTemplateShapes
 *   - validateTemplateApplication (day-typed Sunday & multi-jurisdiction PH rules)
 */
import { describe, it, expect } from 'vitest';
import {
    evaluateTemplateShiftShape as evaluateTemplateShiftShapeWith,
    validateTemplateShapes as validateTemplateShapesWith,
    validateTemplateApplication as validateTemplateApplicationWith,
    type PlacedTemplateShift,
} from '@/modules/templates/model/templateShape';
import type { Group, TemplateShift } from '@/modules/templates/model/templates.types';
import { ICC_SEED } from '@/modules/compliance/testing';

// The template checks take the organization's rule set; these scenarios are ICC's.
const evaluateTemplateShiftShape = (s: TemplateShift) => evaluateTemplateShiftShapeWith(s, ICC_SEED);
const validateTemplateShapes = (g: Group[]) => validateTemplateShapesWith(g, ICC_SEED);
const validateTemplateApplication = (
    placed: ReadonlyArray<PlacedTemplateShift>, start: string, end: string, jurisdiction?: string,
) => validateTemplateApplicationWith(placed, start, end, ICC_SEED, jurisdiction);

function makeShift(over: Partial<TemplateShift> = {}): TemplateShift {
    return {
        id: 'ts-1',
        name: 'Floor Shift',
        roleName: 'Event Attendant',
        startTime: '09:00',
        endTime: '12:00',
        paidBreakDuration: 0,
        unpaidBreakDuration: 0,
        breakStart: null,
        breakEnd: null,
        unpaidBreaks: null,
        dayOfWeek: null,
        targetEmploymentType: 'Casual',
        targetRequiresFlexible: false,
        skills: [],
        licenses: [],
        siteTags: [],
        eventTags: [],
        sortOrder: 0,
        ...over,
    };
}

function blockingIds(hits: Array<{ rule_id: string; blocking: boolean }>) {
    return [...new Set(hits.filter(h => h.blocking).map(h => h.rule_id))].sort();
}

describe('characterisation: template save (authoring time)', () => {
    it('passes a lawful 3h casual any-day template shift', () => {
        const res = evaluateTemplateShiftShape(makeShift());
        expect(res.status).toBe('PASS');
        expect(blockingIds(res.hits)).toEqual([]);
    });

    it('blocks a 2h casual template shift', () => {
        const res = evaluateTemplateShiftShape(makeShift({ startTime: '09:00', endTime: '11:00' }));
        expect(res.status).toBe('BLOCKING');
        expect(blockingIds(res.hits)).toEqual(['SHAPE_MIN_ENGAGEMENT']);
    });

    it('blocks a 3h casual shift explicitly authored for Sunday (dayOfWeek = 0)', () => {
        const res = evaluateTemplateShiftShape(makeShift({ dayOfWeek: 0 }));
        expect(res.status).toBe('BLOCKING');
        expect(blockingIds(res.hits)).toEqual(['SHAPE_MIN_ENGAGEMENT']);
    });

    it('passes a Security template shift with paid meal break window and 0 unpaid break', () => {
        const res = evaluateTemplateShiftShape(
            makeShift({
                roleName: 'Security Officer',
                startTime: '09:00',
                endTime: '17:00',
                unpaidBreakDuration: 0,
                paidBreakDuration: 30,
                breakStart: '13:00',
                breakEnd: '13:30',
            }),
        );
        expect(res.status).toBe('PASS');
        expect(blockingIds(res.hits)).toEqual([]);
    });

    it('validateTemplateShapes reports every blocking shift across groups', () => {
        const groups: Group[] = [
            {
                id: 'g1',
                name: 'Convention',
                subGroups: [
                    {
                        id: 'sg1',
                        name: 'General',
                        shifts: [
                            makeShift({ id: 'ok', startTime: '09:00', endTime: '12:00' }),
                            makeShift({ id: 'bad-short', startTime: '09:00', endTime: '10:30' }),
                            makeShift({
                                id: 'bad-ft',
                                startTime: '09:00',
                                endTime: '16:30',
                                unpaidBreakDuration: 30,
                                breakStart: '13:00',
                                breakEnd: '13:30',
                                paidBreakDuration: 15,
                                targetEmploymentType: 'FT',
                            }),
                        ],
                    },
                ],
            } as unknown as Group,
        ];

        const failures = validateTemplateShapes(groups);
        expect(failures).toHaveLength(2);
        expect(blockingIds(failures[0].hits)).toEqual(['SHAPE_MIN_ENGAGEMENT']);
        expect(blockingIds(failures[1].hits)).toEqual(['SHAPE_FT_MIN_DAY']);
    });
});

describe('characterisation: template application (calendar-aware)', () => {
    const placedAnyDay3h: PlacedTemplateShift[] = [
        {
            groupName: 'Convention',
            subGroupName: 'General',
            shift: makeShift({ startTime: '09:00', endTime: '12:00', dayOfWeek: null }),
        },
    ];

    it('blocks a 3h any-day casual shift when applied across NSW Christmas Day', () => {
        const failures = validateTemplateApplication(placedAnyDay3h, '2026-12-24', '2026-12-25', 'AU-NSW');
        expect(failures).toHaveLength(1);
        expect(failures[0].date).toBe('2026-12-25');
        expect(failures[0].dayType).toBe('public holiday');
        expect(blockingIds(failures[0].hits)).toEqual([
            'SHAPE_MIN_ENGAGEMENT',
            'SHAPE_MIN_ENGAGEMENT_PH',
        ]);
    });

    it('honours jurisdiction: Ekka blocks in AU-QLD-BNE and passes in AU-NSW', () => {
        const bne = validateTemplateApplication(placedAnyDay3h, '2026-08-12', '2026-08-12', 'AU-QLD-BNE');
        const nsw = validateTemplateApplication(placedAnyDay3h, '2026-08-12', '2026-08-12', 'AU-NSW');
        expect(bne).toHaveLength(1);
        expect(blockingIds(bne[0].hits)).toEqual(['SHAPE_MIN_ENGAGEMENT', 'SHAPE_MIN_ENGAGEMENT_PH']);
        expect(nsw).toHaveLength(0);
    });

    it('blocks a 3h any-day casual shift on Sunday', () => {
        const failures = validateTemplateApplication(placedAnyDay3h, '2026-11-08', '2026-11-08', 'AU-NSW');
        expect(failures).toHaveLength(1);
        expect(failures[0].dayType).toBe('Sunday');
        expect(blockingIds(failures[0].hits)).toEqual(['SHAPE_MIN_ENGAGEMENT']);
    });
});
