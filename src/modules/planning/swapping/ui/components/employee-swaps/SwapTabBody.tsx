import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeftRight } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { page } from '@/modules/core/ui/layout/pageTokens';
import { PageState } from '@/modules/core/ui/components/PageState';
import type { ShiftSwap } from '../../../api/swaps.api';
import { pageVariants, itemVariants, type SwapItemContext, type TabType } from './employee-swaps.shared';
import { SwapListItem } from './EmployeeSwapCards';

const TAB_BODY: Record<TabType, { key: string; grid: string; emptyTitle: string; emptyDescription: string }> = {
    'available-swaps': {
        key: 'available',
        grid: 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4',
        emptyTitle: 'No available swaps',
        emptyDescription: 'Check back later for opportunities.',
    },
    'my-offers': {
        key: 'my-offers',
        grid: 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4',
        emptyTitle: 'No swap offers yet',
        emptyDescription: "Go to Available Swaps and offer on a colleague's request.",
    },
    'my-swaps': {
        key: 'my-swaps',
        grid: 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4',
        emptyTitle: 'No swap requests',
        emptyDescription: 'Create a swap request from your roster to get started.',
    },
};

/**
 * One tab's swaps: a card grid in card view; in table view, compact rows on
 * mobile and the sortable table on desktop.
 */
export const SwapTabBody = <T extends ShiftSwap>({ tab, swaps, viewMode, ctx, card, table }: {
    tab: TabType;
    swaps: T[];
    viewMode: 'card' | 'table';
    ctx: SwapItemContext;
    card: (swap: T) => React.ReactNode;
    table: React.ReactNode;
}) => {
    const { key, grid, emptyTitle, emptyDescription } = TAB_BODY[tab];
    return viewMode === 'card' ? (
        <div className={cn(
            "flex-1 overflow-y-auto scrollbar-none",
            page.bodyInset,
            swaps.length === 0 && "flex flex-col items-center justify-center py-4"
        )}>
            <AnimatePresence mode="wait">
                <motion.div
                    key={`${key}-card`}
                    className={cn(
                        grid,
                        swaps.length === 0 && "w-full flex items-center justify-center"
                    )}
                    variants={pageVariants}
                    initial="hidden"
                    animate="show"
                    exit={{ opacity: 0, transition: { duration: 0.15 } }}
                >
                    {swaps.length === 0 ? (
                        <motion.div variants={itemVariants} className="col-span-full w-full flex items-center justify-center">
                            <PageState state="empty" icon={ArrowLeftRight} title={emptyTitle} description={emptyDescription} />
                        </motion.div>
                    ) : (
                        swaps.map(swap => card(swap))
                    )}
                </motion.div>
            </AnimatePresence>
        </div>
    ) : (
        <div className={cn(
            "flex-1 overflow-y-auto p-4 lg:p-6 scrollbar-none",
            swaps.length === 0 && "md:block flex flex-col items-center justify-center p-0 md:p-6"
        )}>
            {/* Mobile: list row view */}
            <div className={cn("md:hidden w-full", swaps.length === 0 && "h-full")}>
                <AnimatePresence mode="wait">
                    <motion.div
                        key={`${key}-list`}
                        className={cn(
                            "md:hidden border border-border/40 rounded-xl overflow-hidden bg-background/40",
                            swaps.length === 0 && "h-full flex flex-col items-center justify-center w-full"
                        )}
                        variants={pageVariants}
                        initial="hidden"
                        animate="show"
                        exit={{ opacity: 0, transition: { duration: 0.12 } }}
                    >
                        {swaps.length === 0 ? (
                            <PageState state="empty" icon={ArrowLeftRight} title={emptyTitle} description={emptyDescription} />
                        ) : (
                            swaps.map(swap => <SwapListItem key={swap.id} swap={swap} tab={tab} ctx={ctx} />)
                        )}
                    </motion.div>
                </AnimatePresence>
            </div>

            {/* Desktop: traditional sortable table */}
            <div className="hidden md:block overflow-x-auto border border-border rounded-lg">
                {table}
            </div>
        </div>
    );
};
