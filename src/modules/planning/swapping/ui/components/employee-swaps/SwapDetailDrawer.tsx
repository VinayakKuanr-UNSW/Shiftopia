import React from 'react';
import { Loader2, Eye, X, CheckCircle2, Ban, ThumbsUp } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { Drawer, DrawerContent, DrawerTitle, DrawerDescription } from '@/modules/core/ui/primitives/drawer';
import { cn } from '@/modules/core/lib/utils';
import { formatShiftTime, formatShiftDate } from '@/modules/core/lib/date.utils';
import { SharedShiftCard } from '@/modules/planning/ui/components/SharedShiftCard';
import type { ShiftSwap } from '../../../api/swaps.api';
import { getSwapClose, isWithdrawable } from '../../swap-timing';
import { STATUS_CONFIG, type SwapItemContext, type TabType } from './employee-swaps.shared';

/** Full swap details and actions, opened by tapping a mobile list row. */
export const SwapDetailDrawer: React.FC<{
    drawerSwap: { swap: ShiftSwap; tab: TabType } | null;
    onClose: () => void;
    ctx: SwapItemContext;
}> = ({ drawerSwap, onClose, ctx }) => {
    const { now, userId, myActiveOfferSwapIds, onOffer, onWithdraw, onViewOffers, onCancel, isWithdrawing, isCancelling } = ctx;
    return (
        <Drawer open={drawerSwap !== null} onOpenChange={open => { if (!open) onClose(); }}>
            <DrawerContent className="max-h-[88dvh] flex flex-col rounded-t-[32px]" aria-describedby={undefined}>
                {/* Screen reader only Title and Description for Radix/Vaul accessibility */}
                <DrawerTitle className="sr-only">Swap Details</DrawerTitle>
                <DrawerDescription className="sr-only">View full swap request details and offer actions</DrawerDescription>
                <div className="flex-1 px-4 pb-8 pt-6">
                    {drawerSwap && (() => {
                        const { swap, tab } = drawerSwap;
                        const shift = (swap as any).requester_shift;
                        const myOffer = ((swap as any).swap_offers || []).find((o: any) => o.offerer_id === userId || o.offerer?.id === userId);
                        const hasOffered = myActiveOfferSwapIds.has(swap.id);
                        const statusCfg = STATUS_CONFIG[swap.status] ?? STATUS_CONFIG.EXPIRED;
                        const StatusIcon = statusCfg.icon;

                        // Offer close = shift start, tz-correct.
                        const { isClosed, timerText } = getSwapClose(shift, now);
                        const timerStr = timerText ?? '';
                        const isExpired = isClosed;

                        const footerActions = (
                            <div className="flex flex-col gap-2 mt-4">
                                {tab === 'available-swaps' && (
                                    hasOffered ? (
                                        <div className="w-full flex items-center justify-center gap-2 py-4 px-4 rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-[13px] font-black uppercase tracking-wider">
                                            <CheckCircle2 className="h-5 w-5 shrink-0" /> Offer Already Submitted
                                        </div>
                                    ) : isExpired ? (
                                        <div className="w-full flex items-center justify-center gap-2 py-4 px-4 rounded-2xl bg-muted/30 border border-border/30 text-muted-foreground text-[13px] font-black uppercase tracking-wider">
                                            <Ban className="h-5 w-5 shrink-0" /> Expired
                                        </div>
                                    ) : (
                                        <Button
                                            className="w-full h-14 bg-indigo-600 hover:bg-indigo-500 text-white font-black text-[14px] uppercase tracking-widest shadow-xl shadow-indigo-900/30 rounded-2xl transition-all active:scale-[0.98]"
                                            onClick={() => { onOffer(swap); onClose(); }}
                                        >
                                            <ThumbsUp className="mr-3 h-5 w-5" /> Offer Swap
                                        </Button>
                                    )
                                )}
                                {tab === 'my-offers' && myOffer && (
                                    isWithdrawable(myOffer.status, swap.status) && !isExpired ? (
                                        <Button
                                            variant="outline"
                                            className="w-full h-12 border-border/50 hover:bg-rose-500/10 hover:text-rose-500 hover:border-rose-500/30 text-[11px] font-black uppercase tracking-[0.2em] rounded-2xl"
                                            onClick={() => { onWithdraw(myOffer.id); onClose(); }}
                                            disabled={isWithdrawing}
                                        >
                                            {isWithdrawing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <X className="mr-2 h-4 w-4" />}
                                            Withdraw Offer
                                        </Button>
                                    ) : (
                                        <div className={cn('w-full flex items-center justify-center gap-2 py-4 px-4 rounded-2xl border text-[13px] font-black uppercase tracking-wider', STATUS_CONFIG[swap.status]?.badgeCls ?? 'bg-muted/30 border-border/30 text-muted-foreground')}>
                                            <StatusIcon className="h-5 w-5 shrink-0" />{statusCfg.label}
                                        </div>
                                    )
                                )}
                                {tab === 'my-swaps' && (
                                    (swap.status === 'OPEN' || swap.status === 'MANAGER_PENDING') && !isExpired ? (
                                        <>
                                            {swap.status === 'OPEN' && (
                                            <Button
                                                className="w-full h-14 bg-indigo-600 hover:bg-indigo-500 text-white font-black text-[14px] uppercase tracking-widest shadow-xl shadow-indigo-900/30 rounded-2xl transition-all active:scale-[0.98]"
                                                onClick={() => { onViewOffers(swap.id); onClose(); }}
                                            >
                                                <Eye className="mr-3 h-5 w-5" /> View Offers
                                            </Button>
                                            )}
                                            <Button
                                                variant="outline"
                                                className="w-full h-12 border-border/50 hover:bg-rose-500/10 hover:text-rose-500 hover:border-rose-500/30 text-[11px] font-black uppercase tracking-[0.2em] rounded-2xl"
                                                onClick={() => { onCancel(swap); onClose(); }}
                                                disabled={isCancelling}
                                            >
                                                <X className="mr-2 h-4 w-4" /> Cancel Request
                                            </Button>
                                        </>
                                    ) : (
                                        <div className={cn('w-full flex items-center justify-center gap-2 py-4 px-4 rounded-2xl border text-[13px] font-black uppercase tracking-wider', STATUS_CONFIG[swap.status]?.badgeCls ?? 'bg-muted/30 border-border/30 text-muted-foreground')}>
                                            <StatusIcon className="h-5 w-5 shrink-0" />{statusCfg.label}
                                        </div>
                                    )
                                )}
                            </div>
                        );

                        return (
                            <div className="space-y-6">
                                <div className="flex justify-center mb-2">
                                    <div className="w-12 h-1.5 rounded-full bg-border/40" />
                                </div>

                                <SharedShiftCard
                                    variant="timecard"
                                    identityGrid
                                    organization={shift?.organizations?.name || '—'}
                                    department={shift?.departments?.name || '—'}
                                    subDepartment={shift?.sub_departments?.name}
                                    subGroup={(shift as any)?.sub_group_name}
                                    role={shift?.roles?.name || 'Unknown Role'}
                                    shiftDate={formatShiftDate(shift, 'EEE, MMM d', shift?.shift_date || '')}
                                    startTime={formatShiftTime(shift, 'start', 'HH:mm')}
                                    endTime={formatShiftTime(shift, 'end', 'HH:mm')}
                                    netLength={shift?.net_length_minutes || shift?.net_length}
                                    paidBreak={shift?.paid_break_minutes}
                                    unpaidBreak={shift?.unpaid_break_minutes}
                                    timerText={isExpired ? 'Swap Closed' : `Closes in ${timerStr}`}
                                    isExpired={isExpired}
                                    lifecycleStatus={swap.status}
                                    groupRef={shift}
                                    footerActions={footerActions}
                                    isFlat={false}
                                    className="shadow-2xl border-white/10"
                                />

                                <div className="px-2 pb-4">
                                    <Button 
                                        variant="ghost" 
                                        className="w-full h-12 rounded-2xl text-muted-foreground/50 font-black uppercase tracking-widest text-[11px] hover:bg-muted/50 transition-all"
                                        onClick={onClose}
                                    >
                                        Dismiss Detail
                                    </Button>
                                </div>
                            </div>
                        );
                    })()}
                </div>

            </DrawerContent>
        </Drawer>
    );
};
