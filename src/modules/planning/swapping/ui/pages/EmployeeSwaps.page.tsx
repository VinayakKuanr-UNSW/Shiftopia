import React, { useState, useCallback } from 'react';

import {
    ArrowLeftRight,
    Calendar,
    ThumbsUp,
    ListChecks,
} from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { surface } from '@/modules/core/ui/layout/pageTokens';
import { useToast } from '@/modules/core/hooks/use-toast';
import { useTheme } from '@/modules/core/contexts/ThemeContext';
import { useSwaps } from '../../state/useSwaps';
import { ShiftSwap } from '../../api/swaps.api';
import { format } from 'date-fns';
import { startOfWeekAU, endOfWeekAU } from '@/modules/core/lib/date/week';
import { getShiftDateKey } from '@/modules/core/lib/date.utils';
import { ViewOffersModal } from '../components/ViewOffersModal';
import { UnifiedSwapModal } from '../components/UnifiedSwapModal';
import { SwapSelectionToolbar } from '../components/SwapSelectionToolbar';
import { GoldStandardHeader } from '@/modules/core/ui/components/GoldStandardHeader';
import { PageLayout } from '@/modules/core/ui/layout/PageLayout';
import { toolbar } from '@/modules/core/ui/components/Toolbar';
import { useScopeFilter } from '@/platform/auth/useScopeFilter';
import { soleOrgId, deptIds, subDeptIds } from '@/platform/auth/scope-narrowing';
import { useMinuteTick } from '@/modules/core/hooks/useMinuteTick';
import { useTableSorting } from '@/modules/core/hooks/useTableSorting';
import { PageState } from '@/modules/core/ui/components/PageState';
import { groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { findShiftGroup, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';
import type { SwapItemContext, TabType } from '../components/employee-swaps/employee-swaps.shared';
import { AvailableSwapCard, MyOfferCard, MySwapCard } from '../components/employee-swaps/EmployeeSwapCards';
import { AvailableSwapsTable, MyOffersTable, MySwapsTable } from '../components/employee-swaps/EmployeeSwapTables';
import { SwapTabBody } from '../components/employee-swaps/SwapTabBody';
import { SwapDetailDrawer } from '../components/employee-swaps/SwapDetailDrawer';
import { CancelSwapDialog } from '../components/employee-swaps/CancelSwapDialog';

const EmployeeSwapsPage: React.FC = () => {
    const groupIndex = useShiftGroupIndex();
    // The colour of a shift's group as CSS variables (neutral when unknown).
    const toneOf = (ref: unknown) => groupToneStyle(findShiftGroup(ref, groupIndex)?.color);
    const now = useMinuteTick();
    const { toast } = useToast();
    const { isDark } = useTheme();
    // Personal scope filter
    const { scope, setScope, isGammaLocked } = useScopeFilter('personal');

    const {
        mySwapRequests,
        availableSwaps,
        myActiveOfferSwapIds,
        isLoading,
        makeOffer,
        acceptOffer,
        declineOffer,
        withdrawOffer,
        cancelSwap,
        refetchMySwaps,
        isMakingOffer,
        isAccepting,
        isDeclining,
        isWithdrawing,
        isCancelling,
        userId,
    } = useSwaps({
        organizationId: soleOrgId(scope) ?? undefined,
        departmentId: deptIds(scope).length > 0 ? deptIds(scope) : null,
        subDepartmentId: subDeptIds(scope).length > 0 ? subDeptIds(scope) : null
    });

    // §2 Combined State helper — derive C1-C7 from swap status

    // State
    const [activeTab, setActiveTab] = useState<TabType>('available-swaps');
    // Default to the current week (Mon–Sun) preset on every load.
    const [startDate, setStartDate] = useState<Date>(() => startOfWeekAU(new Date()));
    const [endDate, setEndDate]     = useState<Date>(() => endOfWeekAU(new Date()));
    const [viewMode, setViewMode] = useState<'card' | 'table'>('card');

    // Modal State
    const [offerSwapTarget, setOfferSwapTarget] = useState<ShiftSwap | null>(null);
    const [viewOffersSwapId, setViewOffersSwapId] = useState<string | null>(null);

    // Confirmation dialog state
    const [confirmDialog, setConfirmDialog] = useState<{
        isOpen: boolean;
        swap: ShiftSwap | null;
    }>({
        isOpen: false,
        swap: null,
    });

    // Selection State
    const [selectedSwapIds, setSelectedSwapIds] = useState<string[]>([]);
    const [isBulkModeActive, setIsBulkModeActive] = useState<boolean>(false);
    const [drawerSwap, setDrawerSwap] = useState<{ swap: ShiftSwap; tab: TabType } | null>(null);

    // Clear selection when switching tabs or exiting bulk mode
    React.useEffect(() => {
        setSelectedSwapIds([]);
    }, [activeTab, isBulkModeActive]);

    // Sorting
    const availableSort = useTableSorting(availableSwaps, { key: 'created_at', direction: 'desc' });
    const myOffersSort = useTableSorting(mySwapRequests.filter(s => s.requester_id !== userId), { key: 'created_at', direction: 'desc' });
    const mySwapsSort = useTableSorting(mySwapRequests.filter(s => s.requester_id === userId), { key: 'created_at', direction: 'desc' });

    // Handle Make Offer Confirmation
    const handleMakeOffer = (offeredShiftId: string) => {
        if (offerSwapTarget) {
            makeOffer({ swapId: offerSwapTarget.id, offeredShiftId });
            setOfferSwapTarget(null);
        }
    };

    // Confirm cancel
    const confirmCancel = useCallback(() => {
        if (confirmDialog.swap) {
            cancelSwap(confirmDialog.swap.id);
            setConfirmDialog({ isOpen: false, swap: null });
        }
    }, [confirmDialog, cancelSwap]);

    // 1. Manager Review Swaps — includes requests I created AND swaps where I offered

    // 2. Filter my swap requests (Consolidated View)
    //    Include: OPEN, MANAGER_PENDING, APPROVED, REJECTED, CANCELLED, EXPIRED
    //    Where I am the requester.
    const filteredMySwaps = React.useMemo(() => {
        const startStr = format(startDate, 'yyyy-MM-dd');
        const endStr = format(endDate, 'yyyy-MM-dd');
        return mySwapsSort.sortedData.filter((swap) => {
            // Only show swaps I created
            if (swap.requester_id !== userId) return false;

            const shift = (swap as any).requester_shift;
            
            // Date filter
            const shiftDateStr = getShiftDateKey(shift);
            if (shiftDateStr && (shiftDateStr < startStr || shiftDateStr > endStr)) return false;

            return true;
        });
    }, [mySwapsSort.sortedData, userId, startDate, endDate]);

    // 3. Filter available swaps — NO DUPLICATES with My Swap Offers
    const filteredAvailableSwaps = React.useMemo(() => {
        const startStr = format(startDate, 'yyyy-MM-dd');
        const endStr = format(endDate, 'yyyy-MM-dd');
        return availableSort.sortedData.filter((swap) => {
            // Exclude my own swaps (safety check)
            if (swap.requester_id === userId) return false;
            // Exclude if already pending manager (not open for offers anymore)
            if (swap.status === 'MANAGER_PENDING') return false;
            // Exclude if I already offered on this swap
            if (myActiveOfferSwapIds.has(swap.id)) return false;

            const shift = (swap as any).requester_shift;
            
            // Date filter
            const shiftDateStr = getShiftDateKey(shift);
            if (shiftDateStr && (shiftDateStr < startStr || shiftDateStr > endStr)) return false;

            return true;
        });
    }, [availableSort.sortedData, userId, myActiveOfferSwapIds, startDate, endDate]);

    // 4. My Swap Offers — swaps where I offered (requester_id !== userId)
    const filteredMyOffers = React.useMemo(() => {
        const startStr = format(startDate, 'yyyy-MM-dd');
        const endStr = format(endDate, 'yyyy-MM-dd');
        return myOffersSort.sortedData.filter((swap) => {
            // Already filtered in myOffersSort for requester_id !== userId
            // But double check my offer exists
            const myOffer = ((swap as any).swap_offers || []).find((o: any) => o.offerer_id === userId || o.offerer?.id === userId);
            if (!myOffer) return false;
            
            const shift = (swap as any).requester_shift;
            
            // Date filter
            const shiftDateStr = getShiftDateKey(shift);
            if (shiftDateStr && (shiftDateStr < startStr || shiftDateStr > endStr)) return false;
            
            return true;
        });
    }, [myOffersSort.sortedData, userId, startDate, endDate]);


    // ========================================================================
    // SELECTION HANDLERS
    // ========================================================================
    const handleSelectSwap = (id: string, label: string) => {
        setSelectedSwapIds(prev => {
            const isAdding = !prev.includes(id);
            if (isAdding) {
                toast({
                    description: `Selected: ${label}`,
                    duration: 1500,
                });
                return [...prev, id];
            } else {
                return prev.filter(i => i !== id);
            }
        });
    };

    const handleSelectAll = (ids: string[]) => {
        setSelectedSwapIds(ids);
        if (ids.length > 0) {
            toast({
                description: `Selected all ${ids.length} items`,
                duration: 2000,
            });
        }
    };

    const handleDeselectAll = () => {
        setSelectedSwapIds([]);
        toast({
            description: "Deselected all items",
            duration: 1500,
        });
    };


    const handleBulkWithdraw = async () => {
        const results = await Promise.allSettled(
            selectedSwapIds.map(id => {
                const swap = mySwapRequests.find(s => s.id === id);
                const myOffer = ((swap as any).swap_offers || []).find((o: any) => o.offerer_id === userId || o.offerer?.id === userId);
                if (myOffer) {
                    return withdrawOffer(myOffer.id);
                }
                return Promise.resolve();
            })
        );
        const succeeded = results.filter(r => r.status === 'fulfilled').length;
        toast({ title: `${succeeded} offer(s) withdrawn` });
        setSelectedSwapIds([]);
        refetchMySwaps();
    };

    const handleBulkCancel = async () => {
        const results = await Promise.allSettled(
            selectedSwapIds.map(id => cancelSwap(id))
        );
        const succeeded = results.filter(r => r.status === 'fulfilled').length;
        toast({ title: `${succeeded} request(s) cancelled` });
        setSelectedSwapIds([]);
        refetchMySwaps();
    };

    const ctx: SwapItemContext = {
        now,
        userId,
        isBulkModeActive,
        selectedSwapIds,
        myActiveOfferSwapIds,
        handleSelectSwap,
        handleSelectAll,
        handleDeselectAll,
        toneOf,
        onOffer: setOfferSwapTarget,
        onViewOffers: setViewOffersSwapId,
        onCancel: (swap) => setConfirmDialog({ isOpen: true, swap }),
        onWithdraw: withdrawOffer,
        onOpenDetail: (swap, tab) => setDrawerSwap({ swap, tab }),
        isMakingOffer,
        isCancelling,
        isWithdrawing,
    };

    return (
        <PageLayout>
            {/* ── GOLD STANDARD HEADER (Rows 1 · 2 · 3) ── */}
            <GoldStandardHeader
                title="My Swaps"
                Icon={ArrowLeftRight}
                scope={scope}
                setScope={setScope}
                isGammaLocked={isGammaLocked}
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                startDate={startDate}
                endDate={endDate}
                onDateChange={(start: Date, end: Date) => {
                    setStartDate(start);
                    setEndDate(end);
                }}
                isLoading={isLoading}
                subFunctionBar={isBulkModeActive ? (
                    <SwapSelectionToolbar
                        selectedIds={selectedSwapIds}
                        visibleSwaps={
                            activeTab === 'available-swaps' ? filteredAvailableSwaps :
                            activeTab === 'my-offers' ? filteredMyOffers : filteredMySwaps
                        }
                        onSelectAllVisible={(ids) => setSelectedSwapIds(ids)}
                        onClear={() => setSelectedSwapIds([])}
                        onActionSelected={
                            activeTab === 'my-offers' ? handleBulkWithdraw :
                            activeTab === 'my-swaps' ? handleBulkCancel : () => {}
                        }
                        actionType={
                            activeTab === 'available-swaps' ? 'none' :
                            activeTab === 'my-offers' ? 'withdraw' : 'cancel'
                        }
                        isPending={activeTab === 'my-offers' ? isWithdrawing : isCancelling}
                        isBulkModeActive={isBulkModeActive}
                        onCloseBulkMode={() => {
                            setIsBulkModeActive(false);
                            setSelectedSwapIds([]);
                        }}
                        inline={true}
                    />
                ) : undefined}
                functionBarChildren={
                    <button
                        type="button"
                        onClick={() => {
                            setIsBulkModeActive(prev => {
                                const next = !prev;
                                if (!next) setSelectedSwapIds([]);
                                return next;
                            });
                        }}
                        aria-pressed={isBulkModeActive}
                        aria-label="Bulk Mode"
                        className={cn(toolbar.secondaryAction, isBulkModeActive && toolbar.secondaryActionOn)}
                    >
                        <ListChecks className="h-4 w-4" aria-hidden="true" />
                        <span className="hidden md:inline">Bulk Mode</span>
                    </button>
                }
            />

            {/* ── ROW 3: CONTENT AREA ───────────────────────────────────────── */}
            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                {/* Tabs Switcher */}
                <div className="mb-3 p-1 rounded-2xl bg-slate-100/85 dark:bg-[#1c2333]/85 border border-slate-200/50 dark:border-white/5 flex items-center justify-between gap-1 shadow-sm shrink-0">
                    {([
                        { id: 'available-swaps' as TabType, label: 'Available', mobileLabel: 'Available', icon: ArrowLeftRight, count: filteredAvailableSwaps.length },
                        { id: 'my-offers'       as TabType, label: 'My Offers', mobileLabel: 'Offers',    icon: ThumbsUp,       count: filteredMyOffers.length },
                        { id: 'my-swaps'        as TabType, label: 'My Swaps',  mobileLabel: 'Mine',      icon: Calendar,       count: filteredMySwaps.length },
                    ] as const).map(tab => {
                        const isActive = activeTab === tab.id;
                        const Icon = tab.icon;
                        return (
                            <button
                                key={tab.id}
                                onClick={() => setActiveTab(tab.id)}
                                className={cn(
                                    'flex-1 flex items-center justify-center gap-1.5 px-2 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all active:scale-[0.98]',
                                    isActive
                                        ? 'bg-[#7b61ff] text-white shadow-sm'
                                        : (isDark ? 'text-white/40 hover:text-white hover:bg-white/5' : 'text-slate-900/40 hover:text-slate-900 hover:bg-slate-900/5')
                                )}
                            >
                                <Icon className="h-3.5 w-3.5 shrink-0" />
                                <span className="hidden sm:inline">{tab.label}</span>
                                <span className="sm:hidden">{tab.mobileLabel}</span>
                                <span className={cn(
                                    "inline-flex items-center justify-center h-4 min-w-[16px] px-1 rounded-full text-[11px] font-black tabular-nums",
                                    isActive
                                        ? "bg-white/20 text-white"
                                        : (isDark ? "bg-white/5 text-white/40" : "bg-slate-900/5 text-slate-900/40")
                                )}>
                                    {tab.count}
                                </span>
                            </button>
                        );
                    })}
                </div>

                <div className={cn(
                    "flex-1 min-h-0 overflow-hidden flex flex-col",
                    surface.bodyCard
                )}>
            {isLoading ? (
                <PageState state="loading" title="Loading swaps" description="Fetching open and offered swaps." />
            ) : activeTab === 'available-swaps' ? (
                <SwapTabBody
                    tab="available-swaps"
                    swaps={filteredAvailableSwaps}
                    viewMode={viewMode}
                    ctx={ctx}
                    card={swap => <AvailableSwapCard key={swap.id} swap={swap} ctx={ctx} />}
                    table={<AvailableSwapsTable swaps={filteredAvailableSwaps} sort={availableSort} ctx={ctx} />}
                />
            ) : activeTab === 'my-offers' ? (
                <SwapTabBody
                    tab="my-offers"
                    swaps={filteredMyOffers}
                    viewMode={viewMode}
                    ctx={ctx}
                    card={swap => <MyOfferCard key={swap.id} swap={swap} ctx={ctx} />}
                    table={<MyOffersTable swaps={filteredMyOffers} sort={myOffersSort} ctx={ctx} />}
                />
            ) : (
                <SwapTabBody
                    tab="my-swaps"
                    swaps={filteredMySwaps}
                    viewMode={viewMode}
                    ctx={ctx}
                    card={swap => <MySwapCard key={swap.id} swap={swap} ctx={ctx} />}
                    table={<MySwapsTable swaps={filteredMySwaps} sort={mySwapsSort} ctx={ctx} />}
                />
            )
            }
                </div>
            </div>

            {/* Modals */}
            <UnifiedSwapModal
                isOpen={!!offerSwapTarget}
                onClose={() => setOfferSwapTarget(null)}
                onConfirmOffer={handleMakeOffer}
                isSubmitting={isMakingOffer}
                swapId={offerSwapTarget?.id || ''}
            />

            <ViewOffersModal
                isOpen={!!viewOffersSwapId}
                onClose={() => setViewOffersSwapId(null)}
                swapResquestId={viewOffersSwapId || ''}
                onAccept={(offer) => {
                    acceptOffer({
                        swapId: offer.swap_request_id,
                        offerId: offer.id,
                        offererId: offer.offerer_id,
                        offeredV8ShiftId: offer.offered_shift_id
                    });
                    setViewOffersSwapId(null);
                }}
                onDecline={(offerId) => declineOffer(offerId)}
                isAccepting={isAccepting}
                isDeclining={isDeclining}
            />

            {/* Cancel Confirmation Dialog */}
            <CancelSwapDialog
                open={confirmDialog.isOpen}
                onOpenChange={(open) => setConfirmDialog(prev => ({ ...prev, isOpen: open }))}
                onConfirm={confirmCancel}
            />

            {/* ── SWAP DETAIL DRAWER (mobile list tap) ── */}
            <SwapDetailDrawer drawerSwap={drawerSwap} onClose={() => setDrawerSwap(null)} ctx={ctx} />
        </PageLayout>
    );
};

export default EmployeeSwapsPage;
