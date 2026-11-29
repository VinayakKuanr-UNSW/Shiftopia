/**
 * One sub-department's subgroups, under each of the organisation's groups.
 * Sub-departments make their own subgroups freely; Office holds only the
 * locked Administration, so it takes no new ones.
 */
import React, { useMemo, useState } from 'react';
import { Archive, Lock, Plus, RotateCcw } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { Button } from '@/modules/core/ui/primitives/button';
import { Input } from '@/modules/core/ui/primitives/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/modules/core/ui/primitives/select';
import { useOrgSelection } from '@/modules/core/contexts/OrgSelectionContext';
import { groupColorClasses } from '../domain/palette';
import {
    byDisplayOrder, isArchived, isLocked, nextSortOrder, reorderMoves, validateName,
    type ShiftGroup, type ShiftSubgroup,
} from '../domain/shiftGroups';
import { shiftGroupErrorMessage } from '../api/shiftGroups.api';
import { useShiftSubgroups } from '../state/useShiftGroups';
import { ArchiveConfirm, NameEditor, ReorderButtons } from './controls';
import { showError } from './GroupsSettings';

interface Props {
    /** The organisation's active groups, in display order. */
    groups: ShiftGroup[];
}

export const SubgroupsSettings: React.FC<Props> = ({ groups }) => {
    const org = useOrgSelection();
    const { subgroups, isLoading, canManage, create, update, reorder } = useShiftSubgroups(org.subDepartmentId);
    const [archiving, setArchiving] = useState<ShiftSubgroup | null>(null);
    const busy = create.isPending || update.isPending || reorder.isPending;
    const onFail = (err: unknown) => showError('Subgroup not saved', shiftGroupErrorMessage(err, 'subgroup'));
    const patch = (s: ShiftSubgroup, p: Parameters<typeof update.mutate>[0]['patch']) =>
        update.mutate({ id: s.id, patch: p }, { onError: onFail });

    const byGroup = useMemo(() => {
        const m = new Map<string, ShiftSubgroup[]>();
        for (const s of subgroups) m.set(s.groupId, [...(m.get(s.groupId) ?? []), s]);
        return m;
    }, [subgroups]);

    return (
        <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 md:gap-8 items-start">
            <div>
                <h3 className="text-[14px] font-semibold text-foreground">Subgroups</h3>
                <p className="text-[13px] text-muted-foreground mt-1">
                    Each sub-department keeps its own subgroups under the groups above. Every template
                    and roster in that sub-department shows exactly these.
                </p>
                {!canManage && (
                    <p className="text-[11px] text-muted-foreground mt-2">Only your organisation's Administrator can change subgroups.</p>
                )}
            </div>

            <div className="space-y-4">
                <div className="flex flex-wrap gap-3">
                    {!org.isDeptLocked && (
                        <Select value={org.departmentId ?? undefined} onValueChange={(v) => org.selectDepartment(v)}>
                            <SelectTrigger className="w-full sm:w-56" aria-label="Department">
                                <SelectValue placeholder="Choose a department" />
                            </SelectTrigger>
                            <SelectContent>
                                {org.availableDepartments.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    )}
                    {!org.isSubDeptLocked && (
                        <Select value={org.subDepartmentId ?? undefined} onValueChange={(v) => org.selectSubDepartment(v)}
                            disabled={!org.departmentId}>
                            <SelectTrigger className="w-full sm:w-56" aria-label="Sub-department">
                                <SelectValue placeholder="Choose a sub-department" />
                            </SelectTrigger>
                            <SelectContent>
                                {org.availableSubDepartments.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    )}
                    {org.isSubDeptLocked && org.subDepartmentName && (
                        <span className="text-[13px] text-muted-foreground self-center">{org.departmentName} › {org.subDepartmentName}</span>
                    )}
                </div>

                {!org.subDepartmentId ? (
                    <p className="text-[13px] text-muted-foreground">Choose a sub-department to see its subgroups.</p>
                ) : isLoading ? (
                    <p className="text-[13px] text-muted-foreground">Loading subgroups…</p>
                ) : (
                    groups.map((g) => (
                        <GroupSubgroups
                            key={g.id}
                            group={g}
                            subgroups={byGroup.get(g.id) ?? []}
                            canManage={canManage}
                            busy={busy}
                            onPatch={patch}
                            onArchive={setArchiving}
                            onReorder={(moves) => reorder.mutate(moves, { onError: onFail })}
                            onAdd={(name, sortOrder) => create.mutate({ groupId: g.id, name, sortOrder }, { onError: onFail })}
                        />
                    ))
                )}
            </div>

            <ArchiveConfirm
                open={archiving !== null}
                onOpenChange={(open) => { if (!open) setArchiving(null); }}
                kind="subgroup"
                name={archiving?.name ?? ''}
                onConfirm={() => {
                    if (archiving) patch(archiving, { archivedAt: new Date().toISOString() });
                    setArchiving(null);
                }}
            />
        </div>
    );
};

interface GroupSubgroupsProps {
    group: ShiftGroup;
    subgroups: ShiftSubgroup[];
    canManage: boolean;
    busy: boolean;
    onPatch: (s: ShiftSubgroup, p: { name?: string; archivedAt?: string | null }) => void;
    onArchive: (s: ShiftSubgroup) => void;
    onReorder: (moves: { id: string; sortOrder: number }[]) => void;
    onAdd: (name: string, sortOrder: number) => void;
}

const GroupSubgroups: React.FC<GroupSubgroupsProps> = ({
    group, subgroups, canManage, busy, onPatch, onArchive, onReorder, onAdd,
}) => {
    const [newName, setNewName] = useState('');
    const active = byDisplayOrder(subgroups.filter((s) => !isArchived(s)));
    const archived = byDisplayOrder(subgroups.filter(isArchived));
    const takesNew = canManage && !isLocked(group);

    const add = () => {
        const v = validateName(newName);
        if (!v.ok) { showError('Subgroup not added', v.reason); return; }
        onAdd(v.name, nextSortOrder(subgroups));
        setNewName('');
    };

    return (
        <section aria-label={`${group.name} subgroups`} className="rounded-2xl bg-card border border-border/80 shadow-xs">
            <header className="flex items-center gap-2 px-4 py-2 border-b border-border/60">
                <span className={cn('h-3 w-3 rounded-full', groupColorClasses(group.color).swatch)} aria-hidden="true" />
                <span className="text-[13px] font-semibold text-foreground">{group.name}</span>
                <span className="text-[11px] text-muted-foreground">({active.length})</span>
            </header>
            <div className="divide-y divide-border/60">
                {active.map((s, i) => (
                    <div key={s.id} className="flex items-center gap-3 px-4 py-1.5">
                        <NameEditor
                            className="flex-1"
                            name={s.name}
                            editable={canManage && !isLocked(s)}
                            onSave={(name) => onPatch(s, { name })}
                            onInvalid={(reason) => showError('Subgroup not renamed', reason)}
                        />
                        {isLocked(s) && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Locked
                            </span>
                        )}
                        {canManage && !isLocked(s) && (
                            <>
                                <ReorderButtons name={s.name} canUp={i > 0} canDown={i < active.length - 1} disabled={busy}
                                    onMove={(dir) => onReorder(reorderMoves(active, s.id, dir))} />
                                <Button type="button" variant="ghost" size="icon" aria-label={`Archive ${s.name}`}
                                    disabled={busy} onClick={() => onArchive(s)}>
                                    <Archive className="h-4 w-4" aria-hidden="true" />
                                </Button>
                            </>
                        )}
                    </div>
                ))}
                {archived.map((s) => (
                    <div key={s.id} className="flex items-center gap-3 px-4 py-1.5 opacity-70">
                        <span className="flex-1 truncate text-[13px] text-muted-foreground">{s.name} (archived)</span>
                        {canManage && (
                            <Button type="button" variant="ghost" size="sm" disabled={busy}
                                onClick={() => onPatch(s, { archivedAt: null })}>
                                <RotateCcw className="h-4 w-4 mr-1" aria-hidden="true" /> Restore
                            </Button>
                        )}
                    </div>
                ))}
                {active.length === 0 && archived.length === 0 && !takesNew && (
                    <p className="px-4 py-2 text-[13px] text-muted-foreground">No subgroups.</p>
                )}
                {takesNew && (
                    <div className="flex items-center gap-3 px-4 py-2">
                        <Input
                            value={newName}
                            maxLength={60}
                            placeholder={`New subgroup in ${group.name}`}
                            aria-label={`New subgroup in ${group.name}`}
                            onChange={(e) => setNewName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
                            className="h-11 md:h-8 text-[13px] flex-1"
                        />
                        <Button type="button" size="sm" variant="outline" onClick={add} disabled={busy || newName.trim() === ''}>
                            <Plus className="h-4 w-4 mr-1" aria-hidden="true" /> Add
                        </Button>
                    </div>
                )}
            </div>
        </section>
    );
};
