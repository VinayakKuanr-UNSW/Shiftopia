// src/modules/templates/ui/components/editor/TemplateSubgroupCard.tsx
// A card component representing a subgroup within a template group

import React from 'react';
import {
    ChevronDown,
    ChevronRight,
    Plus,
} from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';
import { Button } from '@/modules/core/ui/primitives/button';
import {
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from '@/modules/core/ui/primitives/collapsible';
import { SubGroup } from '../../../model/templates.types';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';

interface TemplateSubgroupCardProps {
    subgroup: SubGroup;
    groupColor?: string;
    isExpanded?: boolean;
    onToggleExpand?: () => void;
    onAddShift?: () => void;
    renderShifts?: (subgroup: SubGroup) => React.ReactNode;
    className?: string;
    /** A fixed sub-group (Office's Administration): shown as such. */
    isFixed?: boolean;
}

export function TemplateSubgroupCard({
    subgroup,
    groupColor = 'blue',
    isExpanded = true,
    onToggleExpand,
    onAddShift,
    renderShifts,
    className,
    isFixed = false,
}: TemplateSubgroupCardProps) {
    // The group's colour as CSS variables on the card root (groupColor is a palette token).
    const toneStyle = groupToneStyle(groupColor);
    const colors = {
        bg: 'bg-[rgb(var(--gc)/0.15)] dark:bg-[rgb(var(--gc)/0.2)]',
        border: 'border-[rgb(var(--gc)/0.3)]',
        text: GROUP_TONE.text,
    };

    return (
        <Collapsible open={isExpanded} onOpenChange={onToggleExpand}>
            <div
                style={toneStyle}
                className={cn(
                    'rounded-lg border',
                    colors.bg,
                    colors.border,
                    className
                )}
            >
                <div className="flex items-center justify-between gap-1 px-2 py-2 sm:px-3">
                        <CollapsibleTrigger asChild>
                            <button
                                type="button"
                                aria-expanded={isExpanded}
                                className="flex flex-1 min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 min-h-[44px] text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                                {isExpanded ? (
                                    <ChevronDown className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                                ) : (
                                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                                )}

                                <span className={cn('font-bold text-[13px] tracking-tight truncate', colors.text)}>
                                    {subgroup.name}
                                </span>

                                <span className="shrink-0 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                    ({subgroup.shifts.length} shifts)
                                </span>
                            </button>
                        </CollapsibleTrigger>

                    <div className="flex shrink-0 items-center gap-0.5">
                        {isFixed && (
                            <span className="px-2 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                Fixed<span className="sr-only">: Office always has exactly this one sub-group</span>
                            </span>
                        )}
                        {onAddShift && (
                            <Button
                                variant="ghost"
                                onClick={onAddShift}
                                aria-label={`Add shift to ${subgroup.name}`}
                                className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                            >
                                <Plus className="h-5 w-5" aria-hidden="true" />
                            </Button>
                        )}
                    </div>
                </div>

                {/* Content */}
                <CollapsibleContent>
                    <div className="px-3 pb-3">
                        {subgroup.shifts.length === 0 ? (
                            <div className="text-center py-4 text-slate-600 dark:text-slate-300 text-[13px]">
                                <p className="font-medium">No shifts yet</p>
                                {onAddShift && (
                                    <Button
                                        variant="outline"
                                        onClick={onAddShift}
                                        aria-label={`Add first shift to ${subgroup.name}`}
                                        className="mt-2 font-semibold border-slate-300 dark:border-slate-700 h-11 min-h-[44px] px-4"
                                    >
                                        <Plus className="h-4 w-4 mr-1.5" aria-hidden="true" />
                                        Add shift
                                    </Button>
                                )}
                            </div>
                        ) : (
                            <div className="space-y-1">
                                {renderShifts?.(subgroup)}
                            </div>
                        )}
                    </div>
                </CollapsibleContent>
            </div>
        </Collapsible>
    );
}
