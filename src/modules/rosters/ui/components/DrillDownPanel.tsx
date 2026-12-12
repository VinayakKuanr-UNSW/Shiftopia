import { formatWindowEnd } from '@/modules/core/lib/time-window';
import { PageState } from '@/modules/core/ui/components/PageState';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useShiftFormNav } from '@/modules/rosters/hooks/useShiftFormNav';
import {
  useShiftsByDateRange,
  useDeleteShift,
  usePublishShift,
  useUnpublishShift,
  useBulkPublishShifts,
  useBulkUnpublishShifts,
  useBulkDeleteShifts,
} from '@/modules/rosters/state/useRosterShifts';
import { useRosterStore } from '@/modules/rosters/state/useRosterStore';
import { applyAdvancedFilters } from '@/modules/rosters/domain/projections/utils/filters';
import { X, Loader2, Edit2, Trash2, Send, Undo2, Lock, Ban } from 'lucide-react';
import { CancelShiftDialog, type CancelShiftTarget } from '../dialogs/CancelShiftDialog';
import { getShiftRemoval } from '../../domain/shift-removal';
import { isPastInTimezone, hasStartedInTimezone, formatCalendarDate } from '@/modules/core/lib/date.utils';
import { shiftZone } from '@/modules/core/lib/venue';
import { cn } from '@/modules/core/lib/utils';
import { Button } from '@/modules/core/ui/primitives/button';
import { Checkbox } from '@/modules/core/ui/primitives/checkbox';
import { ShiftDetail } from '@/modules/core/ui/shift-card/ShiftDetail';
import { useShiftCardModel } from '@/modules/core/ui/shift-card/useShiftCardModel';
import { toShiftDetailProps } from '@/modules/core/ui/shift-card/model';
import { useToast } from '@/modules/core/hooks/use-toast';
import { Shift } from '@/modules/rosters/domain/shift.entity';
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

/**
 * One shift in the drill-down: the timecard. The panel states the org to
 * sub-group scope once in its header, so the card carries only role and employee.
 */
const DrillDownShiftCard: React.FC<{
  shift: Shift;
  groupName?: string;
  isPast: boolean;
  isSelected: boolean;
  selectionSlot: React.ReactNode;
  actions?: React.ReactNode;
  onClick?: () => void;
}> = ({ shift, groupName, isPast, isSelected, selectionSlot, actions, onClick }) => {
  // An assignee whose profile did not embed still reads as assigned.
  const model = useShiftCardModel(shift, {
    employeeName: shift.assigned_employee_id && !(shift as Shift & { assigned_profiles?: unknown }).assigned_profiles ? 'Assigned' : undefined,
    group: groupName,
  });

  return (
    <ShiftDetail
      identityFields={['role', 'employee']}
      {...toShiftDetailProps(model)}
      isPast={isPast}
      moveTopContentToBottom
      isFlat={false}
      isExpired={isPast}
      className={cn(isSelected && 'ring-2 ring-primary/60')}
      topContent={
        <div onClick={(e) => e.stopPropagation()} className="flex items-center gap-1.5 shrink-0">
          {selectionSlot}
        </div>
      }
      footerActions={actions}
      onClick={onClick}
    />
  );
};

interface DrillDownPanelProps {
  isOpen: boolean;
  onClose: () => void;
  date: string; // yyyy-MM-dd
  groupId: string;
  subgroupId?: string;
  subGroupName?: string; // Optional, to label the drilled-down cell
  organizationId?: string;
  departmentId?: string;
  subDepartmentId?: string;
  departmentIds?: string[];
  subDepartmentIds?: string[];
  groupName: string;
  groupColor?: string;
}

export const DrillDownPanel: React.FC<DrillDownPanelProps> = ({
  isOpen,
  onClose,
  date,
  groupId,
  subgroupId,
  subGroupName,
  organizationId,
  departmentId,
  subDepartmentId,
  departmentIds,
  subDepartmentIds,
  groupName,
  groupColor,
}) => {
  const { toast } = useToast();
  const openShiftFormNav = useShiftFormNav();


  const isPastDate = useMemo(() => {
    if (!date) return false;
    try {
      return isPastInTimezone(new Date(date + 'T00:00:00'));
    } catch {
      return false;
    }
  }, [date]);

  // State for Delete Dialog
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [shiftToDelete, setShiftToDelete] = useState<Shift | null>(null);
  const [shiftToCancel, setShiftToCancel] = useState<CancelShiftTarget | null>(null);

  // Mutations
  const deleteMutation = useDeleteShift();
  const publishMutation = usePublishShift();
  const unpublishMutation = useUnpublishShift();

  // Fetch data with guaranteed organization ID fallback and enabled only when modal is open
  // The hardcoded literal here was the id of the only organisation that exists,
  // so it read as a harmless default — but for any other org it would quietly
  // drill into the wrong one's data. Absent an org, resolve to null and let the
  // caller's query stay disabled.
  const activeOrgId = organizationId || useRosterStore.getState().selectedOrganizationId || null;

  // Scope the fetch to the SAME org/department/sub-department the bucket cell
  // was aggregated over. `get_roster_summary` (which produced the count the
  // manager clicked) filters on p_department_ids / p_sub_department_ids, so
  // fetching org-wide here and filtering only on group_type + sub_group_name
  // made the panel disagree with its own cell whenever a department filter was
  // active, or whenever two departments share a bucket name.
  // Shape matches the planner's `queryFilters` (undefined when empty) so the
  // query key stays stable across renders.
  const shiftFilters = useMemo(() => ({
    departmentIds: departmentIds && departmentIds.length > 0 ? departmentIds : undefined,
    subDepartmentIds: subDepartmentIds && subDepartmentIds.length > 0 ? subDepartmentIds : undefined,
  }), [departmentIds, subDepartmentIds]);

  const {
    data: shifts = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useShiftsByDateRange(
    isOpen && !!date ? activeOrgId : null,
    date || null,
    date || null,
    shiftFilters,
  );

  // The toolbar filters apply here too, so the panel lists exactly the shifts
  // the cell it was opened from counted (useCellSummaryMap).
  const advancedFilters = useRosterStore(s => s.advancedFilters);

  // Filter shifts strictly by group_id / subgroup_id (mirrors get_roster_summary).
  const filteredShifts = useMemo(() => {
    if (!isOpen || !date) return [];
    return applyAdvancedFilters(shifts, advancedFilters).filter(s => {
      const sGroupId = s.group_id ?? s.shift_subgroup?.group_id ?? null;
      if (groupId && sGroupId !== groupId) return false;

      if (subgroupId) {
        const sSubgroupId = s.subgroup_id ?? s.shift_subgroup?.id ?? null;
        if (sSubgroupId !== subgroupId) return false;
      } else if (subGroupName) {
        const sSubGroup = (s.sub_group_name || 'General').trim().toLowerCase();
        const targetSubGroup = subGroupName.trim().toLowerCase();
        if (sSubGroup !== targetSubGroup) return false;
      }
      return true;
    });
  }, [isOpen, date, shifts, groupId, subgroupId, subGroupName, advancedFilters]);

  /**
   * The org → sub-group scope, stated once.
   *
   * Every card in this panel belongs to the same group, sub-group and date, so
   * five of the shared card's nine identity cells held the same five strings on
   * every card — five times over for a six-shift day — while the two that
   * actually distinguish the shifts (role and assignee) were the smallest thing
   * on screen. The scope belongs to the panel; the cards carry what varies.
   */
  const scopeChain = useMemo(() => {
    const first = filteredShifts[0] as (typeof filteredShifts)[number] | undefined;
    return [
      { label: 'Org', value: first?.organizations?.name },
      { label: 'Dept', value: first?.departments?.name },
      { label: 'Sub-Dept', value: (first as any)?.sub_departments?.name },
      { label: 'Group', value: groupName },
      { label: 'Sub-Group', value: subGroupName },
    ].filter((c) => !!c.value?.toString().trim());
  }, [filteredShifts, groupName, subGroupName]);

  // Bulk Mode Store selectors & actions
  const bulkModeActive = useRosterStore((s) => s.bulkModeActive);
  const selectedV8ShiftIds = useRosterStore((s) => s.selectedV8ShiftIds);
  const toggleShiftSelection = useRosterStore((s) => s.toggleShiftSelection);
  const selectMultiple = useRosterStore((s) => s.selectMultiple);
  const setSelectedV8ShiftIds = useRosterStore((s) => s.setSelectedV8ShiftIds);
  const clearSelection = useRosterStore((s) => s.clearSelection);

  // Clear selection when modal opens, closes, or changes date
  useEffect(() => {
    clearSelection();
    return () => {
      clearSelection();
    };
  }, [isOpen, date, clearSelection]);

  /**
   * Focus management.
   *
   * This is a hand-rolled `role="dialog"`, not a Radix one, so nothing was
   * moving focus into it or keeping it there: opening the panel left focus on
   * the roster cell behind, Tab walked straight out of an `aria-modal` dialog
   * into content that is inert to screen readers, and closing it dropped focus
   * to `<body>` — so a keyboard user landed at the top of the page each time
   * (WCAG 2.4.3 Focus Order, 2.1.2 No Keyboard Trap's positive counterpart for
   * modals).
   */
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    returnFocusRef.current = document.activeElement as HTMLElement | null;
    // Focus the dialog itself rather than its first control: the first control
    // is "Close", and announcing that before the title is a poor opening.
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(id);
      returnFocusRef.current?.focus?.();
    };
  }, [isOpen]);

  // Tab cycles within the dialog while it is open.
  useEffect(() => {
    if (!isOpen) return;
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === dialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onTab, true);
    return () => window.removeEventListener('keydown', onTab, true);
  }, [isOpen]);

  // Escape closes the modal (standard centered-dialog affordance)
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const selectableShifts = useMemo(() => {
    return filteredShifts.filter(s => {
      const startTimeStr = s.start_time || (s as any).startTime || (s as any).start || '00:00';
      const hasStarted = hasStartedInTimezone(s.shift_date, startTimeStr, shiftZone(s));
      return !isPastDate && !hasStarted;
    });
  }, [filteredShifts, isPastDate]);

  const allSelected = useMemo(() => {
    if (selectableShifts.length === 0) return false;
    return selectableShifts.every(s => selectedV8ShiftIds.has(s.id));
  }, [selectableShifts, selectedV8ShiftIds]);

  const handleSelectAllToggle = () => {
    const selectableIds = selectableShifts.map(s => s.id);
    if (selectableIds.length === 0) return;

    if (allSelected) {
      const nextSet = new Set(selectedV8ShiftIds);
      selectableIds.forEach(id => nextSet.delete(id));
      setSelectedV8ShiftIds(nextSet);
    } else {
      selectMultiple(selectableIds);
    }
  };

  // Local bulk action states & mutations
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const bulkPublish = useBulkPublishShifts();
  const bulkUnpublish = useBulkUnpublishShifts();
  const bulkDelete = useBulkDeleteShifts();

  const selectedInDrawerCount = useMemo(() => filteredShifts.filter(s => selectedV8ShiftIds.has(s.id)).length, [filteredShifts, selectedV8ShiftIds]);
  const selectedDrawerShiftIds = useMemo(() => filteredShifts.filter(s => selectedV8ShiftIds.has(s.id)).map(s => s.id), [filteredShifts, selectedV8ShiftIds]);

  const draftSelectedCount = useMemo(() => {
    return filteredShifts.filter(s => selectedV8ShiftIds.has(s.id) && s.lifecycle_status === 'Draft').length;
  }, [filteredShifts, selectedV8ShiftIds]);

  const publishedSelectedCount = useMemo(() => {
    return filteredShifts.filter(s => selectedV8ShiftIds.has(s.id) && s.lifecycle_status === 'Published').length;
  }, [filteredShifts, selectedV8ShiftIds]);

  const isPublishing = bulkPublish.isPending;
  const isUnpublishing = bulkUnpublish.isPending;
  const isDeleting = bulkDelete.isPending;
  const isProcessing = isPublishing || isUnpublishing || isDeleting;

  const hasDraftSelected = draftSelectedCount > 0;
  const hasPublishedSelected = publishedSelectedCount > 0;

  const handleBulkPublish = async () => {
    const draftIds = filteredShifts
      .filter(s => selectedV8ShiftIds.has(s.id) && s.lifecycle_status === 'Draft')
      .map(s => s.id);
    if (draftIds.length === 0) return;
    try {
      // bulkPublishShifts returns a partial result — some shifts are skipped (e.g.
      // unassigned shifts inside the 4h emergency window, which can't be opened for
      // bidding). Report the ACTUAL outcome rather than assuming all published.
      const result = await bulkPublish.mutateAsync(draftIds);
      const published = result.publishedIds.length;
      const skipped = [...result.complianceFailed, ...result.dbFailed];

      if (published > 0 && skipped.length === 0) {
        toast({ title: 'Shifts Published', description: `Successfully published ${published} shift${published === 1 ? '' : 's'}.` });
        clearSelection();
      } else if (published > 0) {
        toast({
          title: `Published ${published} of ${draftIds.length}`,
          description: `${skipped.length} skipped — ${skipped[0].reason}`,
          variant: 'destructive',
        });
        clearSelection();
      } else {
        // Nothing published — keep the selection so the manager can act (e.g. assign
        // an employee, then emergency-publish). Surface the first reason.
        toast({
          title: 'Nothing Published',
          description: skipped[0]?.reason ?? 'These shifts can’t be published right now.',
          variant: 'destructive',
        });
      }
    } catch (e: any) {
      toast({ title: 'Publish Failed', description: e.message || 'Error', variant: 'destructive' });
    }
  };

  const handleBulkUnpublish = async () => {
    const publishedIds = filteredShifts
      .filter(s => selectedV8ShiftIds.has(s.id) && s.lifecycle_status === 'Published')
      .map(s => s.id);
    if (publishedIds.length === 0) return;
    try {
      await bulkUnpublish.mutateAsync(publishedIds);
      toast({ title: 'Shifts Unpublished', description: `Successfully reverted ${publishedIds.length} shifts to Draft.` });
      clearSelection();
    } catch (e: any) {
      toast({ title: 'Unpublish Failed', description: e.message || 'Error', variant: 'destructive' });
    }
  };

  const handleBulkDelete = async () => {
    if (selectedDrawerShiftIds.length === 0) return;
    try {
      await bulkDelete.mutateAsync(selectedDrawerShiftIds);
      toast({ title: 'Shifts Deleted', description: `Successfully deleted ${selectedDrawerShiftIds.length} shifts.` });
      clearSelection();
      setBulkDeleteConfirmOpen(false);
    } catch (e: any) {
      toast({ title: 'Delete Failed', description: e.message || 'Error', variant: 'destructive' });
    }
  };

  const displayDate = date ? formatCalendarDate(date, 'EEEE, MMMM d, yyyy') : '';

  // Handlers
  const handlePublishShift = async (shift: Shift) => {
    try {
      await publishMutation.mutateAsync(shift.id);
      toast({ title: 'Shift Published', description: 'The shift is now visible to staff.' });
    } catch (e: any) {
      toast({ title: 'Publish Failed', description: e.message || 'Error', variant: 'destructive' });
    }
  };

  const handleUnpublishShift = async (shift: Shift) => {
    try {
      await unpublishMutation.mutateAsync({ shiftId: shift.id });
      toast({ title: 'Shift Unpublished', description: 'The shift has been moved back to Draft.' });
    } catch (e: any) {
      toast({ title: 'Unpublish Failed', description: e.message || 'Error', variant: 'destructive' });
    }
  };

  const confirmDeleteShift = async () => {
    if (!shiftToDelete) return;
    try {
      // Pass the version the UI is showing → the gateway rejects the delete with a
      // VERSION_CONFLICT if another manager changed this shift in the meantime.
      await deleteMutation.mutateAsync({
        shiftId: shiftToDelete.id,
        expectedVersion: shiftToDelete.version,
      });
      toast({ title: 'Shift Deleted', description: 'The shift was removed successfully.' });
      setDeleteDialogOpen(false);
      setShiftToDelete(null);
    } catch (e: any) {
      // e.message is concurrency-aware (e.g. "changed by another manager").
      toast({ title: 'Delete Failed', description: e.message || 'Error', variant: 'destructive' });
    }
  };


  // Open the Add/Edit Shift wizard as a centered modal OVER the roster grid.
  // Custom overlay (not a Radix Dialog), so nested dropdowns keep working.
  const openShiftForm = (shift: Shift | null) => {
    if (!organizationId) {
      toast({
        title: 'Missing context',
        description: 'Cannot open the shift form without an organization.',
        variant: 'destructive',
      });
      return;
    }
    openShiftFormNav({
      editMode: !!shift,
      existingShift: shift,
      isTemplateMode: false,
      context: {
        mode: 'group',
        launchSource: shift ? 'edit' : 'grid',
        date,
        organizationId,
        departmentId,
        subDepartmentId,
        groupId,
        groupName,
        groupColor,
        subGroupId: subgroupId,
        subGroupName,
      },
    });
    // NOTE: this bucket modal is NOT closed here. The wizard sits at z-40
    // (below this panel's z-50 backdrop), so the parent (RostersPlannerPage)
    // hides this panel visually (isOpen=false via CSS opacity/pointer-events,
    // not unmount) for as long as the wizard is open, then lets it reappear
    // automatically — preserving scroll position and selection — once the
    // wizard closes. See RostersPlannerPage's `isOpen={drillDownState.isOpen
    // && !isShiftFormOpen}`.
  };

  return (
    <>
      {/* Centered modal overlay — click outside to dismiss */}
      <div
        onClick={onClose}
        aria-hidden={!isOpen}
        // `inert` as well as aria-hidden. The panel stays mounted while closed
        // so it can animate out, but opacity-0 does not remove its buttons from
        // the tab order — so focus could sit inside an aria-hidden subtree, and
        // Chrome refuses that outright:
        //   "Blocked aria-hidden on an element because its descendant retained
        //    focus ... Consider using the inert attribute instead."
        // inert hides it from AT *and* makes it unfocusable, which is what the
        // closed state actually means.
        //
        // Spread rather than a plain prop: React 18 has no typed `inert`, and
        // inert={false} would still serialise as an attribute (inert is
        // presence-based), leaving the panel permanently inert.
        {...(!isOpen ? ({ inert: '' } as Record<string, string>) : {})}
        className={`fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6 bg-black/50 backdrop-blur-sm transition-opacity duration-300 ${isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="drilldown-title"
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className={`relative w-[98vw] max-w-[2400px] max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#080b12] shadow-2xl overflow-hidden transition-all duration-300 ${isOpen ? 'scale-100 opacity-100 translate-y-0' : 'scale-95 opacity-0 translate-y-3'}`}
        >
          <div className="flex items-center justify-between p-4 border-b border-slate-200 dark:border-white/10 bg-slate-100/50 dark:bg-[#111726]/50">
            <div className="flex items-center gap-3">
              <div>
                <h2 id="drilldown-title" className="text-[15px] font-bold">
                  {displayDate}
                </h2>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Close shift details"
              className="h-11 w-11 rounded-full"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </Button>
          </div>

          {scopeChain.length > 0 && (
            <dl
              className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-200 px-4 py-2.5 dark:border-white/10 dark:bg-[#0c101c]/30"
              aria-label="Shift scope"
            >
              {scopeChain.map(({ label, value }, i) => (
                <div key={label} className="flex items-center gap-2">
                  {i > 0 && (
                    <span className="text-muted-foreground/40" aria-hidden="true">›</span>
                  )}
                  <div className="flex items-baseline gap-1.5">
                    <dt className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
                      {label}
                    </dt>
                    <dd className="text-[11px] font-semibold text-foreground">{value}</dd>
                  </div>
                </div>
              ))}
            </dl>
          )}

          <div className="p-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between bg-slate-50/50 dark:bg-[#0c101c]/50">
            <div className="text-[13px] font-medium" aria-live="polite">
              {filteredShifts.length} Shift{filteredShifts.length !== 1 ? 's' : ''}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-[11px] font-semibold"
                disabled={selectableShifts.length === 0}
                onClick={handleSelectAllToggle}
              >
                {allSelected ? 'Deselect All' : 'Select All'}
              </Button>
              {!isPastDate && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() => openShiftForm(null)}
                >
                  Add Shift
                </Button>
              )}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto overscroll-contain p-3.5 bg-slate-100 dark:bg-[#06080e]">
            {isLoading ? (
              <PageState state="loading" scope="inline" title="Loading shift details" />
            ) : isError ? (
              // A failed fetch must NOT masquerade as an empty day — that is how a
              // rejected select (bad column / bad embed) read as "no shifts here"
              // while the bucket cell, served by an RPC, still showed a count.
              <PageState
                state="error"
                scope="inline"
                title="Couldn’t load shifts for this day"
                description={<span className="break-words">{(error as Error)?.message || 'Unknown error'}</span>}
                onRetry={() => refetch()}
              />
            ) : filteredShifts.length === 0 ? (
              <PageState state="empty" scope="inline" title="No shifts scheduled for this day" />
            ) : (
              /*
               * Eight across, so a day's shifts are compared side by side
               * rather than by scrolling.
               *
               * That only became possible once the cards stopped repeating the
               * panel's own scope: with `identityFields` trimmed to the four
               * facts that differ between them, a card needs roughly a third of
               * the height it did, and eight of them fit one row on a wide
               * panel without the row wrapping. The ladder still steps down —
               * a laptop gets four, a phone one — because eight 200px columns
               * on a small screen is not scanning, it is squinting.
               *
               * `items-start` keeps a row from stretching to its tallest card.
               */
              <ul
                className="grid list-none grid-cols-1 gap-3 p-0 items-start pb-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-8"
                aria-label={`${filteredShifts.length} shifts`}
              >
                {filteredShifts.map((shift, idx) => {
                  const startTimeStr = shift.start_time || (shift as any).startTime || (shift as any).start || '00:00';
                  const hasStarted = hasStartedInTimezone(shift.shift_date, startTimeStr, shiftZone(shift));
                  const isPast = isPastDate || hasStarted;
                  const isUnassigned = !shift.assigned_employee_id;
                  const isDraft = shift.lifecycle_status === 'Draft';
                  const isPublished = shift.lifecycle_status === 'Published';

                  // Inline action icons (replaces the ellipsis menu). Each is
                  // disabled when the action doesn't apply to the shift's state.
                  const iconBtn = 'h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 disabled:opacity-25 disabled:pointer-events-none';
                  const canAssignOrEdit = isUnassigned || (isDraft && !hasStarted);
                  const actions = (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        title={isUnassigned ? (hasStarted ? 'Assign employee to started shift' : 'Assign / edit shift') : isDraft ? (hasStarted ? 'Edit locked — shift has started' : 'Edit shift') : 'Edit available for drafts only'}
                        disabled={!canAssignOrEdit}
                        onClick={() => openShiftForm(shift)}
                        className={cn(iconBtn, 'hover:text-white')}
                      >
                        {!isUnassigned && isDraft && hasStarted ? <Lock className="h-4 w-4" /> : <Edit2 className="h-4 w-4" />}
                      </button>

                      {isPublished ? (
                        <button
                          type="button"
                          title={hasStarted ? 'Unpublish locked — shift has started' : 'Unpublish shift'}
                          disabled={hasStarted}
                          onClick={() => handleUnpublishShift(shift)}
                          className={cn(iconBtn, 'hover:text-amber-400')}
                        >
                          <Undo2 className="h-4 w-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          title={hasStarted ? 'Publish locked — shift has started' : 'Publish shift'}
                          disabled={hasStarted}
                          onClick={() => handlePublishShift(shift)}
                          className={cn(iconBtn, 'hover:text-emerald-400')}
                        >
                          <Send className="h-4 w-4" />
                        </button>
                      )}
                      {getShiftRemoval(shift) === 'delete' && (
                        <button
                          type="button"
                          title="Delete shift"
                          onClick={() => { setShiftToDelete(shift); setDeleteDialogOpen(true); }}
                          className={cn(iconBtn, 'hover:text-rose-400')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                      {getShiftRemoval(shift) === 'cancel' && (
                        <button
                          type="button"
                          title="Cancel shift"
                          aria-label="Cancel shift"
                          onClick={() => setShiftToCancel({
                            id: shift.id,
                            version: shift.version,
                            label: `${shift.roles?.name ?? 'Shift'} · ${shift.shift_date} ${shift.start_time?.slice(0, 5)}–${formatWindowEnd(shift.end_time?.slice(0, 5))}`,
                          })}
                          className={cn(iconBtn, 'hover:text-rose-400')}
                        >
                          <Ban className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  );

                  const isSelected = selectedV8ShiftIds.has(shift.id);
                  return (
                    <li key={shift.id} className="min-w-0 animate-in fade-in slide-in-from-bottom-2" style={{ animationDelay: `${idx * 30}ms` }}>
                      <DrillDownShiftCard
                        shift={shift}
                        groupName={groupName}
                        isPast={isPast}
                        isSelected={isSelected}
                        actions={bulkModeActive ? undefined : actions}
                        // The card does what its own controls allow: select in
                        // bulk mode (as the checkbox), otherwise edit (as the button).
                        onClick={bulkModeActive
                          ? (isPast ? undefined : () => toggleShiftSelection(shift.id))
                          : (canAssignOrEdit ? () => openShiftForm(shift) : undefined)}
                        selectionSlot={
                          <Checkbox
                            checked={isSelected}
                            disabled={isPast}
                            onCheckedChange={() => toggleShiftSelection(shift.id)}
                            className="h-[18px] w-[18px] rounded-[5px] border-2 border-muted-foreground/40 data-[state=checked]:bg-primary data-[state=checked]:border-primary shrink-0 disabled:opacity-30 disabled:cursor-not-allowed"
                          />
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Reserved footer zone — always present so selecting never reflows the grid */}
          <div className="border-t border-slate-200 dark:border-white/10 bg-slate-100/80 dark:bg-[#0c101c]/80 px-4 min-h-[64px] flex items-center shrink-0">
            {selectedInDrawerCount > 0 ? (
              <div className="w-full flex items-center justify-between gap-3 animate-in fade-in duration-200">
                <span className="text-[11px] font-semibold text-muted-foreground shrink-0">
                  {selectedInDrawerCount} of {filteredShifts.length} selected
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    onClick={handleBulkPublish}
                    disabled={isProcessing || !hasDraftSelected || isPastDate}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-[11px] gap-1 shadow-none"
                  >
                    {isPublishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Publish ({draftSelectedCount})
                  </Button>
                  <Button
                    size="sm"
                    onClick={handleBulkUnpublish}
                    disabled={isProcessing || !hasPublishedSelected || isPastDate}
                    className="border border-amber-500/20 text-amber-500 hover:bg-amber-500/10 font-medium text-[11px] gap-1 bg-transparent shadow-none"
                  >
                    {isUnpublishing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                    Unpublish ({publishedSelectedCount})
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => setBulkDeleteConfirmOpen(true)}
                    disabled={isProcessing}
                    className="font-medium text-[11px] gap-1 px-3 shadow-none"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => clearSelection()}
                    className="h-8 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    Clear
                  </Button>
                </div>
              </div>
            ) : (
              <p className="w-full text-[11px] text-muted-foreground/50 text-center">
                Select shifts to publish, unpublish, or delete in bulk
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Bulk Delete Dialog */}
      <AlertDialog open={bulkDeleteConfirmOpen} onOpenChange={setBulkDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selectedInDrawerCount} Shifts?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. All {selectedInDrawerCount} selected shifts will be permanently removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="border-border text-muted-foreground hover:bg-muted"
              disabled={isDeleting}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleBulkDelete}
              className="bg-red-600 hover:bg-red-700 text-white"
              disabled={isDeleting}
            >
              {isDeleting ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Shift?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. The shift will be permanently removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              className="border-border text-muted-foreground hover:bg-muted"
              disabled={deleteMutation.isPending}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteShift}
              className="bg-red-600 hover:bg-red-700 text-white"
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <CancelShiftDialog shift={shiftToCancel} onClose={() => setShiftToCancel(null)} />

    </>
  );
};
