import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/modules/core/ui/primitives/button';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogDescription,
} from '@/modules/core/ui/primitives/dialog';

/** "Are you sure?" before cancelling one of my swap requests. */
export const CancelSwapDialog: React.FC<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => void;
}> = ({ open, onOpenChange, onConfirm }) => (
        <Dialog
            open={open}
            onOpenChange={onOpenChange}
        >
            <DialogContent size="sm" aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <AlertTriangle className="h-5 w-5 text-amber-500" aria-hidden="true" />
                        Cancel Request
                    </DialogTitle>
                    <DialogDescription>
                        Are you sure you want to cancel this swap request? This action cannot be undone.
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex gap-2 mt-4">
                    <Button
                        variant="outline"
                        onClick={() => onOpenChange(false)}
                        className="flex-1 h-11"
                    >
                        Go Back
                    </Button>
                    <Button
                        onClick={onConfirm}
                        className="flex-1 h-11 bg-destructive hover:bg-destructive/90"
                    >
                        Yes, Cancel
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
);
