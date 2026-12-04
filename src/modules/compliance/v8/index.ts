/**
 * V8 Compliance Engine — Unified Entry Point
 * 
 * The single source of truth for all roster compliance, 
 * auditing, and swap feasibility logic in Shiftopia.
 */

export * from './types';
import { V8_RULE_METADATA } from './metadata';

// Transmission Adapters (Bridges)
import { runV8Compliance } from './adapters/v1-to-v8';
import type { V8Config } from './types';
import type { ComplianceCheckInput, ComplianceResult } from '../types';
import { fetchComplianceRuleSet } from '../context/rule-set';
import { v8ConfigFromRuleSet } from '../registry/config-builders';
export { runV8ComplexBridge } from './adapters/v2-to-v8';

// Orchestration & Solving
export { runV8Orchestrator } from './orchestrator/index';
export type {
    V8OrchestratorShift,
} from './orchestrator/types';

// Eligibility & Validation
export { getScenarioWindow }                     from './swap-engine/utils/scenario-window';
export {
    assignmentEvaluator,
    assignmentResultToComplianceResults
} from './swap-engine/assignment-evaluator';
export {
    swapEvaluator,
    runSwapGuards,
    SwapGuardError,
} from './swap-engine/index';
export type {
    RosterShift,
    ConstraintViolation
} from './swap-engine/types';

/**
 * UI Compatibility Helper: the V8 rules a panel that cannot see the governing
 * rule set may list. Opt-in kinds are left out: listed, they would read as
 * checked and passing for a set that never enables them.
 */
export function getRegisteredRules() {
    return Object.values(V8_RULE_METADATA).filter(r => !r.optIn);
}

/**
 * UI Compatibility Helper: Run a specific V8 rule via the legacy bridge
 */
export async function runRule(ruleId: string, input: ComplianceCheckInput): Promise<ComplianceResult | null> {
    let config: V8Config;
    try {
        const ruleSet = await fetchComplianceRuleSet(input.organization_id, input.candidate_shift?.shift_date);
        config = v8ConfigFromRuleSet(ruleSet);
    } catch (err) {
        // No rule set, no check: report the rule as not checked rather than passed.
        const reason = err instanceof Error ? err.message : String(err);
        return {
            rule_id: ruleId,
            rule_name: ruleId,
            status: 'warning',
            summary: 'Not checked — no compliance rule set',
            details: reason,
            blocking: false,
            calculation: { existing_hours: 0, candidate_hours: 0, total_hours: 0, limit: 0 },
        };
    }
    const fullResult = await runV8Compliance(input, config);
    return fullResult.results.find(r => r.rule_id === ruleId) || null;
}
