import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { parseISO } from 'date-fns';
import { X, CheckCircle, XCircle, ScanSearch, Circle, Layers } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { Checkbox } from '@/modules/core/ui/primitives/checkbox';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/modules/core/ui/primitives/tooltip';
import { Table, tableTokens, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/modules/core/ui/primitives/table';
import { formatInTimezone } from '@/modules/core/lib/date.utils';
import { venueZone } from '@/modules/core/lib/venue';
import { cn } from '@/modules/core/lib/utils';
import type { GroupBucket, RowGroupBy } from '@/modules/core/lib/row-grouping';
import type { SwapStatus } from '../../../model/swap.types';
import type { SwapRequestManagement } from '../../../model/manager-swap-view';
import { COMPLIANCE_STYLES } from './SwapComparison';

/** What the manager's table and card lists share. */
export interface ManagerSwapListProps {
    groups: GroupBucket<SwapRequestManagement>[];
    groupBy: RowGroupBy;
    statusFilter: SwapStatus | 'all';
    selectedIds: Set<string>;
    /** Requests visible under the current filters (all groups together). */
    totalCount: number;
    canEdit: boolean;
    onSelectAll: () => void;
    onToggle: (id: string) => void;
    onReview: (request: SwapRequestManagement) => void;
    onReject: (id: string) => void;
}

/** The manager's swap requests as a table, one row per request, banded by group. */
export const ManagerSwapsTable: React.FC<ManagerSwapListProps> = ({
    groups, groupBy, statusFilter, selectedIds, totalCount, canEdit,
    onSelectAll, onToggle, onReview, onReject,
}) => (
        <div className="w-full overflow-hidden border border-border/40 rounded-2xl bg-card/10 backdrop-blur-md">
            <div className="overflow-x-auto w-full custom-scrollbar">
                <Table className="min-w-[950px]">
                    <TableHeader>
                        <TableRow>
                            {statusFilter === 'MANAGER_PENDING' && (
                                <TableHead className="w-[48px]">
                                    <Checkbox
                                        checked={selectedIds.size === totalCount}
                                        onCheckedChange={onSelectAll}
                                        className="border-border/50"
                                    />
                                </TableHead>
                            )}
                            <TableHead className="w-[30%]">Requester</TableHead>
                            <TableHead className="w-[30%]">Offerer</TableHead>
                            <TableHead className="text-center w-[100px]">Delta</TableHead>
                            <TableHead className="text-center w-[100px]">Compliance</TableHead>
                            <TableHead className="text-right w-[150px]">Requested At</TableHead>
                            <TableHead className="text-right w-[180px]">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        <AnimatePresence mode="popLayout">
                            {groups.map((group) => (
                                <React.Fragment key={group.key}>
                                    {groupBy !== 'none' && group.label && (
                                        <tr>
                                            <td colSpan={statusFilter === 'MANAGER_PENDING' ? 7 : 6} className={tableTokens.band}>
                                                <div className="flex items-center justify-between">
                                                    <div className="flex items-center gap-2">
                                                        <Layers className="h-3.5 w-3.5 text-primary" />
                                                        <span>{group.label}</span>
                                                    </div>
                                                    <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[11px] font-semibold">
                                                        {group.items.length}
                                                    </span>
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    {group.items.map((request, idx) => {
                                        const isSelected = selectedIds.has(request.id);
                                        return (
                                            <motion.tr
                                                key={request.id}
                                                initial={{ opacity: 0, y: 4 }}
                                                animate={{ opacity: 1, y: 0 }}
                                                exit={{ opacity: 0 }}
                                                transition={{ delay: idx * 0.02, duration: 0.2 }}
                                                className={cn(
                                                    tableTokens.row,
                                                    isSelected && "bg-primary/[0.03] hover:bg-primary/[0.05]"
                                                )}
                                            >
                                                {statusFilter === 'MANAGER_PENDING' && (
                                                    <TableCell>
                                                        <Checkbox
                                                            checked={isSelected}
                                                            onCheckedChange={() => onToggle(request.id)}
                                                            className="border-border/50"
                                                        />
                                                    </TableCell>
                                                )}
                                                <TableCell>
                                                    <div className="flex items-center gap-3">
                                                        {request.requestor.avatar ? (
                                                            <img src={request.requestor.avatar} alt="" className="h-8 w-8 rounded-full border border-border bg-muted/20 object-cover" />
                                                        ) : (
                                                            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center border border-border">
                                                                <span className="text-[11px] font-black text-primary uppercase">
                                                                    {request.requestor.employeeName.slice(0, 2)}
                                                                </span>
                                                            </div>
                                                        )}
                                                        <div className="flex flex-col min-w-0">
                                                            <span className="text-[11px] font-black uppercase tracking-wide text-foreground truncate">
                                                                {request.requestor.employeeName}
                                                            </span>
                                                            <span className="text-[11px] text-muted-foreground/60 uppercase tracking-widest font-black leading-none mt-0.5">
                                                                {request.requestor.roleName} · {request.requestor.deptName}
                                                            </span>
                                                            <span className="text-[11px] font-mono text-foreground/70 mt-1">
                                                                {request.requestor.formattedDate} · {request.requestor.time.replace(/:\d{2}/g, '')} ({request.requestor.duration})
                                                            </span>
                                                        </div>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    {request.recipient ? (
                                                        <div className="flex items-center gap-3">
                                                            {request.recipient.avatar ? (
                                                                <img src={request.recipient.avatar} alt="" className="h-8 w-8 rounded-full border border-border bg-muted/20 object-cover" />
                                                            ) : (
                                                                <div className="h-8 w-8 rounded-full bg-emerald-500/10 flex items-center justify-center border border-border">
                                                                    <span className="text-[11px] font-black text-emerald-500 uppercase">
                                                                        {request.recipient.employeeName.slice(0, 2)}
                                                                    </span>
                                                                </div>
                                                            )}
                                                            <div className="flex flex-col min-w-0">
                                                                <span className="text-[11px] font-black uppercase tracking-wide text-foreground truncate">
                                                                    {request.recipient.employeeName}
                                                                </span>
                                                                <span className="text-[11px] text-muted-foreground/60 uppercase tracking-widest font-black leading-none mt-0.5">
                                                                    {request.recipient.roleName} · {request.recipient.deptName}
                                                                </span>
                                                                <span className="text-[11px] font-mono text-foreground/70 mt-1">
                                                                    {request.recipient.formattedDate} · {request.recipient.time.replace(/:\d{2}/g, '')} ({request.recipient.duration})
                                                                </span>
                                                            </div>
                                                        </div>
                                                    ) : (
                                                        <div className="flex items-center gap-2 text-muted-foreground/45 italic text-[11px] font-mono pl-2">
                                                            <Circle className="h-3 w-3 text-muted-foreground/20" />
                                                            <span>Open Market Swap</span>
                                                        </div>
                                                    )}
                                                </TableCell>
                                                <TableCell>
                                                    <div className="flex flex-col items-center justify-center gap-1">
                                                        <Badge 
                                                            variant="secondary" 
                                                            className={cn(
                                                                "text-[11px] font-black font-mono shadow-none px-1.5 py-0",
                                                                request.hoursDiff > 0 
                                                                    ? "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10" 
                                                                    : request.hoursDiff < 0 
                                                                        ? "text-rose-600 dark:text-rose-400 bg-rose-500/10" 
                                                                        : "text-muted-foreground/40 bg-muted"
                                                            )}
                                                        >
                                                            {request.hoursDiff > 0 ? '+' : ''}{request.hoursDiff.toFixed(1)}h
                                                        </Badge>
                                                    </div>
                                                </TableCell>
                                                <TableCell>
                                                    <div className="flex flex-col items-center gap-1.5">
                                                        {request.complianceStatus ? (() => {
                                                            const cStyle = COMPLIANCE_STYLES[request.complianceStatus];
                                                            return (
                                                                <TooltipProvider>
                                                                    <Tooltip>
                                                                        <TooltipTrigger>
                                                                            <div className={cn("h-7 w-7 rounded-full flex items-center justify-center border", cStyle.ring)}>
                                                                                {cStyle.icon}
                                                                            </div>
                                                                        </TooltipTrigger>
                                                                        <TooltipContent side="top" className="bg-popover text-popover-foreground border-border shadow-xl">
                                                                            <div className="flex flex-col gap-0.5">
                                                                                <span className="text-[11px] font-black uppercase tracking-wider">{cStyle.label}</span>
                                                                                <span className="text-[11px] font-mono text-muted-foreground opacity-60">Engine v2</span>
                                                                            </div>
                                                                        </TooltipContent>
                                                                    </Tooltip>
                                                                </TooltipProvider>
                                                            );
                                                        })() : (
                                                            <span className="text-muted-foreground/30 font-mono text-[11px]">—</span>
                                                        )}

                                                    </div>
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <span className="text-[11px] font-mono text-muted-foreground/60 uppercase tracking-wider font-black block">
                                                        {formatInTimezone(parseISO(request.requestedAt), venueZone(), 'MMM d, h:mm a')}
                                                    </span>
                                                    {request.reason && (
                                                        <span className="text-[11px] text-foreground/40 italic font-medium max-w-[140px] truncate block ml-auto mt-0.5" title={request.reason}>
                                                            "{request.reason}"
                                                        </span>
                                                    )}
                                                </TableCell>
                                                <TableCell className="text-right">
                                                    <div className="flex items-center justify-end gap-1.5">
                                                        {request.status === 'MANAGER_PENDING' && canEdit ? (
                                                            <>
                                                                <Button
                                                                    onClick={() => onReview(request)}
                                                                    size="sm"
                                                                    variant="outline"
                                                                    className="h-8 px-2 rounded-lg border-border/60 text-muted-foreground hover:bg-muted/50 hover:text-foreground text-[11px] font-black uppercase tracking-wider transition-all"
                                                                    title="Check Compliance & Approve"
                                                                >
                                                                    <ScanSearch className="h-3 w-3 mr-1" />
                                                                    Review
                                                                </Button>
                                                                <Button
                                                                    onClick={() => onReject(request.id)}
                                                                    size="sm"
                                                                    className="h-8 px-2 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[11px] font-black uppercase tracking-wider transition-all"
                                                                >
                                                                    <X className="h-3 w-3 mr-1" />
                                                                    Reject
                                                                </Button>
                                                            </>
                                                        ) : (
                                                            <div className={cn(
                                                                "flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-black uppercase tracking-wider border",
                                                                request.status === 'APPROVED'
                                                                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                                                                    : request.status === 'REJECTED'
                                                                        ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                                                                        : "bg-muted text-muted-foreground/50 border-border"
                                                            )}>
                                                                {request.status === 'APPROVED' && <CheckCircle className="h-3 w-3" />}
                                                                {request.status === 'REJECTED' && <XCircle className="h-3 w-3" />}
                                                                {request.status}
                                                            </div>
                                                        )}

                                                    </div>
                                                </TableCell>
                                            </motion.tr>
                                        );
                                    })}
                                </React.Fragment>
                            ))}
                        </AnimatePresence>
                    </TableBody>
                </Table>
            </div>
        </div>
);
