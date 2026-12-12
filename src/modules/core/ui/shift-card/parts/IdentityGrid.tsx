import React from 'react';
import { cn } from '@/modules/core/lib/utils';

export type ShiftIdentityField =
    | 'org' | 'dept' | 'subDept'
    | 'group' | 'subGroup' | 'role'
    | 'employee';

export interface IdentityCell {
    label: string;
    /** Null reads as an em-dash, announced "Not set". */
    value: React.ReactNode;
}

/**
 * The labelled identity cells that lead a timecard (Org · Dept · Sub-Dept /
 * Group · Sub-Group · Role · Employee), three-up.
 *
 * The column count follows the number of cells rather than being asserted: six
 * read 3×2, four 2×2, and a lone cell left on a three-up row spans it, so no
 * row is ragged. Discrete cells rather than a divided box: Tailwind's
 * `divide-*` is a `> * + *` rule, so in a grid it puts a left border on the
 * first cell of every row and a top border across the first row.
 */
export const IdentityGrid: React.FC<{ cells: IdentityCell[] }> = ({ cells }) => {
    if (cells.length === 0) return null;
    const cols = cells.length % 3 === 0 ? 'grid-cols-3' : cells.length % 2 === 0 ? 'grid-cols-2' : 'grid-cols-3';
    return (
        <dl className={cn('grid gap-2 mb-5', cols)}>
            {cells.map(({ label, value }, i) => {
                const spansRow = cells.length % 3 === 1 && i === cells.length - 1;
                return (
                    <div
                        key={label}
                        className={cn(
                            'min-w-0 rounded-lg border border-border/60 bg-muted/20 p-2.5 dark:bg-zinc-900/50',
                            spansRow && 'col-span-3',
                        )}
                    >
                        <dt className="block text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
                            {label}
                        </dt>
                        <dd className="mt-1 text-[13px] font-semibold break-words text-foreground">
                            {value == null ? (
                                <>
                                    <span aria-hidden="true">—</span>
                                    <span className="sr-only">Not set</span>
                                </>
                            ) : (
                                value
                            )}
                        </dd>
                    </div>
                );
            })}
        </dl>
    );
};
