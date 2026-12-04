import { 
    V8RuleContext, 
    V8Result, 
    V8RuleEvaluator, 
    V8Employee, 
    V8Shift, 
    V8Config, 
    V8Status 
} from './types';

// Rule Imports
import { ordinaryHoursAvgRule } from './rules/ordinary-hours-avg';
import { maxDailyHoursRule } from './rules/daily-limits';
import { minRestGapRule } from './rules/rest-requirements';
import { maxWorkdayLimitsRule } from './rules/consecutive-days';
import { studentVisaRule } from './rules/student-visa';
import { noOverlapRule } from './rules/structural-rules';
import { dailySpreadRule } from './rules/daily-spread';
import { dailyMealBreakRule } from './rules/daily-meal-break';
import { splitShiftRule } from './rules/split-shift';
import { multiHireEligibilityRule } from './rules/multi-hire-eligibility';
import { maxDailyEngagementsRule } from './rules/max-daily-engagements';
import { qualificationRule } from './rules/employment-rules';
import { employmentTargetRule } from './rules/employment-target';
import { leaveConflictRule } from './rules/leave-conflict';
import { ftDaysOffRule } from './rules/ft-days-off';
import { ftOneShiftPerDayRule } from './rules/ft-one-shift-per-day';
import { overtimeCapRule } from './rules/overtime-cap';
import { weeklyRestRule, continuousContractRule } from './rules/weekly-rest';
import { nightMealBreakRule } from './rules/night-meal-break';
import { weekendDaysCapRule, rosterChangeNoticeRule, consecutiveDaysByBasisRule } from './rules/bcec-rules';

/**
 * MOVED OUT — shift-shape rules (2026-08-15)
 * ------------------------------------------
 * Minimum engagement, the full-time 7.6h floor, meal breaks and rest pauses are
 * decided from a shift ALONE — its length, its breaks, its day type and its
 * `target_employment_type`. None of them consult the employee. Evaluating them
 * here forced them through an employee-scoped API, which meant they could not
 * run at all until somebody was assigned; an unassigned shift skipped them
 * entirely, and a whole full-time roster sat 6 minutes under the cl 35.1(c)
 * floor without a single hit being raised.
 *
 * They now live in `@/modules/compliance/shape` and run at shift CREATION.
 * A shift whose shape is valid stays valid regardless of who fills it, so
 * re-checking at assign/bid/swap time was duplicate work — this engine no
 * longer does it.
 *
 * Do not re-add them here. If a creation path is missing shape validation, wire
 * `evaluateShiftShape` into that path instead.
 */

// Optimized Rule Execution Order
const ACTIVE_RULES: V8RuleEvaluator[] = [
    // 1. Structural (Fastest)
    leaveConflictRule,       // audit F1 — approved leave = legal-hard unavailability
    noOverlapRule,

    // 2. Staffing
    qualificationRule,
    employmentTargetRule,    // shifts.target_employment_type — HARD match, no "Any"

    // 3. Safety & Breaks
    maxDailyHoursRule,
    dailySpreadRule,
    splitShiftRule,          // clause 39 — PT/flexi same-day gap (warns on >3h)
    multiHireEligibilityRule, // clause 13.1(f) — flags same-role "multi-hire" pairs (audit M-1)
    maxDailyEngagementsRule, // clause 35.4(f) — casual hard cap of 2 shifts/day
    ftOneShiftPerDayRule,    // FT_ONE_SHIFT_PER_DAY — full-time max shifts per day (flag #47)
    dailyMealBreakRule,      // clause 36.1 — the per-DAY limb the shape layer cannot see
    minRestGapRule,          // clause 40 — cross-day pairs only
    
    // 4. Budget & Patterns (Cumulative)
    maxWorkdayLimitsRule,    // clause 35.1(e) — 20-in-28 half
    ftDaysOffRule,           // clause 35.1(e) — paired-days-off half
    studentVisaRule,
    ordinaryHoursAvgRule,

    // 5. Phase 4 kinds: silent unless the rule set enables them (config.extended).
    nightMealBreakRule,      // VN Art 109
    rosterChangeNoticeRule,  // BCEC cl 4.8 — only when the caller gives proposedAt
    overtimeCapRule,         // VN Art 107
    weeklyRestRule,          // VN Art 111, HK s 17
    continuousContractRule,  // HK First Schedule para 2A (WARNING)
    weekendDaysCapRule,      // BCEC cl 4.13
    consecutiveDaysByBasisRule, // BCEC cl 4.1(2), 4.3(6), 4A(2)
];

export class V8Engine {
    private config: V8Config;

    /** `config` comes from the organization's rule set (`v8ConfigFromRuleSet`); there is no default. */
    constructor(config: V8Config) {
        this.config = config;
    }

    evaluate(
        employee: V8Employee,
        shifts: V8Shift[],
        referenceDate: string = new Date().toISOString().slice(0, 10)
    ): V8Result {
        const t0 = performance.now();
        
        const ctx: V8RuleContext = {
            employee,
            shifts,
            config: this.config,
            reference_date: referenceDate,
        };

        const hits = ACTIVE_RULES
            .flatMap(rule => rule(ctx))
            .filter(h => this.config.enabledRules?.[h.rule_id] !== false)
            .map(h => {
                const configuredTier = this.config.ruleTiers?.[h.rule_id];
                const isSalariedAdvisory = h.summary.startsWith('Advisory:');
                let status = h.status;
                let blocking = h.blocking;
                if (configuredTier === 'WARNING') {
                    status = 'WARNING';
                    blocking = false;
                } else if (configuredTier === 'BLOCKING' && !isSalariedAdvisory) {
                    status = 'BLOCKING';
                    blocking = true;
                }
                const citation = h.citation ?? this.config.citations[h.rule_id];
                const meta = this.config.ruleMeta?.[h.rule_id];
                return {
                    ...h,
                    status,
                    blocking,
                    ...(citation ? { citation } : {}),
                    ...(meta?.layer ? { layer: meta.layer } : {}),
                    ...(meta?.decided_by ? { decided_by: meta.decided_by } : {}),
                };
            });
        
        const hasBlocking = hits.some(h => h.blocking);
        const hasWarning = hits.some(h => h.status === 'WARNING');
        
        let overallStatus: V8Status = 'PASS';
        if (hasBlocking) overallStatus = 'BLOCKING';
        else if (hasWarning) overallStatus = 'WARNING';

        return {
            passed: !hasBlocking,
            overall_status: overallStatus,
            hits,
            solve_time_ms: Math.round((performance.now() - t0) * 100) / 100,
            evaluated_shifts: shifts.length,
        };
    }
}
