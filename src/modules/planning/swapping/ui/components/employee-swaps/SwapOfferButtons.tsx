import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import { cn } from '@/modules/core/lib/utils';
import { swapsApi } from '../../../api/swaps.api';

// Sub-component for View Offers button with count styled for tables
export const SwapTableOfferButton: React.FC<{ swapId: string; onClick: () => void }> = ({ swapId, onClick }) => {
    const { data: offers, isLoading } = useQuery({
        queryKey: ['swapOffers', swapId],
        queryFn: () => swapsApi.getSwapOffers(swapId),
    });

    const pendingCount = offers?.filter(o => o.status === 'SUBMITTED').length || 0;

    return (
        <Button
            size="sm"
            className={cn(
                "h-8 text-[11px] font-black uppercase tracking-wider shadow-sm",
                pendingCount > 0
                    ? "bg-[#7b61ff] hover:bg-[#684ff0] text-white"
                    : "bg-muted/60 hover:bg-muted/80 text-foreground/60"
            )}
            onClick={onClick}
            disabled={isLoading}
        >
            <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {isLoading ? (
                '...'
            ) : pendingCount > 0 ? (
                `Offers (${pendingCount})`
            ) : (
                'No Offers'
            )}
        </Button>
    );
};

// Sub-component for View Offers button with count
export const SwapCardOfferButton: React.FC<{ swapId: string; onClick: () => void }> = ({ swapId, onClick }) => {
    const { data: offers, isLoading } = useQuery({
        queryKey: ['swapOffers', swapId],
        queryFn: () => swapsApi.getSwapOffers(swapId),
    });

    const pendingCount = offers?.filter(o => o.status === 'SUBMITTED').length || 0;

    return (
        <button
            className={cn(
                "w-full h-12 flex items-center justify-center gap-3 text-[11px] font-black tracking-[0.3em] uppercase transition-all backdrop-blur-md",
                pendingCount > 0
                    ? "bg-primary/20 text-primary hover:bg-primary/30"
                    : "bg-muted/30 text-foreground/40 hover:bg-muted/40"
            )}
            onClick={onClick}
            disabled={isLoading}
        >
            <Eye className="h-4 w-4" aria-hidden="true" />
            {isLoading ? (
                'Loading...'
            ) : pendingCount > 0 ? (
                `View Offers (${pendingCount})`
            ) : (
                'No Offers Yet'
            )}
        </button>
    );
};
