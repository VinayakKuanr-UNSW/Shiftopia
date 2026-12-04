/**
 * Shift Shape Gate — the enforcement point for Layer 1 compliance.
 *
 * WHY THIS EXISTS. `@/modules/compliance/shape` decides whether a shift's shape
 * is lawful, but deciding is not enforcing. Until now the layer had exactly two
 * callers — the Add Shift modal and the demand synthesiser — so a shift created
 * any other way was never shape-checked at all: the DnD quick-add, the Group
 * Mode inline create, the Labor Demand page, anything reaching
 * `shiftsCommands.createShift` directly. Those paths could write a 90-minute
 * casual engagement or a 9-hour shift with no meal break, and nothing objected,
 * because the only thing standing between them and the table was a modal they
 * never opened.
 *
 * A rule enforced by one form is a rule enforced by nobody. So the gate moves
 * down to `shiftsCommands`, which every client-side write already funnels
 * through, and runs unconditionally. There is no employee lookup and no network
 * call in the evaluation itself — shape is decidable from the shift alone — so
 * making it universal costs nothing.
 *
 * WHAT IT DOES NOT COVER. `apply_template_to_date_range_v2` stamps shifts
 * server-side from `template_shifts`, so those rows never pass through here.
 * That path is covered upstream instead: a template shift has the same intrinsic
 * fields as a real one, so validating at template AUTHORING time means template
 * application cannot produce a shape that was not already checked. A DB CHECK
 * constraint would be the belt to this braces, and is deliberately left as a
 * backstop rather than the primary guarantee — a constraint can only reject, it
 * cannot tell the manager which clause they breached or offer the fix.
 *
 * THE DATE IS AN INPUT, NOT A CONSTANT (2026-08-19).
 * Two of these rules — cl 56.2's public-holiday minimum and the Sunday tier of
 * cl 12.4(c)/12.5(c) — are decided by WHICH DAY the shift falls on. Placing the
 * gate only on create/edit quietly assumed a shift's date never changes after
 * it is written, and three paths broke that assumption: `sm_move_shift` re-dates
 * a row without going through `updateShift` at all, and the assign command both
 * re-dates via that RPC and writes `start_time`/`end_time` with a raw table
 * update. A lawful three-hour Monday casual dragged onto Christmas Day became
 * unlawful with nothing objecting.
 *
 * `assertShapeForShiftId` below is the answer: it takes the id of a row that
 * already exists, loads it, merges the pending change, and judges the RESULT.
 * Any caller that moves a shift in time can therefore be gated without first
 * being refactored to route through `updateShift`.
 */

import { supabase } from '@/platform/supabase/client';
import {
    checkCompliance,
    resetComplianceSecurityRoleCache,
    type ShapeResult,
    type ScheduledBreakItem,
} from '@/modules/compliance';
import { ComplianceError, ComplianceUnavailableError } from '@/platform/supabase/rpc/errors';

/** Test seam. Also the hook a roles-admin screen would call after renaming a role. */
export function resetSecurityRoleCache(): void {
    resetComplianceSecurityRoleCache();
}

/* ────────────────────────────────────────────────────────────────────────────
   The gate
   ──────────────────────────────────────────────────────────────────────────── */

/** The intrinsic fields of a shift row, however it is spelled by the caller. */
export interface ShapeGateInput {
    shift_date:              string;
    start_time:              string;
    end_time:                string;
    unpaid_break_minutes?:   number | null;
    paid_break_minutes?:     number | null;
    break_start?:            string | null;
    break_end?:              string | null;
    unpaid_breaks?:          ScheduledBreakItem[] | null;
    is_training?:            boolean | null;
    target_employment_type?: string | null;
    target_requires_flexible?: boolean | null;
    role_id?:                string | null;
    /** Skips the role lookup when the caller already knows (the edit path reads `shift.roles`). */
    role_name?:              string | null;
    /** Shift's organization id — resolves the public-holiday jurisdiction when `jurisdiction` is omitted. */
    organization_id?:        string | null;
    /** Explicit public-holiday jurisdiction (skips any org lookup when provided). */
    jurisdiction?:           string | null;
}

/**
 * Evaluate a row's shape via the compliance front door.
 *
 * Throws `ComplianceUnavailableError` when the organization's rule set cannot
 * be loaded: a shape nobody could check is not a shape that passed.
 */
export async function evaluateShapeForRow(
    input: ShapeGateInput,
    stage: 'create' | 'edit' = 'create',
): Promise<ShapeResult> {
    const verdict = await checkCompliance({
        stage,
        changes: [
            {
                employeeId: '',
                gains: [
                    {
                        shiftDate: input.shift_date,
                        startTime: input.start_time,
                        endTime: input.end_time,
                        unpaidBreakMinutes: input.unpaid_break_minutes ?? 0,
                        paidBreakMinutes: input.paid_break_minutes ?? 0,
                        breakStart: input.break_start ?? null,
                        breakEnd: input.break_end ?? null,
                        unpaidBreaks: input.unpaid_breaks ?? null,
                        isTraining: input.is_training ?? false,
                        targetEmploymentType: input.target_employment_type ?? null,
                        targetRequiresFlexible: input.target_requires_flexible ?? false,
                        roleId: input.role_id ?? null,
                        roleName: input.role_name ?? null,
                        organizationId: input.organization_id ?? null,
                        jurisdiction: input.jurisdiction ?? null,
                    },
                ],
                loses: [],
            },
        ],
    });
    if (!verdict.raw?.shape) {
        throw new ComplianceUnavailableError(verdict.ruleSetError);
    }
    return verdict.raw.shape;
}

interface ShapeGateOptions {
    /** Included in the thrown error so the message names the operation. */
    rpcName?: string;
}

/**
 * Evaluate, and throw `ComplianceError` on a blocking shape.
 *
 * There is no bypass. There used to be a rule-scoped exemption, whose one user
 * was the demand synthesiser writing break-less skeleton shifts — but the
 * table's own CHECK constraints refused those rows anyway, so the exemption only
 * moved the refusal from here, with a reason, to the database, without one. The
 * synthesiser now writes a lawful break instead.
 *
 * `ComplianceError` is reused rather than a new error type: the UI already
 * renders `code: 'COMPLIANCE'` with the violation list, and shape findings carry
 * the same human-readable summaries.
 */
export async function assertShapeForRow(
    input: ShapeGateInput,
    options: ShapeGateOptions = {},
): Promise<ShapeResult> {
    const result = await evaluateShapeForRow(input);
    if (!result.blocking) return result;
    throw new ComplianceError(result.hits.filter(h => h.blocking).map(h => h.details), options.rpcName);
}

/* ────────────────────────────────────────────────────────────────────────────
   Gating a change to a row that already exists
   ──────────────────────────────────────────────────────────────────────────── */

/** The columns a shape verdict needs from a stored shift. */
const SHAPE_COLUMNS =
    'id, shift_date, start_time, end_time, unpaid_break_minutes, paid_break_minutes, ' +
    'break_start, break_end, unpaid_breaks, ' +
    'is_training, target_employment_type, target_requires_flexible, role_id, roles(name), ' +
    'organization_id, organizations(jurisdiction)';

/** The subset of a shift a caller may be changing. Absent ⇒ unchanged. */
type ShapePatch = Partial<Omit<ShapeGateInput, 'role_name'>>;

/**
 * Judge a shift AFTER a pending change, given only its id.
 *
 * For callers that change one intrinsic field of a stored row without holding
 * the rest of it — `moveShift` knows a date and nothing else, the assign
 * command knows a start and end time. Evaluating the patch alone would be
 * meaningless: a new date says nothing about whether the shift is long enough
 * for that date, which is the entire question a re-date raises.
 *
 * Merged with `!== undefined` rather than object spread, for the reason
 * `updateShift` already documents: a spread copies a key that is
 * present-but-undefined, so `{ target_employment_type: undefined }` would blank
 * an 'FT' target down to the untargeted default and silently relax the 7.6h
 * floor to three hours.
 *
 * A row that cannot be read is NOT a pass. It throws, because the alternative
 * is a gate that opens whenever the network is unreliable.
 */
export async function assertShapeForShiftId(
    shiftId: string,
    patch: ShapePatch,
    options: ShapeGateOptions = {},
): Promise<ShapeResult> {
    const { data, error } = await supabase
        .from('shifts')
        .select(SHAPE_COLUMNS)
        .eq('id', shiftId)
        .maybeSingle();

    if (error) throw error;
    if (!data) throw new Error(`Shift ${shiftId} could not be read, so its shape cannot be checked.`);

    const current = data as unknown as {
        shift_date: string; start_time: string; end_time: string;
        unpaid_break_minutes: number | null; paid_break_minutes: number | null;
        break_start: string | null; break_end: string | null;
        unpaid_breaks?: ScheduledBreakItem[] | null;
        is_training: boolean | null; target_employment_type: string | null;
        target_requires_flexible: boolean | null; role_id: string | null;
        roles?: { name?: string | null } | null;
        organization_id?: string | null;
        organizations?: { jurisdiction?: string | null } | null;
    };

    const pick = <K extends keyof ShapePatch & keyof typeof current>(key: K) =>
        (patch[key] !== undefined ? patch[key] : current[key]);

    const organizationId = pick('organization_id') as string | null | undefined;
    const jurisdiction =
        patch.jurisdiction !== undefined
            ? patch.jurisdiction
            : (patch.organization_id === undefined ? current.organizations?.jurisdiction ?? null : null);

    return assertShapeForRow(
        {
            shift_date:               pick('shift_date') as string,
            start_time:               pick('start_time') as string,
            end_time:                 pick('end_time') as string,
            unpaid_break_minutes:     pick('unpaid_break_minutes') as number | null,
            paid_break_minutes:       pick('paid_break_minutes') as number | null,
            break_start:              pick('break_start') as string | null,
            break_end:                pick('break_end') as string | null,
            unpaid_breaks:
                patch.unpaid_breaks !== undefined
                    ? patch.unpaid_breaks
                    : (patch.break_start !== undefined || patch.break_end !== undefined)
                        ? null
                        : (current.unpaid_breaks ?? null),
            is_training:              pick('is_training') as boolean | null,
            target_employment_type:   pick('target_employment_type') as string | null,
            target_requires_flexible: pick('target_requires_flexible') as boolean | null,
            role_id:                  pick('role_id') as string | null,
            // The joined role travels with the row, so a patch that leaves
            // `role_id` alone needs no second lookup.
            role_name: patch.role_id === undefined ? current.roles?.name ?? null : null,
            organization_id: organizationId ?? null,
            jurisdiction,
        },
        options,
    );
}
