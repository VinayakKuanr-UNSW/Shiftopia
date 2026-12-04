/**
 * Swap Pre-Flight Guards
 *
 * These are fast, cheap database checks that run BEFORE the constraint solver.
 * They catch entity-level problems that make the scenario invalid regardless
 * of schedule compliance.
 *
 * Addressed edge cases:
 *   #1  Concurrent race conditions  — concurrent swap lock check
 *   #16 Cancelled shifts            — shift validity check
 *   #21 Employee termination        — employee active status check
 *   #25 Deleted users/roles         — entity existence check
 *
 * Not checked here, on purpose:
 *   - Start-time lock: a trade is open until the shift starts. The API's
 *     assertNotTimeLocked gives the friendly error and the RPCs enforce it.
 *     (The old 4-hour lockout was removed on 2026-11-04, 20261104034958.)
 *   - Schedule drift: both shifts in a trade are Published, and
 *     trg_shift_published_frozen refuses any edit to a Published shift.
 *
 * Usage in the swap API:
 *   const guard = await runSwapGuards({ shiftIds, employeeIds, currentSwapId });
 *   if (!guard.passed) throw new SwapGuardError(guard);
 */

import { supabase } from '@/platform/supabase/client';
import { isValidUuid } from '@/modules/rosters/domain/shift.entity';

// =============================================================================
// TYPES
// =============================================================================

interface GuardViolation {
    /** Machine-readable code for programmatic handling. */
    code: GuardViolationCode;
    message: string;
    /** Affected entity ID (shift or employee). */
    entity_id?: string;
}

type GuardViolationCode =
    | 'SHIFT_NOT_FOUND'          // #16, #25
    | 'SHIFT_CANCELLED'          // #16
    | 'SHIFT_ALREADY_IN_SWAP'   // #1  — another active swap holds this shift
    | 'EMPLOYEE_INACTIVE'        // #21
    | 'EMPLOYEE_NOT_FOUND';      // #25

interface GuardResult {
    passed: boolean;
    violations: GuardViolation[];
}

interface SwapGuardInput {
    /** Shift IDs involved in the swap (requester + offerer shifts). */
    shiftIds: string[];
    /** Employee IDs involved in the swap (requester + offerer). */
    employeeIds: string[];
    /** Current swap request ID — used to exclude it from concurrent-swap check. */
    currentSwapId?: string;
}

export class SwapGuardError extends Error {
    constructor(public readonly result: GuardResult) {
        const codes = result.violations.map(v => v.code).join(', ');
        super(`Swap pre-flight guard failed: ${codes}`);
        this.name = 'SwapGuardError';
    }
}

// =============================================================================
// INDIVIDUAL GUARDS
// =============================================================================

/** #16, #25 — Verify shifts exist and are not cancelled. */
async function checkShiftsValid(shiftIds: string[]): Promise<GuardViolation[]> {
    const violations: GuardViolation[] = [];

    const { data, error } = await (supabase as any)
        .from('shifts')
        .select('id, is_cancelled')
        .in('id', shiftIds);

    if (error) return violations; // Fail open — let solver catch it

    const foundIds = new Set((data || []).map((s: any) => s.id));

    for (const id of shiftIds) {
        if (!foundIds.has(id)) {
            violations.push({ code: 'SHIFT_NOT_FOUND', message: `Shift ${id} no longer exists.`, entity_id: id });
            continue;
        }
        const row = (data || []).find((s: any) => s.id === id);
        if (row?.is_cancelled) {
            violations.push({ code: 'SHIFT_CANCELLED', message: `Shift ${id} has been cancelled.`, entity_id: id });
        }
    }

    return violations;
}

/**
 * #1 — Concurrent swap race condition check.
 * Verifies that no OTHER active swap is already holding one of these shifts.
 * A shift should only be in one active swap at a time.
 */
async function checkNoConcurrentSwap(shiftIds: string[], currentSwapId?: string): Promise<GuardViolation[]> {
    const violations: GuardViolation[] = [];

    // Audit L-14: shiftIds is interpolated straight into a raw PostgREST
    // filter string — validate every entry is a genuine UUID first so this
    // can never carry through stray commas/parens (filter-injection) even if
    // a future caller passes something less trustworthy than today's
    // DB-sourced shift ids.
    const cleanShiftIds = shiftIds.filter(isValidUuid);
    if (cleanShiftIds.length === 0) return violations;

    let query = (supabase as any)
        .from('shift_swaps')
        .select('id, requester_shift_id, target_shift_id, status')
        .in('status', ['OPEN', 'MANAGER_PENDING'])
        .or(`requester_shift_id.in.(${cleanShiftIds.join(',')}),target_shift_id.in.(${cleanShiftIds.join(',')})`);

    if (currentSwapId) {
        query = query.neq('id', currentSwapId);
    }

    const { data, error } = await query;
    if (error || !data || data.length === 0) return violations;

    for (const concurrentSwap of data) {
        const conflictV8ShiftId = shiftIds.find(
            id => id === concurrentSwap.requester_shift_id || id === concurrentSwap.target_shift_id,
        );
        if (conflictV8ShiftId) {
            violations.push({
                code: 'SHIFT_ALREADY_IN_SWAP',
                message: `Shift ${conflictV8ShiftId} is already part of another active swap (${concurrentSwap.id}). Try again after that swap resolves.`,
                entity_id: conflictV8ShiftId,
            });
        }
    }

    return violations;
}

/**
 * #21, #25 — Verify employees are active (not terminated, suspended, or deleted).
 */
async function checkEmployeesActive(employeeIds: string[]): Promise<GuardViolation[]> {
    const violations: GuardViolation[] = [];

    const { data, error } = await (supabase as any)
        .from('profiles')
        .select('id, status, is_active')
        .in('id', employeeIds);

    if (error || !data) return violations;

    const foundIds = new Set((data || []).map((p: any) => p.id));

    for (const id of employeeIds) {
        if (!foundIds.has(id)) {
            violations.push({ code: 'EMPLOYEE_NOT_FOUND', message: `Employee ${id} not found.`, entity_id: id });
            continue;
        }
        const profile = (data || []).find((p: any) => p.id === id);
        if (profile?.is_active === false) {
            violations.push({ code: 'EMPLOYEE_INACTIVE', message: `Employee ${id} account is inactive.`, entity_id: id });
            continue;
        }
        // Check for explicit inactive/terminated/suspended status if your profiles table has a status column
        if (profile?.status && !['active', 'Active', 'ACTIVE'].includes(profile.status)) {
            violations.push({
                code: 'EMPLOYEE_INACTIVE',
                message: `Employee ${id} is not active (status: ${profile.status}). Swap cannot proceed.`,
                entity_id: id,
            });
        }
    }

    return violations;
}

// =============================================================================
// COMPOSITE GUARD
// =============================================================================

/**
 * Run all pre-flight guards for a swap action. The three checks are
 * independent single-table reads and run in parallel:
 *   1. checkShiftsValid         (shifts)
 *   2. checkEmployeesActive     (profiles)
 *   3. checkNoConcurrentSwap    (shift_swaps)
 */
export async function runSwapGuards(input: SwapGuardInput): Promise<GuardResult> {
    const allViolations: GuardViolation[] = [];

    // Run independent guards in parallel
    const [shiftViolations, employeeViolations, concurrentViolations] =
        await Promise.all([
            checkShiftsValid(input.shiftIds),
            checkEmployeesActive(input.employeeIds),
            checkNoConcurrentSwap(input.shiftIds, input.currentSwapId),
        ]);

    allViolations.push(
        ...shiftViolations,
        ...employeeViolations,
        ...concurrentViolations,
    );

    return {
        passed: allViolations.length === 0,
        violations: allViolations,
    };
}
