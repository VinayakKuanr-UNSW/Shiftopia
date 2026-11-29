/**
 * Settings → Groups: the controls match what the database will allow. Office
 * is locked (recolour and reorder only), someone who is not the organisation's
 * Administrator sees the list without controls, and archiving asks first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ShiftGroup } from '../domain/shiftGroups';

const h = vi.hoisted(() => ({
    canManage: true,
    groups: [] as ShiftGroup[],
    update: vi.fn(),
}));

const mutation = (fn = vi.fn()) => ({ mutate: fn, isPending: false });

vi.mock('../state/useShiftGroups', () => ({
    useShiftGroups: () => ({
        groups: h.groups, isLoading: false, error: null, organizationId: 'org',
        canManage: h.canManage, create: mutation(), update: mutation(h.update), reorder: mutation(),
    }),
    useShiftSubgroups: () => ({
        subgroups: [], isLoading: false, canManage: false, create: mutation(), update: mutation(), reorder: mutation(),
    }),
}));
vi.mock('@/modules/core/contexts/OrgSelectionContext', () => ({
    useOrgSelection: () => ({
        subDepartmentId: null, departmentId: null, isDeptLocked: true, isSubDeptLocked: true,
        availableDepartments: [], availableSubDepartments: [], selectDepartment: vi.fn(), selectSubDepartment: vi.fn(),
    }),
}));

import { GroupsSettings } from '../ui/GroupsSettings';

const group = (over: Partial<ShiftGroup>): ShiftGroup => ({
    id: 'g', organizationId: 'org', name: 'G', color: 'blue', sortOrder: 1, systemKey: null, archivedAt: null, ...over,
});

beforeEach(() => {
    h.canManage = true;
    h.update.mockReset();
    h.groups = [
        group({ id: 'conv', name: 'Convention Centre', sortOrder: 1 }),
        group({ id: 'office', name: 'Office', color: 'cyan', sortOrder: 2, systemKey: 'office' }),
    ];
});

describe('GroupsSettings', () => {
    it('lets the Administrator rename and archive a group, but only recolour and reorder Office', () => {
        render(<GroupsSettings />);
        expect(screen.getByRole('button', { name: 'Rename Convention Centre' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Archive Convention Centre' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Rename Office' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Archive Office' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Office colour: Cyan\. Change colour/ })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Move Office up' })).toBeEnabled();
        expect(screen.getByText(/Full-time · locked/)).toBeInTheDocument();
    });

    it('shows the list without controls to someone who is not the Administrator', () => {
        h.canManage = false;
        render(<GroupsSettings />);
        expect(screen.getByText('Convention Centre')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Rename|Archive|Move/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('textbox', { name: 'New group name' })).not.toBeInTheDocument();
        expect(screen.getByText(/Only your organisation's Administrator can change groups/)).toBeInTheDocument();
        expect(screen.getByText(/Only your organisation's Administrator can change subgroups/)).toBeInTheDocument();
    });

    it('asks before archiving, and archives only on confirm', async () => {
        const user = userEvent.setup();
        render(<GroupsSettings />);
        await user.click(screen.getByRole('button', { name: 'Archive Convention Centre' }));
        expect(screen.getByRole('alertdialog', { name: 'Archive Convention Centre?' })).toBeInTheDocument();
        expect(h.update).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Archive' }));
        expect(h.update).toHaveBeenCalledWith(
            { id: 'conv', patch: { archivedAt: expect.any(String) } },
            expect.anything(),
        );
    });
});
