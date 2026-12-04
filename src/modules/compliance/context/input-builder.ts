/**
 * Compliance Context — V8 Orchestrator Input Builders
 *
 * Moved from `src/modules/planning/unified/compliance/input-builder.ts` in Phase 1 Step 3.
 * Constructs V8OrchestratorInput objects purely (no DB calls, no side effects).
 */

import { ORD_CYCLE_ANCHOR_DEFAULT, ORD_CYCLE_WEEKS_DEFAULT } from '../ordinary-hours-cycle';
import type {
    V8AvailabilityData,
    V8EmployeeContext,
    V8OperationType,
    V8OrchestratorInput,
    V8OrchestratorShift,
    V8Stage,
} from '../v8/orchestrator/types';
import type { V8Config } from '../v8/types';

export function buildBidInput(params: {
    employeeId: string;
    employeeContext: V8EmployeeContext;
    existingShifts: V8OrchestratorShift[];
    candidateShift: V8OrchestratorShift;
    stage: V8Stage;
    config: V8Config;
}): V8OrchestratorInput {
    const { employeeId, employeeContext, existingShifts, candidateShift, stage, config } = params;

    return {
        employee_id: employeeId,
        employee_context: employeeContext,
        existing_shifts: existingShifts,
        candidate_changes: {
            add_shifts: [candidateShift],
            remove_shifts: [],
        },
        mode: 'SIMULATED',
        operation_type: 'BID',
        stage,
        evaluation_reference_date: candidateShift.date,
        config,
    };
}

export function buildSwapInputs(params: {
    partyAEmployeeId: string;
    partyAContext: V8EmployeeContext;
    partyAExistingShifts: V8OrchestratorShift[];
    partyAShift: V8OrchestratorShift;
    partyBEmployeeId: string;
    partyBContext: V8EmployeeContext;
    partyBExistingShifts: V8OrchestratorShift[];
    partyBShift: V8OrchestratorShift;
    stage: V8Stage;
    config: V8Config;
}): { inputA: V8OrchestratorInput; inputB: V8OrchestratorInput } {
    const {
        partyAEmployeeId, partyAContext, partyAExistingShifts, partyAShift,
        partyBEmployeeId, partyBContext, partyBExistingShifts, partyBShift,
        stage, config,
    } = params;

    const inputA: V8OrchestratorInput = {
        employee_id: partyAEmployeeId,
        employee_context: partyAContext,
        existing_shifts: partyAExistingShifts,
        candidate_changes: {
            add_shifts: [partyBShift],
            remove_shifts: [partyAShift.id],
        },
        mode: 'SIMULATED',
        operation_type: 'SWAP',
        stage,
        evaluation_reference_date: partyBShift.date,
        config,
    };

    const inputB: V8OrchestratorInput = {
        employee_id: partyBEmployeeId,
        employee_context: partyBContext,
        existing_shifts: partyBExistingShifts,
        candidate_changes: {
            add_shifts: [partyAShift],
            remove_shifts: [partyBShift.id],
        },
        mode: 'SIMULATED',
        operation_type: 'SWAP',
        stage,
        evaluation_reference_date: partyAShift.date,
        config,
    };

    return { inputA, inputB };
}

export function buildAssignInput(params: {
    employeeId: string;
    employeeContext: V8EmployeeContext;
    existingShifts: V8OrchestratorShift[];
    candidateShift: V8OrchestratorShift;
    stage: V8Stage;
    operationType?: V8OperationType;
    availabilityData?: V8AvailabilityData;
    removeShiftIds?: string[];
    config: V8Config;
}): V8OrchestratorInput {
    const {
        employeeId, employeeContext, existingShifts, candidateShift, stage, config,
        operationType = 'ASSIGN', availabilityData, removeShiftIds = [],
    } = params;

    const input: V8OrchestratorInput = {
        employee_id: employeeId,
        employee_context: employeeContext,
        existing_shifts: existingShifts,
        candidate_changes: {
            add_shifts: [candidateShift],
            remove_shifts: removeShiftIds,
        },
        mode: 'SIMULATED',
        operation_type: operationType,
        stage,
        evaluation_reference_date: candidateShift.date,
        config,
    };

    if (availabilityData) input.availability_data = availabilityData;
    return input;
}

export function buildSkeletonInput(params: {
    candidateShift: V8OrchestratorShift;
    stage?: V8Stage;
    config: V8Config;
}): V8OrchestratorInput {
    const { candidateShift, stage = 'DRAFT', config } = params;
    return {
        employee_id: 'skeleton',
        employee_context: {
            employee_id: 'skeleton',
            contract_type: 'CASUAL',
            contracted_weekly_hours: 0,
            ordinary_hours_cycle_weeks: ORD_CYCLE_WEEKS_DEFAULT,
            ordinary_hours_cycle_anchor: ORD_CYCLE_ANCHOR_DEFAULT,
            assigned_role_ids: [],
            contracts: [],
            qualifications: [],
        },
        existing_shifts: [],
        candidate_changes: {
            add_shifts: [candidateShift],
            remove_shifts: [],
        },
        mode: 'SIMULATED',
        operation_type: 'ASSIGN',
        stage,
        evaluation_reference_date: candidateShift.date,
        config,
    };
}
