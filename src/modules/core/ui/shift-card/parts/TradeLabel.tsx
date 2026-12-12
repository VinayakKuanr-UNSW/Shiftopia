import React from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { tradeChipLabel } from '@/modules/rosters/domain/shift-action-lock';

interface TradeLabelProps {
    tradingStatus: Parameters<typeof tradeChipLabel>[0];
    /** `icon`: the swap arrows alone (grid tiles). `badge`: arrows and words. */
    variant: 'icon' | 'badge';
    /** Icon variant: the icon's colour. */
    className?: string;
}

/** "Up for trade" and the like; nothing when the shift is not being traded. */
export const TradeLabel: React.FC<TradeLabelProps> = ({ tradingStatus, variant, className }) => {
    const label = tradeChipLabel(tradingStatus);
    if (!label) return null;
    if (variant === 'icon') {
        return <ArrowLeftRight className={cn('h-3 w-3 shrink-0', className)} aria-label={label} role="img" />;
    }
    return (
        <Badge
            variant="outline"
            className="text-[11px] px-1.5 py-0 shrink-0 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
        >
            <ArrowLeftRight className="h-3 w-3 mr-1" aria-hidden="true" />
            {label}
        </Badge>
    );
};
