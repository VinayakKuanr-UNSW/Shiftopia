import { describe, it, expect } from 'vitest';
import { normalizeShiftRow } from '@/modules/rosters/api/shifts.queries';
import { getLiveRuleBadges } from '@/modules/rosters/domain/shift-ui';
import {
    actualShiftToComplianceFacts,
    checkCompliance,
} from '@/modules/compliance';
import { ICC_SEED, makeSyntheticRuleSet } from '@/modules/compliance/testing';

const EMP_ID = 'emp-completion-1';

describe('Phase 4 Step 6 — completion stage (Q5 / D3) & Live Rules single mapping path', () => {
    it('feeds both Live Rules and stage completion from the same normalizeShiftRow output', () => {
        // Scheduled 09:00–17:00 (8h), actually worked 09:00–22:30 (13.5h) with a 30m break (13h net).
        const rawDbRow = {
            id: 'shift-actual-13h',
            shift_date: '2026-11-04',
            start_time: '09:00:00',
            end_time: '17:00:00',
            start_at: '2026-11-04T09:00:00+11:00',
            end_at: '2026-11-04T17:00:00+11:00',
            unpaid_break_minutes: 30,
            paid_break_minutes: 30,
            assigned_employee_id: EMP_ID,
            assignment_status: 'assigned',
            lifecycle_status: 'Completed',
            target_employment_type: 'Casual',
            timezone: 'Australia/Sydney',
            timesheets: [{
                id: 'ts-1',
                clock_in: '2026-11-04T09:00:00+11:00',
                clock_out: '2026-11-04T22:30:00+11:00',
                arrival_track: 'on_time',
                departure_track: 'late_out',
                is_no_show: false,
                timesheet_breaks: [{
                    id: 'brk-1',
                    break_seq: 1,
                    break_start: '2026-11-04T13:00:00+11:00',
                    break_end: '2026-11-04T13:30:00+11:00',
                    duration_minutes: 30,
                }],
            }],
            billables: [{
                id: 'bil-1',
                status: 'submitted',
                billable_start: null,
                billable_end: null,
                unpaid_break_minutes: null,
                unpaid_break_is_manual: false,
            }],
        };

        const normalized = normalizeShiftRow(rawDbRow);

        // Live Rules sees On Time In + Late Out from the exact normalized shift
        const live = getLiveRuleBadges(normalized);
        expect(live.arrival?.label).toBe('On Time In');
        expect(live.departure?.label).toBe('Late Out');

        // Completion stage maps the exact same normalized shift into actual ShiftFacts
        const actualFacts = actualShiftToComplianceFacts(normalized, 'Australia/Sydney');
        expect(actualFacts).not.toBeNull();
        expect(actualFacts!.startTime).toBe('09:00');
        expect(actualFacts!.endTime).toBe('22:30');
        expect(actualFacts!.unpaidBreakMinutes).toBe(30);

        // Completion reports every hit (Shape + V8) as WARNING and NEVER blocks (D3)
        const completionVerdict = checkCompliance.sync({
            stage: 'completion',
            ruleSet: ICC_SEED,
            changes: [{
                employeeId: EMP_ID,
                gains: [actualFacts!],
                loses: [],
            }],
        });
        expect(completionVerdict.status).toBe('WARNING');
        expect(completionVerdict.hits.length).toBeGreaterThan(0);
        expect(completionVerdict.hits.every(h => h.tier === 'WARNING')).toBe(true);
        const ids = completionVerdict.hits.map(h => h.ruleId);
        expect(ids).toContain('V8_MAX_DAILY_HOURS');
        expect(ids).toContain('SHAPE_MAX_DURATION');

        // Contrast: the same 13h shift at scheduling stage 'assign' is BLOCKING
        const assignVerdict = checkCompliance.sync({
            stage: 'assign',
            ruleSet: ICC_SEED,
            changes: [{
                employeeId: EMP_ID,
                gains: [actualFacts!],
                loses: [],
            }],
        });
        expect(assignVerdict.status).toBe('BLOCKING');
    });

    it('manual billable adjustments supersede raw punches, and explicit non-Sydney timezones are respected', () => {
        // Vietnam venue (+07:00): raw punch is 08:00–19:00 local (01:00Z–12:00Z);
        // manual adjustment shortens end to 16:00 local with 60m manual break.
        const rawVnRow = {
            id: 'shift-vn-1',
            shift_date: '2026-07-06',
            start_time: '08:00:00',
            end_time: '16:00:00',
            unpaid_break_minutes: 0,
            assigned_employee_id: EMP_ID,
            timezone: 'Asia/Ho_Chi_Minh',
            timesheets: [{
                id: 'ts-vn-1',
                clock_in: '2026-07-06T01:00:00Z',
                clock_out: '2026-07-06T12:00:00Z',
                is_no_show: false,
            }],
            billables: [{
                id: 'bil-vn-1',
                status: 'submitted',
                billable_start: null,
                billable_end: '16:00:00',
                unpaid_break_minutes: 60,
                unpaid_break_is_manual: true,
            }],
        };

        const normalized = normalizeShiftRow(rawVnRow);
        const facts = actualShiftToComplianceFacts(normalized, 'Asia/Ho_Chi_Minh');
        expect(facts).not.toBeNull();
        // Start came from raw clock in Asia/Ho_Chi_Minh (01:00Z -> 08:00 local, NOT Sydney 11:00!)
        expect(facts!.startTime).toBe('08:00');
        // End came from manual override
        expect(facts!.endTime).toBe('16:00');
        expect(facts!.unpaidBreakMinutes).toBe(60);
    });

    it('calendar-window caps at completion count actual hours for the past and rostered hours for the future', () => {
        const vnSet = makeSyntheticRuleSet({
            V8_OVERTIME_CAP: {
                enabled: true,
                tier: 'BLOCKING',
                citation: 'VN Labour Code 2019 Art 107',
                params: {
                    normal_daily_minutes: 480,
                    normal_weekly_minutes: 2880,
                    max_daily_overtime_minutes: 240,
                    max_daily_total_minutes: 720,
                    max_monthly_overtime_minutes: 180,
                    max_annual_overtime_minutes: 12000,
                    week_start_dow: 1,
                    requires_consent: false,
                },
            },
        });

        // Past shift (July 6): scheduled 8h, actually worked 10h (2h = 120m OT)
        const pastWorked = actualShiftToComplianceFacts(normalizeShiftRow({
            id: 's-past',
            shift_date: '2026-07-06',
            start_time: '08:00:00',
            end_time: '16:00:00',
            unpaid_break_minutes: 0,
            timezone: 'Asia/Ho_Chi_Minh',
            timesheets: [{
                id: 'ts-past',
                clock_in: '2026-07-06T01:00:00Z',
                clock_out: '2026-07-06T11:00:00Z',
                is_no_show: false,
            }],
        }), 'Asia/Ho_Chi_Minh')!;

        // Future shift (July 8): no timesheet yet -> uses rostered 10h (2h = 120m OT)
        const futureRostered = actualShiftToComplianceFacts(normalizeShiftRow({
            id: 's-future',
            shift_date: '2026-07-08',
            start_time: '08:00:00',
            end_time: '18:00:00',
            unpaid_break_minutes: 0,
            timezone: 'Asia/Ho_Chi_Minh',
        }), 'Asia/Ho_Chi_Minh')!;

        // Combined 240m OT > 180m monthly cap -> reported as WARNING (never BLOCKING)
        const verdict = checkCompliance.sync({
            stage: 'completion',
            ruleSet: vnSet,
            changes: [{
                employeeId: EMP_ID,
                gains: [pastWorked],
                loses: [],
                prefetched: {
                    existingShifts: [futureRostered],
                },
            }],
        });

        expect(verdict.status).toBe('WARNING');
        const otHit = verdict.hits.find(h => h.ruleId === 'V8_OVERTIME_CAP');
        expect(otHit).toBeDefined();
        expect(otHit?.tier).toBe('WARNING');
        expect(otHit?.citation).toBe('VN Labour Code 2019 Art 107');
    });

    it('excludes unworked no-show shifts consistently with Live Rules', () => {
        const noShowRow = normalizeShiftRow({
            id: 'shift-noshow',
            shift_date: '2025-01-10',
            start_time: '09:00:00',
            end_time: '17:00:00',
            start_at: '2025-01-10T09:00:00+11:00',
            end_at: '2025-01-10T17:00:00+11:00',
            assigned_employee_id: EMP_ID,
            assignment_status: 'assigned',
            assignment_outcome: 'no_show',
            timezone: 'Australia/Sydney',
            timesheets: [{
                id: 'ts-ns',
                clock_in: null,
                clock_out: null,
                is_no_show: true,
            }],
        });

        expect(getLiveRuleBadges(noShowRow).arrival?.label).toBe('No Show');
        expect(actualShiftToComplianceFacts(noShowRow, 'Australia/Sydney')).toBeNull();
    });
});
