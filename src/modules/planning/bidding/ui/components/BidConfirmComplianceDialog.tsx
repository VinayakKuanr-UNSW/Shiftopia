import React from 'react';
import { ShieldAlert, XCircle, AlertTriangle } from 'lucide-react';
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle
} from '@/modules/core/ui/primitives/alert-dialog';
import type { ServerComplianceResult as ComplianceResult } from '@/modules/compliance';

interface Props {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    result: ComplianceResult | null;
    /** Warn-only note when the shift falls outside the bidder's declared availability. */
    availabilityWarning?: string | null;
    onCancel: () => void;
    onConfirm: () => void;
}

export const BidConfirmComplianceDialog: React.FC<Props> = ({
    open, onOpenChange, result, availabilityWarning, onCancel, onConfirm,
}) => {
    return (
        <AlertDialog open={open} onOpenChange={onOpenChange}>
            <AlertDialogContent className="text-foreground" aria-describedby={undefined}>
                <AlertDialogHeader>
                    <AlertDialogTitle className="flex items-center gap-2 uppercase">
                        <ShieldAlert className="h-6 w-6 text-amber-500" />
                        {result?.status === 'violated' ? 'Compliance Issue' : 'Advisory Notice'}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {result?.status === 'violated'
                            ? 'This shift has a blocking compliance issue. You cannot bid on this shift.'
                            : 'Please review the notice below. You may still proceed with your bid.'}
                    </AlertDialogDescription>
                    <div className="space-y-1 mt-2">
                        {result?.violations.map((v, i) => (
                            <div key={i} className="flex items-center gap-2 text-[13px] text-red-500 font-bold bg-red-500/5 p-2 rounded-lg border border-red-500/10">
                                <XCircle className="h-4 w-4 shrink-0" /> {v}
                            </div>
                        ))}
                        {result?.warnings.map((w, i) => (
                            <div key={i} className="flex items-center gap-2 text-[13px] text-amber-500 font-bold bg-amber-500/5 p-2 rounded-lg border border-amber-500/10">
                                <AlertTriangle className="h-4 w-4 shrink-0" /> {w}
                            </div>
                        ))}
                        {availabilityWarning && (
                            <div className="flex items-center gap-2 text-[13px] text-amber-500 font-bold bg-amber-500/5 p-2 rounded-lg border border-amber-500/10">
                                <AlertTriangle className="h-4 w-4 shrink-0" /> {availabilityWarning}
                            </div>
                        )}
                    </div>
                </AlertDialogHeader>
                <AlertDialogFooter className="mt-4 gap-2">
                    <AlertDialogCancel onClick={onCancel} className="border-border/50">Cancel</AlertDialogCancel>
                    {result?.status !== 'violated' && (
                        <AlertDialogAction onClick={onConfirm} className="bg-amber-500 hover:bg-amber-600 text-white">
                            Proceed Anyway
                        </AlertDialogAction>
                    )}
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
};
