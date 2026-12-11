import { formatWindowEnd } from '@/modules/core/lib/time-window';
import React from 'react';
import { format, parse } from 'date-fns';
import { ArrowLeftRight, Eye, X, Clock, XCircle, Ban, CheckCircle } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { cn } from '@/modules/core/lib/utils';
import { useTableSorting } from '@/modules/core/hooks/useTableSorting';
import { SortableTableHeader } from '@/modules/core/ui/primitives/sortable-table-header';
import { PageState } from '@/modules/core/ui/components/PageState';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableStateRow } from '@/modules/core/ui/primitives/table';
import type { ShiftSwapRelations } from '../../../api/swaps.api';
import { getSwapClose, isWithdrawable } from '../../swap-timing';
import type { SwapItemContext } from './employee-swaps.shared';
import { SwapTableOfferButton } from './SwapOfferButtons';

type TableSort = Pick<ReturnType<typeof useTableSorting>, 'sortConfig' | 'handleSort'>;

/** The requester shift's department, sub-department, role, date, time and net length. */
const ShiftCells: React.FC<{ shift: ShiftSwapRelations['requester_shift'] }> = ({ shift }) => (
    <>
        <TableCell className="font-medium">{shift?.departments?.name || '—'}</TableCell>
        <TableCell>
            <div className="flex items-center gap-2">
                <div className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                {shift?.sub_departments?.name || '—'}
            </div>
        </TableCell>
        <TableCell className="font-bold text-[#7b61ff]">{shift?.roles?.name || 'Shift'}</TableCell>
        <TableCell>{shift?.shift_date ? format(parse(shift.shift_date, 'yyyy-MM-dd', new Date()), 'EEE d MMM') : '—'}</TableCell>
        <TableCell className="font-mono">{shift?.start_time ? shift.start_time.slice(0, 5) : '00:00'}–{shift?.end_time ? formatWindowEnd(shift.end_time) : '00:00'}</TableCell>
        <TableCell className="font-mono text-muted-foreground">
            {(() => {
                const net = shift?.net_length_minutes || 0;
                const h = Math.floor(net / 60);
                const m = Math.round(net % 60);
                return h > 0 ? `${h}h${m > 0 ? ` ${m}m` : ''}` : `${m}m`;
            })()}
        </TableCell>
    </>
);

/** Desktop table of colleagues' open swaps. */
export const AvailableSwapsTable: React.FC<{ swaps: ShiftSwapRelations[]; sort: TableSort; ctx: SwapItemContext }> = ({ swaps, sort, ctx }) => {
    const { now, myActiveOfferSwapIds, isBulkModeActive, selectedSwapIds, handleSelectSwap, handleSelectAll,
        handleDeselectAll, toneOf, onOffer, isMakingOffer } = ctx;
    return (
        <Table className="text-foreground">
            <TableHeader>
                <TableRow>
                    {isBulkModeActive && (
                        <TableHead className="w-[40px]">
                            <input
                                type="checkbox"
                                checked={
                                    swaps.length > 0 &&
                                    swaps.every(s => selectedSwapIds.includes(s.id))
                                }
                                onChange={(e) => {
                                    if (e.target.checked) {
                                        handleSelectAll(swaps.map(s => s.id));
                                    } else {
                                        handleDeselectAll();
                                    }
                                }}
                                className="h-4 w-4 rounded border-border/50 accent-primary cursor-pointer"
                            />
                        </TableHead>
                    )}
                    <SortableTableHeader sortKey="requested_by.full_name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Requester</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.departments.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Dept</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.sub_departments.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Sub</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.roles.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Role</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.shift_date" currentSort={sort.sortConfig} onSort={sort.handleSort}>Date</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.start_time" currentSort={sort.sortConfig} onSort={sort.handleSort}>Time</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.net_length_minutes" currentSort={sort.sortConfig} onSort={sort.handleSort}>Net</SortableTableHeader>
                    <TableHead className="w-[180px]">Action</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {swaps.map(swap => {
                    const shift = swap.requester_shift;
                    const requesterName = swap.requested_by?.full_name || swap.requested_by?.email || 'Someone';
                    const hasOffered = myActiveOfferSwapIds.has(swap.id);

                    // Offer close = shift start, tz-correct.
                    const isExpired = getSwapClose(shift, now).isClosed;

                    return (
                        <TableRow
                            style={toneOf(shift)}
                            key={swap.id}
                            className={cn(
                                isBulkModeActive && !hasOffered && "cursor-pointer hover:bg-muted/20",
                                'group-row'
                            )}
                            onClick={() => {
                                if (isBulkModeActive && !hasOffered) {
                                    handleSelectSwap(swap.id, `Market: ${shift?.roles?.name || 'Shift'}`);
                                }
                            }}
                        >
                            {isBulkModeActive && (
                                <TableCell onClick={e => e.stopPropagation()}>
                                    <input
                                        type="checkbox"
                                        checked={selectedSwapIds.includes(swap.id)}
                                        onChange={() => handleSelectSwap(swap.id, `Market: ${shift?.roles?.name || 'Shift'}`)}
                                        disabled={hasOffered}
                                        className="h-4 w-4 rounded border-border/50 accent-primary cursor-pointer"
                                    />
                                </TableCell>
                            )}
                            <TableCell className="font-semibold">{requesterName}</TableCell>
                            <ShiftCells shift={shift} />
                            <TableCell>
                                {isExpired ? (
                                    <span className="text-[11px] text-slate-400 flex items-center gap-1 font-medium italic"><Ban size={12} /> Expired</span>
                                ) : (
                                    <Button
                                        size="sm"
                                        className="h-8 text-[11px] font-black uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
                                        onClick={() => onOffer(swap)}
                                        disabled={isMakingOffer}
                                    >
                                        <ArrowLeftRight className="mr-1.5 h-3.5 w-3.5" />
                                        Offer
                                    </Button>
                                )}
                            </TableCell>
                        </TableRow>
                    );
                })}
                {swaps.length === 0 && (
                    <TableStateRow colSpan={9}>
                        <PageState state="empty" scope="inline" title="No matching shifts found." description="Try a different filter or date range." />
                    </TableStateRow>
                )}
            </TableBody>
        </Table>
    );
};

/** Desktop table of swaps I offered on. */
export const MyOffersTable: React.FC<{ swaps: ShiftSwapRelations[]; sort: TableSort; ctx: SwapItemContext }> = ({ swaps, sort, ctx }) => {
    const { now, userId, isBulkModeActive, selectedSwapIds, handleSelectSwap, handleSelectAll,
        handleDeselectAll, toneOf, onWithdraw, isWithdrawing } = ctx;
    return (
        <Table className="text-foreground">
            <TableHeader>
                <TableRow>
                    {isBulkModeActive && (
                        <TableHead className="w-[40px]">
                            <input
                                type="checkbox"
                                checked={
                                    swaps.length > 0 &&
                                    swaps.every(s => selectedSwapIds.includes(s.id))
                                }
                                onChange={(e) => {
                                    if (e.target.checked) {
                                        handleSelectAll(swaps.map(s => s.id));
                                    } else {
                                        handleDeselectAll();
                                    }
                                }}
                                className="h-4 w-4 rounded border-border/50 accent-primary cursor-pointer"
                            />
                        </TableHead>
                    )}
                    <SortableTableHeader sortKey="requested_by.full_name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Owner</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.departments.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Dept</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.sub_departments.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Sub</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.roles.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Role</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.shift_date" currentSort={sort.sortConfig} onSort={sort.handleSort}>Date</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.start_time" currentSort={sort.sortConfig} onSort={sort.handleSort}>Time</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.net_length_minutes" currentSort={sort.sortConfig} onSort={sort.handleSort}>Net</SortableTableHeader>
                    <SortableTableHeader sortKey="status" currentSort={sort.sortConfig} onSort={sort.handleSort}>Status / Action</SortableTableHeader>
                </TableRow>
            </TableHeader>
            <TableBody>
                {swaps.map(swap => {
                    const shift = swap.requester_shift;
                    const myOffer = ((swap as any).swap_offers || []).find((o: any) => o.offerer_id === userId || o.offerer?.id === userId);
                    const ownerName = swap.requested_by?.full_name || swap.requested_by?.email || 'Someone';

                    // Offer close = shift start, tz-correct.
                    const isExpired = getSwapClose(shift, now).isClosed;

                    const deriveOfferStatus = () => {
                        if (isExpired) return { label: 'Expired', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
                        if (myOffer?.status === 'WITHDRAWN') return { label: 'Withdrawn', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
                        if (myOffer?.status === 'CANCELLED') return { label: 'Cancelled', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
                        if (myOffer?.status === 'REJECTED') return { label: 'Peer Rejected', color: 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400' };
                        if (swap.status === 'APPROVED') return { label: 'Accepted', color: 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400' };
                        if (swap.status === 'REJECTED') return { label: 'Rejected', color: 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400' };
                        if (myOffer?.status === 'SELECTED' && swap.status === 'MANAGER_PENDING') return { label: 'Pending Manager', color: 'bg-amber-50 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/20 text-amber-700 dark:text-amber-400' };
                        if (myOffer?.status === 'SUBMITTED') return { label: 'Pending Peer', color: 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/20 text-blue-700 dark:text-blue-400' };
                        return { label: 'Pending', color: 'bg-slate-100 dark:bg-white/5 border-slate-200 dark:border-white/10 text-slate-400 dark:text-white/40' };
                    };

                    const status = deriveOfferStatus();

                    return (
                        <TableRow
                            style={toneOf(shift)}
                            key={swap.id}
                            className={cn(
                                isBulkModeActive && "cursor-pointer hover:bg-muted/20",
                                'group-row'
                            )}
                            onClick={() => {
                                if (isBulkModeActive) {
                                    handleSelectSwap(swap.id, `Offer: ${shift?.roles?.name || 'Shift'}`);
                                }
                            }}
                        >
                            {isBulkModeActive && (
                                <TableCell onClick={e => e.stopPropagation()}>
                                    <input
                                        type="checkbox"
                                        checked={selectedSwapIds.includes(swap.id)}
                                        onChange={() => handleSelectSwap(swap.id, `Offer: ${shift?.roles?.name || 'Shift'}`)}
                                        className="h-4 w-4 rounded border-border/50 accent-primary cursor-pointer"
                                    />
                                </TableCell>
                            )}
                            <TableCell className="font-semibold">{ownerName}</TableCell>
                            <ShiftCells shift={shift} />
                            <TableCell>
                                <div className="flex items-center gap-2">
                                    <span className={cn("px-2 py-1 rounded text-[11px] font-semibold border", status.color)}>
                                        {status.label}
                                    </span>
                                    {myOffer && isWithdrawable(myOffer.status, swap.status) && !isExpired && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-7 text-[11px] font-black uppercase tracking-widest border-border/40 hover:bg-red-500/10 hover:text-red-400"
                                            onClick={() => onWithdraw(myOffer.id)}
                                            disabled={isWithdrawing}
                                        >
                                            Withdraw
                                        </Button>
                                    )}
                                </div>
                            </TableCell>
                        </TableRow>
                    );
                })}
                {swaps.length === 0 && (
                    <TableStateRow colSpan={9}>
                        <PageState state="empty" scope="inline" title="No matching offers found." description="Try a different filter or date range." />
                    </TableStateRow>
                )}
            </TableBody>
        </Table>
    );
};

/** Desktop table of swaps I requested. */
export const MySwapsTable: React.FC<{ swaps: ShiftSwapRelations[]; sort: TableSort; ctx: SwapItemContext }> = ({ swaps, sort, ctx }) => {
    const { now, isBulkModeActive, selectedSwapIds, handleSelectSwap, handleSelectAll,
        handleDeselectAll, toneOf, onViewOffers, onCancel, isCancelling } = ctx;
    return (
        <Table className="text-foreground">
            <TableHeader>
                <TableRow>
                    {isBulkModeActive && (
                        <TableHead className="w-[40px]">
                            <input
                                type="checkbox"
                                checked={
                                    swaps.length > 0 &&
                                    swaps.every(s => selectedSwapIds.includes(s.id))
                                }
                                onChange={(e) => {
                                    if (e.target.checked) {
                                        handleSelectAll(swaps.map(s => s.id));
                                    } else {
                                        handleDeselectAll();
                                    }
                                }}
                                className="h-4 w-4 rounded border-border/50 accent-primary cursor-pointer"
                            />
                        </TableHead>
                    )}
                    <SortableTableHeader sortKey="requester_shift.departments.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Dept</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.sub_departments.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Sub</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.roles.name" currentSort={sort.sortConfig} onSort={sort.handleSort}>Role</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.shift_date" currentSort={sort.sortConfig} onSort={sort.handleSort}>Date</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.start_time" currentSort={sort.sortConfig} onSort={sort.handleSort}>Time</SortableTableHeader>
                    <SortableTableHeader sortKey="requester_shift.net_length_minutes" currentSort={sort.sortConfig} onSort={sort.handleSort}>Net</SortableTableHeader>
                    <SortableTableHeader sortKey="status" currentSort={sort.sortConfig} onSort={sort.handleSort}>Status / Action</SortableTableHeader>
                </TableRow>
            </TableHeader>
            <TableBody>
                {swaps.map(swap => {
                    const shift = swap.requester_shift;

                    // Offer close = shift start, tz-correct.
                    const isExpired = getSwapClose(shift, now).isClosed;

                    return (
                        <TableRow
                            style={toneOf(shift)}
                            key={swap.id}
                            className={cn(
                                isBulkModeActive && "cursor-pointer hover:bg-muted/20",
                                'group-row'
                            )}
                            onClick={() => {
                                if (isBulkModeActive) {
                                    handleSelectSwap(swap.id, `Swap: ${shift?.roles?.name || 'Shift'}`);
                                }
                            }}
                        >
                            {isBulkModeActive && (
                                <TableCell onClick={e => e.stopPropagation()}>
                                    <input
                                        type="checkbox"
                                        checked={selectedSwapIds.includes(swap.id)}
                                        onChange={() => handleSelectSwap(swap.id, `Swap: ${shift?.roles?.name || 'Shift'}`)}
                                        className="h-4 w-4 rounded border-border/50 accent-primary cursor-pointer"
                                    />
                                </TableCell>
                            )}
                            <ShiftCells shift={shift} />
                            <TableCell>
                                <div className="flex items-center gap-2">
                                    {isExpired ? (
                                        <span className="text-[11px] text-slate-400 flex items-center gap-1 font-medium italic"><Ban size={12} /> Expired</span>
                                    ) : swap.status === 'APPROVED' ? (
                                        <span className="text-[11px] text-emerald-400 flex items-center gap-1 font-bold"><CheckCircle size={12} /> Accepted</span>
                                    ) : swap.status === 'REJECTED' ? (
                                        <span className="text-[11px] text-rose-500 flex items-center gap-1 font-bold"><XCircle size={12} /> Rejected</span>
                                    ) : swap.status === 'CANCELLED' ? (
                                        <span className="text-[11px] text-slate-400 flex items-center gap-1 font-medium"><Ban size={12} /> Cancelled</span>
                                    ) : swap.status === 'MANAGER_PENDING' ? (
                                        <>
                                            <span className="text-[11px] text-amber-500 flex items-center gap-1 font-bold"><Clock size={12} /> Pending Manager</span>
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-8 border-border/10 hover:bg-primary/10"
                                                onClick={() => onViewOffers(swap.id)}
                                            >
                                                <Eye className="mr-1.5 h-3.5 w-3.5" /> Details
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-8 border-border/10 hover:bg-rose-500/10 hover:text-rose-400"
                                                onClick={() => onCancel(swap)}
                                                disabled={isCancelling}
                                            >
                                                <X className="mr-1.5 h-3.5 w-3.5" /> Cancel
                                            </Button>
                                        </>
                                    ) : (
                                        /* OPEN State */
                                        <>
                                            <SwapTableOfferButton
                                                swapId={swap.id}
                                                onClick={() => onViewOffers(swap.id)}
                                            />
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-8 border-border/10 hover:bg-rose-500/10 hover:text-rose-400"
                                                onClick={() => onCancel(swap)}
                                                disabled={isCancelling}
                                            >
                                                <X className="mr-1.5 h-3.5 w-3.5" /> Cancel
                                            </Button>
                                        </>
                                    )}
                                </div>
                            </TableCell>
                        </TableRow>
                    );
                })}
                {swaps.length === 0 && (
                    <TableStateRow colSpan={9}>
                        <PageState state="empty" scope="inline" title="No matching swaps found." description="Try a different filter or date range." />
                    </TableStateRow>
                )}
            </TableBody>
        </Table>
    );
};
