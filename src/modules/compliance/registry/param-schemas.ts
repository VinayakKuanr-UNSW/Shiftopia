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
/** 0 = Sunday … 6 = Saturday, as JavaScript's getUTCDay and Postgres's EXTRACT(dow). */
const dayOfWeek = z.number().int().min(0).max(6);
const minuteOfDay = z.number().int().min(0).max(1439);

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

    // ── Phase 4 kinds (law sources: compliance-phase-4-law-sources.md) ──────
    V8_OVERTIME_CAP: z.object({
        normal_daily_minutes: posInt,
        normal_weekly_minutes: posInt,
        max_daily_overtime_minutes: posInt,
        max_daily_total_minutes: posInt,
        max_monthly_overtime_minutes: posInt,
        max_annual_overtime_minutes: posInt,
        week_start_dow: dayOfWeek,
        requires_consent: z.boolean(),
    }).strict(),
    V8_WEEKLY_REST: z.object({
        min_rest_minutes: posInt,
        rolling_window: z.boolean(),
        week_start_dow: dayOfWeek,
        continuous_contract_only: z.boolean(),
        consent_waivable: z.boolean(),
    }).strict(),
    V8_CONTINUOUS_CONTRACT: z.object({
        weekly_minutes: posInt,
        four_week_minutes: posInt,
        week_start_dow: dayOfWeek,
    }).strict(),
    V8_NIGHT_MEAL_BREAK: z.object({
        threshold_minutes: posInt,
        min_minutes: posInt,
        night_start_minute: minuteOfDay,
        night_end_minute: minuteOfDay,
        night_share_percent: z.number().int().min(1).max(100),
    }).strict(),
    V8_WEEKEND_DAYS_CAP: z.object({
        max_days: posInt,
        period_start_month: z.number().int().min(1).max(12),
        period_start_day: z.number().int().min(1).max(28),
        consent_waivable: z.boolean(),
    }).strict(),
    V8_ROSTER_CHANGE_NOTICE: z.object({
        permanent_minutes: posInt,
        flexible_minutes: posInt,
        casual_minutes: posInt,
        emergency_minutes: posInt,
    }).strict(),
    V8_CONSECUTIVE_DAYS: z.object({
        week_start_dow: dayOfWeek,
        ft_week_max_days: posInt,
        ft_agreed_max_days: posInt,
        flexible_max_days: posInt,
        casual_max_days: posInt,
        extension_max_prior_minutes: posInt,
        extension_absolute_max_days: posInt,
        extension_max_per_year: posInt,
    }).strict(),
} as const;

export type RegisteredRuleId = keyof typeof RULE_PARAM_SCHEMAS;

export type RuleParamsMap = {
    [K in RegisteredRuleId]: z.infer<(typeof RULE_PARAM_SCHEMAS)[K]>;
};

export type ComplianceRuleSetLayer = 'statute' | 'agreement' | 'policy';
export type ComplianceDecisionLayer = 'platform' | ComplianceRuleSetLayer;
/**
 * `'equal'` marks an anchor, not a threshold (the day a week starts, the month a
 * period starts): neither value is stricter, so layers must agree. A layer that
 * names a different value is refused as weaker when it is written, and the
 * merge raises if two published layers ever disagree.
 */
export type StrictnessDirection = 'lower' | 'higher' | 'equal';

export interface ParamStrictnessEntry {
    readonly key: string;
    readonly stricter: StrictnessDirection;
}

/**
 * Single source of truth for strictness direction (M5: stricter value wins).
 *
 * Every parameter key in `RULE_PARAM_SCHEMAS` MUST have a direction here.
 *   - `'lower'`  : smaller numeric value is stricter (e.g. max_minutes, threshold_minutes).
 *   - `'higher'` : larger numeric value is stricter (e.g. min_minutes, window_days),
 *                  `true` is stricter than `false` for booleans (`enforce`),
 *                  and a superset of checked windows is stricter for arrays (`peak_window_days`).
 *
 * A parameter with no direction cannot be merged; `strictness-parity.test.ts`
 * fails the build if any schema key is absent here or out of sync with SQL
 * `internal.compliance_param_strictness`.
 */
export const RULE_PARAM_STRICTNESS: Readonly<Record<RegisteredRuleId, readonly ParamStrictnessEntry[]>> = Object.freeze({
    // ── Layer 1: SHAPE (15 rules) ───────────────────────────────────────────
    SHAPE_VALID_RANGE: [],
    SHAPE_BREAK_EXCEEDS_SHIFT: [],
    SHAPE_MAX_DURATION: [
        { key: 'max_minutes', stricter: 'lower' },
        { key: 'security_max_minutes', stricter: 'lower' },
    ],
    SHAPE_SPREAD_GUARDRAIL: [
        { key: 'max_spread_minutes', stricter: 'lower' },
    ],
    SHAPE_FT_MIN_DAY: [
        { key: 'min_minutes', stricter: 'higher' },
    ],
    SHAPE_MIN_ENGAGEMENT: [
        { key: 'standard_minutes', stricter: 'higher' },
        { key: 'sunday_minutes', stricter: 'higher' },
        { key: 'training_minutes', stricter: 'higher' },
    ],
    SHAPE_MIN_ENGAGEMENT_PH: [
        { key: 'min_minutes', stricter: 'higher' },
    ],
    SHAPE_BREAK_WINDOW: [
        { key: 'increment_minutes', stricter: 'higher' },
    ],
    SHAPE_MEAL_BREAK: [
        { key: 'threshold_minutes', stricter: 'lower' },
        { key: 'min_minutes', stricter: 'higher' },
    ],
    SHAPE_MEAL_BREAK_CEILING: [
        { key: 'max_minutes', stricter: 'lower' },
        { key: 'ft_security_max_minutes', stricter: 'lower' },
    ],
    SHAPE_MEAL_BREAK_TIMING: [
        { key: 'latest_minutes', stricter: 'lower' },
    ],
    SHAPE_SECURITY_PAID_BREAK: [],
    SHAPE_REST_PAUSE_INCREMENT: [
        { key: 'increment_minutes', stricter: 'higher' },
    ],
    SHAPE_REST_PAUSE_1: [
        { key: 'threshold_minutes', stricter: 'lower' },
        { key: 'duration_minutes', stricter: 'higher' },
    ],
    SHAPE_REST_PAUSE_2: [
        { key: 'threshold_minutes', stricter: 'lower' },
        { key: 'total_duration_minutes', stricter: 'higher' },
    ],

    // ── Layer 2: LABOUR (23 rules) ──────────────────────────────────────────
    V8_NO_OVERLAP: [],
    V8_LEAVE_CONFLICT: [],
    V8_QUALIFICATIONS: [],
    V8_QUALIFICATION_EXPIRED: [],
    V8_EMPLOYMENT_TARGET: [],
    V8_MIN_REST_GAP: [
        { key: 'min_minutes', stricter: 'higher' },
        { key: 'agreement_min_minutes', stricter: 'higher' },
        { key: 'multi_hire_min_minutes', stricter: 'higher' },
    ],
    V8_MAX_DAILY_HOURS: [
        { key: 'max_minutes', stricter: 'lower' },
        { key: 'security_max_minutes', stricter: 'lower' },
    ],
    V8_SPLIT_SHIFT_SPREAD: [
        { key: 'max_spread_minutes', stricter: 'lower' },
    ],
    V8_CASUAL_SECURITY_SPREAD: [
        { key: 'max_spread_minutes', stricter: 'lower' },
    ],
    V8_CASUAL_SECURITY_ENGAGEMENT: [
        { key: 'min_minutes', stricter: 'higher' },
    ],
    V8_SPLIT_SHIFT: [
        { key: 'max_gap_minutes', stricter: 'lower' },
    ],
    V8_MULTI_HIRE_ELIGIBILITY: [],
    V8_MAX_DAILY_ENGAGEMENTS: [
        { key: 'max_engagements', stricter: 'lower' },
    ],
    V8_DAILY_MEAL_BREAK: [
        { key: 'threshold_minutes', stricter: 'lower' },
        { key: 'min_minutes', stricter: 'higher' },
    ],
    V8_20_IN_28: [
        { key: 'max_workdays', stricter: 'lower' },
        { key: 'window_days', stricter: 'higher' },
    ],
    V8_STREAK_LIMIT: [
        { key: 'max_consecutive_days', stricter: 'lower' },
    ],
    V8_STUDENT_VISA_LIMIT: [
        { key: 'max_hours', stricter: 'lower' },
        { key: 'window_days', stricter: 'higher' },
    ],
    V8_ORD_HOURS_AVG: [
        { key: 'cycle_weeks', stricter: 'lower' },
        { key: 'weekly_limit_hours', stricter: 'lower' },
        { key: 'security_cycle_weeks', stricter: 'lower' },
        { key: 'security_weekly_limit_hours', stricter: 'lower' },
    ],
    V8_ORD_HOURS_CONTRACTED: [
        { key: 'window_days', stricter: 'lower' },
    ],
    V8_ORD_HOURS_PEAK: [
        { key: 'peak_window_days', stricter: 'higher' },
    ],
    V8_FT_DAYS_OFF: [
        { key: 'enforce', stricter: 'higher' },
        { key: 'pair_length_days', stricter: 'higher' },
        { key: 'min_observable_window_days', stricter: 'lower' },
    ],
    V8_AVAILABILITY_CONFLICT: [],
    FT_ONE_SHIFT_PER_DAY: [
        { key: 'max_shifts', stricter: 'lower' },
    ],

    // ── Phase 4 kinds ───────────────────────────────────────────────────────
    V8_OVERTIME_CAP: [
        // A shorter normal day or week makes more of the same hours overtime.
        { key: 'normal_daily_minutes', stricter: 'lower' },
        { key: 'normal_weekly_minutes', stricter: 'lower' },
        { key: 'max_daily_overtime_minutes', stricter: 'lower' },
        { key: 'max_daily_total_minutes', stricter: 'lower' },
        { key: 'max_monthly_overtime_minutes', stricter: 'lower' },
        { key: 'max_annual_overtime_minutes', stricter: 'lower' },
        { key: 'week_start_dow', stricter: 'equal' },
        { key: 'requires_consent', stricter: 'higher' },
    ],
    V8_WEEKLY_REST: [
        { key: 'min_rest_minutes', stricter: 'higher' },
        // Every 7-day window is a superset of the calendar weeks.
        { key: 'rolling_window', stricter: 'higher' },
        { key: 'week_start_dow', stricter: 'equal' },
        // Narrowing who the rule covers, or letting consent waive it, is weaker.
        { key: 'continuous_contract_only', stricter: 'lower' },
        { key: 'consent_waivable', stricter: 'lower' },
    ],
    V8_CONTINUOUS_CONTRACT: [
        // Status thresholds define a legal status; neither direction is stricter.
        { key: 'weekly_minutes', stricter: 'equal' },
        { key: 'four_week_minutes', stricter: 'equal' },
        { key: 'week_start_dow', stricter: 'equal' },
    ],
    V8_NIGHT_MEAL_BREAK: [
        { key: 'threshold_minutes', stricter: 'lower' },
        { key: 'min_minutes', stricter: 'higher' },
        { key: 'night_start_minute', stricter: 'equal' },
        { key: 'night_end_minute', stricter: 'equal' },
        // A lower share makes more shifts count as night work.
        { key: 'night_share_percent', stricter: 'lower' },
    ],
    V8_WEEKEND_DAYS_CAP: [
        { key: 'max_days', stricter: 'lower' },
        { key: 'period_start_month', stricter: 'equal' },
        { key: 'period_start_day', stricter: 'equal' },
        { key: 'consent_waivable', stricter: 'lower' },
    ],
    V8_ROSTER_CHANGE_NOTICE: [
        { key: 'permanent_minutes', stricter: 'higher' },
        { key: 'flexible_minutes', stricter: 'higher' },
        { key: 'casual_minutes', stricter: 'higher' },
        { key: 'emergency_minutes', stricter: 'higher' },
    ],
    V8_CONSECUTIVE_DAYS: [
        { key: 'week_start_dow', stricter: 'equal' },
        { key: 'ft_week_max_days', stricter: 'lower' },
        { key: 'ft_agreed_max_days', stricter: 'lower' },
        { key: 'flexible_max_days', stricter: 'lower' },
        { key: 'casual_max_days', stricter: 'lower' },
        { key: 'extension_max_prior_minutes', stricter: 'lower' },
        { key: 'extension_absolute_max_days', stricter: 'lower' },
        { key: 'extension_max_per_year', stricter: 'lower' },
    ],
});

/** Platform invariant rules (M4): code-owned, always enabled and BLOCKING. */
export const PLATFORM_INVARIANT_RULE_IDS: readonly RegisteredRuleId[] = Object.freeze([
    'SHAPE_VALID_RANGE',
    'SHAPE_BREAK_EXCEEDS_SHIFT',
    'V8_NO_OVERLAP',
    'V8_LEAVE_CONFLICT',
    'V8_QUALIFICATIONS',
    'V8_QUALIFICATION_EXPIRED',
    'V8_EMPLOYMENT_TARGET',
]);

/** Policy-origin rules (M4, D3): the ONLY rules a tenant admin may disable or retier. */
export const POLICY_EDITABLE_RULE_IDS: readonly RegisteredRuleId[] = Object.freeze([
    'SHAPE_SPREAD_GUARDRAIL',
    'V8_AVAILABILITY_CONFLICT',
]);

export function getParamStrictness(ruleId: RegisteredRuleId, key: string): StrictnessDirection {
    const entries = RULE_PARAM_STRICTNESS[ruleId];
    const hit = entries?.find(e => e.key === key);
    if (!hit) {
        throw new RuleSetError(`Parameter ${ruleId}.${key} has no registered strictness direction and cannot be merged`);
    }
    return hit.stricter;
}

export interface ComplianceRuleEntry<K extends RegisteredRuleId = RegisteredRuleId> {
    enabled: boolean;
    tier: RuleTier;
    params: RuleParamsMap[K];
    citation: string;
    citation_variants?: Readonly<Record<string, string>> | null;
    layer?: ComplianceDecisionLayer | null;
    decided_by?: string | null;
}

export type ComplianceRuleSetRules = {
    [K in RegisteredRuleId]: ComplianceRuleEntry<K>;
};

export interface ComplianceRuleSetLayerMeta {
    layer: ComplianceRuleSetLayer;
    id: string;
    code: string;
    name: string;
    instrument: string;
    version: number;
    valid_from?: string | null;
    valid_to?: string | null;
}

export interface ComplianceRuleSet {
    id: string;
    code: string;
    name: string;
    instrument: string;
    jurisdiction: string | null;
    layer?: ComplianceRuleSetLayer;
    status?: 'draft' | 'published';
    version?: number;
    validFrom?: string;
    validTo?: string | null;
    layers?: readonly ComplianceRuleSetLayerMeta[];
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
    citation_variants: z.record(z.string()).nullable().optional(),
    layer: z.enum(['platform', 'statute', 'agreement', 'policy']).nullable().optional(),
    decided_by: z.string().nullable().optional(),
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
        const params = env.data.enabled || Object.keys(env.data.params).length > 0
            ? validateRuleParams(id, env.data.params)
            : ({} as RuleParamsMap[typeof id]);
        out[id] = {
            enabled: env.data.enabled,
            tier: env.data.tier,
            params,
            citation: env.data.citation,
            ...(env.data.citation_variants !== undefined ? { citation_variants: env.data.citation_variants } : {}),
            ...(env.data.layer !== undefined ? { layer: env.data.layer } : {}),
            ...(env.data.decided_by !== undefined ? { decided_by: env.data.decided_by } : {}),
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
    if (entry.enabled || Object.keys(entry.params).length > 0) {
        validateRuleParams(ruleId, entry.params);
    }
    return entry;
}
