import React from 'react';
import { ChevronDown, ChevronRight, Lock } from 'lucide-react';
import { cn } from '@/modules/core/lib/utils';

/** The four panes a shift detail can show, in the order it shows them. */
export type DetailSectionId = 'scheduled' | 'actual' | 'payroll' | 'variance';

export const ALL_DETAIL_SECTIONS: readonly DetailSectionId[] = ['scheduled', 'actual', 'payroll', 'variance'];

interface DetailSectionProps {
    id: string;
    title: string;
    /** Header extras on the right: rule pills, a "Pending" word. */
    badges?: React.ReactNode;
    /** Extra facts beside the title, e.g. the shift's date. */
    aside?: React.ReactNode;
    open: boolean;
    /** Columns layout: every section open, and no toggle offered. */
    collapsible: boolean;
    onToggle: () => void;
    className?: string;
    bodyClassName?: string;
    children: React.ReactNode;
}

/**
 * One pane of the shift detail: a header row, and the body when open.
 *
 * The header is a toggle normally; in the `columns` layout every section is
 * always open, so it is a plain row. A button that does nothing would still be
 * announced, and focused, as one.
 */
export const DetailSection: React.FC<DetailSectionProps> = ({
    id, title, badges, aside, open, collapsible, onToggle, className, bodyClassName, children,
}) => {
    const header = (
        <>
            <div className="flex items-center gap-2">
                <span className="text-[15px] font-semibold text-foreground">{title}</span>
                {aside}
            </div>
            <div className="flex items-center gap-2">
                {badges}
                {collapsible && (open
                    ? <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    : <ChevronRight className="w-4 h-4 text-muted-foreground" />)}
            </div>
        </>
    );
    const headerCls = 'w-full flex items-center justify-between py-3 px-4 bg-muted/30';
    return (
        <div className={cn('rounded-xl border border-border/60 bg-muted/10 overflow-hidden transition-all', className)}>
            {collapsible ? (
                <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id}
                    className={cn(headerCls, 'hover:bg-muted/50 transition-colors')}>
                    {header}
                </button>
            ) : (
                <div className={headerCls}>{header}</div>
            )}
            {open && (
                <div id={id} role="region" className={cn('p-4 pt-3', bodyClassName, 'border-t border-border/40')}>
                    {children}
                </div>
            )}
        </div>
    );
};

/** The body of a pane that has nothing to say until the shift ends. */
export const LockedUntilEnd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="text-[13px] font-bold text-muted-foreground/40 italic flex items-center gap-2">
        <Lock className="h-3.5 w-3.5 shrink-0" />
        {children}
    </div>
);

/** "Pending": a header with no rule to show yet. */
export const PendingWord: React.FC = () => (
    <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Pending</span>
);
