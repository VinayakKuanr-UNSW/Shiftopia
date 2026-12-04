import React from 'react';
import { AnimatePresence } from 'framer-motion';
import { Gavel } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/modules/core/ui/primitives/dialog';
import { Button } from '@/modules/core/ui/primitives/button';
import { cn } from '@/modules/core/lib/utils';

export interface SwapActionConfirm {
    ids: string[];
    status: 'approved' | 'rejected';
    reason?: string;
}

/** Confirms a batch approval, or any rejection, before it is sent. */
export const SwapActionConfirmDialog: React.FC<{
    actionConfirm: SwapActionConfirm | null;
    onCancel: () => void;
    onConfirm: () => void;
}> = ({ actionConfirm, onCancel, onConfirm }) => (
        <AnimatePresence>
            {actionConfirm && (
                <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
                  <DialogContent size="md" className="gap-0 overflow-hidden p-0">
                        {/* Status stripe */}
                        <div className={cn(
                            "h-1.5",
                            actionConfirm.status === 'approved' ? "bg-emerald-500" : "bg-rose-500"
                        )} />

                        <div className="p-6">
                            <div className="flex items-center gap-3 mb-4">
                                <div className={cn(
                                    "h-12 w-12 rounded-2xl flex items-center justify-center border",
                                    actionConfirm.status === 'approved'
                                        ? "bg-emerald-500/10 border-emerald-500/20"
                                        : "bg-rose-500/10 border-rose-500/20"
                                )}>
                                    <Gavel className={cn(
                                        "h-6 w-6",
                                        actionConfirm.status === 'approved' ? "text-emerald-500" : "text-rose-500"
                                    )} />
                                </div>
                                <div>
                                    <DialogTitle>
                                        Confirm {actionConfirm.status === 'approved' ? 'Approval' : 'Rejection'}
                                    </DialogTitle>
                                    <p className="text-[11px] font-mono text-muted-foreground font-black uppercase tracking-widest">
                                        {actionConfirm.ids.length} request{actionConfirm.ids.length > 1 ? 's' : ''}
                                    </p>
                                </div>
                            </div>

                            <p className="text-[13px] text-muted-foreground/80 mb-8 leading-relaxed font-medium">
                                This action will {actionConfirm.status === 'approved' ? 'approve and execute' : 'reject'} the
                                selected swap {actionConfirm.ids.length > 1 ? 'requests' : 'request'}. This cannot be undone.
                            </p>

                            <div className="flex justify-end gap-3">
                                <Button
                                    variant="ghost"
                                    onClick={onCancel}
                                    className="rounded-xl text-muted-foreground hover:bg-muted font-black uppercase tracking-widest text-[11px]"
                                >
                                    Cancel
                                </Button>
                                <Button
                                    onClick={onConfirm}
                                    className={cn(
                                        "rounded-xl text-primary-foreground text-[11px] font-black uppercase tracking-wider shadow-lg border-none h-11 px-6",
                                        actionConfirm.status === 'approved'
                                            ? "bg-primary hover:bg-primary/90 shadow-primary/20"
                                            : "bg-rose-600 hover:bg-rose-500 shadow-rose-500/20"
                                    )}

                                >
                                    {actionConfirm.status === 'approved' ? 'Confirm Approval' : 'Confirm Rejection'}
                                </Button>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            )}
        </AnimatePresence>
);
