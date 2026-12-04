/**
 * Compliance Stage Policy — today's routing in one table.
 *
 * Maps every workflow `Stage` to the engine, V8 stage, and operation type it
 * currently uses. Phase 1 moves existing routing here verbatim with zero rule
 * or engine changes; Phase 2 adds `layers` and converges on one engine per stage.
 */

import type { ComplianceEngineId, Stage } from './types';
import type { V8OperationType, V8Stage } from '../v8/orchestrator/types';
import type { SolverConfig } from '../v8/swap-engine/types';
import type { RuleTier } from '../registry/types';

export interface StagePolicyEntry {
    engine: ComplianceEngineId;
    v8Stage?: V8Stage;
    operationType?: V8OperationType;
    swapActionType?: SolverConfig['action_type'];
    runSwapGuards?: boolean;
    historyWindowDays?: number;
    /** Synthesiser runs both shape and V8 skeleton and merges the findings. */
    includeV8Skeleton?: boolean;
}

export const STAGE_POLICY: Readonly<Record<Stage, StagePolicyEntry>> = Object.freeze({
    // Shape-only stages (employee-free)
    create: {
        engine: 'shape',
    },
    edit: {
        engine: 'shape',
    },
    template_save: {
        engine: 'shape',
    },

    // Server RPC stages (eba_check_assignment today)
    create_assigned: {
        engine: 'server',
        operationType: 'ASSIGN',
    },
    publish: {
        engine: 'server',
        operationType: 'ASSIGN',
    },

    // Assignment stages (V8 orchestrator, stage PUBLISH)
    assign: {
        engine: 'v8',
        v8Stage: 'PUBLISH',
        operationType: 'ASSIGN',
        historyWindowDays: 35,
    },
    assign_preview: {
        engine: 'v8',
        v8Stage: 'PUBLISH',
        operationType: 'ASSIGN',
        historyWindowDays: 35,
    },

    // Bidding stages
    bid_preview: {
        engine: 'v8',
        v8Stage: 'DRAFT',
        operationType: 'BID',
        swapActionType: 'bid',
        historyWindowDays: 30,
    },
    bid_award: {
        engine: 'v8',
        v8Stage: 'PUBLISH',
        operationType: 'BID',
        historyWindowDays: 35,
    },

    // Trading stages
    trade_preview: {
        engine: 'v8',
        v8Stage: 'PUBLISH',
        operationType: 'SWAP',
        historyWindowDays: 28,
    },
    trade_accept: {
        engine: 'swap-engine',
        operationType: 'SWAP',
        swapActionType: 'swap',
        runSwapGuards: true,
        historyWindowDays: 30,
    },
    trade_approve: {
        engine: 'swap-engine',
        operationType: 'SWAP',
        swapActionType: 'swap',
        runSwapGuards: true,
        historyWindowDays: 30,
    },

    // AutoScheduler commit (V8SwapEngine via assignmentEvaluator)
    autoschedule_commit: {
        engine: 'swap-engine',
        operationType: 'ASSIGN',
        swapActionType: 'assign',
        historyWindowDays: 28,
    },

    // Demand synthesiser (shape + V8 skeleton)
    synthesise: {
        engine: 'shape',
        v8Stage: 'DRAFT',
        operationType: 'ASSIGN',
        includeV8Skeleton: true,
    },
});

// =============================================================================
// DATABASE STAGES
// =============================================================================

/**
 * The stages the database runs, through `compliance_check(stage, changes)`.
 * `create_assigned` and `publish` are the app's server-engine stages above;
 * `bid_place` is `sm_place_bid`, `commit` is `trg_shift_eba_compliance`.
 */
export type DatabaseStage = 'create_assigned' | 'publish' | 'bid_place' | 'commit';

export interface DatabaseStagePolicyEntry {
    /** `'all'`: every rule the engine evaluates; otherwise only these rule ids. */
    rules: 'all' | readonly string[];
    /** The tiers the stage reports. */
    tiers: readonly RuleTier[];
}

/**
 * Mirror of `internal.compliance_stage_policy` (migration
 * 20261204170000_compliance_front_door.sql), compared entry by entry by
 * `database-stage-policy-parity.test.ts`.
 */
export const DATABASE_STAGE_POLICY: Readonly<Record<DatabaseStage, DatabaseStagePolicyEntry>> = Object.freeze({
    create_assigned: { rules: 'all', tiers: ['BLOCKING', 'WARNING'] },
    publish: { rules: 'all', tiers: ['BLOCKING', 'WARNING'] },
    // A bid is refused only for what can never become lawful; every other rule
    // is checked when a winner is picked (bid_award).
    bid_place: {
        rules: ['V8_LEAVE_CONFLICT', 'V8_NO_OVERLAP', 'V8_QUALIFICATIONS', 'V8_QUALIFICATION_EXPIRED', 'V8_EMPLOYMENT_TARGET'],
        tiers: ['BLOCKING'],
    },
    commit: { rules: 'all', tiers: ['BLOCKING'] },
});
