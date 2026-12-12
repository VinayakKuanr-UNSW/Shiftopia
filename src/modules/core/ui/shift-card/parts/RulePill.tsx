import React, { forwardRef } from 'react';

const RULE_PILL_BASE = 'text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border';

interface RulePillProps extends React.HTMLAttributes<HTMLSpanElement> {
    badge: { label: string; color: string };
    /** `live`: the timecard's Scheduled / Actual headers. `payroll`: the Payroll header, fainter. */
    tone: 'live' | 'payroll';
    /** A payroll pill with a reason behind it: help cursor and a shadow. */
    explained?: boolean;
}

/**
 * One rule badge as a coloured pill, tinted with the badge's own colour.
 * Forwards its ref and props so a tooltip trigger can wrap it.
 */
export const RulePill = forwardRef<HTMLSpanElement, RulePillProps>(
    ({ badge, tone, explained = false, className, style, ...rest }, ref) => {
        const isLive = tone === 'live';
        const extra = isLive ? ' shadow-sm' : explained ? ' cursor-help shadow-sm' : '';
        const [fill, edge] = isLive ? ['25', '50'] : ['15', '30'];
        return (
            <span
                ref={ref}
                {...rest}
                className={[`${RULE_PILL_BASE}${extra}`, className].filter(Boolean).join(' ')}
                style={{ backgroundColor: `${badge.color}${fill}`, color: badge.color, borderColor: `${badge.color}${edge}`, ...style }}
            >
                {badge.label}
            </span>
        );
    },
);
RulePill.displayName = 'RulePill';

