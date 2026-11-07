/**
 * Guards the attendance-rules fixtures themselves (docs/rulebook/attendance-rules.md).
 *
 * The fixtures are the contract the unified engine (TS) and its SQL mirrors must both
 * meet, so a gap here — a rule with no case, a boundary tested on one side only, or a
 * case that contradicts itself — would let the two implementations drift unnoticed.
 * This file does not run the engine; that is the next phase's job.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

interface Expectation {
    lane: string | null;
    excluded?: boolean;
    arrival: string | null;
    departure: string | null;
    finished: boolean;
    reviewable: boolean;
}

interface Case {
    id: string;
    rule: string;
    now: number;
    clockIn?: number | null;
    clockOut?: number | null;
    shift?: { lifecycle?: string; assigned?: boolean; cancelled?: boolean };
    expect: Expectation;
}

interface Fixtures {
    constants: { graceMin: number; durationMin: number; autoClockOutMin: number; urgentMin: number };
    rules: string[];
    cases: Case[];
}

const PATH = resolve(dirname(fileURLToPath(import.meta.url)), 'attendance-rules.fixtures.json');
const fixtures = JSON.parse(readFileSync(PATH, 'utf8')) as Fixtures;
const { constants, rules, cases } = fixtures;

const LANES = ['Standard', 'Urgent', 'Live', 'Closed'];
const ARRIVALS = ['Scheduled', 'Awaiting Check-In', 'Missing', 'No Show', 'Early In', 'On Time In', 'Late In'];
const DEPARTURES = ['Early Out', 'On Time Out', 'Late Out', 'Working Overtime', 'Auto Clock-Out'];

const has = (pred: (c: Case) => boolean) => cases.some(pred);

describe('attendance-rules fixtures: structure', () => {
    it('has unique case ids', () => {
        const ids = cases.map(c => c.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('every case names a declared rule', () => {
        for (const c of cases) expect(rules, c.id).toContain(c.rule);
    });

    it('every declared rule has at least one case', () => {
        for (const rule of rules) expect(has(c => c.rule === rule), rule).toBe(true);
    });

    it('uses only the declared vocabulary', () => {
        for (const c of cases) {
            if (c.expect.lane !== null) expect(LANES, c.id).toContain(c.expect.lane);
            if (c.expect.arrival !== null) expect(ARRIVALS, c.id).toContain(c.expect.arrival);
            if (c.expect.departure !== null) expect(DEPARTURES, c.id).toContain(c.expect.departure);
        }
    });
});

describe('attendance-rules fixtures: internal consistency', () => {
    it('a shift is finished exactly when its lane is Closed', () => {
        for (const c of cases) {
            expect(c.expect.finished, c.id).toBe(c.expect.lane === 'Closed');
        }
    });

    it('only a finished shift is reviewable, and a cancelled one never is', () => {
        for (const c of cases) {
            if (c.expect.reviewable) expect(c.expect.finished, c.id).toBe(true);
            if (c.shift?.cancelled) expect(c.expect.reviewable, c.id).toBe(false);
        }
    });

    it('an unassigned shift never carries an attendance badge', () => {
        for (const c of cases) {
            if (c.shift?.assigned === false) {
                expect(c.expect.arrival, c.id).toBeNull();
                expect(c.expect.departure, c.id).toBeNull();
            }
        }
    });

    it('a Draft shows no status at all and is only ever excluded once its start has passed', () => {
        for (const c of cases) {
            const isDraft = c.shift?.lifecycle === 'Draft';
            if (!isDraft) {
                expect(c.expect.excluded, c.id).toBeUndefined();
                continue;
            }
            expect(c.expect.lane, c.id).toBeNull();
            expect(c.expect.arrival, c.id).toBeNull();
            expect(c.expect.departure, c.id).toBeNull();
            expect(c.expect.finished, c.id).toBe(false);
            expect(c.expect.reviewable, c.id).toBe(false);
            expect(c.expect.excluded, c.id).toBe(c.now >= 0);
        }
    });

    it('only Published shifts ever show a lane', () => {
        for (const c of cases) {
            if (c.expect.lane !== null) expect(c.shift?.lifecycle ?? 'Published', c.id).not.toBe('Draft');
        }
    });

    it('a departure badge needs a clock-in', () => {
        for (const c of cases) {
            if (c.expect.departure !== null) expect(c.clockIn, c.id).toEqual(expect.any(Number));
        }
    });

    it('a clock-out comes after the clock-in and not after now', () => {
        for (const c of cases) {
            if (c.clockOut == null) continue;
            expect(c.clockIn, c.id).toEqual(expect.any(Number));
            expect(c.clockOut, c.id).toBeGreaterThan(c.clockIn as number);
            expect(c.now, c.id).toBeGreaterThanOrEqual(c.clockOut);
        }
    });
});

describe('attendance-rules fixtures: boundaries are pinned on both sides', () => {
    const g = constants.graceMin;
    const end = constants.durationMin;
    const near = (a: number | null | undefined, b: number) => a != null && Math.abs(a - b) < 1e-9;
    const justBefore = (a: number | null | undefined, b: number) => a != null && a < b && a > b - 0.1;
    const justAfter = (a: number | null | undefined, b: number) => a != null && a > b && a < b + 0.1;

    it.each([
        ['clock-in exactly -G', (c: Case) => near(c.clockIn, -g)],
        ['clock-in just before -G', (c: Case) => justBefore(c.clockIn, -g)],
        ['clock-in exactly +G', (c: Case) => near(c.clockIn, g)],
        ['clock-in just after +G', (c: Case) => justAfter(c.clockIn, g)],
        ['clock-out exactly end-G', (c: Case) => near(c.clockOut, end - g)],
        ['clock-out just before end-G', (c: Case) => justBefore(c.clockOut, end - g)],
        ['clock-out exactly end+G', (c: Case) => near(c.clockOut, end + g)],
        ['clock-out just after end+G', (c: Case) => justAfter(c.clockOut, end + g)],
        ['no punch exactly +G (still Awaiting)', (c: Case) => c.clockIn == null && near(c.now, g)],
        ['no punch just after +G (Missing)', (c: Case) => c.clockIn == null && justAfter(c.now, g)],
        ['no punch 1 min before end (Missing)', (c: Case) => c.clockIn == null && near(c.now, end - 1)],
        ['no punch exactly at end (No Show)', (c: Case) => c.clockIn == null && near(c.now, end)],
        ['clocked in, exactly end+G (no departure yet)', (c: Case) => c.clockIn != null && c.clockOut == null && near(c.now, end + g)],
        ['clocked in, just after end+G (Working Overtime)', (c: Case) => c.clockIn != null && c.clockOut == null && justAfter(c.now, end + g)],
        ['exactly 24h before start (Urgent)', (c: Case) => near(c.now, -constants.urgentMin)],
        ['Draft exactly at start (dead)', (c: Case) => c.shift?.lifecycle === 'Draft' && near(c.now, 0)],
        ['Draft before start (not dead)', (c: Case) => c.shift?.lifecycle === 'Draft' && c.now < 0],
        ['Published and unassigned, still on bidding (shows a label)', (c: Case) => c.shift?.lifecycle === 'Published' && c.shift?.assigned === false && c.expect.lane !== null],
    ])('has a case for %s', (_name, pred) => {
        expect(has(pred)).toBe(true);
    });

    it('pins the auto clock-out for early, on-time and late arrivals on both sides', () => {
        for (const clockIn of [-30, 0, 60]) {
            const anchor = Math.max(clockIn, 0) + constants.autoClockOutMin;
            expect(has(c => c.clockIn === clockIn && c.clockOut == null && near(c.now, anchor - 1)), `clockIn ${clockIn} before`).toBe(true);
            expect(has(c => c.clockIn === clockIn && c.clockOut == null && near(c.now, anchor)), `clockIn ${clockIn} at`).toBe(true);
        }
    });
});
