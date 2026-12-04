import type React from 'react';
import { Clock, CheckCircle2, XCircle, AlertTriangle, UserCheck as LucideUserCheck, X } from 'lucide-react';
import type { ShiftSwap } from '../../../api/swaps.api';

export type TabType = 'available-swaps' | 'my-offers' | 'my-swaps';

/** What every card, row and the detail drawer need from the page. */
export interface SwapItemContext {
    now: Date;
    userId: string;
    isBulkModeActive: boolean;
    selectedSwapIds: string[];
    myActiveOfferSwapIds: Set<string>;
    handleSelectSwap: (id: string, label: string) => void;
    handleSelectAll: (ids: string[]) => void;
    handleDeselectAll: () => void;
    /** The colour of a shift's group as CSS variables (neutral when unknown). */
    toneOf: (ref: unknown) => React.CSSProperties;
    onOffer: (swap: ShiftSwap) => void;
    onViewOffers: (swapId: string) => void;
    onCancel: (swap: ShiftSwap) => void;
    onWithdraw: (offerId: string) => void;
    onOpenDetail: (swap: ShiftSwap, tab: TabType) => void;
    isMakingOffer: boolean;
    isCancelling: boolean;
    isWithdrawing: boolean;
}

// Status configuration for table badges and consistency
export const STATUS_CONFIG: Record<string, { label: string; icon: any; badgeCls: string }> = {
    OPEN: {
        label: 'Open',
        icon: Clock,
        badgeCls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20',
    },
    MANAGER_PENDING: {
        label: 'Pending Manager',
        icon: LucideUserCheck,
        badgeCls: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20',
    },
    APPROVED: {
        label: 'Approved',
        icon: CheckCircle2,
        badgeCls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20',
    },
    REJECTED: {
        label: 'Rejected',
        icon: XCircle,
        badgeCls: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20',
    },
    CANCELLED: {
        label: 'Cancelled',
        icon: X,
        badgeCls: 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border-slate-500/20',
    },
    EXPIRED: {
        label: 'Expired',
        icon: AlertTriangle,
        badgeCls: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20',
    },
};

// ============================================================================
// MOTION VARIANTS
// ============================================================================
export const pageVariants = {
    hidden: {},
    show: { transition: { staggerChildren: 0.04, delayChildren: 0.02 } }
};
export const itemVariants = {
    hidden: { opacity: 0, y: 8 },
    show: { opacity: 1, y: 0, transition: { ease: [0.16, 1, 0.3, 1], duration: 0.4 } }
};
export const listItemSpring = {
    layout: true as const,
    initial: { opacity: 0, scale: 0.96 },
    animate: { opacity: 1, scale: 1, transition: { type: 'spring' as const, stiffness: 280, damping: 26 } },
    exit: { opacity: 0, scale: 0.96, transition: { duration: 0.15 } }
};
