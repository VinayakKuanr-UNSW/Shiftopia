import React, { useState, useEffect, useMemo } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRealtimeInvalidate } from '@/platform/supabase/hooks/useRealtimeInvalidate';
import { Check, X, ArrowLeftRight } from 'lucide-react';
import { ManagerComplianceApprovalModal } from '../components/ManagerComplianceApprovalModal';

import { Button } from '@/modules/core/ui/primitives/button';
import { useToast } from '@/modules/core/hooks/use-toast';
import { format, parseISO } from 'date-fns';
import { cn } from '@/modules/core/lib/utils';
import { page, surface } from '@/modules/core/ui/layout/pageTokens';
import { useAuth } from '@/platform/auth/useAuth';
import { swapsApi } from '../../api/swaps.api';
import { motion, AnimatePresence } from 'framer-motion';

import { SwapStatus } from '../../model/swap.types';
import { mapToUIModel, type SwapRequestManagement } from '../../model/manager-swap-view';
import { useOrgSelection } from '@/modules/core/contexts/OrgSelectionContext';
import { useScopeFilter } from '@/platform/auth/useScopeFilter';
import { soleOrgId, soleDeptId, soleSubDeptId } from '@/platform/auth/scope-narrowing';
import { GoldStandardHeader } from '@/modules/core/ui/components/GoldStandardHeader';
import { PageLayout } from '@/modules/core/ui/layout/PageLayout';
import { useTheme } from '@/modules/core/contexts/ThemeContext';
import {
    type ViewType,
    type DateRange,
    computeRange,
} from '@/modules/rosters/ui/components/UnifiedRosterNavigator';
import type { RowGroupBy } from '@/modules/core/lib/row-grouping';
import { groupSwapRequests } from '../components/swap-grouping';
import { SwapRequestsFunctionBar } from '../components/SwapRequestsFunctionBar';
import { FacetedLoadingSpinner } from '@/modules/core/ui/components/FacetedLoadingSpinner';
import { ManagerSwapsTable, type ManagerSwapListProps } from '../components/manager-swaps/ManagerSwapsTable';
import { ManagerSwapCards } from '../components/manager-swaps/ManagerSwapCards';
import { SwapActionConfirmDialog, type SwapActionConfirm } from '../components/manager-swaps/SwapActionConfirmDialog';

/* ============================================================
   MAIN COMPONENT
   ============================================================ */

const ManagerSwapsPage: React.FC = () => {
    const { toast } = useToast();
    const { hasPermission } = useAuth();
    // Delta and epsilon see every swap request in scope but decide none (access suites).
    const canEdit = hasPermission('managerial-write');
    const orgSelection = useOrgSelection();
    const { scope, setScope, scopeKey, isGammaLocked } = useScopeFilter('managerial');
    useTheme();

    // The dept/sub-dept lines were already the correct pattern, spelled inline;
    // `soleOrgId` extends it to the organisation, which was still taking `[0]`.
    const currentOrgId = soleOrgId(scope) ?? orgSelection.organizationId;
    const currentDeptId = soleDeptId(scope) ?? undefined;
    const currentSubDeptId = soleSubDeptId(scope) ?? undefined;

    // ==================== STATE ====================
    const [statusFilter, setStatusFilter] = useState<SwapStatus | 'all'>('MANAGER_PENDING');
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [actionConfirm, setActionConfirm] = useState<SwapActionConfirm | null>(null);
    // Single-item compliance approval modal (replaces simple confirm for single approvals)
    const [complianceApprovalTarget, setComplianceApprovalTarget] = useState<SwapRequestManagement | null>(null);
    const [viewMode, setViewMode] = useState<'card' | 'table'>('card');
    const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
    const [viewType, setViewType] = useState<ViewType>('month');
    const [range, setRange] = useState<DateRange>(() => computeRange(new Date(), 'month'));
    const [groupBy, setGroupBy] = useState<RowGroupBy>('none');

    // ==================== DATA FETCHING ====================
    // One query per org / scope / visible date range; the server bounds the
    // requester shift's date. Live updates replace the old 30-second poll,
    // which re-downloaded every swap the org ever had.
    const queryClient = useQueryClient();
    const rangeFrom = format(range.start, 'yyyy-MM-dd');
    const rangeTo = format(range.end, 'yyyy-MM-dd');
    const swapsQueryKey = ['managerSwaps', currentOrgId, scopeKey, rangeFrom, rangeTo] as const;

    const { data: swapRequests = [], isLoading, error: swapsError } = useQuery({
        queryKey: swapsQueryKey,
        queryFn: async () => (await swapsApi.fetchSwapRequests({
            organizationId: currentOrgId!,
            departmentId: currentDeptId,
            subDepartmentId: currentSubDeptId,
            from: rangeFrom,
            to: rangeTo,
        })).map(mapToUIModel),
        enabled: !!currentOrgId,
        placeholderData: keepPreviousData,
    });

    useEffect(() => {
        if (!swapsError) return;
        toast({
            title: 'Error fetching requests',
            description: 'Failed to load swap requests.',
            variant: 'destructive',
        });
    }, [swapsError, toast]);

    useRealtimeInvalidate(
        `manager-swaps-${currentOrgId ?? 'none'}`,
        ['shift_swaps', 'swap_offers'],
        () => queryClient.invalidateQueries({ queryKey: ['managerSwaps'] }),
        !!currentOrgId,
    );

    /** Optimistic edit of the visible list; a refetch replaces it. */
    const setSwapRequests = (
        next: SwapRequestManagement[] | ((prev: SwapRequestManagement[]) => SwapRequestManagement[]),
    ) => queryClient.setQueryData<SwapRequestManagement[]>(
        swapsQueryKey,
        prev => (typeof next === 'function' ? next(prev ?? []) : next),
    );
    const refetchSwaps = () => queryClient.invalidateQueries({ queryKey: ['managerSwaps'] });

    const handleDateChange = (date: Date, newRange?: DateRange) => {
        setSelectedDate(date);
        if (newRange) {
            setRange(newRange);
        } else {
            setRange(computeRange(date, viewType));
        }
    };

    const handleViewTypeChange = (newViewType: ViewType) => {
        setViewType(newViewType);
        setRange(computeRange(selectedDate, newViewType));
    };

    // ==================== COMPUTED ====================
    const dateFilteredSwaps = useMemo(() => {
        if (!range) return swapRequests;
        const startStr = format(range.start, 'yyyy-MM-dd');
        const endStr = format(range.end, 'yyyy-MM-dd');
        return swapRequests.filter(r => {
            const shiftDate = r.requestor.date || (r.requestedAt ? format(parseISO(r.requestedAt), 'yyyy-MM-dd') : '');
            if (!shiftDate) return true;
            return shiftDate >= startStr && shiftDate <= endStr;
        });
    }, [swapRequests, range]);

    const filteredRequests = useMemo(() => {
        if (statusFilter === 'all') return dateFilteredSwaps;
        return dateFilteredSwaps.filter(r => r.status === statusFilter);
    }, [dateFilteredSwaps, statusFilter]);

    const statusCounts = useMemo(() => {
        const counts: Record<string, number> = {
            MANAGER_PENDING: 0, OPEN: 0, APPROVED: 0, REJECTED: 0, all: 0
        };
        dateFilteredSwaps.forEach(r => {
            if (counts[r.status] !== undefined) counts[r.status]++;
        });
        counts.all = dateFilteredSwaps.length;
        return counts;
    }, [dateFilteredSwaps]);

    const groupedRequests = useMemo(
        () => groupSwapRequests(filteredRequests, groupBy),
        [filteredRequests, groupBy]
    );

    // ==================== HANDLERS ====================
    const handleAction = (ids: string[], status: 'approved' | 'rejected') => {
        if (!canEdit) return;
        // Single-item approval → open compliance gate modal
        if (status === 'approved' && ids.length === 1) {
            const target = swapRequests.find(r => r.id === ids[0]);
            if (target) {
                setComplianceApprovalTarget(target);
                return;
            }
        }
        // Batch or rejection → simple confirm dialog
        setActionConfirm({ ids, status });
    };

    const handleConfirmAction = async () => {
        if (!actionConfirm || !canEdit) return;

        const { ids, status } = actionConfirm;
        const previousState = [...swapRequests];
        setSwapRequests(prev => prev.map(r => ids.includes(r.id) ? { ...r, status: status === 'approved' ? 'APPROVED' : 'REJECTED' } : r));

        try {
            if (status === 'approved') {
                await Promise.all(ids.map(id => swapsApi.approveSwapRequest(id)));
            } else {
                await Promise.all(ids.map(id => swapsApi.rejectSwapRequest(id, actionConfirm.reason || 'Manager Action')));
            }
            toast({ title: 'Success', description: `Request(s) ${status} successfully` });
            refetchSwaps();
        } catch (error) {
            console.error('Failed to process swap:', error);
            setSwapRequests(previousState);
            toast({
                title: 'Operation Failed',
                description: error instanceof Error ? error.message : 'Could not complete the action.',
                variant: 'destructive',
            });
        }

        setSelectedIds(new Set());
        setActionConfirm(null);
    };



    const toggleSelection = (id: string) => {
        setSelectedIds((prev) => {
            const newSet = new Set(prev);
            if (newSet.has(id)) newSet.delete(id);
            else newSet.add(id);
            return newSet;
        });
    };

    const handleSelectAll = () => {
        if (selectedIds.size === filteredRequests.length) setSelectedIds(new Set());
        else setSelectedIds(new Set(filteredRequests.map(r => r.id)));
    };

    const listProps: ManagerSwapListProps = {
        groups: groupedRequests,
        groupBy,
        statusFilter,
        selectedIds,
        totalCount: filteredRequests.length,
        canEdit,
        onSelectAll: handleSelectAll,
        onToggle: toggleSelection,
        onReview: setComplianceApprovalTarget,
        onReject: (id) => handleAction([id], 'rejected'),
    };

    // ==================== RENDER ====================
    return (
        <PageLayout>
            {/* Ambient glow */}
            <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[800px] h-[400px] bg-primary/[0.05] blur-[150px] rounded-full pointer-events-none" />

            {/* ── GOLD STANDARD HEADER (Rows 1 · 2 · 3) ── */}
            <GoldStandardHeader
                title="Swap Requests"
                Icon={ArrowLeftRight}
                mode="managerial"
                scope={scope}
                setScope={setScope}
                isGammaLocked={isGammaLocked}
                functionBar={
                    <SwapRequestsFunctionBar
                        viewMode={viewMode}
                        onViewModeChange={setViewMode}
                        selectedDate={selectedDate}
                        viewType={viewType}
                        onDateChange={handleDateChange}
                        onViewTypeChange={handleViewTypeChange}
                        onRangeChange={setRange}
                        groupBy={groupBy}
                        onGroupByChange={setGroupBy}
                        statusFilter={statusFilter}
                        onStatusFilterChange={setStatusFilter}
                        statusCounts={statusCounts}
                        onRefresh={refetchSwaps}
                        isLoading={isLoading}
                        compactOnMobile
                    />
                }
            />

            {/* ── ROW 3: CONTENT AREA ───────────────────────────────────────── */}
            <div className="flex-1 min-h-0 overflow-hidden">
                <div className={cn(
                    "h-full overflow-hidden flex flex-col",
                    surface.bodyCard
                )}>
                    <div className={cn(
                        "flex-1 overflow-y-auto custom-scrollbar",
                        page.bodyInset,
                        (isLoading || filteredRequests.length === 0) && "flex flex-col items-center justify-center py-6"
                    )}>
                    {isLoading ? (
                        <FacetedLoadingSpinner
                            size="md"
                            label="Loading requests"
                        />
                    ) : filteredRequests.length === 0 ? (
                        /* Empty State: fully empty (no texts as well) */
                        null
                    ) : viewMode === 'table' ? (
                        /* Table List View */
                        <ManagerSwapsTable {...listProps} />
                    ) : (
                        /* Request Cards */
                        <ManagerSwapCards {...listProps} />
                    )}
                </div>
            </div>
        </div>

            {/* ── BULK ACTION BAR ── */}
            <AnimatePresence>
                {canEdit && selectedIds.size > 0 && (
                    <motion.div
                        initial={{ y: 80, opacity: 0 }}
                        animate={{ y: 0, opacity: 1 }}
                        exit={{ y: 80, opacity: 0 }}
                        transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                        className="sticky bottom-24 md:bottom-4 z-20 backdrop-blur-xl border border-primary/20 shadow-2xl shadow-primary/10 rounded-[2rem] mx-4 md:mx-6"
                        style={{ background: 'hsl(var(--card) / 0.9)' }}
                    >
                        <div className="max-w-[1400px] mx-auto px-4 md:px-6 py-4 flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <div className="h-8 w-8 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center">
                                    <span className="text-[11px] font-black text-primary">{selectedIds.size}</span>
                                </div>
                                <span className="text-[11px] font-black text-foreground/50 uppercase tracking-widest">
                                    Requests Selected
                                </span>
                            </div>
                            <div className="flex gap-2">
                                <Button
                                    onClick={() => handleAction(Array.from(selectedIds), 'rejected')}
                                    size="sm"
                                    className="h-9 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[11px] font-black uppercase tracking-wider"
                                >
                                    <X className="h-3 w-3 mr-1.5" />
                                    Reject Batch
                                </Button>
                                <Button
                                    onClick={() => handleAction(Array.from(selectedIds), 'approved')}
                                    size="sm"
                                    className="h-9 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground shadow-lg shadow-primary/20 text-[11px] font-black uppercase tracking-wider border-none"
                                >
                                    <Check className="h-3 w-3 mr-1.5" />
                                    Approve Batch
                                </Button>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* ── COMPLIANCE APPROVAL MODAL (single-item approve) ── */}
            <AnimatePresence>
                {complianceApprovalTarget && (
                    <ManagerComplianceApprovalModal
                        isOpen={!!complianceApprovalTarget}
                        onClose={() => setComplianceApprovalTarget(null)}
                        onApprove={async () => {
                            const id = complianceApprovalTarget.id;
                            const previousState = [...swapRequests];
                            setSwapRequests(prev => prev.map(r => r.id === id ? { ...r, status: 'APPROVED' } : r));
                            setComplianceApprovalTarget(null);
                            try {
                                await swapsApi.approveSwapRequest(id);
                                toast({ title: 'Approved', description: 'Swap request approved successfully.' });
                                refetchSwaps();
                            } catch (error) {
                                setSwapRequests(previousState);
                                toast({
                                    title: 'Approval Failed',
                                    description: error instanceof Error ? error.message : 'Could not approve swap.',
                                    variant: 'destructive',
                                });
                            }
                            setSelectedIds(new Set());
                        }}
                        onReject={(reason?: string) => {
                            const id = complianceApprovalTarget.id;
                            setComplianceApprovalTarget(null);
                            setActionConfirm({ ids: [id], status: 'rejected', reason });
                        }}
                        swapId={complianceApprovalTarget.id}
                        requesterEmployeeId={complianceApprovalTarget.requesterEmployeeId}
                        requesterName={complianceApprovalTarget.requestor.employeeName}
                        requesterV8ShiftId={complianceApprovalTarget.requesterV8ShiftId}
                        offererEmployeeId={complianceApprovalTarget.offererEmployeeId}
                        offererName={complianceApprovalTarget.recipient?.employeeName ?? 'Offerer'}
                        offererV8ShiftId={complianceApprovalTarget.offererV8ShiftId}
                        storedSnapshot={complianceApprovalTarget.complianceSnapshot}
                    />
                )}
            </AnimatePresence>

            {/* ── CONFIRMATION DIALOG ── */}
            <SwapActionConfirmDialog
                actionConfirm={actionConfirm}
                onCancel={() => setActionConfirm(null)}
                onConfirm={handleConfirmAction}
            />
        </PageLayout>
    );
};

export default ManagerSwapsPage;
