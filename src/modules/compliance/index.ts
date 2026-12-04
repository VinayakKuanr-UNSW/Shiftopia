/**
 * Compliance Module — Public API
 *
 * The ONLY non-UI entry point external modules may import (`@/modules/compliance`).
 * Deep imports (`@/modules/compliance/<path>`) are blocked by `module-boundary.test.ts`.
 */

// ── Front Door ────────────────────────────────────────────────────────────────
export { checkCompliance, resetComplianceSecurityRoleCache } from './api/checkCompliance';
export { STAGE_POLICY } from './api/stage-policy';
export { ICC_DEFAULT_THRESHOLDS } from './api/types';
export { SPLIT_SHIFT_MAX_GAP_MINUTES } from './v8/rules/split-shift';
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
export { isSecurityRoleName } from './security-role';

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
    DEFAULT_SHAPE_CONFIG,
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
export { clearEmployeeContextCache, loadEmployeeComplianceProfile } from './context';
export type { ComplianceEmployeeProfile } from './context';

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
