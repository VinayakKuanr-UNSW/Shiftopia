/**
 * Small controls shared by the group and subgroup lists: the colour picker,
 * reorder buttons, the archive confirmation and an inline name editor.
 */
import React, { useState } from 'react';
import { ArrowDown, ArrowUp, Check, Pencil, X } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { Button } from '@/modules/core/ui/primitives/button';
import { Input } from '@/modules/core/ui/primitives/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/modules/core/ui/primitives/popover';
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
    AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/modules/core/ui/primitives/alert-dialog';
import { SHIFT_GROUP_COLORS, colorLabel, groupColorClasses, type ShiftGroupColor } from '../domain/palette';
import { validateName } from '../domain/shiftGroups';

interface ColorPickerProps {
    value: ShiftGroupColor;
    onChange: (color: ShiftGroupColor) => void;
    disabled?: boolean;
    /** What the colour belongs to, for the button's accessible name. */
    label: string;
}

/** A swatch button that opens the palette. */
export const ColorPicker: React.FC<ColorPickerProps> = ({ value, onChange, disabled, label }) => {
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild disabled={disabled}>
                <button
                    type="button"
                    aria-label={`${label} colour: ${colorLabel(value)}${disabled ? '' : '. Change colour'}`}
                    className={cn(
                        'h-11 w-11 md:h-8 md:w-8 shrink-0 rounded-lg border border-border/80 flex items-center justify-center',
                        disabled ? 'cursor-default' : 'hover:border-foreground/40',
                    )}
                >
                    <span className={cn('h-5 w-5 rounded-full', groupColorClasses(value).swatch)} />
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-3" align="start">
                <div role="radiogroup" aria-label={`${label} colour`} className="grid grid-cols-7 gap-2">
                    {SHIFT_GROUP_COLORS.map((c) => (
                        <button
                            key={c}
                            type="button"
                            role="radio"
                            aria-checked={c === value}
                            aria-label={colorLabel(c)}
                            title={colorLabel(c)}
                            onClick={() => { onChange(c); setOpen(false); }}
                            className={cn(
                                'h-11 w-11 md:h-8 md:w-8 rounded-full flex items-center justify-center ring-offset-2 ring-offset-background',
                                groupColorClasses(c).swatch,
                                c === value && 'ring-2 ring-foreground',
                            )}
                        >
                            {c === value && <Check className="h-4 w-4 text-white" aria-hidden="true" />}
                        </button>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    );
};

interface ReorderButtonsProps {
    name: string;
    canUp: boolean;
    canDown: boolean;
    onMove: (direction: 'up' | 'down') => void;
    disabled?: boolean;
}

export const ReorderButtons: React.FC<ReorderButtonsProps> = ({ name, canUp, canDown, onMove, disabled }) => (
    <div className="flex items-center">
        <Button type="button" variant="ghost" size="icon" aria-label={`Move ${name} up`}
            disabled={disabled || !canUp} onClick={() => onMove('up')}>
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button type="button" variant="ghost" size="icon" aria-label={`Move ${name} down`}
            disabled={disabled || !canDown} onClick={() => onMove('down')}>
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
        </Button>
    </div>
);

interface ArchiveConfirmProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    kind: 'group' | 'subgroup';
    name: string;
    onConfirm: () => void;
}

/** Archiving hides a row from every picker; past shifts keep showing it. */
export const ArchiveConfirm: React.FC<ArchiveConfirmProps> = ({ open, onOpenChange, kind, name, onConfirm }) => (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
        <AlertDialogContent>
            <AlertDialogHeader>
                <AlertDialogTitle>Archive {name}?</AlertDialogTitle>
                <AlertDialogDescription>
                    {kind === 'group'
                        ? `New shifts and templates can no longer use ${name} or its subgroups. Past shifts still show it, and you can restore it at any time.`
                        : `New shifts can no longer go into ${name}. Past shifts still show it, and you can restore it at any time.`}
                    {' '}It can only be archived once it has no upcoming shifts.
                </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction onClick={onConfirm}>Archive</AlertDialogAction>
            </AlertDialogFooter>
        </AlertDialogContent>
    </AlertDialog>
);

interface NameEditorProps {
    name: string;
    /** Locked rows show their name only. */
    editable: boolean;
    onSave: (name: string) => void;
    onInvalid: (reason: string) => void;
    className?: string;
}

/** The name, with a pencil that turns it into an input (Enter saves, Escape cancels). */
export const NameEditor: React.FC<NameEditorProps> = ({ name, editable, onSave, onInvalid, className }) => {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(name);

    const save = () => {
        const v = validateName(draft);
        if (!v.ok) { onInvalid(v.reason); return; }
        if (v.name !== name) onSave(v.name);
        setEditing(false);
    };

    if (!editing) {
        return (
            <div className={cn('flex items-center gap-1 min-w-0', className)}>
                <span className="truncate text-[13px] font-medium text-foreground">{name}</span>
                {editable && (
                    <Button type="button" variant="ghost" size="icon" aria-label={`Rename ${name}`}
                        onClick={() => { setDraft(name); setEditing(true); }}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                )}
            </div>
        );
    }
    return (
        <div className={cn('flex items-center gap-1 min-w-0', className)}>
            <Input
                autoFocus
                value={draft}
                maxLength={60}
                aria-label={`New name for ${name}`}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') save();
                    if (e.key === 'Escape') setEditing(false);
                }}
                className="h-11 md:h-8 text-[13px]"
            />
            <Button type="button" variant="ghost" size="icon" aria-label="Save name" onClick={save}>
                <Check className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon" aria-label="Cancel rename" onClick={() => setEditing(false)}>
                <X className="h-4 w-4" aria-hidden="true" />
            </Button>
        </div>
    );
};
