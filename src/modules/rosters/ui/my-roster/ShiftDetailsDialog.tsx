import React, { useState } from 'react';
import { isShiftLocked, isShiftCommenced } from '@/modules/rosters/domain/shift-locking.utils';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/modules/core/ui/primitives/dialog';
import { Button } from '@/modules/core/ui/primitives/button';
import {
  X,
  ArrowLeftRight,
} from 'lucide-react';
import { format, parseISO } from 'date-fns';
import { cn } from '@/modules/core/lib/utils';
import { text, touch } from '@/modules/core/ui/typography';
import { ShiftWithDetails } from '@/modules/rosters';
import { useDropShift } from '@/modules/rosters/state/useRosterShifts';

import { useSwaps } from '@/modules/planning';
import { useToast } from '@/modules/core/hooks/use-toast';
import { CreateSwapRequestModal } from './CreateSwapRequestModal';
import { DropShiftDrawer } from './DropShiftDrawer';
import { AddToCalendar } from './AddToCalendar';
import { useOnlineStatus } from '@/modules/core/hooks/useOnlineStatus';
import { SharedShiftCard } from '@/modules/planning/ui/components/SharedShiftCard';
import { useAuth } from '@/platform/auth/useAuth';
import { useClockValue, isShiftPast, type ClockSnapshot } from '@/modules/core/hooks/useClock';
import { resolveActionLockReason } from '@/modules/rosters/domain/shift-action-lock';
import { useShiftCardModel } from '@/modules/core/ui/shift-card/useShiftCardModel';
import { toSharedShiftCardProps } from '@/modules/core/ui/shift-card/model';

interface ShiftDetailsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  shiftData: ShiftWithDetails | null;
  shiftDate: Date;
}

const ShiftDetailsDialog: React.FC<ShiftDetailsDialogProps> = ({
  isOpen,
  onClose,
  shiftData,
}) => {
  const { toast } = useToast();
  const { user } = useAuth();
  // Every My Roster calendar view mounts this dialog unconditionally so it can
  // animate open, which meant `useSwaps()` ran its five read queries on page
  // load for a dialog nobody had opened. Gate them on `isOpen`.
  const { mySwapRequests, myActiveOfferDetails, isLoadingOfferDetails } = useSwaps(
    undefined,
    { enabled: isOpen },
  );

  const [isSwapModalOpen, setIsSwapModalOpen] = useState(false);
  const [isCancelConfirmOpen, setIsCancelConfirmOpen] = useState(false);

  const dropShiftMutation = useDropShift();
  const isDropping = dropShiftMutation.isPending;

  // Shared with the roster chip via `isShiftPast`. This used to be
  // `parseZonedDateTime(date, end) < Date.now()`, which resolves a `00:00` end
  // to the START of the day — so a midnight-finishing shift was greyed out here
  // while the chip behind the dialog still showed it live. It was also frozen at
  // mount; the shared clock re-evaluates it once a minute.
  const isPastSelector = React.useCallback(
    (now: ClockSnapshot) =>
      isShiftPast(
        shiftData?.shift?.shift_date,
        shiftData?.shift?.end_time,
        now,
        shiftData?.shift?.start_time,
      ),
    [shiftData?.shift?.shift_date, shiftData?.shift?.end_time, shiftData?.shift?.start_time],
  );
  const isPast = useClockValue(isPastSelector);

  const isShiftStarted = React.useMemo(() => 
    shiftData ? isShiftLocked(shiftData.shift.shift_date, shiftData.shift.start_time, 'my_roster') : false
  , [shiftData]);

  const isCommenced = React.useMemo(() => 
    shiftData ? isShiftCommenced(shiftData.shift.shift_date, shiftData.shift.start_time) : false
  , [shiftData]);

  const existingSwapRequest = React.useMemo(() => 
    mySwapRequests.find(
      s => (s.requester_shift_id === shiftData?.shift.id || s.target_shift_id === shiftData?.shift.id) &&
        (s.status === 'OPEN' || s.status === 'MANAGER_PENDING')
    )
  , [mySwapRequests, shiftData?.shift.id]);

  const isPendingInOffer = React.useMemo(() => 
    isLoadingOfferDetails
      ? true
      : myActiveOfferDetails?.some(offer => offer.offered_shift_id === shiftData?.shift.id)
  , [isLoadingOfferDetails, myActiveOfferDetails, shiftData?.shift.id]);

  const isActiveOrCommenced = shiftData?.shift.lifecycle_status === 'InProgress' || shiftData?.shift.lifecycle_status === 'Completed' || isCommenced;
  const hasCheckedIn = shiftData?.shift.attendance_status === 'checked_in' || shiftData?.shift.attendance_status === 'late';

  const isS3PendingOffer = shiftData?.shift.lifecycle_status === 'Published' && shiftData?.shift.assignment_status === 'assigned' && !shiftData?.shift.assignment_outcome;

  // Offline the dialog may be showing a saved copy; swap/drop need the server.
  const isOnline = useOnlineStatus();
  const isLockedFromActions = shiftData?.shift.is_cancelled || !!existingSwapRequest || isPendingInOffer || isShiftStarted || isS3PendingOffer || isActiveOrCommenced || hasCheckedIn || isPast || !isOnline;
  // Full-time hours are fixed: an FT shift is never swapped or dropped to
  // Bidding (the database refuses both). Changes go through leave or the manager.
  const isFullTimeShift = (shiftData?.shift as any)?.target_employment_type === 'FT';
  // Only casual shifts trade (the database refuses the rest: CASUAL_ONLY).
  // A part-time shift can still be dropped.
  const isCasualShift = (shiftData?.shift as any)?.target_employment_type === 'Casual';
  // Says why Swap/Drop are missing when the card can't show it. Waits out the
  // offer-details load, which reads as "offered in a swap" until it settles.
  const lockReason = isLoadingOfferDetails ? null : resolveActionLockReason({
    isOnline,
    tradingStatus: shiftData?.shift.trading_status,
    hasLiveSwapRequest: !!existingSwapRequest,
    isOfferedInSwap: !!isPendingInOffer,
    isPendingOffer: !!isS3PendingOffer,
  });
  const isSelfEvidentLock = shiftData?.shift.is_cancelled || isShiftStarted || isActiveOrCommenced || hasCheckedIn || isPast;

  const swapLabel = 'Swap';
  const dropLabel = 'Drop';

  const shiftRow = shiftData?.shift;
  const assignedEmployeeName = !shiftRow ? undefined :
    (shiftRow as any).employeeName ||
    // `assigned_profiles` is the relation the query actually selects
    // (`profiles!assigned_employee_id`). This read `shift.employees`, which no
    // query has ever returned — a dead branch that always fell through to the
    // `user` fallback, so a manager viewing someone else's shift saw their OWN
    // name. Surfaced once the type-check gate was made real.
    (shiftRow.assigned_profiles
      ? `${shiftRow.assigned_profiles.first_name || ''} ${shiftRow.assigned_profiles.last_name || ''}`.trim()
      : null) ||
    // Only fall back to the viewer when the shift is actually theirs. An
    // unconditional fallback printed your own name on an unfilled shift, which
    // matters now that the card states "Unassigned" as a fact rather than
    // leaving the slot blank.
    ((shiftRow as any).assigned_employee_id && (shiftRow as any).assigned_employee_id === user?.id
      ? user?.fullName || user?.name
      : null) ||
    undefined;

  // The billable window, its EBA floor and the card's data, as every surface derives them.
  // The viewer's basis only backs a row that carries none: My Roster shows the viewer's shifts.
  const model = useShiftCardModel(shiftRow, {
    employeeName: assignedEmployeeName,
    group: shiftData?.groupName,
    subGroup: shiftData?.subGroupName,
    employmentType: user?.employmentType,
  });

  if (!shiftData) return null;
  const { shift, groupName, groupColor, subGroupName } = shiftData;

  // A calendar date: parsed as local midnight. `new Date('yyyy-MM-dd')` is UTC
  // midnight, which reads as the day before for a viewer west of UTC.
  const shiftDate = parseISO(shift.shift_date);

  // ── Handlers ───────────────────────────────────────────────────────────────
  const handleDropShift = () => setIsCancelConfirmOpen(true);
  const handleSwapShift = () => setIsSwapModalOpen(true);

  const confirmDrop = async (note: string, reasonCode: string) => {
    if (!reasonCode) {
      toast({ title: 'Reason Required', description: 'Please choose a reason for dropping this shift.', variant: 'destructive' });
      return;
    }
    if (isShiftStarted) {
      toast({ title: 'Drop Not Allowed', description: 'Cannot drop a shift that has already started.', variant: 'destructive' });
      return;
    }
    dropShiftMutation.mutate(
      { shiftId: shift.id, reason: note.trim(), reasonCode },
      {
        onSuccess: () => {
          toast({ title: 'Shift Dropped', description: 'You have successfully dropped this shift. It is now available for bidding.' });
          setIsCancelConfirmOpen(false);
          onClose();
        },
        onError: (error: any) => {
          toast({ title: 'Drop Failed', description: error?.message || error?.error?.message || 'Failed to drop shift.', variant: 'destructive' });
        }
      }
    );
  };


  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="w-[calc(100vw-2rem)] sm:w-full p-0 overflow-hidden bg-card/95 max-h-[90vh] overflow-y-auto" size="md">
          <DialogHeader className="sr-only">
            <DialogTitle>{shift.roles?.name || 'Shift'} Details</DialogTitle>
            <DialogDescription>
              Shift details for {format(shiftDate, 'EEEE, MMMM d, yyyy')}
            </DialogDescription>
          </DialogHeader>

          {/* Shift Card Content */}
          <div className="p-0">
            <SharedShiftCard
              variant="timecard"
              isFlat={true}
              identityGrid
              {...toSharedShiftCardProps(model!, { dateFormat: 'EEE, MMM d, yyyy' })}
              isPast={isPast}
              className="pb-4"
              statusIcons={null}
              footerActions={
                <div className="flex flex-col gap-2 w-full">
                  {isLockedFromActions && !isSelfEvidentLock && lockReason && (
                    <p role="status" className={cn(text.caption, 'text-center')}>
                      {lockReason}
                    </p>
                  )}
                  {!isLockedFromActions && isFullTimeShift && (
                    <p className={cn(text.caption, 'text-center')}>
                      Full-time shifts can’t be swapped or dropped. Request leave, or talk to your manager.
                    </p>
                  )}
                  {!isLockedFromActions && !isFullTimeShift && !isCasualShift && (
                    <p className={cn(text.caption, 'text-center')}>
                      Only casual shifts can be swapped.
                    </p>
                  )}
                  {!isLockedFromActions && !isFullTimeShift && (
                    <div className="flex gap-2">
                      {/* Solid. These were 10%-opacity tints over a coloured
                          card, which left the label near the card's own
                          background and read as disabled. Indigo-600 and
                          rose-600 against white clear 4.5:1 in both themes. */}
                      {isCasualShift && <Button
                        onClick={handleSwapShift}
                        aria-label={`Request a swap for ${shift.roles?.name || 'this shift'} on ${format(shiftDate, 'EEEE d MMMM')}`}
                        className={cn(
                          text.label,
                          touch.target,
                          'flex-1 h-12 rounded-2xl uppercase transition-colors active:scale-95 shadow-sm',
                          'bg-indigo-600 hover:bg-indigo-500 text-white border-0',
                        )}
                      >
                        <ArrowLeftRight size={18} className="mr-2" aria-hidden="true" />
                        {swapLabel}
                      </Button>}
                      <Button
                        onClick={handleDropShift}
                        aria-label={`Drop ${shift.roles?.name || 'this shift'} on ${format(shiftDate, 'EEEE d MMMM')}`}
                        className={cn(
                          text.label,
                          touch.target,
                          'flex-1 h-12 rounded-2xl uppercase transition-colors active:scale-95 shadow-sm',
                          'bg-rose-600 hover:bg-rose-500 text-white border-0',
                        )}
                      >
                        <X size={18} className="mr-2" aria-hidden="true" />
                        {dropLabel}
                      </Button>
                    </div>
                  )}
                  {!shift.is_cancelled && !isPast && (
                    <AddToCalendar shift={shift} groupName={groupName} subGroupName={subGroupName} />
                  )}
                </div>
              }
            />
          </div>
        </DialogContent>
      </Dialog>

      {/* Swap Request Modal */}
      <CreateSwapRequestModal
        isOpen={isSwapModalOpen}
        onClose={() => setIsSwapModalOpen(false)}
        shift={shift}
        shiftDate={shiftDate}
        groupName={groupName}
        subGroupName={subGroupName}
        groupColor={groupColor}
      />

      {/* Drop Shift Drawer */}
      <DropShiftDrawer
        isOpen={isCancelConfirmOpen}
        onClose={() => setIsCancelConfirmOpen(false)}
        shift={shift}
        shiftDate={shiftDate}
        groupName={groupName}
        subGroupName={subGroupName}
        groupColor={groupColor}
        onConfirmDrop={confirmDrop}
        isDropping={isDropping}
      />
    </>
  );
};

export default ShiftDetailsDialog;
