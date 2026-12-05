/**
 * Compliance Module — Public API
 *
 * The ONLY non-UI entry point external modules may import (`@/modules/compliance`).
 * Deep imports (`@/modules/compliance/<path>`) are blocked by `module-boundary.test.ts`.
 */

// ── Front Door ────────────────────────────────────────────────────────────────
export { checkCompliance, resetComplianceSecurityRoleCache } from './api/checkCompliance';
export { actualShiftToComplianceFacts, type ActualShiftLike } from './api/completion';
export { STAGE_POLICY } from './api/stage-policy';
export {
    CONSENT_KINDS,
    listConsents,
    listScopedConsents,
    listConsentScopeEmployees,
    giveConsent,
    recordConsent,
    withdrawConsent,
    evidenceUrl,
    type ComplianceConsent,
    type ConsentEmployeeOption,
    type ConsentWithEmployee,
    type ConsentScope,
} from './api/consents.api';
export { consentCovers } from './v8/utils/calendar';
export type { ConsentKind, V8Consent } from './v8/types';
export { SwapGuardError } from './v8';

export type {
    Stage,
    ComplianceEngineId,
    VerdictStatus,
    VerdictHitTier,
    ComplianceThresholds,
    ShiftFacts,
    PrefetchedEmployeeData,
    ProposedChange,
    HardValidationOptions,
    CheckRequest,
    VerdictHit,
    ServerVerdictRaw,
    VerdictRaw,
    Verdict,
} from './api/types';

// ── Shared Domain Helpers (non-compliance checks used by pay/leave/availability/timesheets) ──

/**
 * Role-name heuristic for ICC EBA Schedule 3 Security roles.
 * Phase 3: will become a first-class role attribute on `hr.roles`.
 */
export {
    isSecurityRole,
    isSecurityRoleName,
    roleHasOverlay,
    type ComplianceRoleOverlay,
} from './security-role';
export {
    AU_EMPLOYMENT_TYPES,
    jurisdictionLineage,
    resolveEmploymentBasis,
    ruleBasisToV8ContractType,
    type CanonicalRuleBasis,
    type JurisdictionEmploymentTypeEntry,
} from './employment-basis';

export {
    ORD_CYCLE_WEEKS_DEFAULT,
    ORD_CYCLE_ANCHOR_DEFAULT,
    normaliseCycleWeeks,
    normaliseCycleAnchor,
    cycleIndexFor,
    cycleBoundsFor,
    cycleCeilingHours,
    cycleLabel,
    resolveGoverningCycleWeeks,
} from './ordinary-hours-cycle';
export type { OrdinaryCycleWeeks } from './ordinary-hours-cycle';

// Shape break & minimum-engagement display helpers / types
export {
    breakSpanMinutes,
    mealBreakWindow,
    requiredMinEngagementMinutes,
} from './shape';
export type {
    ScheduledBreakItem,
    ShapeEmploymentTarget,
    ShapeResult,
    ShapeHit,
} from './shape';

// ── Shared Types ──────────────────────────────────────────────────────────────
export type {
    ContractRecordV2,
    QualificationV2,
    V8ContractType,
    V8Hit,
} from './v8/types';

export type {
    QualificationViolation,
    ServerComplianceResult,
} from './engines/server';

export type {
    ShiftTimeRange,
    ComplianceCheckInput,
    ComplianceResult,
    ComplianceRule,
} from './types';

export type {
    HardValidationResult,
} from './prevalidation';

// ── Context Loader & Cache Seam ───────────────────────────────────────────────
export {
    clearEmployeeContextCache,
    computeComplianceHistoryRange,
    loadEmployeeComplianceProfile,
    fetchComplianceRuleSet,
    getCachedComplianceRuleSet,
    seedComplianceRuleSetCache,
    clearComplianceRuleSetCache,
    useComplianceRuleSet,
} from './context';
export type { ComplianceEmployeeProfile, UseComplianceRuleSetResult } from './context';

// ── Rule-Set Contract ─────────────────────────────────────────────────────────
// ICC_SEED and makeSyntheticRuleSet are deliberately NOT exported here: the
// seed is a fixture for tests and the seed generator, and an engine that could
// import it would have an ICC fallback again. Tests import registry/icc-seed.
export {
    RuleSetError,
    resolveRuleCitation,
    shapeConfigFromRuleSet,
    v8ConfigFromRuleSet,
} from './registry';
export type { ComplianceRuleSet, ComplianceRuleEntry, RegisteredRuleId } from './registry';

// ── Phase 1 UI / History-Window Compatibility Helpers ─────────────────────────
// Retained for ComplianceTabContent (legacy 23-rule accordion inside
// BidComplianceModal), useComplianceRunner, and ±28-day shift-window fetches.
// Removed in Phase 2 once BidComplianceModal / ComplianceTabContent retire.
export {
    getScenarioWindow,
    getRegisteredRules,
    runRule,
    assignmentResultToComplianceResults,
} from './v8';
