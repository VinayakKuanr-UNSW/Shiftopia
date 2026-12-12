import React from 'react';
import { roleDisplayName } from './format';

interface RoleHeadingProps {
    role?: string | null;
    /** Shown when the role is empty. */
    fallback?: string;
    /** Dense-row naming: "Event Setup · Hall A", and the sub-department leading. */
    joinScope?: boolean;
    subDepartment?: string | null;
    as?: 'span' | 'div' | 'h2' | 'h3' | 'h4';
    className?: string;
    /** `true` repeats the text as the tooltip; a string sets it. */
    title?: string | boolean;
}

/** The shift's role, as the card's heading. */
export const RoleHeading: React.FC<RoleHeadingProps> = ({
    role,
    fallback = 'Shift',
    joinScope = false,
    subDepartment,
    as: Tag = 'span',
    className,
    title,
}) => {
    const name = role || fallback;
    const text = joinScope ? roleDisplayName(name, subDepartment) : name;
    return (
        <Tag className={className} title={title === true ? text : title || undefined}>
            {text}
        </Tag>
    );
};
