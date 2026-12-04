/**
 * V8 Compliance Engine — Swap Engine
 */

import { SwapScenario, SolverResult, ConstraintViolation, SolverConfig } from './types';
import { V8Engine } from '../engine';
import { V8Config, V8ContractType, V8Employee, V8Shift } from '../types';
import { normaliseCycleWeeks } from '../../ordinary-hours-cycle';
import type { ComplianceThresholds } from '../../api/types';

/** Map operational daily ordinary caps onto V8's SolverConfig (lockstep with Python PricingPolicy). */
export function v8ConfigFromLoadings(
    loadings: Required<Pick<ComplianceThresholds, 'ordinaryDailyCapHours' | 'securityOrdinaryCapHours'>>,
): Pick<SolverConfig, 'max_daily_hours' | 'security_max_daily_hours'> {
    return {
        max_daily_hours: loadings.ordinaryDailyCapHours,
        security_max_daily_hours: loadings.securityOrdinaryCapHours,
    };
}

/**
 * Map a party's employment status ('FT'|'PT'|'CASUAL'|null) onto the V8 engine's
 * ContractType. Absent/null → 'CASUAL' so behaviour is unchanged when no context
 * is supplied (CASUAL is exempt from V8_ORD_HOURS_AVG).
 */
function toV8ContractType(t: 'FT' | 'PT' | 'CASUAL' | 'FLEXI_PART_TIME' | null | undefined): V8ContractType {
    switch (t) {
        case 'FT': return 'FULL_TIME';
        case 'PT': return 'PART_TIME';
        case 'FLEXI_PART_TIME': return 'FLEXI_PART_TIME';
        case 'CASUAL': return 'CASUAL';
        default: return 'CASUAL';
    }
}

export class V8SwapEngine {
    /**
     * Evaluate a swap scenario using the V8 engine.
     */
    evaluate(scenario: SwapScenario, config: SolverConfig): SolverResult {
        const t0 = performance.now();

        // The rule set's config, with the caller's overrides on top: a relaxed
        // rest gap (cl 40.2) and rate-card daily ordinary caps
        // (ordinary_daily_cap_hours / security_ordinary_cap_hours).
        const overrides: Partial<V8Config> = {};
        if (config.rest_gap_hours != null) overrides.min_rest_gap_minutes = config.rest_gap_hours * 60;
        if (config.max_daily_hours != null) overrides.max_daily_hours = config.max_daily_hours;
        if (config.security_max_daily_hours != null) overrides.security_max_daily_hours = config.security_max_daily_hours;
        if (config.enforce_ft_days_off != null) overrides.enforce_ft_days_off = config.enforce_ft_days_off;
        const engine = new V8Engine({ ...config.v8Config, ...overrides });

        // 1. Evaluate Party A
        const empA: V8Employee = {
            id: scenario.partyA.employee_id,
            name: scenario.partyA.name,
            // Hydrated from the party's employment status. Absent/null → 'CASUAL'
            // (unchanged legacy behaviour; CASUAL is exempt from V8_ORD_HOURS_AVG).
            contract_type: toV8ContractType(scenario.partyA.contract_type ?? 'CASUAL'),
            contracted_weekly_hours: scenario.partyA.contracted_weekly_hours ?? 38,
            ordinary_hours_cycle_weeks:
                scenario.partyA.ordinary_hours_cycle_weeks != null
                    ? normaliseCycleWeeks(scenario.partyA.ordinary_hours_cycle_weeks)
                    : undefined,
            ordinary_hours_cycle_anchor: scenario.partyA.ordinary_hours_cycle_anchor,
            leave_days: scenario.partyA.leave_days,
            is_security_role: scenario.partyA.is_security_role,
            // V8_EMPLOYMENT_TARGET short-circuits on an empty list, so this was
            // the last gap keeping the rule silent on every assign/bid/swap.
            employment_statuses: scenario.partyA.employment_statuses,
            // `is_student_visa` reached the SwapParty and stopped here: the
            // engine never copied it onto the employee, so V8_STUDENT_VISA_LIMIT
            // had nothing to guard on and could not fire from any swap or
            // assignment. Read strictly per-party — `config` is scenario-wide
            // and cannot say WHICH party holds the visa, so the single-party
            // assignment path resolves that fallback before it gets here.
            is_student_visa: scenario.partyA.is_student_visa,
            is_salaried: scenario.partyA.is_salaried,
            pay_basis: scenario.partyA.pay_basis,
            contracts: scenario.partyA.contracts,
            qualifications: scenario.partyA.qualifications,
        };
        const shiftsA: V8Shift[] = scenario.partyA.hypothetical_schedule.map(s => ({
            ...s,
            // Candidate scoping: the RECEIVED shift is the one this operation
            // adds; everything else is committed history that per-shift rules
            // (leave-conflict, min-engagement, meal-break) must not re-validate.
            is_candidate: s.is_candidate ?? (s.id === scenario.partyA.received_shift.id),
        }));

        const resultA = engine.evaluate(empA, shiftsA);

        // 2. Evaluate Party B
        const isDummy = scenario.partyB.employee_id === '__assignment_dummy__';
        let resultB = { passed: true, hits: [] as any[] };
        
        if (!isDummy) {
            const empB: V8Employee = {
                id: scenario.partyB.employee_id,
                name: scenario.partyB.name,
                // Audit C-4: this was hardcoded to 'CASUAL' regardless of the
                // party's real contract, silently exempting FT/PT employees
                // from V8_ORD_HOURS_AVG and the split-shift rule on every
                // swap. Mirror Party A's handling above.
                contract_type: toV8ContractType(scenario.partyB.contract_type ?? 'CASUAL'),
                contracted_weekly_hours: scenario.partyB.contracted_weekly_hours ?? 38,
                ordinary_hours_cycle_weeks:
                    scenario.partyB.ordinary_hours_cycle_weeks != null
                        ? normaliseCycleWeeks(scenario.partyB.ordinary_hours_cycle_weeks)
                        : undefined,
                ordinary_hours_cycle_anchor: scenario.partyB.ordinary_hours_cycle_anchor,
                leave_days: scenario.partyB.leave_days,
                is_security_role: scenario.partyB.is_security_role,
                employment_statuses: scenario.partyB.employment_statuses,
                is_student_visa: scenario.partyB.is_student_visa,
                is_salaried: scenario.partyB.is_salaried,
                pay_basis: scenario.partyB.pay_basis,
                contracts: scenario.partyB.contracts,
                qualifications: scenario.partyB.qualifications,
            };
            const shiftsB: V8Shift[] = scenario.partyB.hypothetical_schedule.map(s => ({
                ...s,
                is_candidate: s.is_candidate ?? (s.id === scenario.partyB.received_shift.id),
            }));
            resultB = engine.evaluate(empB, shiftsB);
        }

        // 3. Aggregate Results
        const all_results: ConstraintViolation[] = [
            ...resultA.hits.map(h => ({
                id: h.rule_id,
                constraint_id: h.rule_id,
                name: h.rule_name,
                constraint_name: h.rule_name,
                employee_id: scenario.partyA.employee_id,
                status: (h.status === 'BLOCKING' ? 'fail' : h.status === 'WARNING' ? 'warning' : 'pass') as any,
                summary: h.summary,
                details: h.details,
                ...(h.citation ? { citation: h.citation } : {}),
                blocking: h.blocking,
                calculation: h.calculation
            })),
            ...resultB.hits.map(h => ({
                id: h.rule_id,
                constraint_id: h.rule_id,
                name: h.rule_name,
                constraint_name: h.rule_name,
                employee_id: scenario.partyB.employee_id,
                status: (h.status === 'BLOCKING' ? 'fail' : h.status === 'WARNING' ? 'warning' : 'pass') as any,
                summary: h.summary,
                details: h.details,
                ...(h.citation ? { citation: h.citation } : {}),
                blocking: h.blocking,
                calculation: h.calculation
            }))
        ];

        return {
            feasible: resultA.passed && resultB.passed,
            violations: all_results.filter(r => r.status === 'fail'),
            warnings: all_results.filter(r => r.status === 'warning'),
            all_results,
            solve_time_ms: Math.round(performance.now() - t0),
            scenario
        };
    }
}

