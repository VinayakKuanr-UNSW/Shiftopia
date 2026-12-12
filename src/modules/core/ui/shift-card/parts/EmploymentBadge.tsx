import React from 'react';
import { employmentLabel } from './format';

interface EmploymentBadgeProps {
    type?: string | null;
    requiresFlexible?: boolean;
    className?: string;
    /** Rendered instead when the shift names no employment type. */
    missing?: React.ReactNode;
}

/** The employment type a shift is for: "Full-Time", "Flexible Part-Time", "Casual". */
export const EmploymentBadge: React.FC<EmploymentBadgeProps> = ({ type, requiresFlexible, className, missing = null }) => {
    const label = employmentLabel(type, requiresFlexible);
    return label ? <span className={className}>{label}</span> : <>{missing}</>;
};
