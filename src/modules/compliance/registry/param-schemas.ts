/**
 * Compliance Rule Parameter Schemas (zod)
 *
 * Single source of truth for the `params` jsonb shape of every rule in
 * `RULE_REGISTRY` (compliance-module-phase-2-plan.md §Data model).
 *
 * Every engine reads parameter keys by name and fails loudly on any missing or
 * malformed key — it never falls back to a literal. `seed-parity.test.ts`
 * validates every seeded rule row against these schemas in CI.
 */

import { z } from 'zod';
import { RULE_REGISTRY } from './rules';
import type { RuleTier } from './types';

const emptyParams = z.object({}).strict();
const posInt = z.number().int().positive();
const posNum = z.number().positive();

export const RULE_PARAM_SCHEMAS = {
    // ── Layer 1: SHAPE (15 rules) ───────────────────────────────────────────
    SHAPE_VALID_RANGE: emptyParams,
    SHAPE_BREAK_EXCEEDS_SHIFT: emptyParams,
    SHAPE_MAX_DURATION: z.object({
        max_minutes: posInt,
        security_max_minutes: posInt,
    }).strict(),
    SHAPE_SPREAD_GUARDRAIL: z.object({
        max_spread_minutes: posInt,
    }).strict(),
    SHAPE_FT_MIN_DAY: z.object({
        min_minutes: posInt,
    }).strict(),
    SHAPE_MIN_ENGAGEMENT: z.object({
        standard_minutes: posInt,
        sunday_minutes: posInt,
        training_minutes: posInt,
        casual_event_security_minutes: posInt,
    }).strict(),
    SHAPE_MIN_ENGAGEMENT_PH: z.object({
        min_minutes: posInt,
    }).strict(),
    SHAPE_BREAK_WINDOW: z.object({
        increment_minutes: posInt,
    }).strict(),
    SHAPE_MEAL_BREAK: z.object({
        threshold_minutes: posInt,
        min_minutes: posInt,
    }).strict(),
    SHAPE_MEAL_BREAK_CEILING: z.object({
        max_minutes: posInt,
        ft_security_max_minutes: posInt,
    }).strict(),
    SHAPE_MEAL_BREAK_TIMING: z.object({
        latest_minutes: posInt,
    }).strict(),
    SHAPE_SECURITY_PAID_BREAK: emptyParams,
    SHAPE_REST_PAUSE_INCREMENT: z.object({
        increment_minutes: posInt,
    }).strict(),
    SHAPE_REST_PAUSE_1: z.object({
        threshold_minutes: posInt,
        duration_minutes: posInt,
    }).strict(),
    SHAPE_REST_PAUSE_2: z.object({
        threshold_minutes: posInt,
        total_duration_minutes: posInt,
    }).strict(),

    // ── Layer 2: LABOUR (23 rules: 22 V8 + 1 DB-enforced) ───────────────────
    V8_NO_OVERLAP: emptyParams,
    V8_LEAVE_CONFLICT: emptyParams,
    V8_QUALIFICATIONS: emptyParams,
    V8_QUALIFICATION_EXPIRED: emptyParams,
    V8_EMPLOYMENT_TARGET: emptyParams,
    V8_MIN_REST_GAP: z.object({
        min_minutes: posInt,
        agreement_min_minutes: posInt,
        multi_hire_min_minutes: posInt,
    }).strict(),
    V8_MAX_DAILY_HOURS: z.object({
        max_minutes: posInt,
        security_max_minutes: posInt,
    }).strict(),
    V8_SPLIT_SHIFT_SPREAD: z.object({
        max_spread_minutes: posInt,
    }).strict(),
    V8_CASUAL_SECURITY_SPREAD: z.object({
        max_spread_minutes: posInt,
    }).strict(),
    V8_CASUAL_SECURITY_ENGAGEMENT: z.object({
        min_minutes: posInt,
    }).strict(),
    V8_SPLIT_SHIFT: z.object({
        max_gap_minutes: posInt,
    }).strict(),
    V8_MULTI_HIRE_ELIGIBILITY: emptyParams,
    V8_MAX_DAILY_ENGAGEMENTS: z.object({
        max_engagements: posInt,
    }).strict(),
    V8_DAILY_MEAL_BREAK: z.object({
        threshold_minutes: posInt,
        min_minutes: posInt,
    }).strict(),
    V8_20_IN_28: z.object({
        max_workdays: posInt,
        window_days: posInt,
    }).strict(),
    V8_STREAK_LIMIT: z.object({
        max_consecutive_days: posInt,
    }).strict(),
    V8_STUDENT_VISA_LIMIT: z.object({
        max_hours: posNum,
        window_days: posInt,
    }).strict(),
    V8_ORD_HOURS_AVG: z.object({
        cycle_weeks: posInt,
        weekly_limit_hours: posNum,
        security_cycle_weeks: posInt,
        security_weekly_limit_hours: posNum,
    }).strict(),
    V8_ORD_HOURS_CONTRACTED: z.object({
        window_days: posInt,
    }).strict(),
    V8_ORD_HOURS_PEAK: z.object({
        peak_window_days: z.array(posInt).min(1),
    }).strict(),
    V8_FT_DAYS_OFF: z.object({
        enforce: z.boolean(),
        pair_length_days: posInt,
        min_observable_window_days: posInt,
    }).strict(),
    V8_AVAILABILITY_CONFLICT: emptyParams,
    FT_ONE_SHIFT_PER_DAY: z.object({
        max_shifts: posInt,
    }).strict(),
} as const;

export type RegisteredRuleId = keyof typeof RULE_PARAM_SCHEMAS;

export type RuleParamsMap = {
    [K in RegisteredRuleId]: z.infer<(typeof RULE_PARAM_SCHEMAS)[K]>;
};

export interface ComplianceRuleEntry<K extends RegisteredRuleId = RegisteredRuleId> {
    enabled: boolean;
    tier: RuleTier;
    params: RuleParamsMap[K];
    citation: string;
}

export type ComplianceRuleSetRules = {
    [K in RegisteredRuleId]: ComplianceRuleEntry<K>;
};

export interface ComplianceRuleSet {
    id: string;
    code: string;
    name: string;
    instrument: string;
    jurisdiction: string | null;
    validFrom?: string;
    validTo?: string | null;
    rules: ComplianceRuleSetRules;
}

export class RuleSetError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RuleSetError';
    }
}

const ruleEntryEnvelope = z.object({
    enabled: z.boolean(),
    tier: z.enum(['BLOCKING', 'WARNING']),
    params: z.record(z.unknown()),
    citation: z.string(),
});

/** Validate a single rule's params against its strict zod schema; throws RuleSetError on failure. */
export function validateRuleParams<K extends RegisteredRuleId>(
    ruleId: K,
    params: unknown,
): RuleParamsMap[K] {
    const schema = RULE_PARAM_SCHEMAS[ruleId];
    if (!schema) {
        throw new RuleSetError(`Unknown compliance rule id: ${String(ruleId)}`);
    }
    const parsed = schema.safeParse(params);
    if (!parsed.success) {
        const issues = parsed.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
        throw new RuleSetError(`Invalid params for ${ruleId}: ${issues}`);
    }
    return parsed.data as RuleParamsMap[K];
}

/**
 * Validate a complete rule-set rules map (from DB or synthetic fixture).
 * Requires EVERY registered rule to be present with valid envelope + params.
 * Throws RuleSetError on any missing rule or invalid/missing parameter key.
 */
export function validateRuleSetRules(raw: unknown): ComplianceRuleSetRules {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new RuleSetError('Compliance rule set rules payload is missing or not an object');
    }
    const input = raw as Record<string, unknown>;
    const registeredIds = Object.keys(RULE_REGISTRY) as RegisteredRuleId[];
    const out: Record<string, ComplianceRuleEntry> = {};

    for (const id of registeredIds) {
        if (!(id in input) || input[id] == null) {
            throw new RuleSetError(`Compliance rule set is missing required rule: ${id}`);
        }
        const env = ruleEntryEnvelope.safeParse(input[id]);
        if (!env.success) {
            const issues = env.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
            throw new RuleSetError(`Invalid rule envelope for ${id}: ${issues}`);
        }
        const params = validateRuleParams(id, env.data.params);
        out[id] = {
            enabled: env.data.enabled,
            tier: env.data.tier,
            params,
            citation: env.data.citation,
        };
    }

    return out as ComplianceRuleSetRules;
}

/** Strict rule-entry reader: throws RuleSetError if rule set or rule is missing. */
export function requireRuleEntry<K extends RegisteredRuleId>(
    ruleSet: ComplianceRuleSet | null | undefined,
    ruleId: K,
): ComplianceRuleEntry<K> {
    if (!ruleSet || !ruleSet.rules) {
        throw new RuleSetError(`Missing compliance rule set while evaluating ${ruleId}`);
    }
    const entry = ruleSet.rules[ruleId];
    if (!entry) {
        throw new RuleSetError(`Rule ${ruleId} missing from compliance rule set "${ruleSet.code}"`);
    }
    validateRuleParams(ruleId, entry.params);
    return entry;
}
