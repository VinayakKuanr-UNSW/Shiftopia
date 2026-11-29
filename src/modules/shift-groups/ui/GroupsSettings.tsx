/**
 * Settings → Groups: the organisation's shift groups (any number, each with a
 * palette colour that every shift card uses) and, below, one sub-department's
 * subgroups under them. Office is the locked full-time group: it can be
 * recoloured and reordered only.
 */
import React, { useMemo, useState } from 'react';
import { Archive, Lock, Plus, RotateCcw, Layers } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { Input } from '@/modules/core/ui/primitives/input';
import { Switch } from '@/modules/core/ui/primitives/switch';
import { Label } from '@/modules/core/ui/primitives/label';
import { PageState } from '@/modules/core/ui/components/PageState';
import { toast } from '@/modules/core/ui/primitives/use-toast';
import { DEFAULT_SHIFT_GROUP_COLOR, type ShiftGroupColor } from '../domain/palette';
import {
    byDisplayOrder, isArchived, isLocked, nextSortOrder, reorderMoves, validateName, type ShiftGroup,
} from '../domain/shiftGroups';
import { shiftGroupErrorMessage } from '../api/shiftGroups.api';
import { useShiftGroups } from '../state/useShiftGroups';
import { ArchiveConfirm, ColorPicker, NameEditor, ReorderButtons } from './controls';
import { SubgroupsSettings } from './SubgroupsSettings';

export const showError = (title: string, description: string) =>
    toast({ title, description, variant: 'destructive' });

export const GroupsSettings: React.FC = () => {
    const { groups, isLoading, error, canManage, create, update, reorder } = useShiftGroups();
    const [showArchived, setShowArchived] = useState(false);
    const [newName, setNewName] = useState('');
    const [newColor, setNewColor] = useState<ShiftGroupColor>(DEFAULT_SHIFT_GROUP_COLOR);
    const [archiving, setArchiving] = useState<ShiftGroup | null>(null);

    const active = useMemo(() => byDisplayOrder(groups.filter((g) => !isArchived(g))), [groups]);
    const archived = useMemo(() => byDisplayOrder(groups.filter(isArchived)), [groups]);
    const busy = create.isPending || update.isPending || reorder.isPending;

    const onFail = (err: unknown) => showError('Group not saved', shiftGroupErrorMessage(err, 'group'));
    const patch = (g: ShiftGroup, p: Parameters<typeof update.mutate>[0]['patch']) =>
        update.mutate({ id: g.id, patch: p }, { onError: onFail });

    const add = () => {
        const v = validateName(newName);
        if (!v.ok) { showError('Group not added', v.reason); return; }
        create.mutate(
            { name: v.name, color: newColor, sortOrder: nextSortOrder(groups) },
            { onSuccess: () => { setNewName(''); setNewColor(DEFAULT_SHIFT_GROUP_COLOR); }, onError: onFail },
        );
    };

    if (isLoading) return <PageState state="loading" title="Loading groups" />;
    if (error) return <PageState state="error" title="Groups could not be loaded" description={shiftGroupErrorMessage(error)} />;

    return (
        <div className="space-y-10">
            <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 md:gap-8 items-start">
                <div>
                    <h3 className="text-[14px] font-semibold text-foreground">Groups</h3>
                    <p className="text-[13px] text-muted-foreground mt-1">
                        Your organisation's shift groups. Each colour shows on every shift card in that group.
                    </p>
                    {!canManage && (
                        <p className="text-[11px] text-muted-foreground mt-2">Only your organisation's Administrator can change groups.</p>
                    )}
                </div>

                <div className="rounded-2xl bg-card border border-border/80 shadow-xs divide-y divide-border/60">
                    {active.length === 0 && (
                        <p className="p-5 text-[13px] text-muted-foreground">No groups yet.</p>
                    )}
                    {active.map((g, i) => (
                        <div key={g.id} className="flex items-center gap-3 px-4 py-2">
                            <ColorPicker
                                label={g.name}
                                value={g.color}
                                disabled={!canManage || busy}
                                onChange={(color) => patch(g, { color })}
                            />
                            <NameEditor
                                className="flex-1"
                                name={g.name}
                                editable={canManage && !isLocked(g)}
                                onSave={(name) => patch(g, { name })}
                                onInvalid={(reason) => showError('Group not renamed', reason)}
                            />
                            {isLocked(g) && (
                                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
                                    title="Office holds full-time shifts. It can be recoloured and reordered, not renamed or archived.">
                                    <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Full-time · locked
                                </span>
                            )}
                            {canManage && (
                                <>
                                    <ReorderButtons
                                        name={g.name}
                                        canUp={i > 0}
                                        canDown={i < active.length - 1}
                                        disabled={busy}
                                        onMove={(dir) => reorder.mutate(reorderMoves(active, g.id, dir), { onError: onFail })}
                                    />
                                    {!isLocked(g) && (
                                        <Button type="button" variant="ghost" size="icon" aria-label={`Archive ${g.name}`}
                                            disabled={busy} onClick={() => setArchiving(g)}>
                                            <Archive className="h-4 w-4" aria-hidden="true" />
                                        </Button>
                                    )}
                                </>
                            )}
                        </div>
                    ))}

                    {canManage && (
                        <div className="flex items-center gap-3 px-4 py-3">
                            <ColorPicker label="New group" value={newColor} onChange={setNewColor} disabled={busy} />
                            <Input
                                value={newName}
                                maxLength={60}
                                placeholder="New group name"
                                aria-label="New group name"
                                onChange={(e) => setNewName(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
                                className="h-11 md:h-8 text-[13px] flex-1"
                            />
                            <Button type="button" size="sm" onClick={add} disabled={busy || newName.trim() === ''}>
                                <Plus className="h-4 w-4 mr-1" aria-hidden="true" /> Add group
                            </Button>
                        </div>
                    )}
                </div>
            </div>

            {archived.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-6 md:gap-8 items-start">
                    <div className="flex items-center gap-2">
                        <Switch id="show-archived-groups" checked={showArchived} onCheckedChange={setShowArchived} />
                        <Label htmlFor="show-archived-groups" className="text-[13px]">
                            Show archived ({archived.length})
                        </Label>
                    </div>
                    {showArchived && (
                        <div className="rounded-2xl border border-dashed border-border/80 divide-y divide-border/60">
                            {archived.map((g) => (
                                <div key={g.id} className="flex items-center gap-3 px-4 py-2 opacity-70">
                                    <ColorPicker label={g.name} value={g.color} disabled onChange={() => undefined} />
                                    <span className="flex-1 truncate text-[13px] text-muted-foreground">{g.name}</span>
                                    {canManage && (
                                        <Button type="button" variant="ghost" size="sm" disabled={busy}
                                            onClick={() => patch(g, { archivedAt: null })}>
                                            <RotateCcw className="h-4 w-4 mr-1" aria-hidden="true" /> Restore
                                        </Button>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            <div className="h-px bg-border/60 w-full" />

            <SubgroupsSettings groups={active} />

            <ArchiveConfirm
                open={archiving !== null}
                onOpenChange={(open) => { if (!open) setArchiving(null); }}
                kind="group"
                name={archiving?.name ?? ''}
                onConfirm={() => {
                    if (archiving) patch(archiving, { archivedAt: new Date().toISOString() });
                    setArchiving(null);
                }}
            />
        </div>
    );
};

/** Icon used for the Settings tab. */
export const GroupsIcon = Layers;
