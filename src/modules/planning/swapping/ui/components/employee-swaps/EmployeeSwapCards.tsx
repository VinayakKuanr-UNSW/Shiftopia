import React from 'react';
import { motion } from 'framer-motion';
import { ArrowLeftRight, Eye, X, Clock, XCircle, Ban, CheckCircle, Check } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { cn } from '@/modules/core/lib/utils';
import { formatShiftTime, formatShiftDate } from '@/modules/core/lib/date.utils';
import { SharedShiftCard } from '@/modules/planning/ui/components/SharedShiftCard';
import type { ShiftSwap } from '../../../api/swaps.api';
import { getSwapClose } from '../../swap-timing';
import { listItemSpring, type SwapItemContext, type TabType } from './employee-swaps.shared';
import { SwapCardOfferButton } from './SwapOfferButtons';

/** A swap I offered on, with my offer's state. */
export const MyOfferCard: React.FC<{ swap: ShiftSwap; ctx: SwapItemContext }> = ({ swap, ctx }) => {
    const { now, userId, isBulkModeActive, selectedSwapIds, handleSelectSwap } = ctx;
    const shift = (swap as any).requester_shift;
    const myOffer = ((swap as any).swap_offers || []).find((o: any) => o.offerer_id === userId || o.offerer?.id === userId);

    // Offer close = shift start, tz-correct.
    const { isClosed, timerText } = getSwapClose(shift, now);
    const isExpired = isClosed;

    // Terminal check for timer redundancy
    const isTerminalSwap = swap.status === 'APPROVED' || swap.status === 'REJECTED' || swap.status === 'CANCELLED' || swap.status === 'MANAGER_PENDING' || myOffer?.status === 'WITHDRAWN';
    const timerDisplay = isTerminalSwap ? null : (isClosed ? 'Expired' : timerText ? `Closes in ${timerText}` : null);

    // Derive status from state machine
    const deriveOfferStatus = () => {
        if (isExpired) return { label: 'Expired', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
        if (myOffer?.status === 'WITHDRAWN') return { label: 'Withdrawn', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
        if (myOffer?.status === 'CANCELLED') return { label: 'Cancelled', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
        if (myOffer?.status === 'REJECTED') return { label: 'Peer Rejected', color: 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400' };
        if (swap.status === 'APPROVED') return { label: 'Accepted', color: 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400' };
        if (swap.status === 'REJECTED') return { label: 'Rejected', color: 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400' };
        if (myOffer?.status === 'SELECTED' && swap.status === 'MANAGER_PENDING') return { label: 'Pending Manager Review', color: 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/20 text-amber-700 dark:text-amber-400' };
        if (myOffer?.status === 'SUBMITTED') return { label: 'Pending Peer Review', color: 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/20 text-blue-700 dark:text-blue-400' };
        return { label: 'Pending', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
    };

    const status = deriveOfferStatus();


    // Derive status icon + label for the icon grid

    return (
        <motion.div key={swap.id} {...listItemSpring} whileHover={{ y: -2, transition: { duration: 0.15 } }} whileTap={{ scale: 0.98, transition: { duration: 0.1 } }}>
            <SharedShiftCard
                variant="timecard"
                identityGrid
                organization={shift?.organizations?.name || ''}
                department={shift?.departments?.name || ''}
                subDepartment={shift?.sub_departments?.name}
                subGroup={(shift as any)?.sub_group_name}
                role={shift?.roles?.name || 'Unknown Role'}
                shiftDate={formatShiftDate(shift, 'EEE, MMM d', shift?.shift_date || '')}
                startTime={formatShiftTime(shift, 'start', 'HH:mm')}
                endTime={formatShiftTime(shift, 'end', 'HH:mm')}
                netLength={shift?.net_length_minutes || 0}
                paidBreak={shift?.paid_break_minutes ?? 0}
                unpaidBreak={shift?.unpaid_break_minutes ?? 0}
                timerText={timerDisplay}
                isExpired={isExpired}
                groupRef={shift}

                footerActions={
                    <div className={`w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md border text-[13px] font-medium ${status.color}`}>
                        {status.label === 'Accepted' ? <CheckCircle className="h-4 w-4" /> :
                         status.label === 'Expired' || status.label === 'Withdrawn' ? <Ban className="h-4 w-4" /> :
                         status.label.includes('Rejected') ? <XCircle className="h-4 w-4" /> :
                         <Clock className="h-4 w-4" />}
                        {status.label}
                    </div>
                }
                topContent={
                    isBulkModeActive ? (
                        <div className="flex items-center gap-2">
                            <input
                                type="checkbox"
                                checked={selectedSwapIds.includes(swap.id)}
                                onChange={() => handleSelectSwap(swap.id, `Offer: ${shift?.roles?.name || 'Shift'}`)}
                                className="h-4 w-4 rounded border-border/50 text-indigo-600 focus:ring-indigo-500 accent-indigo-500 cursor-pointer"
                            />
                            <span className="text-[11px] text-muted-foreground/60 font-bold uppercase tracking-wider">Select</span>
                        </div>
                    ) : undefined
                }
            />
        </motion.div>
    );
};

/** A swap I requested ("My Swaps" tab). */
export const MySwapCard: React.FC<{ swap: ShiftSwap; ctx: SwapItemContext }> = ({ swap, ctx }) => {
    const { now, isBulkModeActive, selectedSwapIds, handleSelectSwap, onViewOffers, onCancel, isCancelling } = ctx;
    const shift = (swap as any).requester_shift;

    // Offer close = shift start, tz-correct.
    const { isClosed, timerText } = getSwapClose(shift, now);

    const isExpired = isClosed;
    const isTerminalRequest = swap.status === 'APPROVED' || swap.status === 'REJECTED' || swap.status === 'CANCELLED' || swap.status === 'MANAGER_PENDING';
    const timerDisplay = isTerminalRequest ? null : timerText;


    return (
        <motion.div key={swap.id} {...listItemSpring} whileHover={{ y: -2, transition: { duration: 0.15 } }} whileTap={{ scale: 0.98, transition: { duration: 0.1 } }}>
            <SharedShiftCard
                variant="timecard"
                identityGrid
                organization={shift?.organizations?.name || 'ICC Sydney'}
                department={shift?.departments?.name || 'Department'}
                subDepartment={shift?.sub_departments?.name}
                subGroup={(shift as any)?.sub_group_name}
                role={shift?.roles?.name || 'Shift'}
                shiftDate={formatShiftDate(shift, 'EEEE, MMM d, yyyy', 'Unknown')}
                startTime={formatShiftTime(shift, 'start', 'HH:mm', '00:00')}
                endTime={formatShiftTime(shift, 'end', 'HH:mm', '00:00')}
                netLength={shift?.net_length_minutes || 0}
                paidBreak={shift?.paid_break_minutes || 0}
                unpaidBreak={shift?.unpaid_break_minutes || 0}
                timerText={timerDisplay}
                isExpired={isExpired}
                lifecycleStatus={shift?.lifecycle_status}
                groupRef={shift}

                footerActions={
                    <div className="flex flex-col gap-1.5">
                        {/* ── EXPIRY GLOBAL OVERRIDE ── */}
                        {isExpired ? (
                            <div className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40 text-[13px] font-medium">
                            <Ban className="h-4 w-4" /> Expired
                        </div>
                    ) : swap.status === 'APPROVED' ? (
                        <div className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-[13px] font-medium">
                            <CheckCircle className="h-4 w-4" /> Accepted
                        </div>
                    ) : swap.status === 'REJECTED' ? (
                        <div className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400 text-[13px] font-medium">
                            <XCircle className="h-4 w-4" /> Rejected
                        </div>
                    ) : swap.status === 'CANCELLED' ? (
                        <div className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40 text-[13px] font-medium">
                            <Ban className="h-4 w-4" /> Cancelled
                        </div>
                    ) : swap.status === 'MANAGER_PENDING' ? (
                        <>
                            <div className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 text-amber-700 dark:text-amber-400 text-[13px] font-medium">
                                <Clock className="h-4 w-4" /> Awaiting Manager Review
                            </div>
                            <Button
                                variant="outline"
                                className="w-full border-border/10 hover:bg-primary/10 h-9"
                                onClick={() => onViewOffers(swap.id)}
                            >
                                <Eye className="mr-1.5 h-4 w-4" /> Details
                            </Button>
                            <Button
                                variant="outline"
                                className="w-full border-border/10 hover:bg-rose-500/10 hover:text-rose-400 h-9"
                                onClick={() => onCancel(swap)}
                                disabled={isCancelling}
                            >
                                <X className="mr-1.5 h-4 w-4" /> Cancel
                            </Button>
                        </>
                    ) : (
                        /* OPEN state */
                        <>
                            <SwapCardOfferButton
                                swapId={swap.id}
                                onClick={() => onViewOffers(swap.id)}
                            />
                            <Button
                                variant="outline"
                                className="w-full border-border/10 hover:bg-rose-500/10 hover:text-rose-400 h-9"
                                onClick={() => onCancel(swap)}
                                disabled={isCancelling}
                            >
                                <X className="mr-1.5 h-4 w-4" /> Cancel
                            </Button>
                        </>
                    )}
                </div>
            }
                topContent={
                    isBulkModeActive ? (
                        <div className="flex items-center gap-2">
                            <input
                                type="checkbox"
                                checked={selectedSwapIds.includes(swap.id)}
                                onChange={() => handleSelectSwap(swap.id, `Swap: ${shift?.roles?.name || 'Shift'}`)}
                                className="h-4 w-4 rounded border-border/50 text-indigo-600 focus:ring-indigo-500 accent-indigo-500 cursor-pointer"
                            />
                            <span className="text-[11px] text-muted-foreground/60 font-bold uppercase tracking-wider">Select</span>
                        </div>
                    ) : undefined
                }
            />
        </motion.div>
    );
};

/** A colleague's open swap I can offer on. */
export const AvailableSwapCard: React.FC<{ swap: ShiftSwap; ctx: SwapItemContext }> = ({ swap, ctx }) => {
    const { now, myActiveOfferSwapIds, isBulkModeActive, selectedSwapIds, handleSelectSwap, onOffer, isMakingOffer } = ctx;
    const shift = (swap as any).requester_shift;

    // Offer close = shift start, tz-correct.
    const { isClosed, timerText } = getSwapClose(shift, now);
    const isExpired = isClosed;
    const hasOffered = myActiveOfferSwapIds.has(swap.id);


    return (
        <motion.div key={swap.id} {...listItemSpring} whileHover={{ y: -2, transition: { duration: 0.15 } }} whileTap={{ scale: 0.98, transition: { duration: 0.1 } }}>
            <SharedShiftCard
            variant="timecard"
            identityGrid
            organization={shift?.organizations?.name || 'ICC Sydney'}
            department={shift?.departments?.name || 'Department'}
            subDepartment={shift?.sub_departments?.name}
            subGroup={(shift as any)?.sub_group_name}
            role={shift?.roles?.name || 'Shift'}
            shiftDate={formatShiftDate(shift, 'EEE, MMM d', 'Unknown')}
            startTime={formatShiftTime(shift, 'start', 'HH:mm', '00:00')}
            endTime={formatShiftTime(shift, 'end', 'HH:mm', '00:00')}
            netLength={shift?.net_length_minutes || 0}
            paidBreak={shift?.paid_break_minutes || 0}
            unpaidBreak={shift?.unpaid_break_minutes || 0}
            timerText={timerText}
            isExpired={isExpired}
            lifecycleStatus={shift?.lifecycle_status}
            groupRef={shift}

            footerActions={
                isExpired ? (
                    <div className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40 text-[13px] font-medium">
                        <Ban className="h-4 w-4" /> Expired
                    </div>
                ) : (
                    <Button
                        className="w-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold h-10"
                        onClick={() => onOffer(swap)}
                        disabled={isMakingOffer}
                    >
                        <ArrowLeftRight className="mr-1.5 h-4 w-4" />
                        Offer Swap
                    </Button>
                )
            }
            topContent={
                isBulkModeActive ? (
                    <div className="flex items-center gap-2">
                        <input
                            type="checkbox"
                            checked={selectedSwapIds.includes(swap.id)}
                            onChange={() => handleSelectSwap(swap.id, `Market: ${shift?.roles?.name || 'Shift'}`)}
                            className="h-4 w-4 rounded border-border/50 text-indigo-600 focus:ring-indigo-500 accent-indigo-500 cursor-pointer"
                            disabled={hasOffered}
                        />
                        <span className="text-[11px] text-muted-foreground/60 font-bold uppercase tracking-wider">Select</span>
                    </div>
                ) : undefined
            }
        />
        </motion.div>
    );
};

/** Compact mobile row (table view on mobile); a tap opens the detail drawer. */
export const SwapListItem: React.FC<{ swap: ShiftSwap; tab: TabType; ctx: SwapItemContext }> = ({ swap, tab, ctx }) => {
    const { now, myActiveOfferSwapIds, isBulkModeActive, selectedSwapIds, handleSelectSwap, onOpenDetail } = ctx;
    const shift = (swap as any).requester_shift;
    const hasOffered = myActiveOfferSwapIds.has(swap.id);

    // Offer close = shift start, tz-correct.
    const { isClosed, timerText } = getSwapClose(shift, now);
    const isExpired = isClosed;


    const isSelected = selectedSwapIds.includes(swap.id);

    return (
        <motion.div
            key={swap.id}
            layout
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className={cn(
                "border-b border-border/40 last:border-0",
                isBulkModeActive ? "flex items-center" : ""
            )}
        >
            {isBulkModeActive && (
                <button
                    type="button"
                    onClick={e => {
                        e.stopPropagation();
                        if (tab !== 'available-swaps' || !hasOffered) {
                            handleSelectSwap(swap.id, `${tab === 'my-offers' ? 'Offer' : 'Swap'}: ${shift?.roles?.name || 'Shift'}`);
                        }
                    }}
                    disabled={tab === 'available-swaps' && hasOffered}
                    aria-label={isSelected ? 'Deselect swap' : 'Select swap'}
                    aria-pressed={isSelected}
                    className="pl-3 pr-1 h-full flex items-center justify-center shrink-0 disabled:opacity-40"
                >
                    <span
                        className={cn(
                            'h-5 w-5 rounded-md border-2 flex items-center justify-center transition-colors',
                            isSelected
                                ? 'bg-[#7b61ff] border-[#7b61ff]'
                                : 'border-border/70 bg-background/60'
                        )}
                    >
                        {isSelected && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
                    </span>
                </button>
            )}
            <div className="flex-1 min-w-0">
                <SharedShiftCard
                    variant="default"
                    isFlat={true}
                    organization={shift?.organizations?.name || 'ICC Sydney'}
                    department={shift?.departments?.name || 'Department'}
                    subGroup={shift?.sub_departments?.name}
                    role={shift?.roles?.name || 'Shift'}
                    shiftDate={formatShiftDate(shift, 'EEE d MMM', '—')}
                    startTime={formatShiftTime(shift, 'start', 'HH:mm', '—')}
                    endTime={formatShiftTime(shift, 'end', 'HH:mm', '—')}
                    netLength={shift?.net_length_minutes || shift?.net_length || 0}
                    paidBreak={shift?.paid_break_minutes || 0}
                    unpaidBreak={shift?.unpaid_break_minutes || 0}
                    timerText={isExpired ? 'Closed' : timerText}
                    isExpired={isExpired}
                    groupRef={shift}
                    shiftData={{
                        lifecycle_status: swap.status,
                    }}
                    onClick={() => {
                        if (isBulkModeActive) {
                            if (tab !== 'available-swaps' || !hasOffered) {
                                handleSelectSwap(swap.id, `${tab === 'my-offers' ? 'Offer' : 'Swap'}: ${shift?.roles?.name || 'Shift'}`);
                            }
                        } else {
                            onOpenDetail(swap, tab);
                        }
                    }}
                />
            </div>
        </motion.div>
    );
};
