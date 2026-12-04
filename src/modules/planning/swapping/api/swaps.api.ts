import { supabase } from '@/platform/supabase/client';
import { SwapRequestWithDetails } from '../model/swap.types';
import { isValidUuid } from '@/modules/rosters/domain/shift.entity';

import { applyShiftOp } from '@/modules/rosters/api/shifts.api';
import { mapShiftOpResultToUx } from '@/modules/rosters/domain/shift-ops.contract';
import { ShiftTimeRange, swapEvaluator, runSwapGuards, SwapGuardError } from '@/modules/compliance';
import { fetchV8EmployeeContext, fetchEmployeeShiftsV2 } from '@/modules/compliance/employee-context';
import type { V8ContractType } from '@/modules/compliance/v8/types';
import type { V8OrchestratorShift } from '@/modules/compliance/v8/orchestrator/types';
import type { Tables } from '@/platform/supabase/types';

// Embedded profile columns for swap participants. Never `*`: contact and
// personal columns (phone, date of birth, emergency contacts) are not
// readable by other users, and `*` would make PostgREST fail the whole query.
/** Days either side of the requester's shift that both parties' history spans. */
const SWAP_HISTORY_WINDOW_DAYS = 30;
const SWAP_PROFILE_COLUMNS = 'id, first_name, last_name, full_name, email, avatar_url, employment_type';
const SWAP_SHIFT_GROUP_EMBED = 'shift_subgroup:shift_subgroups(id, name, group_id, shift_groups(id, name, color))';

/**
 * The shift columns the swap screens, the swap compliance check and the
 * approval gateway read. Never `*` (57 columns, twice per swap plus once per
 * offer). Typed against the generated `shifts` row, so a column the database
 * drops is a compile error here instead of a PostgREST 400 at runtime:
 * `sub_group_name` was dropped on 2026-11-02 and, named here as a string, it
 * failed every swap read that embedded offers.
 */
const SWAP_SHIFT_FIELDS = [
    'id', 'version', 'shift_date', 'start_time', 'end_time', 'start_at', 'end_at', 'timezone',
    'paid_break_minutes', 'unpaid_break_minutes', 'net_length_minutes', 'scheduled_length_minutes',
    'is_training', 'notes', 'lifecycle_status', 'subgroup_id', 'target_employment_type',
    'organization_id', 'department_id', 'sub_department_id', 'role_id',
    'assigned_employee_id', 'user_contract_id',
] as const satisfies readonly (keyof Tables<'shifts'>)[];
const SWAP_SHIFT_COLUMNS = SWAP_SHIFT_FIELDS.join(', ');

/** `alias:shifts!fk(columns + relations)`; `inner` when a filter targets this embed. */
const swapShiftEmbed = (alias: string, fk: string, inner = false): string =>
    `${alias}:shifts!${fk}${inner ? '!inner' : ''}(${SWAP_SHIFT_COLUMNS}, roles(name, remuneration_level), ` +
    `departments(name), sub_departments(name), organizations(name), ${SWAP_SHIFT_GROUP_EMBED})`;

/**
 * A shift_swaps row with both shifts and both people. `innerRequesterShift`
 * when the caller filters on the requester shift: a filter on a non-inner
 * embed only blanks the embed, and the row still comes back.
 */
const swapRequestSelect = (innerRequesterShift = false): string => `*,
    ${swapShiftEmbed('requester_shift', 'requester_shift_id', innerRequesterShift)},
    ${swapShiftEmbed('target_shift', 'target_shift_id')},
    requested_by:profiles!requester_id(${SWAP_PROFILE_COLUMNS}),
    swap_with:profiles!target_id(${SWAP_PROFILE_COLUMNS})`;

// Audit C-4: the swap engine's SwapPartyInput.contract_type uses the
// shorthand 'FT' | 'PT' | 'CASUAL' union; fetchV8EmployeeContext (the
// same helper the manager-approval orchestrator uses) returns the V2
// orchestrator's 'FULL_TIME' | 'PART_TIME' | 'CASUAL' | 'FLEXI_PART_TIME'.
// Map between them rather than introduce a second contract-type vocabulary.
//
// This used to carry a fifth case, 'STUDENT_VISA' → 'CASUAL', on the reasoning
// that "the underlying FT/PT/CASUAL value is not preserved once STUDENT_VISA
// overrides it upstream". That was an accurate description of the upstream
// defect and the wrong place to absorb it: the visa condition is now a
// separate axis that never displaces an employment type, so both facts survive
// and are forwarded independently below.
/**
 * Map a V8 contract type onto the swap engine's narrower vocabulary.
 *
 * Takes the full `V8ContractType` deliberately. The parameter used to list only
 * four of the five members, omitting `FLEXI_PART_TIME` — so a flexi part-timer
 * fell through to `default: return null` and reached the swap evaluator with NO
 * contract type at all, silently skipping every contract-specific rule for
 * exactly the cohort whose hours are most variable. Typing it as
 * `V8ContractType` means a future member is a compile error here rather than a
 * silent null.
 */
const toSwapEngineContractType = (
    t: V8ContractType | null | undefined,
): 'FT' | 'PT' | 'CASUAL' | null => {
    switch (t) {
        case 'FULL_TIME': return 'FT';
        case 'PART_TIME': return 'PT';
        // Flexi part-time is a part-time variant (variable rostered hours
        // against a part-time contract), not a casual engagement.
        case 'FLEXI_PART_TIME': return 'PT';
        case 'CASUAL': return 'CASUAL';
        default: return null;
    }
};

// Type assertion helper for Supabase queries with tables not in generated types
const db = supabase as any;

// §9 Time Lock: Swap actions are forbidden once the shift has started
import { parseZonedDateTime } from '@/modules/core/lib/date.utils';

const assertNotTimeLocked = (shiftDate: string, startTime: string): Date => {
    // Use centralized date utilities to handle timezone parsing correctly
    const shiftStart = parseZonedDateTime(shiftDate, startTime);

    if (shiftStart.getTime() <= Date.now()) {
        throw new Error(`Time locked: shift has already started. Swap actions are forbidden.`);
    }
    return shiftStart;
};

/**
 * Validate swap compliance using the Constraint Solver.
 *
 * Replaces sequential per-employee rule checks with a simultaneous scenario
 * evaluation — all constraints applied to both parties' hypothetical schedules
 * at once.
 *
 * @returns SolverResult (feasible = no blocking violations for either party)
 */
const validateSwapCompliance = async (
    requesterId: string,
    requesterShift: any,
    offererId: string,
    offeredShift: any,
    options: { swapId?: string } = {}
) => {
    // Fetch rosters AND real employment context for BOTH parties. Audit C-4:
    // this compliance check previously never fetched contract_type/
    // contracted_weekly_hours/leave_days at all, so every swap silently ran
    // through the engine as if both parties were CASUAL.
    //
    // History comes from get_employee_shift_window, not a shifts SELECT: RLS
    // lets an employee see only their own shifts plus the swapped ones, so the
    // requester saw almost none of the offerer's roster and the offerer's
    // cumulative rules passed on an empty history. The RPC lets the two
    // parties to a live swap read each other (20261028060930), crosses
    // departments, and rejects rather than returning [] when it cannot read.
    const [requesterRoster, offererRoster, requesterCtx, offererCtx] = await Promise.all([
        fetchEmployeeShiftsV2(requesterId, requesterShift.shift_date, SWAP_HISTORY_WINDOW_DAYS),
        fetchEmployeeShiftsV2(offererId, requesterShift.shift_date, SWAP_HISTORY_WINDOW_DAYS),
        fetchV8EmployeeContext(requesterId),
        fetchV8EmployeeContext(offererId),
    ]);

    // Pre-flight guards: entity validity, concurrency, active employees (#1, #16, #21, #25)
    const guardResult = await runSwapGuards({
        shiftIds: [requesterShift.id, offeredShift?.id].filter(Boolean),
        employeeIds: [requesterId, offererId],
        currentSwapId: options.swapId,
    });

    if (!guardResult.passed) throw new SwapGuardError(guardResult);

    // Map rosters to ShiftTimeRange[]
    const toTimeRange = (s: any): ShiftTimeRange => ({
        shift_date: s.shift_date,
        start_time: s.start_time,
        end_time: s.end_time,
        unpaid_break_minutes: s.unpaid_break_minutes || 0,
    });
    const historyRange = (s: V8OrchestratorShift) => ({
        shift_date: s.date,
        start_time: s.start_time,
        end_time: s.end_time,
        unpaid_break_minutes: s.unpaid_break_minutes ?? 0,
        id: s.id,
    });

    // Run the constraint solver — all 8 constraints simultaneously on both parties
    const solverResult = swapEvaluator.evaluate({
        partyA: {
            employee_id: requesterId,
            name: 'Requester',
            current_shifts: requesterRoster.map(historyRange) as any,
            shift_to_give: { ...toTimeRange(requesterShift), id: requesterShift.id } as any,
            contract_type: toSwapEngineContractType(requesterCtx.contract_type),
            contracted_weekly_hours: requesterCtx.contracted_weekly_hours || undefined,
            leave_days: requesterCtx.leave_days,
            is_security_role: requesterCtx.is_security_role,
            // Per-party, because the visa is a fact about the person. The
            // swap engine has carried this field all along and no caller ever
            // set it, so V8_STUDENT_VISA_LIMIT could not fire on a swap.
            is_student_visa: requesterCtx.is_student_visa,
        },
        partyB: {
            employee_id: offererId,
            name: 'Offerer',
            current_shifts: offererRoster.map(historyRange) as any,
            shift_to_give: { ...toTimeRange(offeredShift), id: offeredShift?.id } as any,
            contract_type: toSwapEngineContractType(offererCtx.contract_type),
            contracted_weekly_hours: offererCtx.contracted_weekly_hours || undefined,
            leave_days: offererCtx.leave_days,
            is_security_role: offererCtx.is_security_role,
            // Per-party, because the visa is a fact about the person. The
            // swap engine has carried this field all along and no caller ever
            // set it, so V8_STUDENT_VISA_LIMIT could not fire on a swap.
            is_student_visa: offererCtx.is_student_visa,
        },
    });

    return {
        solverResult,
        feasible: solverResult.feasible,
        timestamp: new Date().toISOString(),
    };
};

// ShiftSwap interface for MySwaps page (matches DB structure more closely)
export interface ShiftSwap {
    id: string;
    requester_shift_id: string;
    requester_id: string; // FK to profiles
    target_id: string | null; // FK to profiles
    target_shift_id: string | null;
    reason: string | null;
    status: 'OPEN' | 'MANAGER_PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED';
    created_at: string;
    updated_at: string;
}

// Type for creating swap requests
export interface CreateSwapData {
    requesterV8ShiftId: string;
    swapWithEmployeeId?: string | null;
    reason?: string | null;
}

// Extended interface with relations
export interface ShiftSwapRelations extends ShiftSwap {
    requester_shift?: any; // Was original_shift
    target_shift?: any;   // Was offered_shift
    requested_by?: any; // profile
    swap_with?: any; // profile
}

// Interface for an offer received on a swap request (1-to-many model)
export interface SwapOffer {
    id: string;
    swap_request_id: string;
    offerer_id: string;
    offered_shift_id?: string;
    status: 'SUBMITTED' | 'SELECTED' | 'REJECTED' | 'WITHDRAWN' | 'EXPIRED' | 'ACCEPTED' | 'CANCELLED';
    compliance_snapshot?: any;
    created_at: string;
    offerer?: any; // Profile relation
    offered_shift?: any; // Shift relation
}

export const swapsApi = {
    // ----------------------------------------------------------------
    // 1. CREATE
    // ----------------------------------------------------------------

    /**
     * Create a new swap request. One round trip: the definer RPC inserts the
     * OPEN request (trg_set_swap_expires_at stamps expires_at), flips the shift
     * to TradeRequested (S4 → S6), derives the requester from auth.uid(),
     * checks ownership, and refuses a shift that has started (TIME_LOCKED).
     */
    async createSwapRequest(
        requesterV8ShiftId: string,
        swapWithEmployeeId: string | null = null,
        reason: string | null = null
    ): Promise<{ id: string }> {
        const { data: rpcResult, error: rpcError } = await db.rpc('sm_create_swap_request', {
            p_requester_shift_id: requesterV8ShiftId,
            p_target_id: swapWithEmployeeId,
            p_reason: reason,
        });
        if (rpcError) throw rpcError;
        if (!rpcResult?.success) {
            throw new Error(rpcResult?.error ?? 'Failed to create swap request');
        }
        return { id: rpcResult.swap_id };
    },

    // ----------------------------------------------------------------
    // 2. READ
    // ----------------------------------------------------------------

    /**
     * Swap requests I posted, plus the requests I have offered on (each
     * carrying my offer). Optionally narrowed to one organisation.
     */
    async getMySwaps(employeeId: string, filters?: { organizationId?: string }): Promise<ShiftSwapRelations[]> {
        const orgId = filters?.organizationId;
        const inner = !!orgId;

        let requestsQuery = db
            .from('shift_swaps')
            .select(swapRequestSelect(inner))
            .eq('requester_id', employeeId);

        let offersQuery = db
            .from('swap_offers')
            .select(`*,
                swap_request:shift_swaps!swap_request_id${inner ? '!inner' : ''}(${swapRequestSelect(inner)}),
                ${swapShiftEmbed('offered_shift', 'offered_shift_id')}`)
            .eq('offerer_id', employeeId);

        if (orgId) {
            requestsQuery = requestsQuery.eq('requester_shift.organization_id', orgId);
            offersQuery = offersQuery.eq('swap_request.requester_shift.organization_id', orgId);
        }

        const [requestsResult, offersResult] = await Promise.all([requestsQuery, offersQuery]);

        if (requestsResult.error) throw requestsResult.error;
        if (offersResult.error) throw offersResult.error;

        const myRequests = requestsResult.data || [];

        // The parent request of each of my offers, carrying that offer so the
        // UI can read myOffer?.status.
        const myOffersAsSwaps = (offersResult.data || [])
            .filter((o: any) => o.swap_request)
            .map((o: any) => ({
                ...o.swap_request,
                swap_offers: [{
                    id: o.id,
                    swap_request_id: o.swap_request_id,
                    offerer_id: o.offerer_id,
                    offered_shift_id: o.offered_shift_id,
                    offered_shift: o.offered_shift,
                    status: o.status,
                    created_at: o.created_at,
                }],
            }));

        const allSwaps = [...myRequests, ...myOffersAsSwaps];
        const uniqueSwaps = Array.from(new Map(allSwaps.map(item => [item.id, item])).values());

        return (uniqueSwaps.map(mapDbToSwapRequest) as unknown) as ShiftSwapRelations[];
    },

    /**
     * Get available swap requests (Marketplace).
     */
    async getAvailableSwaps(
        currentEmployeeId: string,
        filters: {
            organizationId: string;
            departmentId?: string | string[];
            subDepartmentId?: string | string[];
        }
    ): Promise<ShiftSwapRelations[]> {
        const { organizationId, departmentId, subDepartmentId } = filters;

        // Inner join on the requester shift: the org/hierarchy filters target it.
        let query = db
            .from('shift_swaps')
            .select(swapRequestSelect(true))
            .eq('status', 'OPEN')
            .is('target_id', null)
            .neq('requester_id', currentEmployeeId)
            .eq('requester_shift.organization_id', organizationId);

        // Hierarchy Filters
        if (subDepartmentId) {
            if (Array.isArray(subDepartmentId) && subDepartmentId.length > 0) {
                query = query.in('requester_shift.sub_department_id', subDepartmentId);
            } else if (typeof subDepartmentId === 'string' && isValidUuid(subDepartmentId)) {
                query = query.eq('requester_shift.sub_department_id', subDepartmentId);
            }
        } else if (departmentId) {
            if (Array.isArray(departmentId) && departmentId.length > 0) {
                query = query.in('requester_shift.department_id', departmentId);
            } else if (typeof departmentId === 'string' && isValidUuid(departmentId)) {
                query = query.eq('requester_shift.department_id', departmentId);
            }
        }

        const { data, error } = await query;
        if (error) throw error;

        return (data || []).map(mapDbToSwapRequest);
    },

    /**
     * Get a single swap request by ID with full details
     */
    async getSwapById(swapId: string): Promise<SwapRequestWithDetails | null> {
        const { data, error } = await db
            .from('shift_swaps')
            .select(swapRequestSelect())
            .eq('id', swapId)
            .single();

        if (error) throw error;
        return data ? mapDbToSwapRequest(data) : null;
    },

    /**
     * Offer one of my shifts on a swap request. The server owns every rule:
     * one active offer per peer, the offered shift held to one trade, both
     * shifts confirmed and not started (docs/design/shift-trading §5).
     */
    async makeOffer(swapId: string, offeredShiftId: string): Promise<void> {
        await callOfferRpc('sm_submit_swap_offer', { p_swap_id: swapId, p_offered_shift_id: offeredShiftId });
    },

    /** Take back my pending offer; the offered shift is released. */
    async withdrawOffer(offerId: string): Promise<void> {
        await callOfferRpc('sm_withdraw_swap_offer', { p_offer_id: offerId });
    },

    /**
     * The current user's active (SUBMITTED) offers on swaps that are still
     * live (OPEN or MANAGER_PENDING). The offer modal reads which shifts are
     * already offered; the marketplace derives its "Already Offered" set from
     * the same rows (useSwaps), so this is the one query for both.
     */
    async getMyActiveOfferDetails(employeeId: string): Promise<{ swap_request_id: string; offered_shift_id: string | null }[]> {
        const { data, error } = await db
            .from('swap_offers')
            .select('swap_request_id, offered_shift_id, active_swap:shift_swaps!inner(status)')
            .eq('offerer_id', employeeId)
            .eq('status', 'SUBMITTED')
            .in('active_swap.status', ['OPEN', 'MANAGER_PENDING']);

        if (error) throw error;

        return data || [];
    },

    /**
     * Get offers for a specific swap request.
     * Fetches from swap_offers table.
     */
    async getSwapOffers(swapId: string): Promise<SwapOffer[]> {
        const { data, error } = await db
            .from('swap_offers')
            .select(`*,
                offerer:profiles!offerer_id(${SWAP_PROFILE_COLUMNS}),
                ${swapShiftEmbed('offered_shift', 'offered_shift_id')}`)
            .eq('swap_request_id', swapId)
            .order('created_at', { ascending: false });

        // Throw, never []: an empty list reads as "no offers yet", which is how
        // a failing select hid every offer from requesters for a month.
        if (error) throw error;

        return (data || []).map(offer => ({
            ...offer,
            offerer: mapDbEmployee(offer.offerer),
            offered_shift: mapDbShift(offer.offered_shift)
        }));
    },

    /**
     * Swap requests in the manager's scope, newest first, each with its offers.
     * `from`/`to` (yyyy-MM-dd) bound the requester shift's date on the server.
     */
    async fetchSwapRequests(filters: {
        status?: string;
        organizationId: string; // Mandatory for managers
        departmentId?: string | string[];
        subDepartmentId?: string | string[];
        from?: string;
        to?: string;
    }): Promise<SwapRequestWithDetails[]> {
        const { organizationId, departmentId, subDepartmentId, from, to } = filters;

        // Inner join on the requester shift: org, hierarchy and date filters target it.
        let query = db
            .from('shift_swaps')
            .select(`${swapRequestSelect(true)},
                swap_offers (
                    id,
                    status,
                    compliance_snapshot,
                    offered_shift_id,
                    offerer_id,
                    ${swapShiftEmbed('offered_shift', 'offered_shift_id')},
                    offerer:profiles!offerer_id(id, first_name, last_name, avatar_url)
                )`)
            .eq('requester_shift.organization_id', organizationId)
            .order('created_at', { ascending: false });

        if (filters.status && filters.status !== 'all') {
            query = query.eq('status', filters.status);
        }
        if (from) query = query.gte('requester_shift.shift_date', from);
        if (to) query = query.lte('requester_shift.shift_date', to);

        // Hierarchy Filters
        if (subDepartmentId) {
            if (Array.isArray(subDepartmentId) && subDepartmentId.length > 0) {
                query = query.in('requester_shift.sub_department_id', subDepartmentId);
            } else if (typeof subDepartmentId === 'string' && isValidUuid(subDepartmentId)) {
                query = query.eq('requester_shift.sub_department_id', subDepartmentId);
            }
        } else if (departmentId) {
            if (Array.isArray(departmentId) && departmentId.length > 0) {
                query = query.in('requester_shift.department_id', departmentId);
            } else if (typeof departmentId === 'string' && isValidUuid(departmentId)) {
                query = query.eq('requester_shift.department_id', departmentId);
            }
        }

        const { data, error } = await query;
        if (error) throw error;

        return (data || []).map(mapDbToSwapRequest);
    },

    // ----------------------------------------------------------------
    // 3. UPDATE (Actions)
    // ----------------------------------------------------------------

    async approveSwapRequest(requestId: string): Promise<void> {
        // 1. Get the swap details — shift_swaps is AUTHORITATIVE (§10 Invariant 3)
        const swap = await this.getSwapById(requestId);
        if (!swap) throw new Error("Swap request not found");

        // §9 Time Lock Check
        if (swap.originalShift?.shift_date && swap.originalShift?.start_time) {
            assertNotTimeLocked(swap.originalShift.shift_date, swap.originalShift.start_time);
        }

        // 2. Resolve target employee — shift_swaps.target_id is authoritative
        const effectiveTargetId = swap.swap_with_employee_id;
        if (!effectiveTargetId) {
            throw new Error("No target employee on this swap request. Was an offer selected?");
        }

        // 3. The offered shift is the swap row's own target_shift (sm_accept_trade
        //    sets target_shift_id from the selected offer; an offer always has a shift).
        const offeredShiftData: any = swap.requestedShift ?? null;
        if (!offeredShiftData) {
            throw new Error('Could not load the offered shift for this swap. Please refresh and try again.');
        }

        // §9 Time Lock: also guard the offered shift — neither shift may have started
        if (offeredShiftData.shift_date && offeredShiftData.start_time) {
            assertNotTimeLocked(offeredShiftData.shift_date, offeredShiftData.start_time);
        }

        // 4. Re-verify compliance at approval time. No drift snapshot: both shifts
        //    are Published, and trg_shift_published_frozen refuses edits to them.
        const complianceCheck = await validateSwapCompliance(
            swap.requested_by_employee_id,
            swap.originalShift,
            effectiveTargetId,
            offeredShiftData,
            { swapId: requestId }
        );

        if (!complianceCheck.feasible) {
            const blockers = complianceCheck.solverResult.violations
                .filter(v => v.blocking)
                .map(v => `[${v.employee_name}] ${v.summary}`)
                .join('; ');
            throw new Error(`Compliance violation detected. Cannot approve swap. ${blockers}`);
        }

        // 5+6. Execute via the shift-mutation gateway (optimistic concurrency) — §4 T5.
        // Compliance was just verified above, so we assert compliance_ok. The gateway
        // resolves the MANAGER_PENDING shift_swaps row, delegates the 2-way (or
        // giveaway) reassignment to sm_approve_peer_swap using the row's own ids,
        // marks the swap APPROVED, and version-guards the requester shift — closing
        // the concurrent double-approve hole the old direct update had (it lacked a
        // status guard). S7 ↔ MANAGER_PENDING is kept in sync by sm_accept_trade.
        // Optimistic-concurrency basis must be the version the view was loaded at
        // (a stale view should correctly conflict). Never silently fall back to 0
        // — that forces a confusing VERSION_CONFLICT since versions start at 1.
        const expectedVersion = swap.originalShift?.version;
        if (expectedVersion == null) {
            throw new Error('Could not determine the shift version. Please refresh and try again.');
        }
        const approveResult = await applyShiftOp({
            shiftId: swap.original_shift_id,
            expectedVersion,
            op: 'approve_trade',
            payload: { compliance_ok: true },
        });

        if (!approveResult.ok) {
            throw new Error(mapShiftOpResultToUx(approveResult).toast ?? 'Could not approve swap.');
        }
    },

    async rejectSwapRequest(requestId: string, reason?: string): Promise<void> {
        // §4 T6: Only allowed from MANAGER_PENDING. Also fetch the requester shift's
        // version for the gateway's optimistic CAS.
        const { data, error: fetchErr } = await db
            .from('shift_swaps')
            .select('status, requester_shift_id, requester_shift:shifts!requester_shift_id(version)')
            .eq('id', requestId).single();
        if (fetchErr || !data) throw fetchErr || new Error('Swap not found');
        if (data.status !== 'MANAGER_PENDING') {
            throw new Error(`Cannot reject swap in state '${data.status}'. Must be MANAGER_PENDING.`);
        }

        // Execute via the shift-mutation gateway: it flips the shift_swaps row to
        // REJECTED and reverts BOTH shifts to NoTrade, with version-CAS + an
        // actor-stamped audit event. (S7 ↔ MANAGER_PENDING is kept in sync by
        // sm_accept_trade, so the gateway's S7 FSM guard is satisfied.)
        const requesterShift = Array.isArray(data.requester_shift)
            ? data.requester_shift[0]
            : data.requester_shift;
        const expectedVersion = requesterShift?.version;
        if (expectedVersion == null) {
            throw new Error('Could not determine the shift version. Please refresh and try again.');
        }
        const result = await applyShiftOp({
            shiftId: data.requester_shift_id,
            expectedVersion,
            op: 'reject_trade',
            payload: { reason: reason ?? 'Manager Action' },
        });
        if (!result.ok) {
            throw new Error(mapShiftOpResultToUx(result).toast ?? 'Could not reject swap.');
        }
    },

    async cancelSwapRequest(swapId: string): Promise<void> {
        // §4 T7: atomic cancel via the definer RPC — flips the swap to CANCELLED
        // and reverts every shift in the trade to NoTrade (S6/S7 → S4) in one
        // transaction; state guard and requester/manager authorization are
        // enforced server-side.
        const { data: rpcResult, error } = await db.rpc('sm_cancel_swap_request', {
            p_swap_id: swapId,
        });
        if (error) throw error;
        if (!rpcResult?.success) {
            throw new Error(rpcResult?.error ?? 'Failed to cancel swap');
        }
    },

    async acceptTrade(swapId: string, offerId: string, offererId: string, offerV8ShiftId?: string): Promise<void> {
        // 1. The swap (status guard + requester shift) and the offered shift, in parallel.
        const [swapResult, offeredResult] = await Promise.all([
            db.from('shift_swaps')
                .select(`id, status, requester_id, requester_shift:shifts!requester_shift_id(${SWAP_SHIFT_COLUMNS})`)
                .eq('id', swapId)
                .single(),
            offerV8ShiftId
                ? db.from('shifts').select(SWAP_SHIFT_COLUMNS).eq('id', offerV8ShiftId).single()
                : Promise.resolve({ data: null, error: null }),
        ]);
        const { data: swapRequest, error: fetchError } = swapResult;
        if (fetchError || !swapRequest) throw fetchError || new Error("Swap request not found");

        if (swapRequest.status !== 'OPEN') {
            throw new Error("Swap request is no longer OPEN. It may have been accepted or cancelled.");
        }

        // 2. Run Compliance Check for Snapshot
        // §9 Time Lock Check
        assertNotTimeLocked(
            swapRequest.requester_shift.shift_date,
            swapRequest.requester_shift.start_time
        );

        const offeredShift: any = offeredResult.data ?? null;

        const complianceSnapshot = await validateSwapCompliance(
            swapRequest.requester_id,
            swapRequest.requester_shift,
            offererId,
            offeredShift,
            { swapId: swapId }
        );

        if (!complianceSnapshot.feasible) {
            const blockers = complianceSnapshot.solverResult.violations
                .filter(v => v.blocking)
                .map(v => `[${v.employee_name}] ${v.summary}`)
                .join('; ');
            throw new Error(`Compliance violation detected. Cannot accept offer. ${blockers}`);
        }

        // 4–7. Atomically: move swap → MANAGER_PENDING, select offer, reject others, lock both shifts.
        // sm_accept_trade uses FOR UPDATE to prevent double-acceptance races.
        const { data: rpcResult, error: rpcError } = await db.rpc('sm_accept_trade', {
            p_swap_id:              swapId,
            p_offer_id:             offerId,
            p_offerer_id:           offererId,
            p_offer_shift_id:       offerV8ShiftId ?? null,
            p_compliance_snapshot:  complianceSnapshot as any,
        });

        if (rpcError) throw rpcError;
        if (rpcResult && !rpcResult.success) {
            throw new Error(rpcResult.error ?? 'Failed to accept trade');
        }

    },

    /** The request owner declines one offer; the request stays open. */
    async declineOffer(offerId: string): Promise<void> {
        await callOfferRpc('sm_decline_swap_offer', { p_offer_id: offerId });
    }
};

/** Offer RPCs report refusals as { success: false, error } rather than raising. */
async function callOfferRpc(fn: string, args: Record<string, string>): Promise<void> {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error ?? 'The offer could not be updated');
}

// Helper to map DB columns to Frontend Model
function mapDbToSwapRequest(row: any): SwapRequestWithDetails {
    const originalShift = mapDbShift(row.requester_shift);
    const requestedShift = mapDbShift(row.target_shift);
    const requestorEmployee = mapDbEmployee(row.requested_by);
    const targetEmployee = mapDbEmployee(row.swap_with);

    return {
        id: row.id,
        // Map DB columns to Frontend Model Properties (CamelCase)
        original_shift_id: row.requester_shift_id,
        requested_by_employee_id: row.requester_id,
        swap_with_employee_id: row.target_id,
        offered_shift_id: row.target_shift_id,
        // Metadata
        status: row.status,
        reason: row.reason,
        created_at: row.created_at,
        updated_at: row.updated_at,

        // Relations (CamelCase)
        originalShift,
        requestedShift,
        requestorEmployee,
        targetEmployee,
        swap_offers: (row.swap_offers || []).map((offer: any) => ({
            ...offer,
            offered_shift: mapDbShift(offer.offered_shift),
            offerer: mapDbEmployee(offer.offerer)
        })),

        // snake_case names the employee pages still read
        requester_shift: originalShift,
        requested_by: requestorEmployee,
        requester_shift_id: row.requester_shift_id,
        requester_id: row.requester_id,
        target_shift_id: row.target_shift_id,
    } as any; // Cast to any to satisfy multiple conflicting interfaces
}

function mapDbShift(shift: any): any {
    if (!shift) return undefined;

    const rawSub = shift.shift_subgroup;
    const sub = Array.isArray(rawSub) ? rawSub[0] : rawSub;
    const rawSg = sub?.shift_groups;
    const sg = Array.isArray(rawSg) ? rawSg[0] : rawSg;

    // Map snake_case to CamelCase, including nested relations
    return {
        ...shift, // Spread raw data to keep ID and others if needed
        id: shift.id,
        organizationId: shift.organization_id,
        departmentId: shift.department_id,
        subDepartmentId: shift.sub_department_id,
        shiftDate: shift.shift_date,
        startTime: shift.start_time,
        endTime: shift.end_time,
        roleId: shift.role_id,
        netLength: shift.net_length_minutes,
        paidBreakDuration: shift.paid_break_minutes ?? 0,
        unpaidBreakDuration: shift.unpaid_break_minutes ?? 0,
        lifecycleStatus: shift.lifecycle_status,
        stateId: undefined,
        subgroup_id: shift.subgroup_id ?? sub?.id ?? null,
        // Group fields come only from the subgroup embed; shifts has no such columns.
        group_id: sg?.id ?? sub?.group_id ?? null,
        group_name: sg?.name ?? null,
        group_color: sg?.color ?? null,
        sub_group_name: sub?.name ?? null,
        shift_subgroup: sub ?? null,

        // Relations explicitly requested in SwapRequestWithDetails
        roles: shift.roles,
        departments: shift.departments,
        sub_departments: shift.sub_departments,
        organizations: shift.organizations,
    };
}

function mapDbEmployee(profile: any): any {
    if (!profile) return undefined;

    return {
        ...profile,
        id: profile.id,
        firstName: profile.first_name,
        lastName: profile.last_name,
        fullName: profile.first_name && profile.last_name
            ? `${profile.first_name} ${profile.last_name}`.trim()
            : (profile.full_name || profile.email),
        avatarUrl: profile.avatar_url,
        email: profile.email
    };
}

