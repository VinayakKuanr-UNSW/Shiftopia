/**
 * DOM dumps: the template editor's shift cards (templates ShiftCard), rendered
 * through TemplateEditor. Template shifts have no date, lifecycle or assignee,
 * so only the time / pay-shape cases apply. See harness.tsx.
 */
import { describe, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import type { Template, TemplateShift } from '@/modules/templates/model/templates.types';
import TemplateEditor from '@/modules/templates/ui/components/TemplateEditor';
import { DEPT_ID, GROUPS, ORG_ID, SUBDEPT_ID, caseByKey } from './fixtures';
import { expectDumps, setupDumpEnv } from './harness';

vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
// The card calls these and discards the result (a query per card for nothing).
vi.mock('@/modules/rosters/state/useRosterShifts', () => ({
    useSkills: () => ({ data: [], isLoading: false }),
    useLicenses: () => ({ data: [], isLoading: false }),
}));

setupDumpEnv();

/** The cases whose shape a template can carry, plus an any-day shift. */
const SHAPES: Array<{ key: string; dayOfWeek: number | null }> = [
    { key: 'midnight-end', dayOfWeek: 4 },
    { key: 'overnight', dayOfWeek: 5 },
    { key: 'dst-day', dayOfWeek: 0 },
    { key: 'topped-up', dayOfWeek: 1 },
    { key: 'casual-level', dayOfWeek: null },
    { key: 'salaried', dayOfWeek: 4 },
];

const toTemplateShift = (s: Shift, sortOrder: number, dayOfWeek: number | null): TemplateShift => ({
    id: `t-${s.id}`,
    roleId: s.role_id ?? undefined,
    roleName: (s as any).roles?.name,
    remunerationLevel: s.remuneration_level ?? undefined,
    remunerationLevelName: s.remuneration_level ? `Level ${s.remuneration_level}` : undefined,
    startTime: s.start_time.slice(0, 5),
    endTime: s.end_time.slice(0, 5),
    netLength: s.net_length_minutes ?? undefined,
    paidBreakDuration: s.paid_break_minutes,
    unpaidBreakDuration: s.unpaid_break_minutes,
    requiredStaff: 1,
    skills: [],
    licenses: [],
    siteTags: [],
    eventTags: [],
    sortOrder,
    dayOfWeek,
    targetEmploymentType: (s.target_employment_type ?? 'Casual') as TemplateShift['targetEmploymentType'],
});

const template: Template = {
    id: 'tpl-1',
    name: 'Standard week',
    status: 'draft',
    organizationId: ORG_ID,
    departmentId: DEPT_ID,
    subDepartmentId: SUBDEPT_ID,
    version: 1,
    appliedCount: 0,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    groups: GROUPS.map((g, gi) => ({
        id: g.id,
        groupId: g.id,
        name: g.name,
        color: g.color,
        sortOrder: gi,
        subGroups: [{
            id: `sg-${g.id}`,
            name: 'Bars',
            sortOrder: 0,
            shifts: SHAPES
                .map(({ key, dayOfWeek }) => ({ shift: caseByKey(key).shift, dayOfWeek }))
                .filter(({ shift }) => shift.group_id === g.id)
                .map(({ shift, dayOfWeek }, i) => toTemplateShift(shift, i, dayOfWeek)),
        }],
    })),
};

const noop = () => {};
const save = async () => true;

describe.each([false, true])('TemplateEditor readOnly=%s', (readOnly) => {
    it('every template shape', async () => {
        const { unmount } = render(
            <MemoryRouter>
                <TooltipProvider>
                    <TemplateEditor template={template} readOnly={readOnly} isSaving={false} hasUnsavedChanges={false}
                        onBack={noop} onSaveChanges={save} onUpdateStatus={save}
                        onAddShift={noop} onUpdateShift={noop} onDeleteShift={noop} />
                </TooltipProvider>
            </MemoryRouter>,
        );
        await expectDumps(`template-editor-${readOnly ? 'readonly' : 'edit'}`, 'all-shapes');
        unmount();
    });
});
