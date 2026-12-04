/**
 * MODE_FT_STANDARD — End-to-End Controller, V8 Hard Gate & Shape/V8 Parity Suite
 *
 * Grounded in ICC Sydney Enterprise Agreement 2025:
 *   - cl 12.2 / cl 35.1(a): 38 ordinary hours/week averaged over an anchored 1..4-week cycle (NET)
 *   - cl 35.1(c): minimum 7.6 net ordinary hours per shift (456 min)
 *   - cl 35.1(d): maximum 12.0 net ordinary hours per shift (720 min)
 *   - cl 35.1(e) & cl 39.1: continuous work (1 shift/day), <=20 workdays in 28, paired consecutive RDOs
 *   - cl 36.1: unpaid meal break (30..60m) deducted from ordinary hours worked
 *   - cl 40.1: minimum 10-hour rest gap between cross-day shifts
 *   - Sch 3: Security FT excluded from FT_STANDARD (belongs to FT_SECURITY)
 *   - Casual Fairness Module: strictly disabled in FT_STANDARD
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ICC_SEED } from '@/modules/compliance/testing';

// The organization's published rate cards (Phase 4): ICC Sydney's.
vi.mock('@/modules/payroll/data/ebaRates.read.api', async () => (await import('./fixtures/iccRateCards')).iccRateCardsModule);
vi.mock('@/modules/scheduling/validation/engine/assignment-committer', () => ({
    assignmentCommitter: { commitAtomic: vi.fn(), commit: vi.fn() },
}));
vi.mock('@/modules/scheduling/audit/auditor', () => ({
    auditor: { audit: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@/modules/scheduling/optimizer/optimizer.client', () => ({
    optimizerClient: { optimize: vi.fn(), healthCheck: vi.fn() },
    OptimizerError: class OptimizerError extends Error {},
}));
vi.mock('@/modules/scheduling/data/roster-fetcher', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/modules/scheduling/data/roster-fetcher')>();
    return {
        ...original,
        rosterFetcher: {
            fetchExistingRoster:          vi.fn().mockResolvedValue(new Map()),
            fetchAvailability:            vi.fn().mockResolvedValue(new Map()),
            fetchApprovedLeave:           vi.fn().mockResolvedValue(new Map()),
            fetchPendingLeave:            vi.fn().mockResolvedValue(new Map()),
            fetchAvailabilityExceptions:  vi.fn().mockResolvedValue(new Map()),
            fetchEmployeeContractDetails: vi.fn().mockResolvedValue(new Map()),
            fetchOrdinaryHoursEnvelopes:  vi.fn().mockResolvedValue(new Map()),
            fetchOrdinaryHoursCycles:     vi.fn().mockResolvedValue(new Map()),
        },
    };
});
vi.mock('@/modules/rosters/services/fairnessLedger.service', () => ({
    fairnessLedgerService: { getStandingsWithStatus: vi.fn() },
}));

import {
    AutoSchedulerController,
    isStandardFtEmployee,
    isStandardFtShift,
    shiftNetMinutes,
} from '../auto-scheduler.controller';
import type { EmployeeMeta, ShiftMeta } from '../optimizer/solution-parser';
import { optimizerClient } from '@/modules/scheduling/optimizer/optimizer.client';
import { rosterFetcher } from '@/modules/scheduling/data/roster-fetcher';
import { fairnessLedgerService } from '@/modules/rosters/services/fairnessLedger.service';
import { checkCompliance, type ShiftFacts } from '@/modules/compliance';

const mockOptimize = optimizerClient.optimize as ReturnType<typeof vi.fn>;
const mockReadLedger = fairnessLedgerService.getStandingsWithStatus as ReturnType<typeof vi.fn>;
const mockContractDetails = rosterFetcher.fetchEmployeeContractDetails as ReturnType<typeof vi.fn>;
const mockApprovedLeave = rosterFetcher.fetchApprovedLeave as ReturnType<typeof vi.fn>;
const mockCycles = rosterFetcher.fetchOrdinaryHoursCycles as ReturnType<typeof vi.fn>;

function ftEmp(id: string, over: Partial<EmployeeMeta> = {}): EmployeeMeta {
    return {
        id,
        name: `FT ${id}`,
        contract_type: 'FT',
        employment_status: 'Full-Time',
        contracted_weekly_hours: 38,
        contracted_role_ids: ['role-ush'],
        ...over,
    };
}

function ftShift(id: string, date: string, over: Partial<ShiftMeta> = {}): ShiftMeta {
    // 09:00–17:06 (486m gross) minus 30m unpaid meal break = 456m (7.6h net).
    return {
        id,
        shift_date: date,
        start_time: '09:00',
        end_time: '17:06',
        unpaid_break_minutes: 30,
        paid_break_minutes: 15,
        role_id: 'role-ush',
        roleName: 'Customer Service Attendant (L2)',
        target_employment_type: 'FT',
        target_requires_flexible: false,
        demand_source: 'baseline',
        level: 2,
        ...over,
    };
}

describe('FT_STANDARD Layer 1 predicates & net-minute helper', () => {
    it('computes net paid minutes for general staff and keeps gross paid span for Security', () => {
        // cl 36.1: 09:00–17:06 (486m) - 30m unpaid = 456m (7.6h)
        expect(shiftNetMinutes({ start_time: '09:00', end_time: '17:06', unpaid_break_minutes: 30 })).toBe(456);
        // cl 35.1(d): 06:00–18:30 (750m) - 30m unpaid = 720m (12.0h)
        expect(shiftNetMinutes({ start_time: '06:00', end_time: '18:30', unpaid_break_minutes: 30 })).toBe(720);
        // Sch 3 §3.2(a): Security meal breaks are paid on the clock
        expect(shiftNetMinutes({ start_time: '06:00', end_time: '18:00', unpaid_break_minutes: 30 }, true)).toBe(720);
    });

    it('accepts only Standard Non-Security FT shifts in isStandardFtShift', () => {
        expect(isStandardFtShift(ftShift('s1', '2027-05-10'))).toBe(true);
        expect(isStandardFtShift(ftShift('s2', '2027-05-10', { target_employment_type: null }))).toBe(true);
        expect(isStandardFtShift(ftShift('s3', '2027-05-10', { target_employment_type: 'PT' }))).toBe(false);
        expect(isStandardFtShift(ftShift('s4', '2027-05-10', { target_employment_type: 'Casual' }))).toBe(false);
        expect(isStandardFtShift(ftShift('s5', '2027-05-10', { target_requires_flexible: true }))).toBe(false);
        expect(isStandardFtShift(ftShift('s6', '2027-05-10', { roleName: 'Security Officer (L3)' }))).toBe(false);
    });

    it('accepts only Standard Non-Security FT employees in isStandardFtEmployee', () => {
        expect(isStandardFtEmployee(ftEmp('ft1'))).toBe(true);
        // Contract status overrides stale profile contract_type
        expect(isStandardFtEmployee({
            id: 'ft-override', name: 'Override', contract_type: 'CASUAL', employment_status: 'Full-Time',
        })).toBe(true);
        expect(isStandardFtEmployee({
            id: 'pt1', name: 'PT', contract_type: 'PT', employment_status: 'Part-Time',
        })).toBe(false);
        expect(isStandardFtEmployee({
            id: 'fpt1', name: 'FPT', contract_type: 'PT', employment_status: 'Flexible Part-Time', is_flexible: true,
        })).toBe(false);
        expect(isStandardFtEmployee({
            id: 'cas1', name: 'Casual', contract_type: 'CASUAL', employment_status: 'Casual',
        })).toBe(false);
        expect(isStandardFtEmployee(ftEmp('ft-flex', { is_flexible: true }))).toBe(false);
        expect(isStandardFtEmployee(ftEmp('ft-sec'), { isSecurityRole: true })).toBe(false);
    });
});

describe('AutoSchedulerController.run({ mode: "FT_STANDARD" })', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2027-05-01T00:00:00Z'));
        mockContractDetails.mockResolvedValue(new Map());
        mockApprovedLeave.mockResolvedValue(new Map());
        mockCycles.mockResolvedValue(new Map());
        mockOptimize.mockResolvedValue({
            status: 'OPTIMAL',
            assignments: [],
            unassigned_shift_ids: [],
            solve_time_ms: 12,
            objective_value: 0,
            metrics: {},
        });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('isolates Standard FT shifts & staff (excluding PT, Casual, FPT, and Security FT) and disables the Casual Fairness Ledger', async () => {
        // Security FT identified via DB contract details even if no Security shift is passed
        mockContractDetails.mockResolvedValue(new Map([
            ['emp-sec-db', { is_security_role: true, level: 3 }],
            ['emp-ft', { is_security_role: false, level: 2 }],
        ]));

        const shifts: ShiftMeta[] = [
            ftShift('mon', '2027-05-03'),
            ftShift('tue', '2027-05-04'),
            ftShift('wed', '2027-05-05'),
            ftShift('thu', '2027-05-06'),
            ftShift('fri', '2027-05-07'),
            // Non-FT / Security shifts that must be partitioned out
            ftShift('pt-shift', '2027-05-03', { target_employment_type: 'PT' }),
            ftShift('cas-shift', '2027-05-04', { target_employment_type: 'Casual' }),
            ftShift('sec-shift', '2027-05-05', { role_id: 'role-sec', roleName: 'Security Officer (L3)' }),
        ];

        const employees: EmployeeMeta[] = [
            ftEmp('emp-ft'),
            ftEmp('emp-sec-shift', { contracted_role_ids: ['role-sec'] }),
            ftEmp('emp-sec-db'),
            { id: 'emp-pt', name: 'PT', contract_type: 'PT', employment_status: 'Part-Time', contracted_role_ids: ['role-ush'] },
            { id: 'emp-fpt', name: 'FPT', contract_type: 'PT', employment_status: 'Flexible Part-Time', is_flexible: true, contracted_role_ids: ['role-ush'] },
            { id: 'emp-cas', name: 'Casual', contract_type: 'CASUAL', employment_status: 'Casual', contracted_role_ids: ['role-ush'] },
        ];

        mockOptimize.mockResolvedValueOnce({
            status: 'OPTIMAL',
            assignments: [
                { shift_id: 'mon', employee_id: 'emp-ft', cost: 240 },
                { shift_id: 'tue', employee_id: 'emp-ft', cost: 240 },
                { shift_id: 'wed', employee_id: 'emp-ft', cost: 240 },
                { shift_id: 'thu', employee_id: 'emp-ft', cost: 240 },
                { shift_id: 'fri', employee_id: 'emp-ft', cost: 240 },
            ],
            unassigned_shift_ids: [],
            solve_time_ms: 15,
            objective_value: 120000,
            metrics: {},
        });

        const result = await new AutoSchedulerController().run({ ruleSet: ICC_SEED,
            shifts,
            employees,
            mode: 'FT_STANDARD',
            organizationId: 'org-icc',
        });

        // Casual Fairness Ledger is completely bypassed (zero DB calls)
        expect(mockReadLedger).not.toHaveBeenCalled();
        expect(result.fairnessLedger).toEqual({
            applied: false,
            reason: 'not_applicable',
            employeesWithDebts: 0,
            windowEnd: null,
            ageDays: null,
        });
        expect(result.mode).toBe('FT_STANDARD');

        // Verify exact payload sent to Python CP-SAT service
        expect(mockOptimize).toHaveBeenCalledTimes(1);
        const req = mockOptimize.mock.calls[0][0];
        expect(req.constraints.scheduler_mode).toBe('FT_STANDARD');
        expect(req.shifts.map((s: { id: string }) => s.id)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
        expect(req.employees.map((e: { id: string }) => e.id)).toEqual(['emp-ft']);
        expect(req.employees[0].fairness_debts).toEqual({});

        // Net-minute demand check: 5 × 456m net = 2280m (38.0h), NOT 5 × 486m gross (2430m)
        // Over a 5-day span (Mon..Fri -> diffDays=5, weekScale=5/7), afterLeave = 2280 * 5/7 = 1628.57 -> 1629m,
        // and fairShareCap = 2280 * 1.2 = 2736m, so min_contract_minutes = round(2280 * 5/7) = 1629.
        expect(req.employees[0].min_contract_minutes).toBe(Math.round(2280 * (5 / 7)));

        // All 5 shifts pass real V8 compliance andutilization is measured on NET minutes (2280 / 1628.57)
        expect(result.passing).toBe(5);
        expect(result.failing).toBe(0);
    });

    it('throws a clear mode-specific error when no Standard FT shifts exist in the batch', async () => {
        const onlyCasualShifts: ShiftMeta[] = [
            ftShift('cas-1', '2027-05-03', { target_employment_type: 'Casual' }),
            ftShift('sec-1', '2027-05-04', { roleName: 'Security Officer (L3)' }),
        ];

        await expect(
            new AutoSchedulerController().run({ ruleSet: ICC_SEED,
                shifts: onlyCasualShifts,
                employees: [ftEmp('emp-ft')],
                mode: 'FT_STANDARD',
            }),
        ).rejects.toThrow(/No Standard Full-Time shifts to schedule/i);
        expect(mockOptimize).not.toHaveBeenCalled();
    });

    it('hydrates real V8 ordinary-hours cycle & leave context in _validateProposals so >38h on a 1-week cycle and leave conflicts are blocked', async () => {
        // Declare a 1-week ordinary-hours cycle (38h hard cap) and approved leave on Sunday
        mockCycles.mockResolvedValue(new Map([
            ['emp-ft', { ordinary_hours_cycle_weeks: 1, ordinary_hours_cycle_anchor: '2027-05-03' }],
        ]));
        mockApprovedLeave.mockResolvedValue(new Map([
            ['emp-ft', ['2027-05-09']],
        ]));

        // 6 shifts × 7.6h net = 45.6h in a 1-week cycle + 1 shift on approved leave day
        const shifts: ShiftMeta[] = [
            ftShift('mon', '2027-05-03'),
            ftShift('tue', '2027-05-04'),
            ftShift('wed', '2027-05-05'),
            ftShift('thu', '2027-05-06'),
            ftShift('fri', '2027-05-07'),
            ftShift('sat-over-cap', '2027-05-08'),
            ftShift('sun-on-leave', '2027-05-09'),
        ];

        // Suppose a buggy solver returned all 7 shifts for emp-ft
        mockOptimize.mockResolvedValueOnce({
            status: 'OPTIMAL',
            assignments: shifts.map(s => ({ shift_id: s.id, employee_id: 'emp-ft', cost: 240 })),
            unassigned_shift_ids: [],
            solve_time_ms: 10,
            objective_value: 0,
            metrics: {},
        });

        const result = await new AutoSchedulerController().run({ ruleSet: ICC_SEED,
            shifts,
            employees: [ftEmp('emp-ft')],
            mode: 'FT_STANDARD',
        });

        // Hard compliance gate keeps Mon..Fri (5 × 7.6h = 38.0h) and drops both
        // sat-over-cap (>38h in 1w cycle, cl 35.1(a)) and sun-on-leave (Part E leave)
        expect(result.passing).toBe(5);
        expect(result.proposals.map(p => p.shiftId)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
        expect(result.uncoveredV8ShiftIds).toContain('sat-over-cap');
        expect(result.uncoveredV8ShiftIds).toContain('sun-on-leave');
    });

    it('enforces 7.6h..12.0h net bounds and strict 1-shift/day in greedyFallback under FT_STANDARD', async () => {
        mockOptimize.mockResolvedValueOnce({
            status: 'INFEASIBLE',
            assignments: [],
            unassigned_shift_ids: ['short', 'long', 'am-ok', 'pm-same-day'],
            solve_time_ms: 5,
            objective_value: 0,
            metrics: {},
        });

        const shifts: ShiftMeta[] = [
            // 6.0h net -> below cl 35.1(c) 7.6h floor
            ftShift('short', '2027-05-03', { start_time: '09:00', end_time: '15:30', unpaid_break_minutes: 30 }),
            // 12.5h net -> above cl 35.1(d) 12.0h ceiling
            ftShift('long', '2027-05-04', { start_time: '06:00', end_time: '19:00', unpaid_break_minutes: 30 }),
            // Two valid 7.6h net shifts on the SAME calendar day (2027-05-05)
            ftShift('am-ok', '2027-05-05', { start_time: '06:00', end_time: '14:06', unpaid_break_minutes: 30 }),
            ftShift('pm-same-day', '2027-05-05', { start_time: '15:00', end_time: '23:06', unpaid_break_minutes: 30 }),
        ];

        const result = await new AutoSchedulerController().run({ ruleSet: ICC_SEED,
            shifts,
            employees: [ftEmp('emp-ft')],
            mode: 'FT_STANDARD',
        });

        expect(result.usedFallback).toBe(true);
        // Only ONE shift on 2027-05-05 is booked; short, long, and the second same-day shift remain uncovered
        expect(result.passing).toBe(1);
        expect(result.proposals.map(p => p.shiftId)).toEqual(['am-ok']);
        expect(result.uncoveredV8ShiftIds).toEqual(expect.arrayContaining(['short', 'long', 'pm-same-day']));
    });
});

describe('CP-SAT ↔ ShiftShape ↔ V8 Engine Parity (ICC Sydney EBA 2025)', () => {
    const stdFtProfile = {
        contractType: 'FULL_TIME' as const,
        contractedWeeklyHours: 38,
        ordinaryHoursCycleWeeks: 4,
        ordinaryHoursCycleAnchor: '2027-05-03',
        employmentStatuses: ['Full-Time'],
        isSecurityRole: false,
    };

    const evalShape = (shift: ShiftFacts) =>
        checkCompliance.sync({ ruleSet: ICC_SEED, stage: 'create', changes: [{ employeeId: '', gains: [shift], loses: [] }] });

    it('passes both shape and V8 with 0 hits on a canonical 4-week 20×7.6h (152h) Mon–Fri FT roster', () => {
        const shifts: ShiftFacts[] = [];
        // 4 weeks starting Monday 2027-05-03: Mon..Fri worked (20 days), Sat..Sun RDOs (4 paired weekends)
        for (let w = 0; w < 4; w++) {
            for (let d = 0; d < 5; d++) {
                const dayNum = 3 + w * 7 + d;
                const isoDate = `2027-05-${String(dayNum).padStart(2, '0')}`;
                const shiftFacts: ShiftFacts = {
                    id: `s-${isoDate}`,
                    shiftDate: isoDate,
                    startTime: '09:00',
                    endTime: '17:06',
                    breakStart: '13:00',
                    breakEnd: '13:30',
                    unpaidBreakMinutes: 30,
                    paidBreakMinutes: 15,
                    targetEmploymentType: 'FT',
                    isSecurity: false,
                };
                const shape = evalShape(shiftFacts);
                expect(shape.status).toBe('PASS');
                expect(shape.hits).toEqual([]);

                shifts.push(shiftFacts);
            }
        }

        const v8 = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'autoschedule_commit',
            changes: [{
                employeeId: 'emp-ft-1',
                employeeName: 'Standard FT Worker',
                gains: [shifts[shifts.length - 1]],
                loses: [],
                prefetched: {
                    existingShifts: shifts.slice(0, -1),
                    employeeProfile: stdFtProfile,
                },
            }],
        });
        expect(v8.status).toBe('PASS');
        expect(v8.hits).toEqual([]);
    });

    it('passes both shape and V8 on a 12.0h net shift (cl 35.1(d) ceiling) with dispersed meal breaks (cl 36.2 <=5h continuous work) + 2×15m paid rest pauses and 10h cross-day rest', () => {
        // 06:00–19:00 (780m gross) - 60m unpaid meal breaks (10:00–10:30 & 14:30–15:00,
        // keeping every continuous work stretch <= 4h per cl 36.2) = 720m (12.0h net).
        // Lawful under cl 35.1(d); only the non-blocking SHAPE_SPREAD_GUARDRAIL house guideline (>12h gross span) notes it.
        const d1: ShiftFacts = {
            id: 'd1',
            shiftDate: '2027-05-03',
            startTime: '06:00',
            endTime: '19:00',
            unpaidBreaks: [
                { sno: 1, start: '10:00', end: '10:30' },
                { sno: 2, start: '14:30', end: '15:00' },
            ],
            unpaidBreakMinutes: 60,
            paidBreakMinutes: 30,
            targetEmploymentType: 'FT',
            isSecurity: false,
        };
        const shape = evalShape(d1);
        expect(shape.status).not.toBe('BLOCKING');
        expect(shape.hits.map(h => h.ruleId)).toEqual(['SHAPE_SPREAD_GUARDRAIL']);

        // Next shift starts 05:00 on 2027-05-04 -> exact 10.0h (600m) cross-day rest gap (cl 40.1)
        const d2: ShiftFacts = {
            id: 'd2',
            shiftDate: '2027-05-04',
            startTime: '05:00',
            endTime: '13:06',
            breakStart: '09:00',
            breakEnd: '09:30',
            unpaidBreakMinutes: 30,
            paidBreakMinutes: 15,
            targetEmploymentType: 'FT',
        };
        const v8 = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'autoschedule_commit',
            changes: [{
                employeeId: 'emp-ft-1',
                employeeName: 'Standard FT Worker',
                gains: [d2],
                loses: [],
                prefetched: {
                    existingShifts: [d1],
                    employeeProfile: stdFtProfile,
                },
            }],
        });
        expect(v8.status).toBe('PASS');
        expect(v8.hits).toEqual([]);
    });

    it('agrees on daily boundary breaches (<7.6h net cl 35.1(c), >12.0h net cl 35.1(d)) and paired-RDO guardrail (cl 35.1(e))', () => {
        // 7.5h net (09:00–17:00 with 30m unpaid = 450m < 456m) -> blocked by SHAPE_FT_MIN_DAY
        const tooShort = evalShape({
            shiftDate: '2027-05-03',
            startTime: '09:00',
            endTime: '17:00',
            breakStart: '13:00',
            breakEnd: '13:30',
            unpaidBreakMinutes: 30,
            paidBreakMinutes: 15,
            targetEmploymentType: 'FT',
        });
        expect(tooShort.status).toBe('BLOCKING');
        expect(tooShort.hits.map(h => h.ruleId)).toContain('SHAPE_FT_MIN_DAY');

        // 12.25h net (06:00–18:45 with 30m unpaid = 735m > 720m) -> blocked by both Shape and V8
        const longShift: ShiftFacts = {
            id: 'long',
            shiftDate: '2027-05-03',
            startTime: '06:00',
            endTime: '18:45',
            breakStart: '11:00',
            breakEnd: '11:30',
            unpaidBreakMinutes: 30,
            paidBreakMinutes: 30,
            targetEmploymentType: 'FT',
        };
        const tooLongShape = evalShape(longShift);
        expect(tooLongShape.status).toBe('BLOCKING');
        expect(tooLongShape.hits.map(h => h.ruleId)).toContain('SHAPE_MAX_DURATION');

        const tooLongV8 = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'autoschedule_commit',
            changes: [{
                employeeId: 'emp-ft-1',
                employeeName: 'Standard FT Worker',
                gains: [longShift],
                loses: [],
                prefetched: { existingShifts: [], employeeProfile: stdFtProfile },
            }],
        });
        expect(tooLongV8.status).toBe('BLOCKING');
        expect(tooLongV8.hits.map(h => h.ruleId)).toContain('V8_MAX_DAILY_HOURS');

        // 3 weeks of Mon..Sat (18 shifts over 20 observed days >= 14d minimum window;
        // only single Sundays off -> 0 pairs of consecutive days off vs 2 required, cl 35.1(e))
        // V8 (with enforceFtDaysOff enabled) emits V8_FT_DAYS_OFF WARNING, matching solver SC-13 guardrail
        const threeSixDayWeeks: ShiftFacts[] = [
            '03', '04', '05', '06', '07', '08',
            '10', '11', '12', '13', '14', '15',
            '17', '18', '19', '20', '21', '22',
        ].map(dd => ({
            id: `d-${dd}`,
            shiftDate: `2027-05-${dd}`,
            startTime: '09:00',
            endTime: '17:06',
            breakStart: '13:00',
            breakEnd: '13:30',
            unpaidBreakMinutes: 30,
            paidBreakMinutes: 15,
            targetEmploymentType: 'FT',
        }));
        const rdoRes = checkCompliance.sync({ ruleSet: ICC_SEED,
            stage: 'autoschedule_commit',
            thresholds: { enforceFtDaysOff: true },
            changes: [{
                employeeId: 'emp-ft-1',
                employeeName: 'Standard FT Worker',
                gains: [threeSixDayWeeks[threeSixDayWeeks.length - 1]],
                loses: [],
                prefetched: {
                    existingShifts: threeSixDayWeeks.slice(0, -1),
                    employeeProfile: stdFtProfile,
                },
            }],
        });
        expect(rdoRes.hits.map(h => h.ruleId)).toContain('V8_FT_DAYS_OFF');
    });
});
