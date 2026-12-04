import type { ComplianceDecisionLayer } from '../registry/param-schemas';
import type { RuleTier } from '../registry/types';

/**
 * Shift Shape Compliance — Type Contract
 *
 * "Shape" rules are the EBA constraints that depend ONLY on the shift itself:
 * its length, its breaks, the day it falls on, and which employment type it is
 * targeted at. They are intentionally employee-free.
 *
 * This is the distinction that makes the layer worth having. The V8 engine's
 * contract is `evaluate(employee, shifts[])` — every rule there is scoped to a
 * person. But whether a shift is 90 minutes long, or lacks a meal break, or is
 * a 3-hour shift flagged for a full-timer, is wrong *before anyone is assigned
 * to it*. Routing those checks through an employee-shaped API meant they could
 * not run at all on an unassigned shift, which is exactly how a roster full of
 * 7.5h full-time days went unnoticed.
 *
 * Consequence: shape rules run at shift CREATION, not at assignment/bid/swap
 * time. Once a shift's shape is valid it stays valid regardless of who fills it,
 * so re-checking downstream is duplicate work.
 *
 * WHERE THEY ARE ENFORCED. Deciding is not enforcing, and for a while this
 * module was only decided-with, never enforced-by: the Add Shift modal and the
 * demand synthesiser were its only two callers, so every other way of making a
 * shift wrote straight past it. There are now two enforcement points, both
 * chosen because nothing reaches the database around them:
 *
 *   - `rosters/api/shift-shape-gate.ts`, called from `shiftsCommands.createShift`
 *     and `.updateShift` — the funnel every client-side write already passes
 *     through.
 *   - `templates/model/templateShape.ts`, called when a template is saved,
 *     because `apply_template_to_date_range_v2` stamps shifts SERVER-side and
 *     the client never holds those rows. Validating the mould is what makes
 *     checking each casting unnecessary.
 *   - the same module again from `useApplyTemplate`, for the two rules a mould
 *     cannot answer. `SHAPE_MIN_ENGAGEMENT_PH` and the Sunday tier of
 *     `SHAPE_MIN_ENGAGEMENT` need a DATE, and a template carries at most a
 *     day-of-week — so those are checked against the range being applied.
 *
 * NET LENGTH IS THE UNIVERSAL MEASURE (locked 2026-08-15)
 * ------------------------------------------------------
 * Every duration in this module is NET: gross span minus the unpaid meal break.
 * Previously the modal measured net while V8's `minEngagementRule` and
 * `maxDailyHoursRule` measured gross, so a 07:00–10:00 shift with a 30m unpaid
 * break was blocked by the form (2.5h) and passed by the engine (3.0h). Net is
 * the defensible reading of cl 12 — minimum *engagement* is paid engagement —
 * and it is now the only reading in the codebase.
 */

/**
 * Which employment type a shift is targeted at. Mirrors
 * `shifts.target_employment_type` — three values, not four.
 *
 * Flexible part-time is NOT a member. It is expressed as `'PT'` plus
 * `target_requires_flexible`, which is how the column, the DB CHECK
 * (`NOT target_requires_flexible OR target_employment_type = 'PT'`), the solver's
 * `normalize_employment_type()` and `TargetEmploymentType` all model it. A
 * fourth enum member here would be a value the database cannot store and the
 * solver would collapse anyway.
 */
export type ShapeEmploymentTarget = 'FT' | 'PT' | 'Casual';

/**
 * `INCOMPLETE` means the shift has no evaluable shape yet — a time is missing or
 * half-typed. It is NOT a pass and NOT a failure, and it carries no hits.
 *
 * This distinction is load-bearing. Without it, an empty `end_time` parses to 0
 * minutes, which against an 06:00 start looks like a cross-midnight shift and
 * reports an 18-hour spread, a missing meal break and two rest-pause breaches —
 * every one of them about a field the user had not filled in yet. Rules only
 * describe a shift that exists.
 */
type ShapeStatus = 'PASS' | 'WARNING' | 'BLOCKING' | 'INCOMPLETE';

/**
 * Every rule id this layer can emit.
 *
 * A union rather than `string` because the ids are now an API: callers waive
 * named rules through `exemptRules`, and a typo in a waiver is silent — it
 * would leave the rule enforced and the caller believing it was not, or the
 * reverse once the name is fixed. The compiler is the only thing that catches
 * that, and it can only do so if the names are a type.
 *
 * Kept in emission order so this list can be diffed against `evaluate.ts`
 * top-to-bottom; `shape-rule-ids.test.ts` asserts the two agree.
 */
type ShapeRuleId =
    | 'SHAPE_VALID_RANGE'
    | 'SHAPE_BREAK_EXCEEDS_SHIFT'
    | 'SHAPE_BREAK_WINDOW'
    | 'SHAPE_SPREAD_GUARDRAIL'
    | 'SHAPE_MAX_DURATION'
    | 'SHAPE_MIN_ENGAGEMENT_PH'
    | 'SHAPE_FT_MIN_DAY'
    | 'SHAPE_MIN_ENGAGEMENT'
    | 'SHAPE_MEAL_BREAK'
    | 'SHAPE_MEAL_BREAK_CEILING'
    | 'SHAPE_MEAL_BREAK_TIMING'
    | 'SHAPE_REST_PAUSE_INCREMENT'
    | 'SHAPE_REST_PAUSE_1'
    | 'SHAPE_REST_PAUSE_2'
    | 'SHAPE_SECURITY_PAID_BREAK';

/**
 * The rules that need a DATE, and therefore cannot be decided when a shift's
 * date is unknown or is about to change.
 *
 * cl 56.2 is the whole of `SHAPE_MIN_ENGAGEMENT_PH`. `SHAPE_MIN_ENGAGEMENT`
 * only becomes date-dependent through its Sunday tier — on any other day it is
 * decidable from the shift alone — but a caller cannot waive half a rule, so
 * the whole id is listed and the distinction is left to the evaluator.
 *
 * This is the set the template AUTHORING gate is blind to, that the database
 * CHECK backstop deliberately omits, and that the day-typed trigger added on
 * 2026-08-19 exists to carry.
 */
export const DAY_TYPED_SHAPE_RULES: readonly ShapeRuleId[] = Object.freeze([
    'SHAPE_MIN_ENGAGEMENT_PH',
    'SHAPE_MIN_ENGAGEMENT',
]);

/** A hit is only ever raised on an evaluable shift, so it cannot be INCOMPLETE. */
type ShapeHitStatus = 'WARNING' | 'BLOCKING';

/**
 * A shape finding. Structurally compatible with `V8Hit` so the existing
 * compliance rule-card UI renders it with no new plumbing.
 */
export interface ShapeHit {
    rule_id:     ShapeRuleId;
    rule_name:   string;
    status:      ShapeHitStatus;
    /** Short line for inline form feedback. */
    summary:     string;
    /** Full explanation including the EBA clause. */
    details:     string;
    /** The governing rule set's citation for this rule (e.g. "ICC EBA cl 36.1"). */
    citation?:   string;
    /** Which compliance layer decided this rule (platform / statute / agreement / policy). */
    layer?:      ComplianceDecisionLayer;
    /** Rule set code and version that decided this rule (e.g. "icc_sydney_ea_2025@v1"). */
    decided_by?: string;
    blocking:    boolean;
    /** The form field this finding should attach to, when there is one. */
    field?:      ShapeField;
    /**
     * A concrete one-click remedy, present only when the required value is
     * unambiguous. Computed here rather than in the form because the rule is
     * the only thing that knows what "compliant" means — two render layers
     * (drawer + sheet) consume this, and neither should re-derive it.
     */
    fix?:        ShapeFix;
    calculation?: Record<string, unknown>;
}

type ShapeField =
    | 'start_time' | 'end_time'
    | 'break_start' | 'break_end'
    | 'unpaid_break_minutes' | 'paid_break_minutes'
    | 'target_employment_type';

interface ShapeFix {
    /**
     * Never the meal break: WHEN it is taken is the manager's call (user
     * decision 2026-10-25), so the meal-break rules state the requirement and
     * offer no one-click value.
     */
    field: 'end_time' | 'paid_break_minutes';
    /** `HH:mm` for `end_time`, minutes for the break fields. The minimum that complies. */
    value: string | number;
    /** Button text — says exactly what will happen. e.g. "Extend to 16:36". */
    label: string;
    /**
     * Every lawful value, when the clause permits a RANGE rather than one number.
     * cl 36.1 allows any meal break from 30 to 60 minutes, so offering only "30m"
     * would present a floor as though it were the answer. Absent when the required
     * value is singular.
     */
    options?: Array<{ value: number; label: string }>;
}

export interface ScheduledBreakItem {
    sno?: number;
    /** HH:mm */
    start: string;
    /** HH:mm */
    end: string;
    /** Optional precomputed duration in minutes (derived from start..end across midnight). */
    duration?: number;
}

/** Everything the shape layer needs. Deliberately no employee, no async, no DB. */
export interface ShapeInput {
    /** YYYY-MM-DD. Used only to derive Sunday / public-holiday day typing. */
    shift_date:            string;
    /** HH:mm */
    start_time:            string;
    /** HH:mm */
    end_time:              string;
    /**
     * The minutes deducted from the shift: the meal-break window's length, or 0
     * where the meal break is paid (security). Validated against the window by
     * SHAPE_BREAK_WINDOW, not re-derived, so a caller that sends a stale total
     * is told rather than silently corrected.
     */
    unpaid_break_minutes?: number;
    /** The paid rest pauses (cl 37) ONLY. The meal break is the window. */
    paid_break_minutes?:   number;
    /**
     * The meal break's start and end, `HH:mm`, resolved against `start_time`
     * across midnight. Pay reads where it falls (cl 43 night hours, cl 41 day
     * loadings) and cl 36.2 reads how long was worked either side of it.
     */
    break_start?:          string | null;
    break_end?:            string | null;
    /**
     * Ordered list of scheduled break windows (`[{ sno, start, end, duration }]`).
     * Supports multiple dispersed breaks on longer shifts, resolved across midnight.
     * When omitted or empty, falls back to `[break_start, break_end]`.
     */
    unpaid_breaks?:        ScheduledBreakItem[] | null;
    is_training?:          boolean;
    /** Mandatory on the shifts table; drives which minimum applies. */
    target_employment_type: ShapeEmploymentTarget;
    /**
     * Narrows a `'PT'` target to flexible part-time. The second axis of the
     * employment model, not a decoration: cl 12.3(e) gives plain part-time a
     * flat three-hour minimum with NO exceptions, while the two-hour training
     * and four-hour Sunday concessions belong only to flexible part-time
     * (cl 12.4(c)) and casual (cl 12.5(c)). Without this flag the layer cannot
     * tell the two apart and grants PT concessions it is not owed.
     */
    target_requires_flexible?: boolean;
    /**
     * True when the shift is a Security role under EBA Schedule 3.
     *
     * Schedule 3 §1.1 makes it prevail over the Agreement wherever they
     * conflict, and it conflicts here: security meal breaks are PAID —
     * §3.2(a) for full-time security, §5.3(a) and (c) for part-time and casual
     * event security, both on the basis that the member stays available to
     * respond. So for security, net length equals gross: the meal-break window
     * is still required, but nothing is deducted for it.
     */
    is_security?: boolean;
    /**
     * Pre-computed day typing. When omitted, the evaluator derives both from
     * `shift_date` via the shared holiday calendar. Callers that already know
     * (the solver, batch paths) can pass them to skip the lookup.
     */
    is_sunday?:            boolean;
    is_public_holiday?:    boolean;
    /** Public-holiday jurisdiction for `shift_date` (e.g. 'AU-NSW', 'AU-QLD-BNE'). */
    jurisdiction?:         string;
    /** Salaried employee (outside the EBA per cl 2.2). */
    is_salaried?:          boolean;
    pay_basis?:            string | null;
}

export interface ShapeResult {
    /**
     * True when the shift is evaluable AND no BLOCKING hit was raised.
     * An INCOMPLETE shift is never `passed` — there is nothing to pass yet.
     */
    passed:      boolean;
    /** Convenience inverse of `passed`, for gate expressions that read better positively. */
    blocking:    boolean;
    status:      ShapeStatus;
    hits:        ShapeHit[];
    /** Net minutes (gross span − unpaid break). The measure every rule used. */
    net_minutes: number;
}

/**
 * Shape-rule configuration, built from the organization's compliance rule set
 * by `shapeConfigFromRuleSet`. Every field is required and there is no default:
 * ICC's values live only in `registry/icc-seed.ts`. The clause references below
 * are ICC's, where each value came from.
 */
export interface ShapeConfig {
    /** cl 35.1(c) — full-time daily ordinary floor. 7.6h. */
    ft_min_ordinary_day_minutes: number;
    /** Maximum net length of a single shift. 12h (pay_rate_card_loadings.ordinary_daily_cap_hours). */
    max_shift_minutes:           number;
    /** Maximum paid length of a single Security shift. 12h (pay_rate_card_loadings.security_ordinary_cap_hours). */
    security_max_shift_minutes?: number;
    /**
     * HOUSE POLICY — maximum gross span of a single engagement, breaks
     * included. 12h. Advisory, not blocking.
     *
     * This used to cite cl 39.2 and block. It should not have. The clause reads
     * "Where SPLIT SHIFTS are worked, the total spread of hours over which work
     * is performed cannot exceed 12 hours EXCLUDING meal and rest breaks" — it
     * is scoped to split shifts, which cl 39.1 and cl 7.14 confine to PT and
     * FPT, and it is expressed NET. Applied to every shift and measured gross,
     * it blocked an 06:00–19:00 shift carrying a 1h unpaid break: twelve hours
     * worked, lawful under cl 35.1(d), refused by the form.
     *
     * The underlying concern is real — a 13-hour tether is a 13-hour day however
     * it is paid — so the check survives as a warning under its own name. The
     * genuine cl 39.2 test needs BOTH halves of a split shift and therefore
     * belongs in the labour layer, not here.
     */
    max_spread_minutes:          number;
    /**
     * cl 56.2 — minimum engagement on a public holiday, for EVERY Team Member.
     * 4h. Independent of cl 12's per-type tiers — which is why it is its own
     * value and its own rule rather than another row in that table.
     */
    public_holiday_min_engagement_minutes: number;
    /** cl 12.3(e) / 12.4(c) / 12.5(c) — standard-day minimum engagement. 3h (180m). */
    min_engagement_minutes:          number;
    /** cl 12.4(c)(iii) / 12.5(c)(ii) — Sunday minimum engagement for FPT / Casual. 4h (240m). */
    min_engagement_sunday_minutes:   number;
    /** cl 12.4(c)(i) / 12.5(c)(i) — non-event-day training minimum engagement for FPT / Casual. 2h (120m). */
    min_engagement_training_minutes: number;
    /**
     * cl 36.1 — net length above which an unpaid meal break is required. 5h.
     *
     * The clause is a single flat rule: "A Team Member who works for more than
     * five (5) hours on any one day shall be entitled to an unpaid meal break of
     * not less than thirty (30) minutes and not more than sixty (60) minutes."
     * There is no second break and no longer-shift tier anywhere in cl 36 — a
     * 12-hour shift owes exactly the same 30–60 minutes as a 5½-hour one.
     */
    meal_break_threshold_minutes: number;
    /** cl 36.1 — minimum meal break. 30m. Any meal break, not only a required one. */
    meal_break_min_minutes:      number;
    /** cl 36.1 — maximum meal break. 60m. */
    meal_break_max_minutes:      number;
    /**
     * cl 36.2 — the longest stretch worked without a meal break that the
     * Employer "will endeavour" to avoid. 5h. A different provision from the
     * cl 36.1 threshold that happens to share its number: 36.1 says whether a
     * break is owed, 36.2 says where it should fall.
     */
    meal_break_latest_minutes:   number;
    /** cl 37.1 — net length at which the first paid rest pause is due. 4h. */
    rest_pause_1_threshold_minutes: number;
    /** cl 37.2 — net length at which the second paid rest pause is due. 8h. */
    rest_pause_2_threshold_minutes: number;
    /** cl 37 — each paid rest pause is 15m. */
    rest_pause_minutes:          number;
    /** cl 37.2 — paid rest pauses owed in total once the second threshold is reached. 30m. */
    rest_pause_2_total_minutes:  number;
    /** cl 37 — paid rest pauses are entered in multiples of this. 15m. */
    rest_pause_increment_minutes: number;
    /** cl 36.1 — unpaid breaks are rostered in multiples of this. 15m. */
    break_window_increment_minutes: number;
    /** Sch 3 §3.2(a) — the longest meal break for full-time Security. 30m. */
    ft_security_meal_break_max_minutes: number;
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
}

