/**
 * Shift-card parts: each fact a card shows, rendered once (consolidation plan,
 * Phase 2). Cards are parts plus layout; a card that formats a time itself
 * fails `card-formatting-guard.test.ts`.
 */
export * from './format';
export { TimeRange } from './TimeRange';
export { NetHours } from './NetHours';
export { BreaksLine } from './BreaksLine';
export { PayLine, PayFloorBadges, toppedUpText } from './PayLine';
export { RoleHeading } from './RoleHeading';
export { IdentityGrid, type IdentityCell, type ShiftIdentityField } from './IdentityGrid';
export { GroupAccent } from './GroupAccent';
export { LifecycleBadge } from './LifecycleBadge';
export { TradeLabel } from './TradeLabel';
export { EmploymentBadge } from './EmploymentBadge';
export { ComplianceBadges, RulePill } from './ComplianceBadges';
