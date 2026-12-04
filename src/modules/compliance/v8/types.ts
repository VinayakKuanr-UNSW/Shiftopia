/**
 * V8 Compliance Engine — Unified Type Contract
 * 
 * The single source of truth for all compliance data structures in Shiftopia.
 * Replaces all V1/V2/Solver types.
 */

import type { OrdinaryCycleWeeks } from '../ordinary-hours-cycle';
import type { TargetEmploymentType } from '@/modules/core/model/employment.types';
import type { ScheduledBreakItem } from '../shape/types';
import type { ComplianceDecisionLayer, RuleParamsMap } from '../registry/param-schemas';
import type { RuleTier } from '../registry/types';


export type V8ShiftId = string;
export type V8EmpId   = string;
type V8RoleId  = string;

/**
 * The EMPLOYMENT axis, and only that.
 *
 * 'STUDENT_VISA' used to be a fifth member. It is not an employment type — it
 * is a visa condition that an employee holds *in addition to* being FT, PT,
 * flexi or casual — and modelling it here made the two facts mutually
 * exclusive. Setting it erased the real employment type, so every rule that
 * branches on FT/PT/CASUAL silently exempted the holder (cl 35.4(f) daily
 * engagements, cl 39.2 spread, cl 35 ordinary-hours averaging); and the two
 * converters that mapped it back to 'CASUAL' to recover an employment type
 * then erased the visa fact, leaving V8_STUDENT_VISA_LIMIT unreachable.
 * Whichever direction the value was converted, one of the two facts was lost.
 *
 * The visa condition now lives on its own axis as `V8Employee.is_student_visa`
 * — the same separation `target_requires_flexible` uses for FPT.
 */
export type V8ContractType = 'FULL_TIME' | 'PART_TIME' | 'CASUAL' | 'FLEXI_PART_TIME';
export type V8Status       = 'PASS' | 'WARNING' | 'BLOCKING';

/** Unified shift representation for the V8 engine */
export interface V8Shift {
    id:                    V8ShiftId;
    date:                  string;    // YYYY-MM-DD
    shift_date?:           string;    // Alias for compatibility
    start_time:            string;    // HH:mm
    end_time:              string;    // HH:mm
    unpaid_break_minutes?: number;
    /** cl 37 rest pauses only. A Security meal break is paid but lives in the window below. */
    paid_break_minutes?:   number;
    /** The meal-break window (shifts.break_start/break_end). Optional: not every caller hydrates it. */
    break_start?:          string | null;
    break_end?:            string | null;
    /** Multi-break scheduled break windows (`[{ sno, start, end, duration }]`). */
    unpaid_breaks?:        ScheduledBreakItem[] | null;
    role_id?:              V8RoleId;
    /**
     * Which job this shift is for. Needed by V8_EMPLOYMENT_TARGET to pick the
     * contract that governs: a person can hold different employment types in
     * different sub-departments, and (since EBA cl 13 multi-hiring became
     * expressible) in different roles within one. Undefined falls back to the
     * person-wide match, which is what this rule did for every caller before.
     */
    sub_department_id?:    string | null;
    /**
     * The contract this shift is linked to (shifts.user_contract_id) — set for
     * committed shifts. When present it IS the governing contract
     * (governing-contract.ts), no matching needed.
     */
    user_contract_id?:     string | null;
    /** Skill and licence UUIDs required to work this shift (V8_QUALIFICATIONS). */
    required_qualifications?: string[];
    is_training?:          boolean;
    is_sunday?:            boolean;
    is_public_holiday?:    boolean;
    /** Public-holiday jurisdiction for this shift (e.g. 'AU-NSW', 'AU-QLD-BNE'). */
    jurisdiction?:         string;
    shift_type?:           'NORMAL' | 'MULTI_HIRE';
    /**
     * Which employment type this shift is for. MANDATORY on the shifts table;
     * `undefined` here only means the caller did not hydrate it, in which case
     * V8_EMPLOYMENT_TARGET stays silent (the DB trigger remains the guarantee).
     */
    target_employment_type?: TargetEmploymentType | null;
    /** Narrows a 'PT' target to Flexible Part-Time staff only. */
    target_requires_flexible?: boolean;
    /**
     * True when this shift is being added/changed by the current operation,
     * false when it is a pre-existing (committed) shift pulled in only for
     * cumulative context (rest-gap, daily/weekly hours, overlap, etc.).
     * `undefined` = caller did not distinguish (legacy paths → treated as
     * evaluable). Pure per-shift structural rules (min-engagement, meal-break)
     * must skip `is_candidate === false` so they never re-validate history.
     */
    is_candidate?:         boolean;
}

/** Unified employee context */
export interface V8Employee {
    id:                      V8EmpId;
    name:                    string;
    contract_type:           V8ContractType;
    contracted_weekly_hours: number;
    /**
     * Declared ordinary-hours work cycle (ICC EBA cl 35.x(a) / 12.2(b)).
     *
     * Optional on the RULE input, unlike on the context: plenty of callers build
     * a V8Employee by hand for a single-shift check that no cycle rule reads,
     * and `ordinaryHoursAvgRule` falls back to the config default. A required
     * field here would force every one of them to invent a value.
     */
    ordinary_hours_cycle_weeks?:  OrdinaryCycleWeeks;
    ordinary_hours_cycle_anchor?: string;
    skill_ids?:              string[];
    license_ids?:            string[];
    /** Rich qualification records with expiry dates. When present, the
     *  qualification rule uses these instead of skill_ids / license_ids so
     *  that expired credentials are never silently treated as valid. */
    qualifications?:         QualificationV2[];
    /**
     * YYYY-MM-DD dates with APPROVED leave (audit F1). Consumed by
     * V8_LEAVE_CONFLICT — a BLOCKING rule for any candidate shift on one of
     * these dates. Absent/empty ⇒ the rule is silent (tolerant of callers
     * that don't hydrate leave; the solver-side `unavailable_dates`
     * exclusion still applies to auto-scheduling).
     */
    leave_days?:             string[];
    /**
     * RAW `employment_status` from every Active contract this employee holds.
     *
     * Deliberately separate from `contract_type`, which cannot answer the
     * employment-target question for two reasons: it is derived from the GLOBAL
     * `profiles.employment_type` rather than the per-sub-department contract, and
     * it collapses 'Flexible Part-Time' onto a single part-time member.
     *
     * Absent/empty ⇒ V8_EMPLOYMENT_TARGET is silent, matching how `leave_days`
     * tolerates callers that don't hydrate it.
     */
    employment_statuses?:    string[];
    /**
     * The Active contracts themselves — scope AND status together.
     *
     * `employment_statuses` above is a de-duplicated flat list, which can say
     * "this person is Full-Time somewhere" but never "they are Casual HERE".
     * V8_EMPLOYMENT_TARGET needs the second question to match the way
     * `fn_enforce_shift_employment_target` does, so it reads these.
     *
     * Absent ⇒ the rule falls back to the person-wide `employment_statuses`
     * match, which is exactly what it did before this field existed.
     */
    contracts?:              ContractRecordV2[];
    /**
     * True when the employee's role is Security (EBA Schedule 3). Combined
     * with `contract_type === 'FULL_TIME'`, this switches
     * V8_ORD_HOURS_AVG from the general cl 35 structure (38h/week, 4-week
     * cycle) to Schedule 3 §3's own structure (42h/week — 38 ordinary + 4
     * "reasonable additional" — over an 8-week rotating cycle). Audit H-5:
     * Security previously had no discriminator anywhere in this engine and
     * was evaluated against the general cap, which a lawful 42h-average
     * roster can legitimately exceed. Part-time/casual event security
     * (Sch 3 §5) follow the general PT/casual structure unchanged, so this
     * flag alone (without FULL_TIME) has no effect.
     */
    is_security_role?:      boolean;
    /**
     * Holds a student visa with a restricted work limit (Migration Act 1958
     * (Cth), visa condition 8105 — 48 hours per fortnight).
     *
     * A SEPARATE axis from `contract_type`, deliberately: the holder is still
     * FT, PT, flexi or casual, and every rule scoped to those must keep seeing
     * the real value. Sourced from `employee_licenses.has_restricted_work_limit`
     * ('WorkRights'). Absent/false ⇒ V8_STUDENT_VISA_LIMIT is silent.
     */
    is_student_visa?:       boolean;
    /**
     * EVERY active contract is salaried (outside the EBA, cl 2.2). Only the
     * fallback for a shift that cannot be placed on one contract — rules ask
     * `isSalariedShift(employee, shift)`, which reads the shift's governing
     * contract from `contracts` first.
     */
    is_salaried?:           boolean;
    /** The pay basis all active contracts share; null when they differ. */
    pay_basis?:             string | null;
}

export interface QualificationV2 {
    qualification_id: string;
    issued_at:        string;
    expires_at:       string | null;
}

export interface ContractRecordV2 {
    /** hr.user_contracts.id — optional for hand-built callers. */
    id?:               string;
    organization_id:   string;
    department_id:     string;
    sub_department_id: string | null;
    role_id:           string;
    /**
     * The raw `user_contracts.employment_status` for THIS contract.
     *
     * It used to live only in the flat, de-duplicated
     * `V8Employee.employment_statuses`, which threw away which contract each
     * status came from — so V8_EMPLOYMENT_TARGET could tell that a person was
     * "Full-Time somewhere" but never that they were Casual HERE. Carrying it
     * on the record keeps the status and the scope together, which is the only
     * way to answer the question the DB trigger actually asks.
     *
     * Optional so a caller that has not hydrated it degrades to the previous
     * person-wide behaviour rather than blocking.
     */
    employment_status?: string | null;
    /** 'eba_level' | 'eba_security_annualised' | 'salary' — this contract's own. */
    pay_basis?:         string | null;
    /** 'primary' | 'multi_hire' (a second, casual engagement under cl 13). */
    engagement_kind?:   string | null;
}

export type ContractType = V8ContractType;

/**
 * Labour-rule configuration for the V8 engine, built from the organization's
 * compliance rule set by `v8ConfigFromRuleSet`. Every field is required: there
 * is no default, so an engine cannot silently run on ICC's numbers. Those live
 * only in `registry/icc-seed.ts`, the source of ICC's database rule set.
 * Field comments name the rule whose `params` supply the value.
 */
export interface V8Config {
    /** V8_ORD_HOURS_AVG — ordinary hours averaging. */
    ord_avg_cycle_weeks:    number;
    ord_avg_weekly_limit:   number;
    /** V8_ORD_HOURS_AVG — Schedule 3 §3, Full-Time Security's own averaging structure. */
    security_ord_avg_cycle_weeks:  number;
    security_ord_avg_weekly_limit: number;
    /** V8_ORD_HOURS_CONTRACTED — the rolling window checked against contracted weekly hours. */
    ord_contracted_window_days: number;
    /** V8_ORD_HOURS_PEAK — the short windows whose rate may not exceed the weekly limit. */
    ord_peak_window_days: readonly number[];

    /** V8_MAX_DAILY_HOURS — daily ordinary cap, and Schedule 3's cap for Security roles. */
    max_daily_hours:          number;
    security_max_daily_hours: number;

    /**
     * V8_MIN_REST_GAP — the minimum break between days in force for this check.
     * A caller may lower it below the rule set's own value where a written
     * agreement allows (ICC cl 40.2); `standard_rest_gap_minutes` keeps the rule
     * set's value so the hit can say the gap was relaxed.
     */
    min_rest_gap_minutes:   number;
    standard_rest_gap_minutes: number;
    /** V8_MIN_REST_GAP — the reduced break an employee may agree to in writing (ICC cl 40.2). */
    agreement_rest_gap_minutes: number;
    /** V8_MIN_REST_GAP — the reduced break that applies to multi-hire engagements (ICC cl 40.3). */
    multi_hire_min_rest_minutes: number;
    /**
     * REMOVED — there is no general consecutive-day cap.
     *
     * `max_consecutive_days: 6` sat here from the beginning and no rule ever
     * read it. The 2026-07-05 policy lock scoped the streak cap to FLEXIBLE
     * part-time (cl 35.3(g), max 10) on the grounds that the EBA gives no basis
     * for an arbitrary standard cap — consecutive-day density is governed by the
     * 20-in-28 limit alone — but the config key and the "Standard: Max 6 days"
     * docstring on `maxWorkdayLimitsRule` both survived the rule they described.
     * A tunable that changes nothing is worse than no tunable: it reads as the
     * knob for a cap that does not exist. The live limits are V8_20_IN_28's
     * `max_workdays` / `window_days` and V8_STREAK_LIMIT's
     * `max_consecutive_days`, below.
     */

    /** V8_20_IN_28 — at most `max_workdays_in_window` worked days in any `workdays_window_days`. */
    max_workdays_in_window: number;
    workdays_window_days:   number;
    /** V8_STREAK_LIMIT — consecutive-day cap, flexible part-time only (ICC cl 35.3(g)). */
    max_consecutive_days_flexi_pt: number;

    /** V8_DAILY_MEAL_BREAK — a day worked past the threshold must include a break of at least the minimum. */
    daily_meal_break_threshold_minutes: number;
    daily_meal_break_min_minutes:       number;
    /** V8_SPLIT_SHIFT_SPREAD — net span of a split-shift day (ICC cl 39.2). */
    split_shift_spread_limit_minutes:   number;
    /** V8_CASUAL_SECURITY_SPREAD — gross span of a casual Security two-shift day (ICC Sch 3 §5.3(g)). */
    casual_security_spread_limit_minutes: number;
    /** V8_CASUAL_SECURITY_ENGAGEMENT — the floor for each engagement of that day (ICC Sch 3 §5.3(g)). */
    casual_security_min_engagement_minutes: number;
    /** V8_MAX_DAILY_ENGAGEMENTS — separate engagements a casual may work in a day (ICC cl 35.4(f)). */
    casual_max_daily_engagements: number;
    /** V8_SPLIT_SHIFT — the largest gap that still makes a split shift (ICC cl 39.4). */
    split_shift_max_gap_minutes: number;

    /** V8_STUDENT_VISA_LIMIT — hours allowed in any `student_visa_window_days`. */
    student_visa_fortnightly_limit: number;
    student_visa_window_days:       number;

    /** V8_FT_DAYS_OFF — paired days off (ICC cl 35.1(e)). WARNING-only, opt-in. */
    enforce_ft_days_off: boolean;
    /** Days in a "pair" of consecutive days off. */
    ft_days_off_pair_length_days: number;
    /** Below this many observed days, an "on average per week" claim is not evaluable. */
    ft_days_off_min_window_days: number;

    /** The rule set's citation for each rule id, copied onto every hit. */
    citations: Readonly<Record<string, string>>;
    /** Per-branch citations (`citation_variants`) for rules with branch-specific clauses. */
    citationVariants?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    /** Whether each rule id is enabled in the governing merged rule set (omitted = true). */
    enabledRules?: Readonly<Record<string, boolean>>;
    /** Configured enforcement tier for each rule id (omitted = rule's default tier). */
    ruleTiers?: Readonly<Record<string, RuleTier>>;
    /** Layer & decided_by provenance for each rule id from the merged rule set. */
    ruleMeta?: Readonly<Record<string, { layer?: ComplianceDecisionLayer | null; decided_by?: string | null }>>;
    /** FT_ONE_SHIFT_PER_DAY — maximum shifts per day for full-time staff (Step 6 / flag #47). */
    ft_max_shifts_per_day?: number;
    /**
     * Phase 4 kinds: each rule's params when the set enables it, null when it
     * does not. Kept whole rather than flattened, because these kinds are read
     * by one evaluator each and carry anchors (week start, period start) that
     * have no meaning apart from their rule.
     */
    extended?: Readonly<V8ExtendedParams>;
    /** Facts about the request rather than the rules: who consented, when, and where. */
    context?: Readonly<V8RequestContext>;
}

export type V8ExtendedRuleId =
    | 'V8_OVERTIME_CAP'
    | 'V8_WEEKLY_REST'
    | 'V8_CONTINUOUS_CONTRACT'
    | 'V8_NIGHT_MEAL_BREAK'
    | 'V8_WEEKEND_DAYS_CAP'
    | 'V8_ROSTER_CHANGE_NOTICE'
    | 'V8_CONSECUTIVE_DAYS';

export type V8ExtendedParams = { [K in V8ExtendedRuleId]: RuleParamsMap[K] | null };

/** What a consent lets a consent-gated rule allow (public.compliance_consents.kind). */
export type ConsentKind =
    | 'overtime'
    | 'work_on_rest_day'
    | 'weekend_over_cap'
    | 'extra_consecutive_day'
    | 'shorter_rest_gap'
    | 'short_notice_change';

/**
 * A recorded consent. It covers a shift when it names the shift, or when the
 * shift's date falls in [from, to] (either end open). A withdrawn consent still
 * covers shifts dated before the day it was withdrawn: withdrawal looks forward.
 */
export interface V8Consent {
    id:            string;
    kind:          ConsentKind;
    from?:         string | null;
    to?:           string | null;
    shift_ids?:    readonly string[] | null;
    withdrawn_at?: string | null;
}

export interface V8RequestContext {
    /** When the change is being made (ISO instant). Notice rules run only when it is given. */
    proposedAt?:         string;
    /** The change is an emergency, recorded with a reason by the caller. */
    emergency?:          boolean;
    /** The venue's IANA timezone, for comparing a shift's wall-clock start with proposedAt. */
    timezone?:           string | null;
    consentsByEmployee?: Readonly<Record<string, readonly V8Consent[]>>;
}

/** A violation detected by a V8 rule */
export interface V8Hit {
    rule_id:         string;
    rule_name:       string;
    status:          V8Status;
    summary:         string;
    details:         string;
    /** The governing rule set's citation for this rule (e.g. "ICC EBA cl 40.1"). */
    citation?:       string;
    /** Which compliance layer decided this rule (platform / statute / agreement / policy). */
    layer?:          ComplianceDecisionLayer;
    /** Rule set code and version that decided this rule (e.g. "icc_sydney_ea_2025@v1"). */
    decided_by?:     string;
    affected_shifts: V8ShiftId[];
    blocking:        boolean;
    calculation?:    Record<string, any>;
}

/** Final output from the V8 engine */
export interface V8Result {
    passed:             boolean;
    overall_status:     V8Status;
    hits:               V8Hit[];
    solve_time_ms:      number;
    evaluated_shifts:   number;
}

/** Context provided to every V8 rule evaluator */
export interface V8RuleContext {
    employee:          V8Employee;
    shifts:            V8Shift[];         // Combined existing + proposed
    candidate_shift?:  V8Shift;           // The shift being added/assigned (if any)
    config:            V8Config;
    reference_date:    string;            // YYYY-MM-DD
}

export type V8RuleEvaluator = (ctx: V8RuleContext) => V8Hit[];
