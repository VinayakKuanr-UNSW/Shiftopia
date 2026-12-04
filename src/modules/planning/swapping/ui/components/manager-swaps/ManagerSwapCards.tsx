import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { parseISO } from 'date-fns';
import { X, CheckCircle, XCircle, ScanSearch, Layers } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { Checkbox } from '@/modules/core/ui/primitives/checkbox';
import { formatInTimezone } from '@/modules/core/lib/date.utils';
import { venueZone } from '@/modules/core/lib/venue';
import { cn } from '@/modules/core/lib/utils';
import type { ManagerSwapListProps } from './ManagerSwapsTable';
import { GroupTag, ShiftPane, SwapDivider } from './SwapComparison';

/** The manager's swap requests as cards: requester and offerer side by side. */
export const ManagerSwapCards: React.FC<ManagerSwapListProps> = ({
    groups, groupBy, statusFilter, selectedIds, totalCount, canEdit,
    onSelectAll, onToggle, onReview, onReject,
}) => (
        <div className="space-y-4">
            {/* Select All (for pending) */}
            {statusFilter === 'MANAGER_PENDING' && totalCount > 1 && (
                <div className="flex items-center gap-3 px-4 py-2">
                    <Checkbox
                        checked={selectedIds.size === totalCount}
                        onCheckedChange={onSelectAll}
                        className="border-border/50"
                    />
                    <span className="text-[11px] font-mono text-muted-foreground/50 uppercase tracking-wider">
                        Select All ({totalCount})
                    </span>
                </div>
            )}

            <AnimatePresence mode="popLayout">
                {groups.map((group) => (
                    <div key={group.key} className="space-y-3">
                        {groupBy !== 'none' && group.label && (
                            <div className="sticky top-0 z-10 px-4 py-2 bg-card/95 backdrop-blur-md border border-border/40 flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-muted-foreground/80 rounded-2xl shadow-sm">
                                <div className="flex items-center gap-2 truncate">
                                    <Layers className="h-3.5 w-3.5 text-primary/70 shrink-0" />
                                    <span className="truncate">{group.label}</span>
                                </div>
                                <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[11px] font-extrabold">
                                    {group.items.length}
                                </span>
                            </div>
                        )}
                        <div className="space-y-4">
                            {group.items.map((request, idx) => (
                                <motion.div
                                    key={request.id}
                                    initial={{ opacity: 0, scale: 0.98 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={{ opacity: 0, scale: 0.96 }}
                                    transition={{ delay: idx * 0.05, duration: 0.3, ease: "easeOut" }}
                                    className={cn(
                                        "group rounded-2xl md:rounded-[2.5rem] border transition-all duration-300 hover:shadow-2xl overflow-hidden bg-card/40 backdrop-blur-md",
                                        "hover:translate-y-[-2px] border-border shadow-sm",
                                        selectedIds.has(request.id) && "ring-2 ring-primary border-primary/40 shadow-primary/20"
                                    )}
                                >

                                    <div className="flex flex-col lg:flex-row">
                                        {/* Left: Checkbox + State Badges */}
                                        {statusFilter === 'MANAGER_PENDING' && (
                                            <div className="flex lg:flex-col items-center justify-center gap-3 p-4 lg:px-5 lg:border-r border-border/50 bg-muted/5">
                                                <Checkbox
                                                    checked={selectedIds.has(request.id)}
                                                    onCheckedChange={() => onToggle(request.id)}
                                                    className="border-border shadow-sm"
                                                />
                                                <div className="flex lg:flex-col gap-1">
                                                    <Badge variant="outline" className="text-[11px] text-primary/50 border-primary/10 font-mono px-1.5 py-0 bg-background/50">
                                                        {request.shiftStateId}
                                                    </Badge>
                                                    <Badge variant="outline" className="text-[11px] text-muted-foreground/30 border-border font-mono px-1.5 py-0">
                                                        {request.combinedStateId}
                                                    </Badge>
                                                </div>
                                            </div>
                                        )}

                                        {/* Center: Swap Comparison */}
                                        <div className="flex-1 flex flex-col sm:flex-row items-center gap-2 p-3">
                                            <ShiftPane data={request.requestor} label="REQUESTER" isRequester={true} />
                                            <SwapDivider
                                                hoursDiff={request.hoursDiff}
                                                compliance={request.complianceStatus}
                                            />
                                            <ShiftPane data={request.recipient} label="OFFERER" isRequester={false} />
                                        </div>


                                        {/* Right: Action Panel */}
                                        <div className="flex flex-row lg:flex-col items-center justify-between gap-3 p-5 lg:pl-0 lg:border-l border-border/50 min-w-[180px] bg-muted/5">
                                            {/* Meta */}
                                            <div className="lg:flex-1 flex flex-col items-start lg:items-end gap-1.5 w-full">
                                                <span className="text-[11px] font-mono text-muted-foreground/50 uppercase tracking-widest font-black">
                                                    {formatInTimezone(parseISO(request.requestedAt), venueZone(), 'MMM d, h:mm a')}
                                                </span>
                                                {request.reason && (
                                                    <p className="text-[11px] text-foreground/50 line-clamp-2 lg:text-right leading-relaxed max-w-[160px] italic font-medium">
                                                        "{request.reason}"
                                                    </p>
                                                )}
                                                <div className="flex gap-1.5 flex-wrap">
                                                    {request.tags.map(tag => <GroupTag key={tag} tag={tag} />)}
                                                </div>
                                            </div>

                                            {/* Actions */}
                                            {request.status === 'MANAGER_PENDING' && canEdit ? (
                                                <div className="flex flex-col gap-2 w-full">
                                                    {/* Re-check compliance */}
                                                    <Button
                                                        onClick={() => onReview(request)}
                                                        size="sm"
                                                        variant="outline"
                                                        className="flex-1 min-h-[44px] h-9 rounded-xl border-border/60 text-muted-foreground hover:bg-muted/50 hover:text-foreground text-[11px] font-black uppercase tracking-wider transition-all"
                                                    >
                                                        <ScanSearch className="h-3 w-3 mr-1.5" />
                                                        Check Compliance
                                                    </Button>
                                                    <Button
                                                        onClick={() => onReject(request.id)}
                                                        size="sm"
                                                        className="flex-1 min-h-[44px] h-9 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/20 text-[11px] font-black uppercase tracking-wider transition-all"
                                                    >
                                                        <X className="h-3 w-3 mr-1.5" />
                                                        Reject
                                                    </Button>
                                                </div>
                                            ) : (
                                                <div className="flex flex-col items-stretch gap-2">
                                                    <div className={cn(
                                                        "flex items-center gap-2 px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider border",
                                                        request.status === 'APPROVED'
                                                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                                                            : request.status === 'REJECTED'
                                                                ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                                                                : "bg-muted text-muted-foreground/50 border-border"
                                                    )}>
                                                        {request.status === 'APPROVED' && <CheckCircle className="h-3.5 w-3.5" />}
                                                        {request.status === 'REJECTED' && <XCircle className="h-3.5 w-3.5" />}
                                                        {request.status}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </motion.div>
                            ))}
                        </div>
                    </div>
                ))}
            </AnimatePresence>
        </div>
);
