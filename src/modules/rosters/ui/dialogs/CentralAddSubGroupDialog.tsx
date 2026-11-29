import React, { useEffect, useMemo, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/modules/core/ui/primitives/dialog';
import { Button } from '@/modules/core/ui/primitives/button';
import { Label } from '@/modules/core/ui/primitives/label';
import { Input } from '@/modules/core/ui/primitives/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/modules/core/ui/primitives/select';
import { Loader2, FolderPlus, Sparkles } from 'lucide-react';
import { useAddSubGroup } from '@/modules/rosters/state/useRosterMutations';
import { hasFixedSubgroup } from '@/modules/rosters/domain/subgroupRules';
import {
    byDisplayOrder,
    isArchived,
    nextSortOrder,
    validateName,
} from '@/modules/shift-groups/domain/shiftGroups';
import { useShiftGroups, useShiftSubgroups } from '@/modules/shift-groups/state/useShiftGroups';

interface CentralAddSubGroupDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    organizationId: string;
    departmentId: string;
    subDepartmentId: string | null;
    /** Kept optional for callers that still pass it; live subgroups are not date-scoped. */
    selectedDate?: Date;
}

export const CentralAddSubGroupDialog: React.FC<CentralAddSubGroupDialogProps> = ({
    open,
    onOpenChange,
    organizationId,
    subDepartmentId,
}) => {
    const addSubGroupMutation = useAddSubGroup();
    const { groups } = useShiftGroups();
    const { subgroups } = useShiftSubgroups(subDepartmentId);

    // Active groups that accept custom subgroups (Office has one locked subgroup, Administration).
    const selectableGroups = useMemo(
        () => byDisplayOrder(groups.filter((g) => !isArchived(g) && !hasFixedSubgroup(g))),
        [groups],
    );

    const [groupId, setGroupId] = useState<string>('');
    const [name, setName] = useState<string>('');
    const [validationError, setValidationError] = useState<string | null>(null);

    // Default to the first available group once groups load (or when reopened).
    useEffect(() => {
        if (!open) return;
        if (!groupId || !selectableGroups.some((g) => g.id === groupId)) {
            setGroupId(selectableGroups[0]?.id ?? '');
        }
    }, [open, groupId, selectableGroups]);

    const nameCheck = useMemo(() => validateName(name), [name]);
    const canSubmit =
        !!subDepartmentId &&
        !!groupId &&
        nameCheck.ok &&
        !addSubGroupMutation.isPending;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!subDepartmentId || !groupId) return;
        if (!nameCheck.ok) {
            setValidationError(nameCheck.reason);
            return;
        }
        setValidationError(null);

        const siblings = subgroups.filter((sg) => sg.groupId === groupId && !isArchived(sg));

        try {
            await addSubGroupMutation.mutateAsync({
                organizationId,
                subDepartmentId,
                groupId,
                name: nameCheck.name,
                sortOrder: nextSortOrder(siblings),
            });

            onOpenChange(false);
            setName('');
        } catch {
            // Destructive toast is handled by useAddSubGroup.
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="w-[calc(100vw-2rem)] p-0 overflow-hidden text-foreground ring-1 ring-border/50 max-h-[calc(100dvh-3rem)] flex flex-col"
                size="md"
                aria-describedby="central-add-subgroup-description"
            >
                <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-y-auto" noValidate>
                    <div className="relative p-6 sm:p-8 pb-5 border-b border-border bg-muted/20">
                        <div className="absolute top-6 right-6 opacity-10 pointer-events-none">
                            <FolderPlus className="h-16 w-16 sm:h-20 sm:w-20 text-primary" aria-hidden="true" />
                        </div>
                        <DialogTitle className="flex items-center gap-2">
                            <FolderPlus className="h-5 w-5 text-primary" aria-hidden="true" />
                            Add Roster Subgroup
                        </DialogTitle>
                        <DialogDescription id="central-add-subgroup-description" className="mt-1">
                            Create a subgroup under one of your organisation&apos;s groups for this sub-department.
                        </DialogDescription>
                        {!subDepartmentId && (
                            <p role="alert" className="mt-3 text-[11px] font-medium text-amber-600 dark:text-amber-300">
                                Choose one sub-department in the scope filter first: a subgroup belongs to one team&apos;s list.
                            </p>
                        )}
                    </div>

                    <div className="p-6 sm:p-8 space-y-5 flex-1">
                        <div className="space-y-2">
                            <Label
                                htmlFor="target-group-select"
                                className="text-[11px] uppercase font-black tracking-[0.15em] text-muted-foreground flex items-center gap-2"
                            >
                                <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                                Target Group
                            </Label>
                            <Select value={groupId} onValueChange={setGroupId} disabled={selectableGroups.length === 0}>
                                <SelectTrigger
                                    id="target-group-select"
                                    className="bg-muted/50 border-border rounded-xl h-11 text-foreground"
                                    aria-label="Select target group"
                                >
                                    <SelectValue placeholder={selectableGroups.length === 0 ? 'No editable groups' : 'Select group...'} />
                                </SelectTrigger>
                                <SelectContent className="bg-popover border-border text-popover-foreground shadow-xl rounded-xl">
                                    {selectableGroups.map((g) => (
                                        <SelectItem key={g.id} value={g.id} className="cursor-pointer py-2.5">
                                            {g.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="space-y-2">
                            <Label
                                htmlFor="central-subgroup-name-input"
                                className="text-[11px] uppercase font-black tracking-[0.15em] text-muted-foreground flex items-center justify-between"
                            >
                                <span>Subgroup Name <span className="text-destructive">*</span></span>
                                <span className="text-[11px] font-normal tracking-normal text-muted-foreground">{name.length}/60</span>
                            </Label>
                            <Input
                                id="central-subgroup-name-input"
                                value={name}
                                onChange={(e) => { setName(e.target.value); setValidationError(null); }}
                                placeholder="e.g. Morning Shift, Logistics Team"
                                className="bg-muted/50 border-border rounded-xl h-11 text-[14px] sm:text-[13px] text-foreground placeholder:text-muted-foreground/60"
                                maxLength={60}
                                required
                                aria-required="true"
                            />
                            {validationError && (
                                <p role="alert" className="text-[11px] text-destructive px-1">
                                    {validationError}
                                </p>
                            )}
                        </div>
                    </div>

                    <DialogFooter className="bg-muted/30 border-t border-border p-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => onOpenChange(false)}
                            disabled={addSubGroupMutation.isPending}
                            className="w-full sm:w-auto h-11 px-6 rounded-xl text-[11px] font-black uppercase tracking-widest text-muted-foreground hover:text-foreground hover:bg-muted"
                            aria-label="Cancel and close dialog"
                        >
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            disabled={!canSubmit}
                            className="w-full sm:w-auto h-11 px-8 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm font-black text-[11px] uppercase tracking-[0.15em] transition-all active:scale-95 flex items-center justify-center gap-2"
                            aria-label={addSubGroupMutation.isPending ? 'Adding subgroup...' : 'Add Subgroup'}
                            aria-busy={addSubGroupMutation.isPending}
                        >
                            {addSubGroupMutation.isPending ? (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                    <span>Adding...</span>
                                </>
                            ) : (
                                <>
                                    <FolderPlus className="h-4 w-4" aria-hidden="true" />
                                    <span>Add Subgroup</span>
                                </>
                            )}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
};
