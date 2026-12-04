import React from 'react';
import { ArrowLeftRight, ShieldCheck, ShieldAlert, ShieldX, Circle } from 'lucide-react';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/modules/core/ui/primitives/tooltip';
import { cn } from '@/modules/core/lib/utils';
import { useTheme } from '@/modules/core/contexts/ThemeContext';
import { SharedShiftCard } from '@/modules/planning/ui/components/SharedShiftCard';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { useShiftGroupOf } from '@/modules/shift-groups/state/shiftGroupStore';
import type { ComplianceStatus, SwapRequestManagement } from '../../../model/manager-swap-view';

/** A request tag is coloured only when it names one of the organisation's groups exactly. */
export const GroupTag: React.FC<{ tag: string }> = ({ tag }) => {
    const group = useShiftGroupOf(tag);
    return (
        <Badge
            variant="outline"
            style={group ? groupToneStyle(group.color) : undefined}
            className={cn(
                "text-[11px] font-black font-mono px-1.5 py-0 border-border/50 bg-background/50",
                group ? GROUP_TONE.text : 'text-muted-foreground',
            )}
        >
            {tag}
        </Badge>
    );
};

/* ============================================================
   EMPLOYEE SHIFT PANE (within card)
   ============================================================ */

export const ShiftPane: React.FC<{
    label: string;
    data: SwapRequestManagement['requestor'] | SwapRequestManagement['recipient'];
    isRequester: boolean;
}> = ({ label, data, isRequester }) => {
    const { isDark } = useTheme();
    if (!data) {
        return (
            <div className="flex-1 min-h-[140px] rounded-[32px] border border-dashed border-border/40 flex flex-col items-center justify-center gap-3 bg-muted/5 opacity-40 grayscale">
                <Circle className="h-6 w-6 text-muted-foreground/30" />
                <span className="text-[11px] font-mono text-muted-foreground/50 uppercase tracking-widest font-black">Open Market Swap</span>
            </div>
        );
    }

    const startTimeRaw = data.time?.split(' - ')[0] || '00:00';
    const endTimeRaw = data.time?.split(' - ')[1] || '00:00';
    return (
        <div className="flex-1 min-w-0">
            <SharedShiftCard
                variant="timecard"
                isFlat={false}
                identityGrid
                organization={data.orgName || 'ICC Sydney'}
                department={data.deptName || 'Department'}
                subDepartment={data.subDeptName}
                group={data.groupName || undefined}
                subGroup={data.subGroupName}
                role={data.roleName || 'Shift'}
                shiftDate={data.formattedDate || 'N/A'}
                startTime={startTimeRaw.slice(0, 5)}
                endTime={endTimeRaw.slice(0, 5)}
                netLength={data.netLengthMinutes}
                paidBreak={data.paidBreakMinutes}
                unpaidBreak={data.unpaidBreakMinutes}
                lifecycleStatus={data.lifecycleStatus}
                groupRef={data.groupId || data.groupName || data.groupType}
                employeeName={data.employeeName}
                topContent={
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-2">
                            <div className={cn(
                                "h-1.5 w-6 rounded-full",
                                isRequester ? "bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.5)]" : "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]"
                            )} />
                            <span className={cn(
                                "text-[11px] font-black uppercase tracking-[0.25em]",
                                isRequester ? "text-indigo-600 dark:text-indigo-400" : "text-emerald-600 dark:text-emerald-400"
                            )}>
                                {label}
                            </span>
                        </div>
                    </div>
                }
                className={cn(
                    "h-full border-none",
                    isRequester 
                        ? (isDark ? "bg-[#1c2333]/65 shadow-indigo-500/10" : "bg-white/80 shadow-indigo-200/50") 
                        : (isDark ? "bg-[#141d2e]/65 shadow-emerald-500/10" : "bg-white/60 shadow-emerald-200/50")
                )}
            />
        </div>
    );
};

/* ============================================================
   SWAP ARROW (center divider)
   ============================================================ */

export const COMPLIANCE_STYLES: Record<'PASS' | 'WARNING' | 'BLOCKING', {
    ring: string; icon: React.ReactNode; label: string;
}> = {
    PASS:     { ring: 'bg-emerald-500/10 border-emerald-500/20', icon: <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />, label: 'Compliance Passed' },
    WARNING:  { ring: 'bg-amber-500/10 border-amber-500/20',   icon: <ShieldAlert  className="h-3.5 w-3.5 text-amber-500"  />, label: 'Compliance Warnings' },
    BLOCKING: { ring: 'bg-rose-500/10 border-rose-500/20',     icon: <ShieldX      className="h-3.5 w-3.5 text-rose-500"   />, label: 'Compliance Blocked' },
};

export const SwapDivider: React.FC<{ hoursDiff: number; compliance: ComplianceStatus }> = ({ hoursDiff, compliance }) => {
    const hoursColor = hoursDiff > 0 ? 'text-emerald-600 dark:text-emerald-400' : hoursDiff < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground/30';
    const cStyle = compliance ? COMPLIANCE_STYLES[compliance] : null;

    return (
        <div className="flex sm:flex-col items-center justify-center px-4 py-6 gap-3 flex-shrink-0 relative">
            <div className="h-px w-8 sm:h-8 sm:w-px bg-border/50 absolute top-0 left-1/2 -translate-x-1/2 hidden sm:block" />
            <div className="h-px w-8 sm:h-8 sm:w-px bg-border/50 absolute bottom-0 left-1/2 -translate-x-1/2 hidden sm:block" />

            <div className="h-12 w-12 rounded-full bg-background border border-border flex items-center justify-center shadow-xl relative z-10 transition-transform group-hover:scale-110">
                <ArrowLeftRight className="h-5 w-5 text-primary" />
            </div>

            <div className="flex flex-col items-center gap-1.5 min-w-[60px]">
                <Badge variant="secondary" className={cn("text-[11px] font-black font-mono shadow-none px-2", hoursColor)}>
                    {hoursDiff > 0 ? '+' : ''}{hoursDiff.toFixed(1)}h
                </Badge>
                {cStyle && (
                    <TooltipProvider>
                        <Tooltip>
                            <TooltipTrigger className="mt-1">
                                <div className={cn("h-6 w-6 rounded-full flex items-center justify-center border", cStyle.ring)}>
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
                )}
            </div>
        </div>
    );
};
