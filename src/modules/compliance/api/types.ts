/**
 * Compliance Module — Front-Door Public Types
 *
 * The single contract every workflow speaks when asking compliance whether a
 * proposed schedule change is lawful (multi-organization.md §16, decisions M1–M2).
 */

import type { ScheduledBreakItem, ShapeHit, ShapeResult } from '../shape/types';
import type { ComplianceRuleSet } from '../registry/param-schemas';
import type { HardValidationResult } from '../prevalidation';
import type {
    ContractRecordV2,
    QualificationV2,
    V8ContractType,
} from '../v8/types';
import type {
    V8AvailabilityData,
    V8EmployeeContext,
    V8OperationType,
    V8OrchestratorResult,
    V8OrchestratorShift,
    V8Stage,
} from '../v8/orchestrator/types';
import type { SolverConfig, SolverResult } from '../v8/swap-engine/types';
import type {
    ServerComplianceResult,
    QualificationViolation,
} from '../engines/server';

export type Stage =
    | 'create'
    | 'edit'
    | 'template_save'
    | 'create_assigned'
    | 'publish'
    | 'assign'
    | 'assign_preview'
    | 'bid_preview'
    | 'bid_award'
    | 'trade_preview'
    | 'trade_accept'
    | 'trade_approve'
    | 'autoschedule_commit'
    | 'synthesise';

export type ComplianceEngineId = 'v8' | 'swap-engine' | 'server' | 'shape';
export type VerdictStatus = 'PASS' | 'WARNING' | 'BLOCKING' | 'UNCHECKED';
export type VerdictHitTier = 'BLOCKING' | 'WARNING';

/**
 * Operational compliance thresholds supplied from a rate card or rule set.
 * Owned by compliance so the module does not depend on `rosters`'s pricing types.
 */
export interface ComplianceThresholds {
    ordinaryDailyCapHours?: number;
    securityOrdinaryCapHours?: number;
    minEngagementMinutes?: number;
    minEngagementSundayMinutes?: number;
    minEngagementPublicHolidayMinutes?: number;
    minEngagementTrainingMinutes?: number;
    restGapHours?: number;
    /** The employee's written rest-gap agreement: use the rule set's reduced break. */
    restGapAgreement?: boolean;
    averagingCycleWeeks?: number;
    studentVisaEnforcement?: boolean;
    publicHolidayDates?: string[];
    candidateIsTraining?: boolean;
    enforceFtDaysOff?: boolean;
}

/** ICC Sydney EA default operational thresholds owned by compliance (checked against rosters' card). */
export const ICC_DEFAULT_THRESHOLDS: Readonly<
    Required<
        Pick<
            ComplianceThresholds,
            | 'ordinaryDailyCapHours'
            | 'securityOrdinaryCapHours'
            | 'minEngagementMinutes'
            | 'minEngagementSundayMinutes'
            | 'minEngagementPublicHolidayMinutes'
            | 'minEngagementTrainingMinutes'
        >
    >
> = Object.freeze({
    ordinaryDailyCapHours: 12,
    securityOrdinaryCapHours: 12,
    minEngagementMinutes: 180,
    minEngagementSundayMinutes: 240,
    minEngagementPublicHolidayMinutes: 240,
    minEngagementTrainingMinutes: 120,
});

/** Canonical shift facts accepted by the compliance front door. */
export interface ShiftFacts {
    id?: string;
    shiftDate: string;
    startTime: string;
    endTime: string;
    unpaidBreakMinutes?: number | null;
    paidBreakMinutes?: number | null;
    breakStart?: string | null;
    breakEnd?: string | null;
    unpaidBreaks?: ScheduledBreakItem[] | null;
    netLengthMinutes?: number | null;
    organizationId?: string | null;
    departmentId?: string | null;
    subDepartmentId?: string | null;
    roleId?: string | null;
    roleName?: string | null;
    userContractId?: string | null;
    requiredSkills?: string[] | null;
    requiredLicenses?: string[] | null;
    requiredQualifications?: string[] | null;
    isTraining?: boolean | null;
    isSecurity?: boolean | null;
    isSunday?: boolean | null;
    isPublicHoliday?: boolean | null;
    jurisdiction?: string | null;
    targetEmploymentType?: string | null;
    targetRequiresFlexible?: boolean | null;
    isSalaried?: boolean | null;
    payBasis?: string | null;
    shiftType?: 'NORMAL' | 'MULTI_HIRE';
}

/** Optional pre-loaded employee facts for callers that already hold them in memory. */
export interface PrefetchedEmployeeData {
    employeeContext?: V8EmployeeContext;
    /** Lightweight employee profile for sync/AutoScheduler callers. */
    employeeProfile?: {
        contractType?: 'FT' | 'PT' | 'CASUAL' | 'FLEXI_PART_TIME' | V8ContractType | null;
        contractedWeeklyHours?: number;
        ordinaryHoursCycleWeeks?: number;
        ordinaryHoursCycleAnchor?: string;
        leaveDays?: string[];
        employmentStatuses?: string[];
        isSecurityRole?: boolean;
        isStudentVisa?: boolean;
        isSalaried?: boolean;
        payBasis?: string | null;
        contracts?: ContractRecordV2[];
        qualifications?: QualificationV2[];
    };
    existingShifts?: Array<ShiftFacts | V8OrchestratorShift>;
    availabilityData?: V8AvailabilityData;
}

export interface ProposedChange {
    employeeId: string;
    employeeName?: string;
    /** Shifts this person would hold after the change. */
    gains: ShiftFacts[];
    /** Shift IDs this person would give up (or replace in edit mode). */
    loses: string[];
    /** Optional pre-loaded context/history/availability (skips redundant DB fetches). */
    prefetched?: PrefetchedEmployeeData;
    /** Optional per-party shift given up in a swap (when the swap engine needs full shift facts). */
    givenShift?: ShiftFacts;
}

export interface HardValidationOptions {
    currentTime?: Date;
    isTemplate?: boolean;
    shiftId?: string;
}

export interface CheckRequest {
    stage: Stage;
    changes: ProposedChange[];
    /** Governing compliance rule set (when already resolved by the caller). */
    ruleSet?: ComplianceRuleSet;
    /** Organization owning this schedule (used to load its compliance rule set when `ruleSet` is omitted). */
    organizationId?: string | null;
    /** Unused in Phase 1; reserved for notice-period rules (M2). */
    proposedAt?: string;
    /** Unused in Phase 1; reserved for consent-gated rules (M2). */
    consents?: Record<string, true>;
    /** Optional rate-card / rule thresholds (M11). */
    thresholds?: ComplianceThresholds;
    /**
     * Phase 1 bridge: where a preview stage currently runs a second engine
     * alongside its primary one (e.g. OpenBidsView/BidComplianceModal calling
     * the RPC alongside V8/swap-engine, or UnifiedSwapModal calling the RPC),
     * callers can select it explicitly without changing stage semantics.
     * Removed in Phase 2 when each stage uses one engine.
     */
    engineOverride?: 'server' | 'swap-engine' | 'v8';
    /** Optional V8 stage/operation overrides for legacy callers (e.g. assignShift BID/TRADE, form DRAFT). */
    v8StageOverride?: V8Stage;
    operationTypeOverride?: V8OperationType;
    /** Swap-engine action_type override when calling via swap-engine ('add' | 'assign' | 'bid' | 'swap'). */
    actionTypeOverride?: SolverConfig['action_type'];
    /** Swap ID for concurrent-swap pre-flight guard exclusion (trade_accept / trade_approve). */
    swapId?: string;
    /** Sub-department scope for availability lookup in assign/assign_preview. */
    availabilitySubDepartmentId?: string | null;
    /** Whether to fetch availability slots during V8 evaluation (assign / assign_preview). */
    includeAvailability?: boolean;
    /** Days either side of candidate date for shift history window (defaults per stage). */
    historyWindowDays?: number;
    /** Exclude shift ID for RPC / history lookup (edit / swap preview). */
    excludeShiftId?: string | null;
    /** Optional server-RPC qualification override IDs (useComplianceRunner). */
    serverOverrides?: {
        roleId?: string;
        skillIds?: string[];
        licenseIds?: string[];
    };
    /** Optional Layer-1 hard-validation options (used by shift form `useHardValidation`). */
    hardValidation?: HardValidationOptions;
}

export interface VerdictHit {
    ruleId: string;
    ruleName: string;
    tier: VerdictHitTier;
    message: string;
    details: string;
    citation?: string;
    employeeId?: string;
    employeeName?: string;
    shiftIds: string[];
    field?: ShapeHit['field'];
    fix?: ShapeHit['fix'];
    calculation?: Record<string, unknown>;
}

export interface ServerVerdictRaw extends ServerComplianceResult {
    engineReached: boolean;
    qualificationViolations: QualificationViolation[];
}

export interface VerdictRaw {
    v8?: Record<string, V8OrchestratorResult>;
    swap?: SolverResult;
    server?: ServerVerdictRaw;
    shape?: ShapeResult;
    hardValidation?: HardValidationResult;
}

export interface Verdict {
    status: VerdictStatus;
    hits: VerdictHit[];
    perEmployee: Record<string, VerdictStatus>;
    engine: ComplianceEngineId;
    /** Code of the ComplianceRuleSet that produced this verdict (e.g. 'icc_sydney_ea_2025'). */
    ruleSetCode?: string;
    /** Diagnostic reason when `status === 'UNCHECKED'` due to a missing/invalid rule set. */
    ruleSetError?: string;
    /** Typed engine-specific payload kept for Phase 1 UI compatibility; removed in Phase 2. */
    raw?: VerdictRaw;
}
