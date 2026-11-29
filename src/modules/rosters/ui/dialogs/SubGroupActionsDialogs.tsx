import React, { useEffect, useState } from 'react';
import { Button } from '@/modules/core/ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/modules/core/ui/primitives/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/modules/core/ui/primitives/alert-dialog';
import { Input } from '@/modules/core/ui/primitives/input';
import { Label } from '@/modules/core/ui/primitives/label';
import { Loader2, Edit3, Archive, Check } from 'lucide-react';
import { validateName } from '@/modules/shift-groups/domain/shiftGroups';
import { shiftGroupErrorMessage } from '@/modules/shift-groups/api/shiftGroups.api';

// ── Rename (live relabel across the calendar, including past shifts) ──────────

interface RenameSubGroupDialogProps {
  currentName: string;
  groupName: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onRename: (newName: string) => Promise<void>;
}

export const RenameSubGroupDialog: React.FC<RenameSubGroupDialogProps> = ({
  currentName,
  groupName,
  isOpen,
  onOpenChange,
  onRename,
}) => {
  const [name, setName] = useState(currentName);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputId = React.useId();

  useEffect(() => {
    if (isOpen) {
      setName(currentName);
      setError(null);
    }
  }, [isOpen, currentName]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateName(name);
    if (!check.ok) {
      setError(check.reason);
      return;
    }
    if (check.name === currentName.trim()) {
      setError('That is the current name.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onRename(check.name);
      onOpenChange(false);
    } catch (err) {
      setError(shiftGroupErrorMessage(err, 'subgroup'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={next => { if (!saving) onOpenChange(next); }}>
      <DialogContent
        className="w-[calc(100vw-2rem)] p-0 overflow-hidden text-foreground ring-1 ring-border/50 max-h-[calc(100dvh-3rem)] flex flex-col"
        size="md"
      >
        <div className="relative p-6 sm:p-7 pb-5 border-b border-border bg-muted/30 dark:bg-muted/10">
          <DialogHeader className="space-y-3 text-left">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary border border-primary/20 shadow-inner">
                <Edit3 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <DialogTitle>Rename Subgroup</DialogTitle>
                <DialogDescription className="mt-0.5">
                  Renames “{currentName}” in {groupName} everywhere on the calendar, including past shifts.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-y-auto" noValidate>
          <div className="p-6 sm:p-7 space-y-2 flex-1">
            <Label
              htmlFor={inputId}
              className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center justify-between"
            >
              <span>
                New Name <span className="text-destructive" aria-hidden="true">*</span>
              </span>
              <span className="text-[11px] font-normal tracking-normal text-muted-foreground">
                {name.length}/60
              </span>
            </Label>
            <Input
              id={inputId}
              value={name}
              onChange={(e) => { setName(e.target.value); setError(null); }}
              maxLength={60}
              placeholder="e.g., Morning Shift"
              disabled={saving}
              autoFocus
              aria-required="true"
              className="h-12 px-4 rounded-xl border border-input bg-background dark:bg-muted/20 text-foreground placeholder:text-muted-foreground/60 text-[14px] sm:text-[13px] shadow-sm"
            />
            {error && (
              <p role="alert" className="text-[11px] font-medium text-destructive">
                {error}
              </p>
            )}
          </div>

          <DialogFooter className="p-6 sm:p-7 pt-4 bg-muted/20 dark:bg-muted/5 border-t border-border flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
              className="w-full sm:w-auto h-11 px-5 rounded-xl border border-border text-foreground hover:bg-muted font-semibold text-[13px]"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving || !name.trim()}
              aria-busy={saving}
              className="w-full sm:w-auto h-11 px-6 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 font-bold text-[13px] flex items-center justify-center gap-2"
            >
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /><span>Saving…</span></>
                : <><Check className="h-4 w-4" aria-hidden="true" /><span>Save Name</span></>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

// ── Archive (replaces destructive Delete; DB refuses if upcoming shifts remain) ──

interface ArchiveSubGroupDialogProps {
  subGroupName: string;
  groupName: string;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}

export const ArchiveSubGroupDialog: React.FC<ArchiveSubGroupDialogProps> = ({
  subGroupName,
  groupName,
  isOpen,
  onOpenChange,
  onConfirm,
}) => {
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) setError(null);
  }, [isOpen]);

  const handleConfirm = async (e: React.MouseEvent) => {
    e.preventDefault();
    setArchiving(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      setError(shiftGroupErrorMessage(err, 'subgroup'));
    } finally {
      setArchiving(false);
    }
  };

  return (
    <AlertDialog open={isOpen} onOpenChange={(next) => { if (!archiving) onOpenChange(next); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Archive className="h-5 w-5 text-amber-500" aria-hidden="true" />
            Archive “{subGroupName}”?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-[13px] text-muted-foreground">
              <p>
                “{subGroupName}” in <strong className="text-foreground">{groupName}</strong> will be hidden
                from pickers, while past shifts remain intact. You can restore it anytime in Settings → Groups.
              </p>
              <p>
                If this subgroup still has upcoming shifts, archiving will be blocked until those shifts are moved or removed.
              </p>
              {error && (
                <p role="alert" className="text-[12px] font-medium text-destructive pt-1">
                  {error}
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={archiving}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleConfirm}
            disabled={archiving}
            className="bg-amber-600 hover:bg-amber-700 text-white"
          >
            {archiving && <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" />}
            Archive Subgroup
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
