/**
 * Scheduling Module — Public API
 *
 * Two-layer workforce schedule optimization:
 *   Layer 1: OR-Tools CP-SAT optimizer (proposes assignments)
 *   Layer 2: Compliance engine (validates before commit)
 */

export type {
    ValidatedProposal,
    AutoSchedulerResult,
    OptimizerHealth,
    SchedulerMode,
    SolverSchedulerMode,
} from './types';

export {
    autoSchedulerController,
    AutoSchedulerInputTooLargeError,
    FT_SECURITY_WEEKLY_CONTRACT_MINUTES,
    FPT_WEEKLY_CONTRACT_MINUTES,
    CASUAL_EVENT_SECURITY_MIN_ENGAGEMENT_MINUTES,
    baselineWeeklyContractMinutes,
    resolvePtWeeklyContractMinutes,
    resolveFptWeeklyContractMinutes,
    isStandardFtShift,
    isStandardFtEmployee,
    isFtSecurityShift,
    isFtSecurityEmployee,
    isPtShift,
    isPtEmployee,
    isFptShift,
    isFptEmployee,
    isCasualShift,
    isCasualEmployee,
    shiftNetMinutes,
    deriveSecurityRoleIds,
    type AutoSchedulerInput,
} from './auto-scheduler.controller';

export type { ShiftMeta, EmployeeMeta } from './optimizer/solution-parser';
