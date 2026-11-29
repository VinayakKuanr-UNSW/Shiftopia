/**
 * Add Subgroup dialog writes directly to `shift_subgroups` (no date range,
 * no per-day rosters). It lists active non-locked groups from `useShiftGroups`,
 * blocks when no single sub-department is selected, and validates names (1–60 chars).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ShiftGroup, ShiftSubgroup } from '@/modules/shift-groups/domain/shiftGroups';

const h = vi.hoisted(() => ({
    mutateAsync: vi.fn(),
    groups: [] as ShiftGroup[],
    subgroups: [] as ShiftSubgroup[],
}));

vi.mock('@/modules/rosters/state/useRosterMutations', () => ({
    useAddSubGroup: () => ({ mutateAsync: h.mutateAsync, isPending: false }),
}));

vi.mock('@/modules/shift-groups/state/useShiftGroups', () => ({
    useShiftGroups: () => ({ groups: h.groups, isLoading: false, canManage: true }),
    useShiftSubgroups: () => ({ subgroups: h.subgroups, isLoading: false, canManage: true }),
}));

import { CentralAddSubGroupDialog } from '../CentralAddSubGroupDialog';

const GRP_BALLROOM: ShiftGroup = {
    id: '11111111-1111-1111-1111-111111111111',
    organizationId: 'org-1',
    name: 'Grand Ballroom',
    color: 'teal',
    sortOrder: 1,
    systemKey: null,
    archivedAt: null,
};

const GRP_OFFICE: ShiftGroup = {
    id: '22222222-2222-2222-2222-222222222222',
    organizationId: 'org-1',
    name: 'Office',
    color: 'cyan',
    sortOrder: 2,
    systemKey: 'office',
    archivedAt: null,
};

const GRP_ARCHIVED: ShiftGroup = {
    id: '33333333-3333-3333-3333-333333333333',
    organizationId: 'org-1',
    name: 'Old Hall',
    color: 'amber',
    sortOrder: 3,
    systemKey: null,
    archivedAt: '2026-01-01T00:00:00Z',
};

function renderDialog(subDepartmentId: string | null = 'sub-1') {
    render(
        <CentralAddSubGroupDialog
            open
            onOpenChange={() => {}}
            organizationId="org-1"
            departmentId="dept-1"
            subDepartmentId={subDepartmentId}
            selectedDate={new Date(2026, 9, 5)}
        />,
    );
}

beforeEach(() => {
    h.mutateAsync.mockReset();
    h.groups = [GRP_BALLROOM, GRP_OFFICE, GRP_ARCHIVED];
    h.subgroups = [
        {
            id: 'sg-existing',
            organizationId: 'org-1',
            subDepartmentId: 'sub-1',
            groupId: GRP_BALLROOM.id,
            name: 'AM Base',
            sortOrder: 2,
            requiredHeadcount: 0,
            minHeadcount: 0,
            systemKey: null,
            archivedAt: null,
        },
    ];
});

describe('CentralAddSubGroupDialog — live shift_subgroups list', () => {
    it('offers only active, non-locked groups (excludes Office and archived groups) and has no date-range picker', async () => {
        renderDialog();

        expect(screen.queryByRole('combobox', { name: /select roster period/i })).toBeNull();

        fireEvent.click(screen.getByRole('combobox', { name: /select target group/i }));
        expect(await screen.findByRole('option', { name: 'Grand Ballroom' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Office' })).toBeNull();
        expect(screen.queryByRole('option', { name: 'Old Hall' })).toBeNull();
    });

    it('blocks submission when no single sub-department is selected', () => {
        renderDialog(null);

        expect(screen.getByRole('alert')).toHaveTextContent(/choose one sub-department/i);
        fireEvent.change(screen.getByLabelText(/subgroup name/i), { target: { value: 'Late bar' } });
        expect(screen.getByRole('button', { name: /add subgroup/i })).toBeDisabled();
    });

    it('creates a subgroup on the chosen group with nextSortOrder', () => {
        renderDialog();

        fireEvent.change(screen.getByLabelText(/subgroup name/i), { target: { value: '  Late bar  ' } });
        fireEvent.click(screen.getByRole('button', { name: /add subgroup/i }));

        expect(h.mutateAsync).toHaveBeenCalledWith({
            organizationId: 'org-1',
            subDepartmentId: 'sub-1',
            groupId: GRP_BALLROOM.id,
            name: 'Late bar',
            sortOrder: 3,
        });
    });
});
