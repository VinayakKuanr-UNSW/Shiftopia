/**
 * Regression guard for Phase 6 shift write commands:
 * createShift, updateShift, and moveShift write `subgroup_id` (the live
 * `shift_subgroups` list) instead of legacy `roster_subgroup_id` / `group_type`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
    rpc: vi.fn(),
    callRpc: vi.fn(),
    getShiftById: vi.fn(),
    applyShiftOp: vi.fn(),
}));

vi.mock('@/platform/supabase/client', () => ({
    supabase: {
        auth: {
            getUser: vi.fn().mockResolvedValue({ data: { user: { id: '11111111-1111-1111-1111-111111111111' } } }),
        },
        rpc: mocks.rpc,
    },
}));

vi.mock('@/platform/supabase/rpc/client', () => ({
    callRpc: mocks.callRpc,
    callAuthenticatedRpc: mocks.callRpc,
    requireUser: vi.fn().mockResolvedValue({ id: '11111111-1111-1111-1111-111111111111' }),
}));

vi.mock('../shift-shape-gate', () => ({
    assertShapeForRow: vi.fn().mockResolvedValue(undefined),
    assertShapeForShiftId: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../shifts.queries', () => ({
    shiftsQueries: {
        getShiftById: mocks.getShiftById,
    },
}));

vi.mock('../shifts.api', () => ({
    applyShiftOp: mocks.applyShiftOp,
}));

import { shiftsCommands } from '../shifts.commands';

const ORG_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const DEPT_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const SUBDEPT_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const SUBGROUP_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const SHIFT_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

beforeEach(() => {
    vi.clearAllMocks();
});

describe('shiftsCommands — dynamic subgroup_id writes', () => {
    it('createShift passes subgroup_id and omits legacy roster columns when subgroup_id is provided', async () => {
        mocks.callRpc.mockResolvedValue(SHIFT_ID);
        mocks.getShiftById.mockResolvedValue({ id: SHIFT_ID, subgroup_id: SUBGROUP_ID });

        await shiftsCommands.createShift({
            organization_id: ORG_ID,
            department_id: DEPT_ID,
            sub_department_id: SUBDEPT_ID,
            subgroup_id: SUBGROUP_ID,
            shift_date: '2026-12-01',
            start_time: '09:00',
            end_time: '13:00',
            target_employment_type: 'Casual',
        });

        expect(mocks.callRpc).toHaveBeenCalledWith(
            'sm_create_shift',
            expect.objectContaining({
                p_shift_data: expect.objectContaining({
                    subgroup_id: SUBGROUP_ID,
                    roster_id: null,
                    roster_subgroup_id: null,
                }),
            }),
            expect.anything(),
        );
    });

    it('moveShift passes p_subgroup_id and omits legacy group/roster params', async () => {
        mocks.rpc.mockResolvedValue({ data: { success: true }, error: null });

        await shiftsCommands.moveShift(SHIFT_ID, {
            subgroupId: SUBGROUP_ID,
            shiftDate: null,
        });

        expect(mocks.rpc).toHaveBeenCalledWith('sm_move_shift', {
            p_shift_id: SHIFT_ID,
            p_subgroup_id: SUBGROUP_ID,
            p_group_type: undefined,
            p_sub_group_name: undefined,
            p_shift_group_id: undefined,
            p_roster_subgroup_id: undefined,
            p_shift_date: undefined,
            p_user_id: '11111111-1111-1111-1111-111111111111',
        });
    });

    it('updateShift routes subgroup_id through the audited gateway edit payload', async () => {
        mocks.getShiftById.mockResolvedValue({
            id: SHIFT_ID,
            version: 2,
            shift_date: '2099-12-01',
            start_time: '09:00',
            end_time: '13:00',
            timezone: 'Australia/Sydney',
            organization_id: ORG_ID,
            unpaid_break_minutes: 0,
            paid_break_minutes: 0,
            is_training: false,
        });
        mocks.callRpc.mockResolvedValue({ code: 'APPLIED', version: 3 });

        await shiftsCommands.updateShift(SHIFT_ID, {
            subgroup_id: SUBGROUP_ID,
            expectedVersion: 2,
        });

        expect(mocks.callRpc).toHaveBeenCalledWith(
            'sm_apply_shift_op',
            expect.objectContaining({
                p_shift_id: SHIFT_ID,
                p_op: 'edit',
                p_payload: expect.objectContaining({
                    subgroup_id: SUBGROUP_ID,
                }),
            }),
            expect.anything(),
        );
    });
});
