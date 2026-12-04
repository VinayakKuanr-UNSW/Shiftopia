/**
 * Characterisation suite — Roster create & bulk publish (`shifts.commands.ts`).
 *
 * Pins today's verdicts across:
 *   - shiftsCommands.createShift (shape gate + RPC compliance check when assigned)
 *   - shiftsCommands.bulkPublishShifts (RPC compliance check + engineReached guard)
 *   - shiftsCommands.validateBulkPublishCompliance (preview matches publish gate)
 *   - validateCompliance fallback behavior (pinned pre-Step 6; Step 6 changes fallback to UNCHECKED)
 *
 * Mocks RPC responses with `src/test/ebaEngineRows.ts` (`engineRowsFor`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { addDays, format } from 'date-fns';
import { engineRowsFor } from '@/test/ebaEngineRows';
import { IDS } from './_helpers';
import { seedIccRuleSet } from '@/modules/compliance/testing';

const FUTURE_DATE = format(addDays(new Date(), 14), 'yyyy-MM-dd');

const h = vi.hoisted(() => ({
    ebaRpcResponse: { data: null, error: null } as { data: unknown; error: unknown },
    bulkShiftRows: [] as Array<Record<string, unknown>>,
    roles: [{ id: '44444444-4444-4444-8444-444444444444', name: 'Event Attendant' }],
    rpcCalls: [] as Array<{ fn: string; args: unknown }>,
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        from: (table: string) => ({
            select: () => {
                if (table === 'roles') {
                    return Promise.resolve({ data: h.roles, error: null });
                }
                if (table === 'organizations') {
                    return {
                        eq: () => ({
                            maybeSingle: () => Promise.resolve({ data: { jurisdiction: 'AU-NSW' }, error: null }),
                        }),
                    };
                }
                if (table === 'shifts') {
                    return {
                        in: () => Promise.resolve({ data: h.bulkShiftRows, error: null }),
                        eq: () => ({
                            maybeSingle: () => Promise.resolve({ data: h.bulkShiftRows[0] ?? null, error: null }),
                        }),
                    };
                }
                return Promise.resolve({ data: [], error: null });
            },
        }),
        rpc: (fn: string, args: unknown) => {
            if (fn === 'eba_check_assignment') {
                return Promise.resolve(h.ebaRpcResponse);
            }
            h.rpcCalls.push({ fn, args });
            return Promise.resolve({ data: null, error: null });
        },
    },
}));

vi.mock('@/platform/supabase/rpc/client', () => ({
    requireUser: async () => ({ id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }),
    callRpc: async (fn: string, args: unknown) => {
        h.rpcCalls.push({ fn, args });
        return '55555555-5555-4555-8555-555555555551';
    },
    callAuthenticatedRpc: async (fn: string, buildArgs: (uid: string) => unknown) => {
        const args = typeof buildArgs === 'function' ? buildArgs('ffffffff-ffff-4fff-8fff-ffffffffffff') : buildArgs;
        h.rpcCalls.push({ fn, args });
        if (fn === 'sm_bulk_publish_shifts') {
            const ids = (args as { p_shift_ids?: string[] }).p_shift_ids ?? [];
            return { success: true, success_count: ids.length, failure_count: 0, stale_ids: [] };
        }
        return { code: 'APPLIED', version: 2 };
    },
    callAuthenticatedVoidRpc: async (fn: string, args: unknown) => {
        h.rpcCalls.push({ fn, args });
    },
}));

vi.mock('@/modules/rosters/api/shifts.queries', () => ({
    shiftsQueries: {
        getShiftById: async (id: string) => ({
            id,
            version: 1,
            shift_date: FUTURE_DATE,
            start_time: '09:00',
            end_time: '17:30',
            unpaid_break_minutes: 30,
            break_start: '13:00',
            break_end: '13:30',
            paid_break_minutes: 30,
            is_training: false,
            role_id: IDS.ROLE_GENERAL,
        }),
        getPublishCheckRows: async (ids: string[]) =>
            new Map(
                h.bulkShiftRows
                    .filter(r => ids.includes(String(r.id)))
                    .map(r => [String(r.id), r]),
            ),
    },
}));

import { shiftsCommands } from '@/modules/rosters/api/shifts.commands';
import { validateCompliance } from '../../engines/server';
import { resetSecurityRoleCache } from '@/modules/rosters/api/shift-shape-gate';
import { ComplianceError, ComplianceUnavailableError } from '@/platform/supabase/rpc/errors';
import type { Shift } from '@/modules/rosters/domain/shift.entity';

const lawfulCreate = {
    department_id: IDS.DEPT,
    organization_id: IDS.ORG,
    sub_department_id: IDS.SUBDEPT,
    subgroup_id: IDS.SUBDEPT,
    role_id: IDS.ROLE_GENERAL,
    shift_date: FUTURE_DATE,
    start_time: '09:00',
    end_time: '17:30',
    unpaid_break_minutes: 30,
    break_start: '13:00',
    break_end: '13:30',
    paid_break_minutes: 30,
    target_employment_type: 'Casual' as const,
};

function makeBulkRow(id: string, over: Record<string, unknown> = {}) {
    return {
        id,
        version: 1,
        lifecycle_status: 'Draft',
        assigned_employee_id: IDS.EMP_A,
        shift_date: FUTURE_DATE,
        start_time: '09:00',
        end_time: '17:30',
        unpaid_break_minutes: 30,
        timezone: 'Australia/Sydney',
        start_at: null,
        target_employment_type: 'Casual',
        ...over,
    };
}

describe('characterisation: roster create & publish (shifts.commands.ts)', () => {
    beforeEach(() => {
        resetSecurityRoleCache();
        seedIccRuleSet([IDS.ORG]);
        h.rpcCalls = [];
        h.ebaRpcResponse = engineRowsFor({ data: { status: 'passed' }, error: null });
        h.bulkShiftRows = [makeBulkRow(IDS.SHIFT_1)];
    });

    it('createShift creates a lawful assigned shift when eba_check_assignment passes', async () => {
        const created = await shiftsCommands.createShift({
            ...lawfulCreate,
            assigned_employee_id: IDS.EMP_A,
        });
        expect(created.id).toBe(IDS.SHIFT_1);
        expect(h.rpcCalls.some(c => c.fn === 'sm_create_shift')).toBe(true);
    });

    it('createShift throws ComplianceError when eba_check_assignment returns BLOCKING', async () => {
        h.ebaRpcResponse = engineRowsFor({
            data: { status: 'violated', violations: ['Rest gap under 10h'] },
            error: null,
        });
        await expect(
            shiftsCommands.createShift({ ...lawfulCreate, assigned_employee_id: IDS.EMP_A }),
        ).rejects.toBeInstanceOf(ComplianceError);
    });

    it('createShift throws ComplianceUnavailableError when eba_check_assignment errors', async () => {
        h.ebaRpcResponse = { data: null, error: { message: 'RPC timeout' } };
        await expect(
            shiftsCommands.createShift({ ...lawfulCreate, assigned_employee_id: IDS.EMP_A }),
        ).rejects.toBeInstanceOf(ComplianceUnavailableError);
    });

    it('bulkPublishShifts publishes PASS/WARNING shifts and refuses BLOCKING and unreachable-engine shifts', async () => {
        // 1. PASS
        const passRes = await shiftsCommands.bulkPublishShifts([IDS.SHIFT_1]);
        expect(passRes.publishedIds).toEqual([IDS.SHIFT_1]);
        expect(passRes.complianceFailed).toEqual([]);

        // 2. BLOCKING
        h.ebaRpcResponse = engineRowsFor({
            data: { status: 'violated', violations: ['Overlap'] },
            error: null,
        });
        const failRes = await shiftsCommands.bulkPublishShifts([IDS.SHIFT_1]);
        expect(failRes.publishedIds).toEqual([]);
        expect(failRes.complianceFailed.map(f => f.id)).toEqual([IDS.SHIFT_1]);

        // 3. Engine unreachable
        h.ebaRpcResponse = { data: null, error: { message: 'db unreachable' } };
        const unavailRes = await shiftsCommands.bulkPublishShifts([IDS.SHIFT_1]);
        expect(unavailRes.publishedIds).toEqual([]);
        expect(unavailRes.complianceFailed.map(f => f.id)).toEqual([IDS.SHIFT_1]);
    });

    it('validateBulkPublishCompliance categorises eligible, skipped, complianceFailed, and unreachable', async () => {
        const draftAssigned = makeBulkRow(IDS.SHIFT_1) as unknown as Shift;
        const alreadyPub = makeBulkRow(IDS.SHIFT_2, { lifecycle_status: 'Published' }) as unknown as Shift;
        const draftUnassigned = makeBulkRow(IDS.SHIFT_3, { assigned_employee_id: null }) as unknown as Shift;

        const passPreview = await shiftsCommands.validateBulkPublishCompliance([
            draftAssigned,
            alreadyPub,
            draftUnassigned,
        ]);
        expect(passPreview.eligible.sort()).toEqual([IDS.SHIFT_1, IDS.SHIFT_3].sort());
        expect(passPreview.skipped.map(s => s.id)).toEqual([IDS.SHIFT_2]);
        expect(passPreview.complianceFailed).toEqual([]);

        h.ebaRpcResponse = { data: null, error: { message: 'rpc failed' } };
        const unavailPreview = await shiftsCommands.validateBulkPublishCompliance([draftAssigned]);
        expect(unavailPreview.eligible).toEqual([]);
        expect(unavailPreview.complianceFailed.map(f => f.id)).toEqual([IDS.SHIFT_1]);
    });

    it('validateCompliance returns checksSkipped=[remote_evaluate_compliance] on RPC failure', async () => {
        h.ebaRpcResponse = { data: null, error: { message: 'rpc failed' } };
        const res = await validateCompliance({
            employeeId: IDS.EMP_A,
            shiftDate: FUTURE_DATE,
            startTime: '09:00:00',
            endTime: '17:30:00',
            netLengthMinutes: 480,
        });
        expect(res.checksSkipped).toContain('remote_evaluate_compliance');
    });
});
