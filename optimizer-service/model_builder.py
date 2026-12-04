"""
CP-SAT Model Builder - Production Grade (v8.1)

Key improvements over v2:
  A) Candidate Filtering      - only create x[e,s] for eligible pairs
                                 reduces variable count from O(ExS) to O(6xS)
  B) Pre-Sequence Elimination - remove pairs violating rest-gap before building model
  C) Greedy Hint              - fast heuristic warm-starts the solver (-80% solve time)
  D) Shift Density Reduction  - identical-shift pools use capacity constraints
  E) Debug Metrics            - variables, constraints, coverage_rate, eligible_pairs
  F) Time-Coupled Capacity    - global pool caps across overlapping time slots
  G) Contract Utilization     - FT/PT minimum-hour guarantees + overtime penalty
  H) Shift Continuity         - reward keeping same employees across adjacent slots

Hard Constraints (HC):
  HC-1  Coverage        - every shift assigned exactly once (or marked uncovered)
  HC-2  Overlap         - no employee assigned two overlapping shifts
  HC-3  Rest Gap        - minimum downtime between shifts
  HC-4  Weekly Hours    - employee total minutes <= contracted max
  HC-5  Eligibility     - role + skill + license match (filtered at variable creation)
  HC-6  Time Capacity   - across overlapping shifts, type-pool usage <= pool size
  HC-7  Min Contract    - FT/PT employees must hit minimum contracted hours

Note: HC-2 (overlap) and HC-3 (rest gap) are enforced by this planning optimizer
to ensure that any proposed assignment set is feasible before being passed 
to the autoscheduler for final commitment.

Soft Constraints (objective):
  SC-1  Preference matching   (-$5 discount per preferred slot)
  SC-3  Uncovered penalty     (+$10,000 x priority per uncovered shift)
  SC-4  Fairness              (casuals only: +$0.05 x minutes off opportunity-adjusted share)
  SC-5  Overtime penalty      (+150% rate for hours beyond contract)
  SC-6  Shift Continuity      (-$2.00 bonus for same employee on adjacent shifts)

Preprocessing pipeline:
  load -> compute_eligibility -> pre_eliminate_rest_sequences -> build_variables
       -> add_constraints -> greedy_hint -> solve
"""

from __future__ import annotations
import datetime
import logging
import math
import time
from dataclasses import dataclass, field, replace
from typing import Any, Optional

from ortools.sat.python import cp_model

logger = logging.getLogger(__name__)

# =============================================================================
# INPUT / OUTPUT DATA TYPES
# =============================================================================

# The solver compares `employment_type` against a small canonical set
# {'FT','PT','Casual'} at several sites (28-day/152h ordinary-hours cap,
# consecutive-days streak, fairness over-coefficient, target-mix matching).
# The wire, however, sends LONG forms ('Full-Time','Part-Time','Casual') from
# the TS controller (see auto-scheduler.controller.ts). If the two drift, the
# FT/PT constraints silently never attach — a class of bug this file already
# warned about ("collapsed unassignable pools when employment_type strings
# drifted"). Normalize ONCE, at the dataclass boundary, so every comparison
# site sees canonical values regardless of wire form.
_EMPLOYMENT_TYPE_ALIASES = {
    # -> 'FT'
    'ft': 'FT', 'full-time': 'FT', 'full_time': 'FT', 'fulltime': 'FT',
    'full time': 'FT', 'full': 'FT',
    # -> 'PT'
    'pt': 'PT', 'part-time': 'PT', 'part_time': 'PT', 'parttime': 'PT',
    'part time': 'PT', 'part': 'PT',
    'flexible part-time': 'PT', 'flexible part_time': 'PT',
    'flexible parttime': 'PT', 'flexible part time': 'PT',
    # -> 'Casual'
    'casual': 'Casual',
}


def normalize_employment_type(value: Optional[str]) -> str:
    """Canonicalize any wire form of employment_type to the solver's set
    {'FT','PT','Casual'}. Case-insensitive and whitespace-stripped.

    None / empty / unrecognized values fall back to 'Casual' — matching the
    existing EmployeeInput default and the safest legal posture (Casuals carry
    no FT/PT ordinary-hours contract floor).
    """
    if not value:
        return 'Casual'
    key = str(value).strip().lower()
    return _EMPLOYMENT_TYPE_ALIASES.get(key, 'Casual')


# What the ABSENCE of a declared availability slot means for this employee.
# The two answers are opposites, and applying the wrong one silently deletes
# people from the roster:
#
#   OPT_IN  (casuals) — availability is an OFFER. No slot means "I did not
#           offer this time", so it means UNAVAILABLE. This is the existing
#           behaviour and stays the default.
#
#   OPT_OUT (FT/PT)   — availability is an EXCEPTION LEDGER. These employees
#           carry a contract obligation the solver is charged 100,000/minute
#           for failing to meet (HC-7), so "no data" cannot mean "cannot work".
#           Absence means AVAILABLE; unavailability has to be stated positively
#           via `unavailable_dates` (approved leave) or a HARD entry in
#           `availability_overrides`.
#
# THIS IS THE GUARD, not the feature. Once an ordinary-hours envelope is
# materialised into `availability_slots` for permanents, those slots do the
# real constraining — but a generator that silently stops running would then
# take the entire permanent workforce out of every roster, which is exactly the
# failure mode this default prevents. Production reached that state without a
# generator at all: all 17 FT carry seeded availability rules written in one
# transaction, five of them a 2-hour weekly window, so under OPT_IN containment
# they are eligible for nothing while still owed 38h/week.
_AVAILABILITY_MODE_ALIASES = {
    'opt_in': 'OPT_IN', 'opt-in': 'OPT_IN', 'optin': 'OPT_IN', 'in': 'OPT_IN',
    'opt_out': 'OPT_OUT', 'opt-out': 'OPT_OUT', 'optout': 'OPT_OUT', 'out': 'OPT_OUT',
}


def normalize_availability_mode(value: Optional[str]) -> str:
    """Canonicalize any wire form of availability_mode to {'OPT_IN','OPT_OUT'}.

    None / empty / unrecognized fall back to 'OPT_IN' — the stricter reading,
    and the one every existing caller and test already relies on. An older
    client that does not send the field therefore behaves exactly as before.
    """
    if not value:
        return 'OPT_IN'
    key = str(value).strip().lower()
    return _AVAILABILITY_MODE_ALIASES.get(key, 'OPT_IN')


# Dedicated employment-mode partitions for the Autoscheduler (5 EBA modes +
# legacy None/'ALL' mixed mode for backward compatibility).
SCHEDULER_MODES = ('FT_STANDARD', 'FT_SECURITY', 'PT', 'FPT', 'CASUAL')
_SCHEDULER_MODE_ALIASES = {
    'ft_standard': 'FT_STANDARD',
    'ft-standard': 'FT_STANDARD',
    'ft_security': 'FT_SECURITY',
    'ft-security': 'FT_SECURITY',
    'pt': 'PT',
    'fpt': 'FPT',
    'casual': 'CASUAL',
}


def normalize_scheduler_mode(value: Optional[str]) -> Optional[str]:
    """Canonicalize scheduler_mode to SCHEDULER_MODES or None (mixed/legacy).

    None, '', and 'ALL' map to None so existing mixed-pool callers/tests keep
    identical behaviour. Unknown non-empty mode tokens raise ValueError so a
    mis-spelled mode fails loudly rather than silently running mixed rules.
    """
    if value is None:
        return None
    key = str(value).strip().lower()
    if not key or key == 'all':
        return None
    if key in _SCHEDULER_MODE_ALIASES:
        return _SCHEDULER_MODE_ALIASES[key]
    raise ValueError(
        f"Invalid scheduler_mode {value!r}; expected one of {SCHEDULER_MODES} or None/'ALL'"
    )


# ---------------------------------------------------------------------------
# COMPLIANCE POLICY
#
# The organization's compliance rule set, as the solver reads it. The
# AutoScheduler resolves the set (`compliance_rule_sets`) and sends these
# values as `ConstraintsReq.compliance_policy`; each field names the rule and
# parameter it comes from (`solverCompliancePolicy` in the controller).
#
# Every default is ICC Sydney EA 2025's. This is the ONE place an ICC number
# survives outside the rule-set seed, and only so that a request without a
# policy (an older frontend, a test) solves as it always did
# (compliance-module-phase-2-plan.md step 6). `solver-threshold-parity.test.ts`
# pins every default to the ICC seed, field by field.
#
# Where they disagree the solver proposes a roster the labour layer then
# rejects, which is invisible until someone reads a solved roster beside a
# compliance panel.
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class OvertimeCapPolicy:
    """V8_OVERTIME_CAP's params (Vietnam Labour Code 2019 Art 107), field for
    field. Overtime is a day's minutes past `normal_daily_minutes`, plus a
    week's normal minutes past `normal_weekly_minutes` (`overtimeByDate`)."""
    normal_daily_minutes: int
    normal_weekly_minutes: int
    max_daily_overtime_minutes: int
    max_daily_total_minutes: int
    max_monthly_overtime_minutes: int
    max_annual_overtime_minutes: int
    week_start_dow: int
    requires_consent: bool


@dataclass(frozen=True)
class WeeklyRestPolicy:
    """V8_WEEKLY_REST's params (VN Art 111; HK EO s 17), field for field."""
    min_rest_minutes: int
    rolling_window: bool
    week_start_dow: int
    continuous_contract_only: bool
    consent_waivable: bool


@dataclass(frozen=True)
class CompliancePolicy:
    # V8_MIN_REST_GAP.multi_hire_min_minutes — the reduced rest gap either side
    # of a multi-hire shift. The standard gap is `ConstraintsReq.min_rest_minutes`.
    multi_hire_min_rest_minutes: int = 480
    # V8_ORD_HOURS_AVG — cl 35.1(a): 38h/week averaged over the work cycle
    # (the employee's declared cycle, else `ord_avg_cycle_weeks`); Sch 3 §3.1:
    # FULL-TIME Security only, an "even time" 8-week cycle averaging 42h/week.
    # Part-time and casual EVENT security (Sch 3 §5) keep the general cycle.
    ord_avg_cycle_weeks: int = 4
    ord_avg_weekly_limit_hours: float = 38.0
    security_ord_avg_cycle_weeks: int = 8
    security_ord_avg_weekly_limit_hours: float = 42.0
    # V8_MAX_DAILY_HOURS — cl 35.1(d)/35.2(d)/35.3(d)/35.4(c), Sch 3: the most
    # anyone may work in a day.
    max_daily_minutes: int = 720
    security_max_daily_minutes: int = 720
    # SHAPE_MAX_DURATION — the longest single shift.
    max_shift_minutes: int = 720
    security_max_shift_minutes: int = 720
    # V8_SPLIT_SHIFT_SPREAD — cl 39.2 / cl 28.4: the split-shift spread,
    # measured EXCLUDING meal AND rest breaks. Part-time and flexible part-time.
    split_shift_spread_minutes: int = 720
    # V8_CASUAL_SECURITY_SPREAD — Sch 3 §5.3(g): the same ceiling for a casual
    # EVENT SECURITY member working two shifts in one day, measured GROSS
    # (§5.3(a) made the meal break paid, so there is nothing to take out).
    casual_security_spread_minutes: int = 720
    # V8_CASUAL_SECURITY_ENGAGEMENT — Sch 3 §5.3(g): each of two same-day
    # engagements at least this long. A flat floor; the §5.3(e) training
    # concession does not survive alongside a second shift.
    casual_security_min_engagement_minutes: int = 180
    # V8_MAX_DAILY_ENGAGEMENTS — cl 35.4(f): engagements a casual may start on one day.
    casual_max_daily_engagements: int = 2
    # V8_SPLIT_SHIFT — cl 39.4: the longest gap that still makes two same-day
    # engagements a SPLIT SHIFT, and so attracts the cl 28.4 allowance.
    split_shift_max_gap_minutes: int = 180
    # V8_DAILY_MEAL_BREAK — cl 36.1: "more than five (5) hours on any one day"
    # entitles a meal break of at least 30 minutes, measured per DAY.
    daily_meal_break_threshold_minutes: int = 300
    daily_meal_break_min_minutes: int = 30
    # SHAPE_FT_MIN_DAY — cl 35.1(c): full-time minimum daily ordinary hours.
    ft_min_day_minutes: int = 456
    # SHAPE_MIN_ENGAGEMENT / SHAPE_MIN_ENGAGEMENT_PH — cl 12.3(e), 12.4(c),
    # 12.5(c), 56.2. Plain part-time has neither the training nor the Sunday tier.
    min_engagement_minutes: int = 180
    min_engagement_sunday_minutes: int = 240
    min_engagement_training_minutes: int = 120
    min_engagement_public_holiday_minutes: int = 240
    # V8_20_IN_28 — cl 35.1(e)/35.2(f)/35.3(h)/35.4(e): at most this many worked
    # days in any rolling window of this many days.
    max_workdays_in_window: int = 20
    workdays_window_days: int = 28
    # V8_STREAK_LIMIT — cl 35.3(g): flexible part-time only.
    max_consecutive_days_flexi_pt: int = 10
    # V8_STUDENT_VISA_LIMIT — visa condition 8105: worked minutes in any rolling
    # window of this many days. An employee's own `visa_limit` overrides it.
    student_visa_max_minutes: int = 2880
    student_visa_window_days: int = 14
    # Sch 3 §5.3(e) — casual EVENT security works at least four hours on ANY
    # day. No rule in the registry carries it, so no rule set does either: it is
    # solver-only, and stricter than the labour layer (things-we-flag).
    casual_event_security_min_engagement_minutes: int = 240
    # Phase 3: per-rule enablement & blocking toggles (from merged rule set).
    # Each defaults to ICC Sydney EA 2025.
    enforce_casual_max_daily_engagements: bool = True
    enforce_20_in_28: bool = True
    enforce_streak_limit: bool = True
    enforce_casual_security_spread: bool = True
    enforce_casual_security_engagement: bool = True
    enforce_daily_meal_break: bool = True
    security_meal_break_paid: bool = True
    enforce_split_shift_spread: bool = True
    enforce_split_shift_gap: bool = True
    split_shift_gap_blocking: bool = False
    enforce_ft_one_shift_per_day: bool = True
    # Phase 4 opt-in kinds. None = the set does not enable the rule as
    # BLOCKING, which is ICC's state, so ICC solves exactly as before. They
    # carry the rule's params whole rather than a default of their own: no
    # number here can be ICC's, because ICC has no such rule.
    overtime_cap: Optional[OvertimeCapPolicy] = None
    weekly_rest: Optional[WeeklyRestPolicy] = None

    def __post_init__(self):
        # The wire sends the nested policies as dicts.
        if isinstance(self.overtime_cap, dict):
            object.__setattr__(self, 'overtime_cap', OvertimeCapPolicy(**self.overtime_cap))
        if isinstance(self.weekly_rest, dict):
            object.__setattr__(self, 'weekly_rest', WeeklyRestPolicy(**self.weekly_rest))

    def daily_cap_minutes(self, is_security: bool = False) -> int:
        """The most anyone may work in a day (mirrors V8 maxDailyHoursRule)."""
        return self.security_max_daily_minutes if is_security else self.max_daily_minutes

    def shift_ceiling_minutes(self, is_security: bool = False) -> int:
        """The longest lawful single shift: the shape limit, and no more than a day's cap."""
        shape = self.security_max_shift_minutes if is_security else self.max_shift_minutes
        return min(shape, self.daily_cap_minutes(is_security))

    def ord_avg_cycle(self, is_ft_security: bool, declared_cycle_weeks: Optional[int]) -> tuple[int, int]:
        """(cycle weeks, ordinary-minute ceiling for the cycle) under cl 35.x(a) / Sch 3 §3.1."""
        if is_ft_security:
            weeks = self.security_ord_avg_cycle_weeks
            return weeks, int(round(weeks * self.security_ord_avg_weekly_limit_hours * 60))
        weeks = max(1, min(4, int(declared_cycle_weeks or self.ord_avg_cycle_weeks)))
        return weeks, int(round(weeks * self.ord_avg_weekly_limit_hours * 60))

    def min_engagement_for(
        self,
        mode: str,
        *,
        is_security: bool = False,
        is_training: bool = False,
        is_sunday: bool = False,
        is_public_holiday: bool = False,
    ) -> int:
        """Minimum engagement in minutes for PT / FPT / CASUAL (mirrors Shape & SQL)."""
        if mode == 'PT':
            return (
                self.min_engagement_public_holiday_minutes
                if is_public_holiday
                else self.min_engagement_minutes
            )
        if mode == 'FPT':
            if is_training:
                return self.min_engagement_training_minutes
            if is_public_holiday:
                return self.min_engagement_public_holiday_minutes
            if is_sunday:
                return self.min_engagement_sunday_minutes
            return self.min_engagement_minutes
        # CASUAL
        if is_security:
            return self.casual_event_security_min_engagement_minutes
        if is_training:
            return self.min_engagement_training_minutes
        if is_public_holiday:
            return self.min_engagement_public_holiday_minutes
        if is_sunday:
            return self.min_engagement_sunday_minutes
        return self.min_engagement_minutes


ICC_COMPLIANCE = CompliancePolicy()

# cl 35.1(e) — guardrail penalty (cents) per missing pair of consecutive days
# off per whole week for non-Security Full-Time staff (V8_FT_DAYS_OFF / SC-13).
FT_PAIRED_RDO_PENALTY_CENTS = 25_000


def net_shift_minutes(
    shift,
    is_security: bool = False,
    *,
    security_meal_break_paid: bool = True,
) -> int:
    """Net paid/worked minutes of `shift`.

    Non-Security meal breaks (`unpaid_break_minutes`) are unpaid and excluded
    from worked hours (matching V8 `maxDailyHoursRule`, `ordinaryHoursAvgRule`,
    `studentVisaRule`, and `SHAPE_FT_MIN_DAY`). When `security_meal_break_paid`
    is True (SHAPE_SECURITY_PAID_BREAK enabled), Security meal breaks are paid
    so the full duration is counted; when False (e.g. BCEC Security MOA (d)),
    unpaid breaks are deducted for Security too.
    """
    dur = int(getattr(shift, 'duration_minutes', 0) or 0)
    if is_security and security_meal_break_paid:
        return max(0, dur)
    unpaid = int(getattr(shift, 'unpaid_break_minutes', 0) or 0)
    return max(0, dur - unpaid)



# EBA cl 12.5(b): a Casual's `hourly_rate` is ALREADY loaded with the 25%
# casual loading. cl 41.1/41.2/41.3 publish the casual Saturday/Sunday/Public
# Holiday rates as flat percentages (150% / 175% / 275%) of the ORDINARY
# (de-loaded) rate — those percentages already include the casual loading, they
# are not the loaded rate multiplied again by the permanent percentage.
@dataclass(frozen=True)
class PricingPolicy:
    """The organization's rate card numbers the solver prices with
    (`pay_rate_card_loadings`, sent as `ConstraintsReq.pricing_policy`). Every
    default is ICC Sydney EA 2025's, so a request without a policy prices
    exactly as the solver always did. Structure (precedence, the cl 41.4
    maximum, the cl 43 conclusion-day rule) stays in code; numbers are the card's.
    Compliance thresholds are not pay numbers: they arrive in CompliancePolicy."""
    casual_loading: float = 0.25           # cl 12.5(b)
    saturday_loading: float = 0.25         # cl 41
    sunday_loading: float = 0.50
    public_holiday_loading: float = 1.50
    night_loading_mon_thu: float = 0.20    # cl 43, by the day the shift concludes
    night_loading_fri: float = 0.25
    night_loading_sat_sun: float = 0.50
    overtime_first_hours: float = 3.0      # cl 42.2
    overtime_first_multiplier: float = 1.5
    overtime_after_multiplier: float = 2.0

    @property
    def casual_multiplier(self) -> float:
        return 1.0 + self.casual_loading

    def penalty_multiplier(self, day: str, casual: bool) -> float:
        """Multiplier on the ORDINARY (de-loaded) rate for a cl 41 penalty day.
        The casual percentages include the casual loading (150% = 125% + 25%)."""
        loading = {'public_holiday': self.public_holiday_loading, 'sunday': self.sunday_loading,
                   'saturday': self.saturday_loading}[day]
        return (self.casual_multiplier if casual else 1.0) + loading

    def night_fraction(self, conclusion_weekday: int, casual: bool) -> float:
        """cl 43 fraction over the ordinary rate (casual: including the casual loading)."""
        night = (self.night_loading_mon_thu if conclusion_weekday <= 3
                 else self.night_loading_fri if conclusion_weekday == 4
                 else self.night_loading_sat_sun)
        return night + (self.casual_loading if casual else 0.0)

    @property
    def overtime_tier1_minutes(self) -> int:
        return int(round(self.overtime_first_hours * 60))

    @property
    def overtime_tier1_surcharge(self) -> float:
        return self.overtime_first_multiplier - 1.0

    @property
    def overtime_tier2_surcharge(self) -> float:
        return self.overtime_after_multiplier - 1.0


ICC_PRICING = PricingPolicy()
# Kept for readers of the casual loading; the policy is what prices.
CASUAL_LOADING = ICC_PRICING.casual_multiplier


def _penalty_day(shift: 'ShiftInput') -> Optional[str]:
    """Which cl 41 penalty day (if any) applies to this shift. Precedence:
    Public Holiday > Sunday > Saturday (cl 41.4 — loadings don't stack)."""
    if shift.is_public_holiday:
        return 'public_holiday'
    if shift.is_sunday:
        return 'sunday'
    if shift.is_saturday:
        return 'saturday'
    return None


def _penalty_adjusted_rate(hourly_rate: float, employment_type: str, shift: 'ShiftInput',
                           policy: PricingPolicy = ICC_PRICING) -> float:
    """Apply the EBA cl 41.1/41.2/41.3 Saturday/Sunday/Public-Holiday loading to
    an employee's hourly rate for `shift`.

    Casuals: de-load `hourly_rate` (÷ CASUAL_LOADING) before applying the
    Agreement's own flat casual percentage — multiplying the already-loaded
    rate by the PERMANENT percentage double-counts the casual loading and
    overstates the true EBA cost by several percent (audit finding #1: this
    previously biased the solver's cost ranking against casuals on weekends
    and public holidays relative to their real, cheaper EBA rate).
    FT/PT: the permanent percentage applies directly to the ordinary rate.
    """
    day = _penalty_day(shift)
    if day is None:
        return hourly_rate
    if employment_type == 'Casual':
        return (hourly_rate / policy.casual_multiplier) * policy.penalty_multiplier(day, casual=True)
    return hourly_rate * policy.penalty_multiplier(day, casual=False)


# EBA cl 43.1/43.2 — night-shift allowance (22:00-06:00), keyed to the day
# the shift CONCLUDES, not the day it started (compliance audit finding —
# 2026-08-02: this clause was entirely absent from the solver's cost
# objective; only Track A, the TS cost engine, priced it). The stated casual
# percentages already include the 25% casual loading (cl 43.2's own
# wording), so — mirroring the TS engine's ordinaryRate*(baseMult +
# nightLoadOverBase) reconstruction — the allowance fraction is applied to
# the DE-LOADED ordinary rate for casuals and the plain rate for FT/PT.
# Weekday keys are Python's date.weekday() (Mon=0 .. Sun=6).


def _night_minutes(shift: 'ShiftInput') -> int:
    """Minutes of `shift` overlapping the cl 43 night window (22:00-06:00),
    including the following day's 00:00-06:00 for an overnight shift. Mirrors
    the TS cost engine's fastNightMinutes — a pure function of the shift's
    own start/end time-of-day, no date or solver dependency."""
    sh, sm = (int(x) for x in shift.start_time.split(':')[:2])
    eh, em = (int(x) for x in shift.end_time.split(':')[:2])
    start_rel = sh * 60 + sm
    end_rel = eh * 60 + em
    if end_rel <= start_rel:
        end_rel += 1440  # overnight

    def _overlap(s1: int, e1: int, s2: int, e2: int) -> int:
        return max(0, min(e1, e2) - max(s1, s2))

    return (
        _overlap(start_rel, end_rel, 0, 360)       # 00:00-06:00
        + _overlap(start_rel, end_rel, 1320, 1440)   # 22:00-24:00
        + _overlap(start_rel, end_rel, 1440, 1800)   # next day 00:00-06:00
        + _overlap(start_rel, end_rel, 2760, 2880)   # next day 22:00-24:00 (rare)
    )


def _conclusion_weekday(shift: 'ShiftInput') -> int:
    """0=Monday..6=Sunday — the day the shift's span CONCLUDES. cl 43.1/43.2
    key the night rate off this day, not the day work started."""
    y, m, d = (int(x) for x in shift.shift_date.split('-'))
    date = datetime.date(y, m, d)
    sh, sm = (int(x) for x in shift.start_time.split(':')[:2])
    eh, em = (int(x) for x in shift.end_time.split(':')[:2])
    if (eh * 60 + em) <= (sh * 60 + sm):
        date = date + datetime.timedelta(days=1)
    return date.weekday()


def _night_allowance_rate(hourly_rate: float, employment_type: str, conclusion_weekday: int,
                          policy: PricingPolicy = ICC_PRICING) -> float:
    """Absolute $/hr rate for a night-shift hour (cl 43), inclusive of
    ordinary pay — comparable directly against `_penalty_adjusted_rate`."""
    if employment_type == 'Casual':
        ordinary = hourly_rate / policy.casual_multiplier
        return ordinary * (1 + policy.night_fraction(conclusion_weekday, casual=True))
    return hourly_rate * (1 + policy.night_fraction(conclusion_weekday, casual=False))


def _assignment_cost_cents_with_night(
    hourly_rate: float,
    employment_type: str,
    shift: 'ShiftInput',
    is_security: bool = False,
    policy: PricingPolicy = ICC_PRICING,
) -> int:
    """Labour cost in cents for the FULL shift: cl 41.1-41.3 Sat/Sun/PH
    loading applies to every paid minute, and the cl 43 night allowance
    additionally applies — as a MAX, not cumulative (cl 41.4) — to whichever
    paid portion of the shift falls in the 22:00-06:00 window. Unpaid meal
    breaks (cl 36.1) are excluded via `net_shift_minutes`; Security meal breaks
    (Sch 3 §3.2(a)) remain paid. Shared by `_assignment_cost_cents` and SC-1.
    """
    paid_min = net_shift_minutes(shift, is_security)
    if paid_min <= 0 or shift.duration_minutes <= 0:
        return 0
    # EBA Schedule 3 §4.1(b) / Schedule 2 §2: Full-Time Security Team Members
    # receive an all-in annualised hourly rate that absorbs Saturday/Sunday/PH
    # penalty rates (cl 41) and night-shift allowances (cl 43) on rostered hours.
    # Part-Time & Casual Event Security (Sch 3 §5.2-5.3) retain cl 41 / cl 43.
    if is_security and employment_type == 'FT':
        return int(round((paid_min / 60.0) * hourly_rate * 100))
    weekend_rate = _penalty_adjusted_rate(hourly_rate, employment_type, shift, policy)
    night_min = _night_minutes(shift)
    if night_min <= 0:
        return int(round((paid_min / 60.0) * weekend_rate * 100))

    scale = paid_min / float(shift.duration_minutes)
    paid_night_min = night_min * scale
    paid_non_night_min = max(0.0, paid_min - paid_night_min)
    night_rate = _night_allowance_rate(hourly_rate, employment_type, _conclusion_weekday(shift), policy)
    effective_night_rate = max(weekend_rate, night_rate)
    return int(round(
        (paid_non_night_min / 60.0) * weekend_rate * 100
        + (paid_night_min / 60.0) * effective_night_rate * 100
    ))


@dataclass
class ShiftInput:
    id: str
    shift_date: str
    start_time: str
    end_time: str
    duration_minutes: int
    role_id: Optional[str] = None
    required_skill_ids: list[str] = field(default_factory=list)
    required_license_ids: list[str] = field(default_factory=list)
    priority: int = 1
    unpaid_break_minutes: int = 0
    # cl 39.2 measures the split-shift spread "excluding meal AND REST breaks",
    # so HC-9 needs the paid pause allotment as well as the unpaid meal break.
    # Without it the solver measures a longer spread than the labour layer does
    # and refuses pairings V8 would accept.
    paid_break_minutes: int = 0
    is_sunday: bool = False
    is_saturday: bool = False
    is_public_holiday: bool = False
    # The day AFTER shift_date is a public holiday: fairness counts the minutes
    # past midnight as PH work, exactly as the DB ledger does.
    is_public_holiday_next_day: bool = False
    shift_type: str = 'NORMAL'  # 'NORMAL' or 'MULTI_HIRE'
    # WHICH JOB this shift belongs to — see `_slot_in_scope`. None is unscoped
    # and matches every slot, which is what every caller sent before scoping.
    sub_department_id: Optional[str] = None
    level: int = 0
    target_employment_type: Optional[str] = None
    # Narrows a 'PT' target to FLEXIBLE part-timers. This cannot be expressed by
    # `target_employment_type` alone: `normalize_employment_type()` deliberately
    # collapses 'Flexible Part-Time' onto 'PT', so a token-only target would
    # match every part-timer. SC-1 compares the (type, is_flexible) TUPLE.
    target_requires_flexible: bool = False
    is_training: bool = False

    def __post_init__(self):
        # Normalize the target so the SC-1 employment-isolation comparison
        # (emp.employment_type != shift.target_employment_type) works no matter
        # which wire form arrives. Leave None as None (no target = no penalty).
        if self.target_employment_type is not None:
            self.target_employment_type = normalize_employment_type(
                self.target_employment_type
            )
        # A flexible requirement is only meaningful against a PT target — mirrors
        # shifts_target_flexible_requires_pt_check. Normalizing here means SC-1
        # never has to re-check the pairing, and an inconsistent wire payload
        # degrades to the plain PT target instead of silently penalizing everyone.
        if self.target_employment_type != 'PT':
            self.target_requires_flexible = False
        # Server-side weekday derivation (EBA cl 41.1/41.2 — Sat ×1.25, Sun ×1.5).
        # Both flags are derivable from `shift_date` alone, so derive them here
        # rather than trusting the wire: audit F-01 found that `is_sunday` was
        # declared on the wire model and read by `_penalty_day` and
        # `undesirable_shift_ids`, but NO client ever set it — so every Sunday
        # was silently priced at the ordinary rate and excluded from the SC-10 /
        # SC-11 fairness terms. Deriving here makes the dataclass self-sufficient
        # so no future client can disable award pricing by omission.
        #
        # `is_public_holiday` CANNOT be derived (no holiday calendar in this
        # service — the jurisdiction lives in the TS layer's `date-holidays`
        # instance), so it remains a client-supplied wire flag. See the
        # schema-contract test that pins the TS producer.
        #
        # An explicit True from the wire is preserved; a parse failure leaves the
        # supplied value untouched.
        if self.shift_date and not (self.is_saturday and self.is_sunday):
            try:
                y, m, d = map(int, str(self.shift_date)[:10].split('-'))
                weekday = datetime.date(y, m, d).weekday()
                if not self.is_saturday:
                    self.is_saturday = weekday == 5
                if not self.is_sunday:
                    self.is_sunday = weekday == 6
            except (ValueError, TypeError):
                pass


@dataclass
class ExistingShiftInput:
    """A shift already committed to an employee (cannot be reassigned by the
    optimizer). Used as a fixed constraint when proposing new assignments."""
    id: str
    shift_date: str
    start_time: str
    end_time: str
    duration_minutes: int
    # Unpaid break minutes carried from the wire boundary. Used by
    # `_calculate_effective_minutes` for fatigue scoring; if missing the
    # solver under-counts circadian-weighted load.
    unpaid_break_minutes: int = 0
    start_abs: int = 0
    end_abs: int = 0
    paid_break_minutes: int = 0


@dataclass
class AvailabilityOverrideInput:
    """A time window that blocks or discourages assignment.

    WHY THIS IS A DATACLASS AND NOT A 3-TUPLE. It used to be
    `(start_time, end_time, severity)`, and every consumer resolved those times
    against `shift.shift_date` — so an entry meant "this clock window on EVERY
    day of the horizon". There was no way to say "this window on the 4th of
    March", which makes the whole channel unable to express the two things it
    is most obviously for: a dated one-off exception, and leave that has been
    requested but not yet approved.

    Nothing populated the field, so reshaping it broke no caller. `date = None`
    keeps the old recurring meaning, and a bare 3-tuple is still accepted on the
    wire and coerced here.

    SEVERITY:
      HARD       — pre-filter block; the employee is ineligible for any shift
                   overlapping this window. Same tier as approved leave.
      SOFT       — 5000c objective penalty. The solver routes around it unless
                   coverage is worth more.
      PREFERENCE — 1000c. A nudge.
    """
    start_time: str
    end_time: str
    severity: str = 'SOFT'
    # YYYY-MM-DD, or None for "every day in the horizon".
    date: Optional[str] = None

    def __post_init__(self):
        self.severity = (self.severity or 'SOFT').strip().upper()
        if self.severity not in ('HARD', 'SOFT', 'PREFERENCE'):
            # An unrecognised severity must not silently become a HARD block.
            self.severity = 'SOFT'


def _coerce_override(value) -> AvailabilityOverrideInput:
    """Accept the dataclass, a mapping, or the legacy `(start, end, severity)`
    tuple. The tuple form carries no date and so keeps its every-day meaning."""
    if isinstance(value, AvailabilityOverrideInput):
        return value
    if isinstance(value, dict):
        return AvailabilityOverrideInput(
            start_time=value.get('start_time') or value.get('start'),
            end_time=value.get('end_time') or value.get('end'),
            severity=value.get('severity', 'SOFT'),
            date=value.get('date'),
        )
    seq = list(value)
    return AvailabilityOverrideInput(
        start_time=seq[0],
        end_time=seq[1],
        severity=seq[2] if len(seq) > 2 else 'SOFT',
        date=seq[3] if len(seq) > 3 else None,
    )


def override_applies_on(ov: AvailabilityOverrideInput, shift_date: str) -> bool:
    """Does this override bear on a shift starting on `shift_date`?"""
    return ov.date is None or ov.date == shift_date


def override_blocks_shift(ov: AvailabilityOverrideInput, shift: 'ShiftInput') -> bool:
    """Does this override OVERLAP the shift? Overlap, not containment — an
    override says "not during this", so clipping any part of it counts.

    Times are anchored to the override's own date when it has one, so a dated
    entry lines up with the calendar rather than sliding onto whatever day the
    shift happens to start.
    """
    if not override_applies_on(ov, shift.shift_date):
        return False
    s0, s1 = shift_window(shift)
    anchor = ov.date or shift.shift_date
    a0 = _time_to_abs_minutes(anchor, ov.start_time)
    a1 = _time_to_abs_minutes(anchor, ov.end_time)
    if a1 <= a0:
        a1 += 1440  # cross-midnight window
    return s0 < a1 and a0 < s1


@dataclass
class AvailabilitySlotInput:
    """A declared availability window for an employee on a given date.

    All times are local 'HH:MM' or 'HH:MM:SS'. When `has_availability_data`
    is true on the parent EmployeeInput, slots are *hard*: a shift must be
    fully covered by at least one slot for the employee to be eligible.
    """
    slot_date: str
    start_time: str
    end_time: str
    # WHICH JOB this was declared for. None means every job the employee holds.
    sub_department_id: Optional[str] = None


@dataclass
class EmployeeInput:
    id: str
    name: str
    role_id: Optional[str] = None
    contracted_role_ids: list[str] = field(default_factory=list)
    employment_type: str = 'Casual'
    hourly_rate: float = 25.0
    max_weekly_minutes: int = 2400
    # Minimum contracted weekly minutes. FT employees MUST be assigned at
    # least this many minutes. Solver will pay overtime penalty above this.
    # Set to 0 for Casuals (no contract obligation).
    min_contract_minutes: int = 0
    contract_weekly_minutes: int = 2280 # Default 38h
    skill_ids: list[str] = field(default_factory=list)
    license_ids: list[str] = field(default_factory=list)
    preferred_shift_ids: list[str] = field(default_factory=list)
    unavailable_dates: list[str] = field(default_factory=list)
    # Severity-based availability (dates or intervals)
    # [ (start, end, severity) ] where severity is 'HARD', 'SOFT', or 'PREFERENCE'
    availability_overrides: list[AvailabilityOverrideInput] = field(default_factory=list)
    level: int = 0
    is_flexible: bool = False
    is_student: bool = False
    # The employee's own visa limit in minutes; None ⇒ the rule set's
    # `CompliancePolicy.student_visa_max_minutes`.
    visa_limit: Optional[int] = None
    # ICC EBA cl 35.x(a) / 12.2(b) — the DECLARED ordinary-hours work cycle and
    # the Monday it is counted from. The clause offers 38h/1wk, 76h/2wk,
    # 114h/3wk OR 152h/4wk; the engagement declares which. Defaults mirror
    # hr.user_contracts so an omitted field reproduces the old hardcoded
    # 4-week behaviour exactly rather than silently tightening anyone.
    ordinary_hours_cycle_weeks: int = 4
    ordinary_hours_cycle_anchor: str = '2024-01-01'
    # EBA Schedule 3 — Security. Sch 3 §1.1 makes the schedule PREVAIL over the
    # Agreement wherever they conflict, and §3.1 conflicts with cl 35 directly:
    # full-time Security work an "even time" 8-week cycle averaging 42h/week
    # (38 ordinary + 4 reasonable additional), not 38h/week over 4 weeks.
    #
    # This flag was set by the controller and thrown away here for as long as
    # the field went undeclared. It sat in the TS schema-contract test's
    # BROWSER_ONLY_FIELDS beside is_apprentice/is_trainee/is_sws under a comment
    # explaining that the solver has no apprentice/trainee/SWS WAGE model — true
    # of those, but is_security_role is not a wage carrier. It is a CONSTRAINT
    # discriminator, and withholding it meant the solver evaluated full-time
    # Security against the general envelope, under-utilised them by 4h/week, and
    # could never produce the roster V8 would have accepted.
    is_security_role: bool = False


    initial_fatigue_score: float = 0.0
    # Prior-week circadian load in EFFECTIVE MINUTES — the same unit SC-7
    # accumulates and bands at 1200/1800, computed by the TS layer with the
    # identical interval weights (`effectiveMinutes` in fatigue.ts).
    #
    # Supersedes `initial_fatigue_score * 60` (audit F-07). That conversion
    # claimed "1 fatigue unit ~= 60 effective minutes", but the TS score comes
    # off a convex -76*ln(1-h/38) curve, so the mapping overstated by ~2.2x at a
    # day shift (14.3 -> 858 vs a true 390) and worsened with load. A single
    # prior night shift injected 1560 minutes, already past the amber threshold;
    # at the old 60-unit clamp it injected 3600, past CRITICAL — which made both
    # band terms affine in the decision sum and gave that employee a flat
    # $50/effective-minute marginal cost. A soft penalty acting as a hard
    # exclusion, on an input that was itself overstated.
    #
    # None = not supplied (older client) -> fall back to the legacy conversion.
    initial_effective_minutes: Optional[float] = None
    # Casual fairness ledger: confidence-weighted debt in HOURS (actual −
    # opportunity-adjusted expected) keyed by FAIRNESS_METRICS. Positive =
    # above expected share (bias away); negative = owed (bias toward). Read
    # only for Casual employees (`_casual_debts`). Consumed by SC-11/SC-11b.
    # MUST be a declared field — otherwise it is dropped at the
    # Pydantic/dataclass wire boundary and SC-11 silently no-ops.
    fairness_debts: dict = field(default_factory=dict)
    # Dates in the horizon an `overtime` / `work_on_rest_day` consent covers
    # (public.compliance_consents, resolved by the controller). D5: without a
    # consent on a date, the solver plans no overtime on it.
    overtime_consent_dates: list[str] = field(default_factory=list)
    rest_day_consent_dates: list[str] = field(default_factory=list)
    # Pinned/already-committed shifts for this employee. The optimizer treats
    # these as immutable: it will not propose any shift that overlaps or
    # violates the rest gap against them, and it counts their minutes
    # against max_weekly_minutes.
    existing_shifts: list[ExistingShiftInput] = field(default_factory=list)
    # Declared availability windows in the optimization range. Hard filter
    # applies only when `has_availability_data` is true (see employee_eligible).
    availability_slots: list[AvailabilitySlotInput] = field(default_factory=list)
    has_availability_data: bool = False
    # 'OPT_IN' (casual) or 'OPT_OUT' (FT/PT) — what an ABSENT slot means for
    # this employee. See `normalize_availability_mode` and HC-5d below.
    # Defaults to the strict reading so an older client is unaffected.
    availability_mode: str = 'OPT_IN'
    # CONTRACT ORDINARY-HOURS ENVELOPE (HC-5e). When this contract may be
    # rostered at all — the span-of-hours question, answered by the CONTRACT
    # rather than declared by the employee.
    #
    # Why it must live here and not only in `availability_slots`: an FT carries
    # no slots at all (their availability is implicit), so the envelope is the
    # ONLY thing that can bound them, and without it "available by contract"
    # silently means available 24/7 on all seven days. A part-timer's envelope is
    # additionally materialized into slots by
    # `sm_materialize_contract_envelope`, which is belt-and-braces, not the
    # mechanism.
    #
    # 'HH:MM' / 'HH:MM:SS', or None for UNRESTRICTED — which is every contract in
    # production until one is explicitly opted in. BOTH ends are required for the
    # envelope to bind; one end alone is treated as unrestricted rather than as a
    # bound with no opposite edge (the DB CHECK `user_contracts_ordinary_span_valid`
    # rejects that shape, and this keeps a client that somehow sends it harmless).
    ordinary_span_start: Optional[str] = None
    ordinary_span_end: Optional[str] = None
    # ISO weekdays (1=Mon .. 7=Sun) the span applies on. None/empty = all seven.
    # NOT the days-off pattern: cl 35.1(e) paired days off and the 20-in-28 cap
    # are separate rules, and an envelope reading "06:00-18:00, seven days" is
    # correct for someone rostered only five of them.
    ordinary_days: list[int] = field(default_factory=list)

    def __post_init__(self):
        # Canonicalize the wire form ('Full-Time'/'Part-Time'/'Casual') to the
        # solver's set ('FT'/'PT'/'Casual'). Without this, the FT/PT ordinary-
        # hours 28-day/152h cap (a Tier-0 legal constraint) never attaches
        # because 'Full-Time' != 'FT'. Both `_build_employee` copies in
        # ortools_runner.py construct EmployeeInput(**...) via the constructor,
        # so this single point covers the main and audit paths.
        self.employment_type = normalize_employment_type(self.employment_type)
        # Same reasoning, same boundary: normalize once here so HC-5d compares
        # against canonical values whatever wire form arrived.
        self.availability_mode = normalize_availability_mode(self.availability_mode)
        # Accept the legacy 3-tuple / mapping wire forms — see `_coerce_override`.
        self.availability_overrides = [
            _coerce_override(o) for o in (self.availability_overrides or [])
        ]


@dataclass
class OptimizerConstraints:
    min_rest_minutes: int = 600
    enforce_role_match: bool = True
    enforce_skill_match: bool = True
    allow_partial: bool = True
    relax_constraints: bool = False
    # When True, declared availability is a HARD constraint AND "unset = unavailable":
    # an employee is eligible for a shift ONLY if it is fully contained within a
    # declared availability slot, so an employee with NO slots is unavailable for
    # every shift and the solver can never place a shift outside a declared block
    # (any such roster is infeasible). Default False preserves the legacy
    # "no records on file = universally available" behaviour for callers/tests that
    # don't send availability. The live auto-scheduler sends True.
    enforce_availability: bool = False
    # cl 28.4 split-shift allowance in CENTS for the roster's date, resolved by
    # the caller from its effective-dated rate schedule. 0 = not priced, which
    # leaves the objective unchanged rather than inventing a rate.
    #
    # Declared BOTH here and on ConstraintsReq: the wire model is filtered
    # through `__dataclass_fields__` on the way in, so a field missing from
    # either side is dropped without an error.
    split_shift_allowance_cents: int = 0
    # Dedicated employment-mode partition ('FT_STANDARD', 'FT_SECURITY', 'PT',
    # 'FPT', 'CASUAL', or None for legacy mixed runs). Declared BOTH here and on
    # ConstraintsReq so it crosses the Pydantic → dataclass wire boundary intact.
    scheduler_mode: Optional[str] = None
    # The organization's rate-card loadings (PricingPolicy). Arrives as a dict
    # from the wire (or None = ICC Sydney EA 2025). Declared BOTH here and on
    # ConstraintsReq, like every wire field.
    pricing_policy: Any = None
    # The organization's compliance rule set (CompliancePolicy). Arrives as a
    # dict from the wire (or None = ICC Sydney EA 2025). Declared BOTH here and
    # on ConstraintsReq, like every wire field.
    compliance_policy: Any = None

    def __post_init__(self):
        self.scheduler_mode = normalize_scheduler_mode(self.scheduler_mode)
        if not isinstance(self.pricing_policy, PricingPolicy):
            self.pricing_policy = PricingPolicy(**(self.pricing_policy or {}))
        if not isinstance(self.compliance_policy, CompliancePolicy):
            self.compliance_policy = CompliancePolicy(**(self.compliance_policy or {}))


@dataclass
class StrategyInput:
    fatigue_weight: int = 50
    fairness_weight: int = 50
    cost_weight: int = 50
    coverage_weight: int = 100


def _strategy_mult(weight: int) -> float:
    # Symmetric exponential: 0% -> 0.5x, 50% -> 1.0x, 100% -> 2.0x.
    # Lets operators halve a term as well as double it (Gap 6 audit fix).
    return 2.0 ** ((weight - 50) / 50.0)


@dataclass
class SolverParameters:
    max_time_seconds: float = 30.0
    num_workers: int = 8
    enable_greedy_hint: bool = True
    log_search: bool = False
    # B4 — when true, build_and_solve() also computes Pareto "what-if"
    # alternatives (cheapest / most-balanced) for the trade-off explorer UI.
    # Off by default so the normal solve path is never slowed.
    compute_alternatives: bool = False
    # Month-long rosters: solve each ISO week in sequence, pinning each week's
    # assignments as existing_shifts for later weeks. One monolithic month-long
    # model is large enough that the lexicographic solver spends its whole budget
    # on tier-1 (coverage) and time-starves the fairness/cost tiers. Each weekly
    # subproblem is ~1/n the size, so every tier solves to optimality — much
    # better fairness/cost — while pinning preserves ALL cross-week guarantees
    # (rest-gap, 28-day/14-day caps, daily spread, min-contract) and cumulative
    # fairness (the workload accumulator counts existing minutes). Off by
    # default; auto-skipped (falls back to monolithic) when <2 ISO weeks.
    decompose_by_week: bool = False


@dataclass
class OptimizerInput:
    shifts: list[ShiftInput]
    employees: list[EmployeeInput]
    constraints: OptimizerConstraints = field(default_factory=OptimizerConstraints)
    strategy: StrategyInput = field(default_factory=StrategyInput)
    solver_params: SolverParameters = field(default_factory=SolverParameters)
    # Forbidden (employee_id, shift_id) pairs — dropped from the eligibility map
    # so the solver will not propose them. Drives the controller's compliance-
    # repair loop: a pair the TS compliance engine rejected is excluded, so the
    # re-solve assigns that shift to a DIFFERENT compliant employee (or leaves it
    # uncovered). Empty in the normal first solve.
    excluded_pairs: list[tuple[str, str]] = field(default_factory=list)


@dataclass
class AssignmentProposal:
    shift_id: str
    employee_id: str
    employment_type: str
    cost: float
    # B5 — per-assignment explainability ("why this person"). Optional so older
    # callers/tests are unaffected. Keys: cheapest_eligible (bool), cost_rank
    # (1=cheapest of the eligible pool), eligible_count, fairness_debt (sum of
    # the employee's positive ledger debts), qual_gap (emp.level - shift.level).
    rationale: Optional[dict] = None


@dataclass
class OptimizerDebugMetrics:
    raw_pairs: int               # E x S before filtering
    eligible_pairs: int          # After eligibility filter
    rest_eliminated_pairs: int   # Further removed by rest-gap pre-filter
    final_variables: int         # Actual CP-SAT bool vars created
    num_constraints: int
    greedy_hint_applied: bool
    preprocess_ms: float
    solve_ms: float


@dataclass
class OptimizerOutput:
    status: str
    assignments: list[AssignmentProposal]
    unassigned_shift_ids: list[str]
    objective_value: float
    best_objective_bound: float
    proven_optimal: bool
    metrics: OptimizerDebugMetrics
    objective_breakdown: Optional[dict[str, int]] = None
    # B3/B5 — single-mode transparency payload for the UI.
    tier_values: Optional[dict[str, float]] = None        # per-tier objective optima
    pillars: Optional[dict] = None                         # coverage/cost/fairness/fatigue scorecard
    binding_constraints: Optional[list[dict]] = None       # why shifts were left uncovered
    # B4 — Pareto "what-if" alternatives (each: {key,label,pillars}).
    alternatives: Optional[list[dict]] = None


# =============================================================================
# TIME UTILITIES
# =============================================================================

def _time_to_abs_minutes(date: str, time_str: str) -> int:
    """Convert YYYY-MM-DD HH:MM to absolute minutes (stable epoch for scheduling)."""
    y, m, d = map(int, date.split('-'))
    parts = time_str.split(':')
    h = int(parts[0])
    mi = int(parts[1])
    day_num = (
        (y - 1970) * 365
        + (y - 1970) // 4
        + [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][m - 1]
        + (d - 1)
    )
    return day_num * 1440 + h * 60 + mi


def shift_window(s) -> tuple[int, int]:
    """Return (start_min, end_min) - handles overnight shifts correctly.

    Accepts any object with shift_date/start_time/end_time string attributes
    (ShiftInput or ExistingShiftInput).
    """
    parts = s.start_time.split(':')
    sh, sm = int(parts[0]), int(parts[1])
    parts_e = s.end_time.split(':')
    eh, em = int(parts_e[0]), int(parts_e[1])
    start_abs = _time_to_abs_minutes(s.shift_date, s.start_time)
    day_base  = start_abs - (sh * 60 + sm)
    end_abs   = day_base + eh * 60 + em
    if end_abs <= start_abs:
        end_abs += 1440  # Overnight: end is next calendar day
    return start_abs, end_abs


def minutes_on_day(s, day_abs_start: int) -> int:
    """Returns the number of minutes a shift falls on a specific calendar day."""
    s0, s1 = shift_window(s)
    day_abs_end = day_abs_start + 1440
    # Intersection
    overlap_start = max(s0, day_abs_start)
    overlap_end = min(s1, day_abs_end)
    if overlap_start < overlap_end:
        return overlap_end - overlap_start
    return 0


# =============================================================================
# CASUAL FAIRNESS — shared with the DB engine (`fairness_category_minutes`)
# =============================================================================

FAIRNESS_METRICS = (
    'total_hours', 'saturday_hours', 'sunday_hours',
    'public_holiday_hours', 'night_hours', 'overtime_hours',
)
# SC-11, ¢ per (debt-hour × shift-hour): the old per-SHIFT coefficients (EBA
# cl 41 Sat:Sun:PH = 1:2:6, night 300) divided by REFERENCE_SHIFT_HOURS², so an
# 8h shift against an 8h debt costs what one shift against one shift did.
REFERENCE_SHIFT_HOURS = 8
SC11_COEFF_PER_HOUR2 = {
    'saturday_hours': 200 / REFERENCE_SHIFT_HOURS ** 2,
    'sunday_hours': 400 / REFERENCE_SHIFT_HOURS ** 2,
    'public_holiday_hours': 1200 / REFERENCE_SHIFT_HOURS ** 2,
    'night_hours': 300 / REFERENCE_SHIFT_HOURS ** 2,
}
_SC11_CATEGORY = {
    'saturday_hours': 'saturday', 'sunday_hours': 'sunday',
    'public_holiday_hours': 'public_holiday', 'night_hours': 'night',
}
SC11B_TOTAL_HOURS_COEFF = 2.0     # ¢ per (debt-hour × shift-hour)
SC11B_OVERTIME_HOURS_COEFF = 3.0  # ¢ per (debt-hour × shift-hour) = old 0.05/min × 60


def _category_minutes(shift) -> dict[str, float]:
    """Net minutes of `shift` in each fairness category.

    Wall-clock split of [start, end) (end <= start ⇒ next day) by local date;
    night = 22:00–06:00. Every category is scaled by net/gross, net being
    `duration_minutes` (the gross span the client sends) minus the unpaid break
    — the same net hours the DB ledger bills. `undesirable` is the union of
    Sat, Sun, PH and night, so an hour that is both Sunday and night counts once.
    """
    d0 = datetime.date.fromisoformat(shift.shift_date)

    def _at(day: datetime.date, hhmm: str) -> datetime.datetime:
        h, m = (int(x) for x in hhmm.split(':')[:2])
        return datetime.datetime.combine(day, datetime.time(0, 0)) + datetime.timedelta(hours=h, minutes=m)

    start = _at(d0, shift.start_time)
    end = _at(d0, shift.end_time)
    if end <= start:
        end += datetime.timedelta(days=1)
    gross = (end - start).total_seconds() / 60
    zero = {k: 0.0 for k in ('total', 'saturday', 'sunday', 'public_holiday', 'night', 'undesirable')}
    if gross <= 0:
        return zero

    def _clip(a: datetime.datetime, b: datetime.datetime):
        lo, hi = max(a, start), min(b, end)
        return (lo, hi) if lo < hi else None

    by_cat: dict[str, list] = {'saturday': [], 'sunday': [], 'public_holiday': [], 'night': []}
    for offset in (0, 1):
        day = d0 + datetime.timedelta(days=offset)
        span = _clip(_at(day, '00:00'), _at(day, '00:00') + datetime.timedelta(days=1))
        if span is None:
            continue
        if day.weekday() == 5:
            by_cat['saturday'].append(span)
        elif day.weekday() == 6:
            by_cat['sunday'].append(span)
        if (shift.is_public_holiday if offset == 0
                else getattr(shift, 'is_public_holiday_next_day', False)):
            by_cat['public_holiday'].append(span)
    for offset in (-1, 0, 1):
        n0 = _at(d0 + datetime.timedelta(days=offset), '22:00')
        span = _clip(n0, n0 + datetime.timedelta(hours=8))
        if span is not None:
            by_cat['night'].append(span)

    def _minutes(spans) -> float:
        return sum((b - a).total_seconds() / 60 for a, b in spans)

    merged: list = []
    for a, b in sorted(sp for spans in by_cat.values() for sp in spans):
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))

    net = max(0, shift.duration_minutes - (getattr(shift, 'unpaid_break_minutes', 0) or 0))
    scale = net / gross
    out = {cat: _minutes(spans) * scale for cat, spans in by_cat.items()}
    out['undesirable'] = _minutes(merged) * scale
    out['total'] = float(net)
    return out


def _casual_debts(emp) -> dict[str, float]:
    """The employee's ledger debts, or {} unless they are Casual — fairness is
    casual-only, so FT/PT debts are ignored even if a client sends them."""
    if emp.employment_type != 'Casual':
        return {}
    debts = getattr(emp, 'fairness_debts', {}) or {}
    return {k: float(debts[k]) for k in FAIRNESS_METRICS
            if isinstance(debts.get(k), (int, float)) and math.isfinite(debts[k])}


def shifts_overlap(a, b) -> bool:
    a0, a1 = shift_window(a)
    b0, b1 = shift_window(b)
    return a0 < b1 and b0 < a1


def rest_gap_violated(a, b, min_rest: int) -> bool:
    """True if placing a and b in the same schedule violates the rest gap.

    Rest gap (ICC EBA cl. 40) is a CROSS-DAY provision — "the completion of work
    on the one day and the commencement of work on the next day". Two shifts that
    START on the same calendar day are a split-shift / spread concern (cl. 39 +
    the 12h spread cap), NOT a rest-gap one, so they are never a rest violation
    here. Overlaps are always blocked. (Audit H4 — the solver was refusing legal
    PT/flexi split shifts; this mirrors the V8 auditor's same-start-day rule.)
    """
    if shifts_overlap(a, b):
        return True
    a0, a1 = shift_window(a)
    b0, b1 = shift_window(b)
    if a0 // 1440 == b0 // 1440:
        return False  # same start day — not a rest-gap concern
    if a0 < b0:
        return (b0 - a1) < min_rest
    else:
        return (a0 - b1) < min_rest


def existing_blocks_proposal(
    proposed: ShiftInput,
    existing_list: list[ExistingShiftInput],
    standard_min_rest: int,
    emp: Optional['EmployeeInput'] = None,
    scheduler_mode: Optional[str] = None,
    *,
    policy: CompliancePolicy,
) -> bool:
    """True if any of the employee's existing (pinned) shifts overlaps or
    violates rest-gap or same-day labour rules against the proposed shift.

    The rest gap is `standard_min_rest`, or the policy's multi-hire gap when
    the proposed shift is MULTI_HIRE.
    """
    # FT works at most one shift per day (cl 35.1(e) continuous work + cl 39.1
    # no split shifts + trigger fn_shift_ft_one_per_day). Unconditional in
    # FT_STANDARD / FT_SECURITY modes even when target_employment_type was left None.
    if policy.enforce_ft_one_shift_per_day and (
        scheduler_mode in ('FT_STANDARD', 'FT_SECURITY')
        or getattr(proposed, 'target_employment_type', None) == 'FT'
        or (
            emp is not None
            and emp.employment_type == 'FT'
            and getattr(proposed, 'target_employment_type', None) is not None
        )
    ):
        if any(ex.shift_date == proposed.shift_date for ex in existing_list):
            return True

    for ex in existing_list:
        # Multi-hire logic: if the proposed shift is multi-hire, 
        # the required gap drops to the multi-hire gap.
        required = policy.multi_hire_min_rest_minutes if getattr(proposed, 'shift_type', 'NORMAL') == 'MULTI_HIRE' else standard_min_rest
        if rest_gap_violated(proposed, ex, required):
            return True

        # Same-day checks against pinned existing shifts
        if emp is not None and proposed.shift_date == ex.shift_date:
            s_abs_start, s_abs_end = shift_window(proposed)
            ex_abs_start, ex_abs_end = shift_window(ex)

            # (a) 12h Daily Spread (PT / Casual Security)
            is_split_pop = emp.employment_type == 'PT'
            is_casual_sec = emp.employment_type == 'Casual' and emp.is_security_role
            if is_split_pop or is_casual_sec:
                gross = max(s_abs_end, ex_abs_end) - min(s_abs_start, ex_abs_start)
                if is_split_pop and policy.enforce_split_shift_spread:
                    breaks = (
                        (getattr(proposed, 'unpaid_break_minutes', 0) or 0)
                        + (getattr(proposed, 'paid_break_minutes', 0) or 0)
                        + (getattr(ex, 'unpaid_break_minutes', 0) or 0)
                        + (getattr(ex, 'paid_break_minutes', 0) or 0)
                    )
                    net = max(0, gross - breaks)
                    if net > policy.split_shift_spread_minutes:
                        return True
                elif is_casual_sec and policy.enforce_casual_security_spread:
                    if gross > policy.casual_security_spread_minutes:
                        return True

            # (a2) Retiered split-shift max gap (when V8_SPLIT_SHIFT is BLOCKING)
            if (
                is_split_pop
                and policy.split_shift_gap_blocking
                and getattr(proposed, 'shift_type', 'NORMAL') != 'MULTI_HIRE'
            ):
                gap_split = (
                    max(0, ex_abs_start - s_abs_end)
                    if s_abs_start < ex_abs_start
                    else max(0, s_abs_start - ex_abs_end)
                )
                if gap_split > policy.split_shift_max_gap_minutes:
                    return True

            # (b) Daily Pairing Rules
            def in_shift_break(sh):
                if emp.is_security_role and policy.security_meal_break_paid:
                    return min(getattr(sh, 'paid_break_minutes', 0) or 0, 60)
                return getattr(sh, 'unpaid_break_minutes', 0) or 0

            def worked(sh):
                return max(0, sh.duration_minutes - in_shift_break(sh))

            if is_casual_sec and policy.enforce_casual_security_engagement and (
                worked(proposed) < policy.casual_security_min_engagement_minutes
                or worked(ex) < policy.casual_security_min_engagement_minutes
            ):
                return True

            if policy.enforce_daily_meal_break and worked(proposed) + worked(ex) > policy.daily_meal_break_threshold_minutes:
                if s_abs_start < ex_abs_start:
                    gap = max(0, ex_abs_start - s_abs_end)
                else:
                    gap = max(0, s_abs_start - ex_abs_end)
                longest_break = max(in_shift_break(proposed), in_shift_break(ex), gap)
                if longest_break < policy.daily_meal_break_min_minutes:
                    return True

    # (c) Casual max engagements per day
    if emp is not None and emp.employment_type == 'Casual' and policy.enforce_casual_max_daily_engagements:
        same_day_ex = sum(1 for ex in existing_list if ex.shift_date == proposed.shift_date)
        if same_day_ex >= policy.casual_max_daily_engagements:
            return True

    return False


def _calculate_effective_minutes(s, is_security: bool = False) -> int:
    """Calculates effective duration (weighted by circadian penalties).
    
    Weights (per Award MA000080 fatigue principles):
    - 12am-2am: +25%
    - 2am-6am:  +50% (Danger Zone)
    - 6am-8am:  +25%
    - 10am-4pm: -25% (Daylight Reward)
    - Others:   Standard (1.0)
    """
    start_abs, end_abs = shift_window(s)
    total_mins = end_abs - start_abs
    if total_mins <= 0: return 0
    
    # Define penalty intervals (relative to day start)
    # 0=12am, 120=2am, 360=6am, 480=8am, 600=10am, 960=4pm, 1320=10pm, 1440=12am
    intervals = [
        (0, 120, 1.25),      # 12am-2am
        (120, 360, 1.50),    # 2am-6am
        (360, 480, 1.25),    # 6am-8am
        (480, 600, 1.00),    # 8am-10am
        (600, 960, 0.75),    # 10am-4pm
        (960, 1320, 1.00),   # 4pm-10pm
        (1320, 1440, 1.25),  # 10pm-12am
    ]
    
    # Support overnight by adding next day intervals
    extended_intervals = intervals + [(s + 1440, e + 1440, w) for s, e, w in intervals]
    
    weighted_mins = 0
    day_start = (start_abs // 1440) * 1440
    
    for i_start, i_end, weight in extended_intervals:
        abs_i_start = day_start + i_start
        abs_i_end = day_start + i_end
        
        overlap_start = max(start_abs, abs_i_start)
        overlap_end = min(end_abs, abs_i_end)
        
        if overlap_end > overlap_start:
            weighted_mins += (overlap_end - overlap_start) * weight
            
    # Subtract unpaid break (pro-rated); Security meal breaks are paid (Sch 3 §3.2(a))
    unpaid = 0 if is_security else getattr(s, 'unpaid_break_minutes', 0)
    if unpaid > 0:
        ratio = weighted_mins / total_mins
        weighted_mins -= unpaid * ratio

    return int(round(weighted_mins))


def _iso_week_key(shift_date: str) -> tuple[int, int]:
    """Bucket a shift into its ISO calendar week (Mon-Sun).

    SC-7 fatigue caps (1200/1800 effective minutes) are *weekly* limits, so
    effective minutes must be windowed per ISO week instead of summed across
    the whole optimization horizon (which over a month flagged ~everyone as
    'critical' and pinned the wellbeing score at 0).

    `shift_date` is an ISO `YYYY-MM-DD` string (see ShiftInput / shift_window).
    Returns `(iso_year, iso_week)`.
    """
    return datetime.date.fromisoformat(shift_date).isocalendar()[:2]


# =============================================================================
# ELIGIBILITY CHECK (HC-5)
# =============================================================================

def _slot_covers_shift(slot: AvailabilitySlotInput, s0: int, s1: int) -> bool:
    """Is `[s0, s1)` (absolute minutes, from `shift_window`) FULLY contained in
    this slot? Containment, not overlap — a shift half inside a declared window
    is not a shift the employee said they could work.

    Extracted so the OPT_IN and OPT_OUT branches of HC-5d cannot drift apart on
    the cross-midnight adjustment.
    """
    a0 = _time_to_abs_minutes(slot.slot_date, slot.start_time)
    a1 = _time_to_abs_minutes(slot.slot_date, slot.end_time)
    if a1 <= a0:
        a1 += 1440  # cross-midnight slot
    return a0 <= s0 and a1 >= s1


def _slot_in_scope(slot: AvailabilitySlotInput, shift: ShiftInput) -> bool:
    """Does this declared slot apply to the job this shift belongs to?

    Employment is a property of the CONTRACT, not the person, and one employee
    can hold several — Full-Time in Security, Casual in Set-up and Front of
    House. Availability is declared per job for exactly that reason, so a
    declaration made for Set-up says nothing about whether they can work
    Security, and reading it as if it did is what let one job's declaration
    satisfy another job's shift.

    A solve is NOT scoped to one sub-department — it spans them — so this cannot
    be a filter applied when the slots are fetched. It has to be a per-(slot,
    shift) match at the point of use, which is here.

    Both NULLs are deliberately permissive, and for different reasons:

      * a slot with no sub-department applies to EVERY job the employee holds.
        That is what every row carried before scoping and what a
        department-wide contract still produces;
      * a shift with no sub-department is unscoped, and there is no job to
        match against. Matching everything keeps the pre-scoping behaviour for
        any caller that has not started sending it, which matters because the
        alternative — matching nothing — would silently make every employee
        ineligible for every shift and read as an infeasible model.
    """
    if slot.sub_department_id is None or shift.sub_department_id is None:
        return True
    return slot.sub_department_id == shift.sub_department_id


def envelope_excludes_shift(emp: EmployeeInput, shift: ShiftInput) -> bool:
    """HC-5e: does the contract ordinary-hours envelope put this shift out of
    bounds for this employee?

    False whenever the envelope does not bind — no span configured, or only one
    end of it. That is the state of every contract in production today, so this
    function is a no-op until one is explicitly opted in.

    Two independent tests when it does bind:
      DAY   the shift's ISO weekday must be in `ordinary_days` (empty = all).
      SPAN  the shift must be FULLY CONTAINED in [span_start, span_end) on that
            day — the same containment rule as a declared slot, for the same
            reason: a shift half inside the span is not a shift the contract
            permits.

    The day test uses the shift's OWN date. An overnight shift is anchored to the
    day it starts, matching `shift_window`, so a 22:00-06:00 Friday shift is
    tested against Friday and against a span that `shift_window`'s cross-midnight
    adjustment has already extended past 24:00.
    """
    if not emp.ordinary_span_start or not emp.ordinary_span_end:
        return False

    if emp.ordinary_days:
        iso_weekday = datetime.date.fromisoformat(shift.shift_date).isoweekday()
        if iso_weekday not in emp.ordinary_days:
            return True

    s0, s1 = shift_window(shift)
    e0 = _time_to_abs_minutes(shift.shift_date, emp.ordinary_span_start)
    e1 = _time_to_abs_minutes(shift.shift_date, emp.ordinary_span_end)
    if e1 <= e0:
        e1 += 1440  # span crosses midnight, e.g. 18:00-02:00
    return not (e0 <= s0 and e1 >= s1)


def employee_eligible(
    emp: EmployeeInput,
    shift: ShiftInput,
    c: OptimizerConstraints,
) -> bool:
    # Layer 1 (Mode Isolation):
    # - FT_STANDARD: non-Security Full-Time employees & Full-Time shifts within
    #   EBA cl 35.1(c)-(d) net bounds (7.6h <= net <= 12.0h).
    # - FT_SECURITY: Schedule 3 Full-Time Security employees & Full-Time shifts
    #   within Sch 3 §3.1(a) / §3.2(a) / cl 35.1(c)-(d) paid bounds
    #   (7.6h <= paid <= 12.0h, with 30m meal break paid). Excludes PT Event
    #   Security (Sch 3 §5.2) and Casual Event Security (Sch 3 §5.3).
    policy = c.compliance_policy
    if c.scheduler_mode == 'FT_STANDARD':
        if emp.employment_type != 'FT' or emp.is_flexible or emp.is_security_role:
            return False
        if shift.target_employment_type not in (None, 'FT') or shift.target_requires_flexible:
            return False
        net_mins = net_shift_minutes(shift, is_security=False)
        if net_mins < policy.ft_min_day_minutes or net_mins > policy.shift_ceiling_minutes(False):
            return False
    elif c.scheduler_mode == 'FT_SECURITY':
        if emp.employment_type != 'FT' or emp.is_flexible or not emp.is_security_role:
            return False
        if shift.target_employment_type not in (None, 'FT') or shift.target_requires_flexible:
            return False
        paid_mins = net_shift_minutes(shift, is_security=True, security_meal_break_paid=policy.security_meal_break_paid)
        if paid_mins < policy.ft_min_day_minutes or paid_mins > policy.shift_ceiling_minutes(True):
            return False
    elif c.scheduler_mode == 'PT':
        # Regular / Predetermined Part-Time (cl 12.3, cl 35.2 & Sch 3 §5.2).
        # Includes both Standard PT (`is_security_role=False`, unpaid meal break
        # cl 36.1) and Event Security PT (`is_security_role=True`, paid meal
        # break Sch 3 §5.3(a)). Excludes Flexible Part-Time (`is_flexible=True`,
        # Mode #4 `FPT`), Full-Time, and Casual.
        if emp.employment_type != 'PT' or emp.is_flexible:
            return False
        if shift.target_employment_type not in (None, 'PT') or shift.target_requires_flexible:
            return False
        worked_mins = net_shift_minutes(shift, is_security=emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
        min_req = policy.min_engagement_for(
            'PT', is_security=emp.is_security_role, is_public_holiday=shift.is_public_holiday,
        )
        if worked_mins < min_req or worked_mins > policy.shift_ceiling_minutes(emp.is_security_role):
            return False
    elif c.scheduler_mode == 'FPT':
        # Flexible Part-Time (cl 12.4, cl 35.3 & Sch 3 §5.1-§5.3).
        # Requires PT employment type with is_flexible=True.
        # Accepts Standard FPT (unpaid meal break cl 36.1) and Event Security
        # FPT (paid meal break Sch 3 §5.3(a)).
        # Strictly rejects Regular PT (is_flexible=False), Full-Time, and Casual.
        if emp.employment_type != 'PT' or not emp.is_flexible:
            return False
        # Shifts in scope: explicitly targeted at Flexible PT or untargeted.
        # If explicitly targeted at regular non-flexible PT, reject (belongs to Mode #3).
        if shift.target_employment_type not in (None, 'PT'):
            return False
        if shift.target_employment_type == 'PT' and not shift.target_requires_flexible:
            return False
        worked_mins = net_shift_minutes(shift, is_security=emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
        # cl 12.4(c) minimum engagement tiers (from the compliance policy).
        min_req = policy.min_engagement_for(
            'FPT',
            is_security=emp.is_security_role,
            is_training=shift.is_training,
            is_sunday=shift.is_sunday,
            is_public_holiday=shift.is_public_holiday,
        )
        if worked_mins < min_req or worked_mins > policy.shift_ceiling_minutes(emp.is_security_role):
            return False
    elif c.scheduler_mode == 'CASUAL':
        # Casual Team Members (cl 12.5, cl 35.4 & Sch 3 §5.1-§5.3).
        # Requires Casual employment type.
        # Accepts Standard Casual (unpaid meal break cl 36.1) and Event Security
        # Casual (paid meal break Sch 3 §5.3(a)).
        # Strictly rejects Full-Time, Regular PT, and Flexible PT.
        if emp.employment_type != 'Casual':
            return False
        # Shifts in scope: explicitly targeted at Casual or untargeted (target_employment_type is None).
        # Reject shifts requiring flexible PT or targeted at FT / PT.
        if shift.target_employment_type not in (None, 'Casual') or shift.target_requires_flexible:
            return False
        worked_mins = net_shift_minutes(shift, is_security=emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
        # Minimum engagement tiers (from the compliance policy; Sch 3 §5.3(e) for Event Security).
        min_req = policy.min_engagement_for(
            'CASUAL',
            is_security=emp.is_security_role,
            is_training=shift.is_training,
            is_sunday=shift.is_sunday,
            is_public_holiday=shift.is_public_holiday,
        )
        if worked_mins < min_req or worked_mins > policy.shift_ceiling_minutes(emp.is_security_role):
            return False

    if shift.shift_date in emp.unavailable_dates:
        return False
    if c.enforce_role_match and shift.role_id:
        if shift.role_id not in emp.contracted_role_ids:
            return False
    if c.enforce_skill_match and shift.required_skill_ids:
        if not set(shift.required_skill_ids).issubset(set(emp.skill_ids)):
            return False
    if c.enforce_skill_match and shift.required_license_ids:
        if not set(shift.required_license_ids).issubset(set(emp.license_ids)):
            return False
    # HC-3: Rest Gap / Overlap / Same-day pairing with EXISTING
    if emp.existing_shifts and existing_blocks_proposal(
        shift,
        emp.existing_shifts,
        c.min_rest_minutes,
        emp=emp,
        scheduler_mode=c.scheduler_mode,
        policy=c.compliance_policy,
    ):
        if not c.relax_constraints:
            return False
    


    # DEGENERATE SHIFT GUARD (was: "HC-6 Minimum Engagement Pre-filter")
    #
    # This used to reject any shift under 60 minutes, on the stated grounds that
    # "the proper award-specific min engagement is enforced as a soft penalty
    # inside the V8 compliance engine". Both halves of that are now false, and
    # the second was never quite true.
    #
    #   * Minimum engagement is not a soft penalty and is no longer V8's. It is
    #     a SHAPE rule — decidable from the shift alone — enforced as BLOCKING
    #     at shift creation by `shiftsCommands.createShift` and at template
    #     save. No shift reaching this solver can be below its own minimum.
    #
    #   * 60 minutes is not a number the EBA contains. The real minima are 2h
    #     (training), 3h (standard) and 4h (Sunday / public holiday), and they
    #     vary by employment type. A flat 60 was neither the floor nor a
    #     conservative approximation of it.
    #
    # Worse than being wrong, it failed SILENTLY: filtering here removes the
    # pair before a variable exists, so a short shift is not rejected with a
    # reason — it simply becomes assignable to nobody and returns as uncovered,
    # indistinguishable from a shift with no qualified staff. Leaving a shift
    # uncovered does not cure a minimum-engagement breach; it adds a second
    # problem to the first.
    #
    # What remains is the invariant this check should always have been: a shift
    # with no positive duration cannot be worked by anyone. That is a data
    # defect, not an award judgement.
    if shift.duration_minutes <= 0:
        return False

    # HC-5c: Employment Isolation — HARD again.
    #
    # Fix #8 had made this soft (a 5000c SC-1 penalty), so the solver would place
    # an off-target employee whenever coverage was worth more than $50.
    # `shifts.target_employment_type` is now NOT NULL and enforced as a hard match
    # by the V8 rule V8_EMPLOYMENT_TARGET and by
    # trg_shift_employment_target_2_enforce, so such a proposal would be rejected
    # on write — the solver must not generate one.
    #
    # It belongs HERE rather than as a constraint on the assignment var: this is
    # the single eligibility predicate feeding BOTH variable creation and
    # `compute_greedy_hint`, so the fallback incumbent obeys the same rule and no
    # variable is created for a pair that can never be assigned.
    if shift.target_employment_type:
        # Compare the (type, is_flexible) TUPLE, not the token alone:
        # `normalize_employment_type()` collapses 'Flexible Part-Time' onto 'PT',
        # so a plain string compare would let a Flexible-PT-targeted shift match
        # every part-timer.
        if emp.employment_type != shift.target_employment_type:
            return False
        if shift.target_requires_flexible and not emp.is_flexible:
            return False

    # HARD Availability blocks. Dated entries bear only on their own date; an
    # undated one still means "every day" — see AvailabilityOverrideInput.
    for ov in emp.availability_overrides:
        if ov.severity == 'HARD' and override_blocks_shift(ov, shift):
            return False

    # HC-5e: Contract ordinary-hours envelope.
    #
    # BEFORE HC-5d and independent of `availability_mode`, because it answers a
    # different question. HC-5d asks what the EMPLOYEE declared; this asks what
    # the CONTRACT permits, and a declaration cannot widen a contract. It
    # therefore applies to every population — an FT has no slots for HC-5d to
    # read, so for them this is the only bound there is.
    if envelope_excludes_shift(emp, shift):
        return False

    # HC-5d: Declared availability windows.
    #
    # What an ABSENT slot means depends on `availability_mode` — see
    # `normalize_availability_mode` for why the two populations are opposites.
    if emp.availability_mode == 'OPT_OUT':
        # OPT-OUT (FT/PT). Evaluated PER DATE, not per employee: a declaration
        # on this date constrains this date, and silence on it means available.
        #
        # Per-date rather than per-employee because the envelope these slots
        # will carry is generated, and a generator that covers part of a horizon
        # and stops is a realistic failure. Per-employee semantics ("has any
        # slot anywhere => enforce everywhere") would turn that partial run into
        # a hard block on every uncovered day; per-date confines the damage to
        # falling back to "available", which is the pre-existing state.
        #
        # The safety property this rests on: under OPT_OUT, absence can never
        # express unavailability, so unavailability MUST be stated positively.
        # Approved leave already is — `unavailable_dates`, checked at the top of
        # this function and unaffected by any of this — and non-leave blocks go
        # through `availability_overrides` at HARD severity just above.
        # Scoped as well as dated. A part-timer who narrowed their Set-up
        # availability on a date has said nothing about Security that day, and
        # under OPT_OUT silence means available — so letting the Set-up
        # declaration into this list would turn their narrowing into a block on
        # a job they never spoke about.
        declared_today = [
            slot for slot in emp.availability_slots
            if slot.slot_date == shift.shift_date and _slot_in_scope(slot, shift)
        ]
        if declared_today:
            s0, s1 = shift_window(shift)
            if not any(_slot_covers_shift(slot, s0, s1) for slot in declared_today):
                return False
        return True

    # OPT-IN (casual, and the default for any caller that does not send a mode).
    #
    # Policy (2026-07): when `enforce_availability` is on, availability is a HARD
    # constraint and "unset = unavailable" — an employee is eligible for a shift
    # ONLY if it is fully contained within a declared availability slot, so an
    # employee with NO slots is unavailable for every shift (the solver can never
    # place a shift outside a declared block; such a roster is infeasible).
    #
    # When it is off (legacy default), we fall back to the old rule: only an
    # employee with ANY records on file (`has_availability_data`) is restricted to
    # their slots; one with no records at all is treated as universally available.
    if c.enforce_availability or emp.has_availability_data:
        s0, s1 = shift_window(shift)
        covered = False
        for slot in emp.availability_slots:
            if slot.slot_date != shift.shift_date:
                continue
            # The casual half of the defect: under OPT_IN a slot is what makes
            # an employee eligible at all, so an out-of-scope slot counted here
            # rosters someone onto a job they never declared for.
            if not _slot_in_scope(slot, shift):
                continue
            if _slot_covers_shift(slot, s0, s1):
                covered = True
                break
        if not covered:
            return False
    return True


# =============================================================================
# GREEDY PRE-SOLUTION (solver warm-start)
# =============================================================================

def compute_greedy_hint(
    shifts: list[ShiftInput],
    employees: list[EmployeeInput],
    eligibility_map: dict[str, list[EmployeeInput]],
    rest_eliminated: set[tuple[str, str]],
    scheduler_mode: Optional[str] = None,
    *,
    min_rest: int,
    policy: CompliancePolicy,
) -> dict[tuple[str, str], int]:
    """
    Fast greedy assignment: for each shift (highest priority first),
    assign to the least-loaded eligible employee that doesn't violate rest.

    Returns dict { (emp_id, shift_id): 1|0 } as hints for the solver.
    """
    assigned_shifts: dict[str, list[ShiftInput]] = {e.id: [] for e in employees}
    hints: dict[tuple[str, str], int] = {}

    # Process highest-priority, earliest shifts first
    ordered = sorted(shifts, key=lambda s: (-s.priority, s.shift_date, s.start_time))

    for shift in ordered:
        eligible = eligibility_map.get(shift.id, [])
        best_emp = None
        best_load = float('inf')

        for emp in eligible:
            # Skip pre-eliminated pairs
            if (emp.id, shift.id) in rest_eliminated:
                continue
            # FT 1-shift/day (cl 35.1(e) / cl 39.1 / fn_shift_ft_one_per_day)
            if (
                emp.employment_type == 'FT'
                and (scheduler_mode in ('FT_STANDARD', 'FT_SECURITY') or shift.target_employment_type == 'FT')
                and any(s.shift_date == shift.shift_date for s in assigned_shifts[emp.id])
            ):
                continue
            # Check rest gap against already-assigned shifts AND the
            # employee's existing committed shifts. Without the second
            # check the hint can plant assignments that downstream
            # constraints immediately reject, sabotaging warm-start
            # convergence and causing UNKNOWN time-outs.
            required = policy.multi_hire_min_rest_minutes if (shift.shift_type == 'MULTI_HIRE' or any(s.shift_type == 'MULTI_HIRE' for s in assigned_shifts[emp.id])) else min_rest
            conflict = any(
                rest_gap_violated(existing, shift, required)
                for existing in assigned_shifts[emp.id]
            )
            if conflict:
                continue
            if emp.existing_shifts and existing_blocks_proposal(
                shift,
                emp.existing_shifts,
                required,
                emp=emp,
                scheduler_mode=scheduler_mode,
                policy=policy,
            ):
                continue
            load = sum(net_shift_minutes(s, emp.is_security_role) for s in assigned_shifts[emp.id])
            if load < best_load:
                best_load = load
                best_emp = emp

        if best_emp:
            assigned_shifts[best_emp.id].append(shift)
            hints[(best_emp.id, shift.id)] = 1

    return hints


# =============================================================================
# LAYER 3 PLUGINS (Fatigue & Fairness Guardrails)
# =============================================================================

class FatiguePlugin:
    """SC-7 Safety / Circadian Fatigue Plugin.

    Piecewise-linear weekly circadian bands per ISO calendar week (Mon-Sun):
      - 0..1200 effective mins (20h): $0/min
      - 1200..1800 effective mins (20h-30h): $5/min surcharge (Amber)
      - 1800+ effective mins (30h+): $50/min surcharge (Critical)
    Active across all employment modes (including FT_STANDARD and FT_SECURITY).
    """

    @staticmethod
    def apply(builder: 'ScheduleModelBuilder', emit_term) -> None:
        fatigue_mult = _strategy_mult(builder.data.strategy.fatigue_weight)
        first_horizon_date = min(
            (s.shift_date for s in builder.data.shifts), default=''
        )

        for emp in builder.data.employees:
            eff_terms_by_week: dict[tuple[int, int], list] = {}
            for s in builder.data.shifts:
                if (emp.id, s.id) not in builder._x:
                    continue
                wk = _iso_week_key(s.shift_date)
                eff_terms_by_week.setdefault(wk, []).append(
                    _calculate_effective_minutes(s, is_security=emp.is_security_role) * builder._x[emp.id, s.id]
                )
            if not eff_terms_by_week:
                continue

            init_eff_mins = int(
                emp.initial_effective_minutes
                if emp.initial_effective_minutes is not None
                else emp.initial_fatigue_score * 60
            )
            earliest_week = min(eff_terms_by_week)

            existing_eff_by_week: dict[tuple[int, int], int] = {}
            for es in emp.existing_shifts:
                if first_horizon_date and es.shift_date >= first_horizon_date:
                    wk_es = _iso_week_key(es.shift_date)
                    existing_eff_by_week[wk_es] = (
                        existing_eff_by_week.get(wk_es, 0)
                        + _calculate_effective_minutes(es, is_security=emp.is_security_role)
                    )

            for wk, eff_terms in eff_terms_by_week.items():
                week_init = (
                    (init_eff_mins if wk == earliest_week else 0)
                    + existing_eff_by_week.get(wk, 0)
                )
                tag = f'{emp.id[:6]}_{wk[0] % 100:02d}{wk[1]:02d}'

                eff_total_week = builder.model.NewIntVar(
                    0, builder._eff_ub + week_init, f'eff_{tag}'
                )
                builder.model.Add(
                    eff_total_week == cp_model.LinearExpr.Sum(eff_terms) + week_init
                )

                amber_mins = builder.model.NewIntVar(
                    0, builder._eff_ub + week_init, f'amber_{tag}'
                )
                critical_mins = builder.model.NewIntVar(
                    0, builder._eff_ub + week_init, f'crit_{tag}'
                )
                builder.model.AddMaxEquality(amber_mins, [eff_total_week - 1200, 0])
                builder.model.AddMaxEquality(critical_mins, [eff_total_week - 1800, 0])

                emit_term(int(500 * fatigue_mult) * amber_mins, 'fatigue')
                emit_term(int(4500 * fatigue_mult) * critical_mins, 'fatigue')


class FairnessPlugin:
    """Opportunity-Adjusted Casual Fairness Plugin (SC-4, SC-10, SC-11, SC-11b).

    Strictly Casual-only. Disabled completely in permanent-only modes such as
    FT_STANDARD so zero fairness variables or ledger terms enter the model.
    """

    @staticmethod
    def apply(builder: 'ScheduleModelBuilder', emit_term) -> None:
        fair_mult = _strategy_mult(builder.data.strategy.fairness_weight)
        casual_ids = {
            e.id for e in builder.data.employees if e.employment_type == 'Casual'
        }
        casual_shift_ids = {
            s.id for s in builder.data.shifts if s.target_employment_type == 'Casual'
        }
        if not casual_ids or not casual_shift_ids:
            return

        casual_pairs: dict[str, list[str]] = {}
        casual_pool_size: dict[str, int] = {}
        for e_id, s_id in builder._x:
            if e_id in casual_ids and s_id in casual_shift_ids:
                casual_pairs.setdefault(e_id, []).append(s_id)
                casual_pool_size[s_id] = casual_pool_size.get(s_id, 0) + 1
        if not casual_pairs:
            return

        cat_minutes = {s.id: _category_minutes(s) for s in builder.data.shifts}
        net_min = {s_id: int(round(cm['total'])) for s_id, cm in cat_minutes.items()}

        # SC-4: Opportunity-adjusted in-run total hours balance (excess only).
        sc4_coeff = max(1, round(fair_mult))
        for e_id, pairs in casual_pairs.items():
            expected = int(round(sum(net_min[s_id] / casual_pool_size[s_id] for s_id in pairs)))
            assigned = cp_model.LinearExpr.Sum([net_min[s_id] * builder._x[e_id, s_id] for s_id in pairs])
            over = builder.model.NewIntVar(0, sum(net_min[s_id] for s_id in pairs), f'fair_over_{e_id[:6]}')
            builder.model.Add(over >= assigned - expected)
            emit_term(sc4_coeff * over, 'fairness')

        # SC-10: Night/weekend/PH undesirable hours balance (excess only).
        und_q = {s_id: int(round(cm['undesirable'] / 15)) for s_id, cm in cat_minutes.items()}
        undsr_coeff = max(1, round(50 * fair_mult / 32))
        for e_id, all_pairs in casual_pairs.items():
            pairs = [s_id for s_id in all_pairs if und_q[s_id] > 0]
            if not pairs:
                continue
            expected_q = int(round(sum(und_q[s_id] / casual_pool_size[s_id] for s_id in pairs)))
            u_q = cp_model.LinearExpr.Sum([und_q[s_id] * builder._x[e_id, s_id] for s_id in pairs])
            high_v = builder.model.NewIntVar(0, sum(und_q[s_id] for s_id in pairs), f'undsr_hi_{e_id[:6]}')
            builder.model.Add(high_v >= u_q - expected_q)
            emit_term(undsr_coeff * high_v, 'undesirable_balance')

        # SC-11 / SC-11b: Longitudinal casual fairness ledger debts.
        for emp in builder.data.employees:
            debts = _casual_debts(emp)
            if not debts:
                continue
            th_debt = debts.get('total_hours', 0.0)
            ot_debt = debts.get('overtime_hours', 0.0)
            for s_id in casual_pairs.get(emp.id, ()):
                cm = cat_minutes[s_id]
                sc11 = int(fair_mult * sum(
                    SC11_COEFF_PER_HOUR2[k] * debts.get(k, 0.0) * cm[cat] / 60
                    for k, cat in _SC11_CATEGORY.items()
                ))
                if sc11 != 0:
                    emit_term(sc11 * builder._x[emp.id, s_id], 'longitudinal_fairness')
                sc11b = int(
                    (th_debt * SC11B_TOTAL_HOURS_COEFF + ot_debt * SC11B_OVERTIME_HOURS_COEFF)
                    * (cm['total'] / 60) * fair_mult
                )
                if sc11b != 0:
                    emit_term(sc11b * builder._x[emp.id, s_id], 'longitudinal_fairness')


# =============================================================================
# MODEL BUILDER
# =============================================================================

class ScheduleModelBuilder:

    def __init__(self, data: OptimizerInput):
        self.data = data
        self.model = cp_model.CpModel()
        self._x: dict[tuple[str, str], cp_model.IntVar] = {}
        self._uncovered: dict[str, cp_model.IntVar] = {}
        # Populated during build
        self._eligibility_map: dict[str, list[EmployeeInput]] = {}
        self._rest_eliminated: set[tuple[str, str]] = set()
        # SOFT slacks that YIELD to coverage (availability max, contract min,
        # anti-hogging) — objective category 'other', tiered BELOW coverage.
        self._workload_slack_terms: list[cp_model.LinearExpr] = []
        # HARD legal caps (12h/day, 152h/28d, 20-in-28, flexi streak, student
        # visa, spread, casual max-2/day) — objective category 'legal_hard',
        # tiered ABOVE coverage so the solver never auto-generates an ILLEGAL
        # roster: an unavoidable breach leaves the shift uncovered for manual
        # escalation rather than assigning it (policy locked 2026-07-05,
        # see [[eba-compliance-audit-remediation]]).
        self._hard_legal_slack_terms: list[cp_model.LinearExpr] = []
        # SC-13 (cl 35.1(e) paired consecutive days off for non-Security FT):
        # guardrail-tier terms encouraging 2 consecutive days off per week.
        self._rdo_slack_terms: list[cp_model.LinearExpr] = []
        self._metrics = OptimizerDebugMetrics(
            raw_pairs=0, eligible_pairs=0, rest_eliminated_pairs=0,
            final_variables=0, num_constraints=0, greedy_hint_applied=False,
            preprocess_ms=0.0, solve_ms=0.0,
        )
        self._emp_workload_vars: dict[str, cp_model.IntVar] = {}
        self._relaxed_violations_vars: list[cp_model.BoolVar] = []
        # Horizon-derived minute bounds — populated in build_and_solve() before
        # any variable is created. Defaults here keep the attributes defined for
        # any method invoked out of the normal build order.
        self._total_shift_minutes: int = 0
        self._max_existing_minutes: int = 0
        self._minute_ub: int = 1
        self._eff_ub: int = 1
        # Per-category objective term accounting (same expressions as in
        # `terms`, kept separately so objective_breakdown() can evaluate them
        # against the solver solution after solve).
        self._term_categories: dict[str, list] = {
            'cost': [],
            'fairness': [],
            'fatigue': [],
            'ft_days_off': [],  # SC-13: cl 35.1(e) paired consecutive RDOs
            'coverage': [],
            'continuity': [],
            'employment_mix': [],
            'relaxed_violations': [],
            'availability': [],
            'undesirable_balance': [],  # DELIVERABLE 4: night/weekend fairness
            'longitudinal_fairness': [],  # SC-11: F1 cross-roster fairness ledger
            'other': [],
            'legal_hard': [],  # hard legal caps, tiered ABOVE coverage (CRIT-2)
        }
        # B3 — lexicographic objective tiers, populated by _add_objective() and
        # optimised in strict priority order by _solve(). See _add_objective.
        self._objective_tiers: list[tuple[str, object]] = []
        # FIX (B) — the greedy warm-start roster, stashed by _apply_greedy_hint
        # so _solve() can materialise it as a FALLBACK INCUMBENT when CP-SAT
        # times out with no incumbent on a large model. Keys are the trusted
        # (emp_id, shift_id) pairs the greedy engine assigned (value == 1).
        self._greedy_hint: dict[tuple[str, str], int] = {}
        # B4 — tier ordering profile. 'balanced' is the live single-mode policy
        # (coverage > guardrails > cost); 'cheapest' / 'fairest' are used only to
        # generate Pareto "what-if" alternatives for the UI trade-off explorer.
        self.tier_profile: str = 'balanced'

    @property
    def is_ft_standard(self) -> bool:
        return self.data.constraints.scheduler_mode == 'FT_STANDARD'

    @property
    def is_ft_security(self) -> bool:
        return self.data.constraints.scheduler_mode == 'FT_SECURITY'

    @property
    def is_ft_mode(self) -> bool:
        return self.data.constraints.scheduler_mode in ('FT_STANDARD', 'FT_SECURITY')

    @property
    def is_pt_mode(self) -> bool:
        return self.data.constraints.scheduler_mode == 'PT'

    @property
    def is_fpt_mode(self) -> bool:
        return self.data.constraints.scheduler_mode == 'FPT'

    @property
    def is_casual_mode(self) -> bool:
        return self.data.constraints.scheduler_mode == 'CASUAL'

    @property
    def is_permanent_mode(self) -> bool:
        return self.is_ft_mode or self.is_pt_mode or self.is_fpt_mode

    # -- Objective breakdown ---------------------------------------------------

    def objective_breakdown(self, solver: cp_model.CpSolver) -> dict[str, int]:
        """Return per-category contribution to the objective value.

        Evaluates each category's linear expression list against the solver's
        solution via solver.value(). Only categories with at least one term are
        included in the result. Call this only after a OPTIMAL/FEASIBLE solve.
        """
        result: dict[str, int] = {}
        for category, term_list in self._term_categories.items():
            if not term_list:
                continue
            total = 0
            for term in term_list:
                try:
                    total += solver.value(term)
                except Exception:
                    # If a term is a plain int (constant), add it directly.
                    if isinstance(term, int):
                        total += term
            result[category] = total
        return result

    # -- B5: transparency helpers ---------------------------------------------

    @staticmethod
    def _assignment_cost_cents(emp: 'EmployeeInput', shift: 'ShiftInput',
                               policy: PricingPolicy = ICC_PRICING) -> int:
        """Labour cost in cents for emp working shift, incl. day-of-week /
        public-holiday award penalties (EBA cl 41.1/41.2/41.3: PH > Sunday >
        Saturday) and the cl 43 night-shift allowance (MAX, not cumulative,
        per cl 41.4). Mirrors the SC-1 per-assignment cost formula so
        cost_rank in the rationale is faithful — see
        `_assignment_cost_cents_with_night` (audit findings #1 and #3).

        Deliberately EXCLUDES weekly overtime (EBA cl 42.2, the SC-5 term):
        this helper ranks candidates for ONE shift in isolation, and whether
        a given assignment tips an employee past their weekly contract floor
        depends on every OTHER shift they hold in the horizon — unknowable
        here without re-solving. The CP-SAT objective does charge OT (SC-5),
        so the rationale's cost_rank can diverge from the solver's true
        marginal cost for employees near their contract ceiling.
        """
        return _assignment_cost_cents_with_night(
            emp.hourly_rate, emp.employment_type, shift, is_security=emp.is_security_role,
            policy=policy,
        )

    def _assignment_rationale(self, emp: 'EmployeeInput', shift: 'ShiftInput') -> dict:
        """Per-assignment 'why this person' factors for the UI."""
        eligible = self._eligibility_map.get(shift.id, [])
        policy = self.data.constraints.pricing_policy
        ranked = sorted(eligible, key=lambda e: self._assignment_cost_cents(e, shift, policy))
        cost_rank = next((i + 1 for i, e in enumerate(ranked) if e.id == emp.id), None)
        fairness_debt = round(sum(_casual_debts(emp).values()), 2)
        qual_gap = (emp.level or 0) - (getattr(shift, 'level', 0) or 0)
        return {
            'cost_rank': cost_rank,
            'eligible_count': len(eligible),
            'cheapest_eligible': cost_rank == 1,
            'fairness_debt': fairness_debt,
            'qual_gap': qual_gap,
        }

    def _compute_pillars(self, assignments: list, unassigned: list) -> dict:
        """Four-pillar scorecard (Coverage / Cost / Fairness / Fatigue) derived
        from the actual solution — interpretable values for the UI, not raw
        objective penalties."""
        shifts = self.data.shifts
        total = len(shifts)
        covered = total - len(unassigned)
        coverage_score = round(100.0 * covered / total, 1) if total else 100.0

        total_cost = round(sum(a.cost for a in assignments), 2)

        shift_map = {s.id: s for s in shifts}
        emp_map = {e.id: e for e in self.data.employees}
        mins_by_emp: dict[str, float] = {}
        for a in assignments:
            s = shift_map.get(a.shift_id)
            e = emp_map.get(a.employee_id)
            if s is not None:
                mins_by_emp[a.employee_id] = mins_by_emp.get(a.employee_id, 0) + net_shift_minutes(
                    s, bool(e and e.is_security_role)
                )
        casual_ids = {e.id for e in self.data.employees if e.employment_type == 'Casual'}
        used = len(mins_by_emp)
        eligible_casual_ids = {e_id for (e_id, _) in getattr(self, '_x', {}).keys() if e_id in casual_ids}
        if eligible_casual_ids:
            loads = [mins_by_emp.get(e_id, 0.0) for e_id in eligible_casual_ids]
        else:
            loads = [m for e_id, m in mins_by_emp.items() if e_id in casual_ids]
        casual_used = len(loads)

        # Fairness = workload evenness across eligible CASUALS (or contract fulfillment
        # ratio across permanent staff). Coefficient of variation 0 (perfectly even) → 100;
        # higher spread → lower score.
        if loads and casual_used > 1 and sum(loads) > 0:
            mean = sum(loads) / casual_used
            sd = (sum((x - mean) ** 2 for x in loads) / casual_used) ** 0.5
            cv = sd / mean if mean else 0.0
            fairness_score = max(0, round(100 * (1 - min(1.0, cv))))
            spread = round(max(loads) - min(loads))
        elif not casual_ids:
            # Permanent modes (FT/PT): compute workload balance from contract ratios
            perm_candidate_ids = {e_id for (e_id, _) in getattr(self, '_x', {}).keys() if e_id not in casual_ids}
            if not perm_candidate_ids:
                perm_candidate_ids = set(mins_by_emp.keys())
            ratios = []
            for e_id in perm_candidate_ids:
                emp = emp_map.get(e_id)
                target = getattr(emp, 'contract_weekly_minutes', 0) or 2280
                actual = mins_by_emp.get(e_id, 0.0)
                ratios.append(actual / max(1.0, float(target)))
            if len(ratios) > 1 and sum(ratios) > 0:
                mean_r = sum(ratios) / len(ratios)
                sd_r = (sum((r - mean_r) ** 2 for r in ratios) / len(ratios)) ** 0.5
                cv_r = sd_r / mean_r if mean_r else 0.0
                fairness_score = max(0, round(100 * (1 - min(1.0, cv_r))))
                perm_loads = [mins_by_emp.get(e_id, 0.0) for e_id in perm_candidate_ids]
                spread = round(max(perm_loads) - min(perm_loads)) if perm_loads else 0
            else:
                fairness_score, spread = 100, 0
        else:
            fairness_score, spread = 100, 0

        # Fatigue = how many people pushed into the amber/critical effective-hours
        # bands. SC-7 thresholds (1200/1800 effective minutes) are *weekly* caps,
        # so we window each employee's effective minutes per ISO calendar week
        # (Mon-Sun) and band on their WORST (peak) week — not a horizon-wide sum,
        # which over a month flagged ~everyone 'critical' and pinned the score
        # at 0.
        eff = {s.id: _calculate_effective_minutes(s) for s in shifts}
        week_of = {s.id: _iso_week_key(s.shift_date) for s in shifts}
        init = {
            e.id: (
                e.initial_effective_minutes
                if e.initial_effective_minutes is not None
                else e.initial_fatigue_score * 60
            )
            for e in self.data.employees
        }
        first_horizon_date = min((s.shift_date for s in shifts), default='')

        # Per-employee → {iso_week: effective_minutes}.
        eff_by_emp_week: dict[str, dict[tuple[int, int], float]] = {}
        for a in assignments:
            wk = week_of.get(a.shift_id)
            if wk is None:
                continue
            wmap = eff_by_emp_week.setdefault(a.employee_id, {})
            wmap[wk] = wmap.get(wk, 0) + eff.get(a.shift_id, 0)
        for e in self.data.employees:
            if e.id not in eff_by_emp_week:
                continue
            for es in e.existing_shifts:
                if first_horizon_date and es.shift_date >= first_horizon_date:
                    wk = _iso_week_key(es.shift_date)
                    eff_by_emp_week[e.id][wk] = (
                        eff_by_emp_week[e.id].get(wk, 0) + _calculate_effective_minutes(es)
                    )

        amber = critical = 0
        for emp_id, wmap in eff_by_emp_week.items():
            if not wmap:
                continue
            # Prior fatigue belongs to "the previous week" → fold it into the
            # earliest assigned week bucket only (not every week).
            earliest = min(wmap)
            wmap[earliest] += init.get(emp_id, 0)
            peak = max(wmap.values())
            if peak > 1800:
                critical += 1
            elif peak > 1200:
                amber += 1

        # Normalize by headcount so the score is a gradient, not a raw count
        # (amber = half a critical; all used-people critical → 0; none → 100).
        frac = (amber * 0.5 + critical * 1.0) / max(1, used)
        fatigue_score = max(0, round(100 * (1 - min(1.0, frac))))

        # HC-4 max-hours breach, in minutes. The cap is a SOFT tier-3 term that
        # deliberately yields to coverage ("cover past someone's stated max if
        # that's the only way to staff a shift"), so a roster can read 100%
        # compliant while individuals sit far past their own ceiling. Until now
        # the only trace of that was the objective breakdown's aggregate penalty,
        # which a reader had to divide by 1e8 to interpret. Report it directly.
        #
        # Mirrors the HC-4 expression exactly — assigned GROSS minutes plus
        # pinned existing minutes, against the caller-scaled max_weekly_minutes —
        # so this number and the solver's penalty can never drift apart.
        over_by_emp: dict[str, int] = {}
        for emp in self.data.employees:
            cap = emp.max_weekly_minutes
            if cap <= 0:
                continue
            worked = mins_by_emp.get(emp.id, 0) + sum(
                net_shift_minutes(es, emp.is_security_role) for es in emp.existing_shifts
            )
            over = round(worked - cap)
            if over > 0:
                over_by_emp[emp.id] = over
        over_values = list(over_by_emp.values())

        return {
            'coverage': {'score': coverage_score, 'covered': covered, 'total': total},
            'cost': {'total': total_cost, 'currency': 'AUD',
                     'avg_per_shift': round(total_cost / covered, 2) if covered else 0.0},
            'fairness': {'score': fairness_score, 'employees_used': casual_used,
                         'spread_minutes': spread,
                         'peak_minutes': round(max(loads)) if loads else 0},
            'fatigue': {
                'score': fatigue_score, 'amber': amber, 'critical': critical,
                'over_cap_staff': len(over_values),
                'over_cap_worst_minutes': max(over_values) if over_values else 0,
                'over_cap_total_minutes': sum(over_values) if over_values else 0,
            },
        }

    def _compute_binding(self, unassigned: list) -> list:
        """Explain why each shift was left uncovered (drives the U5 banner)."""
        out = []
        for sid in unassigned:
            n = len(self._eligibility_map.get(sid, []))
            reason = ('No qualified or available employee for this shift'
                      if n == 0 else
                      f'All {n} eligible employees were already committed '
                      f'(overlap, rest-gap, or hours limits)')
            out.append({'shift_id': sid, 'eligible_count': n, 'reason': reason})
        return out

    def _compute_alternatives(self) -> list:
        """B4 — Pareto 'what-if' alternatives for the trade-off explorer. Re-solve
        the SAME problem under different tier priorities on a reduced budget and
        return each one's pillar scorecard. compute_alternatives is forced off on
        the sub-solves so this never recurses."""
        alts: list[dict] = []
        budget = max(0.3, self.data.solver_params.max_time_seconds * 0.5)
        for key, label in [('cheapest', 'Lowest cost'), ('fairest', 'Most balanced')]:
            try:
                sub_params = replace(self.data.solver_params,
                                     compute_alternatives=False, max_time_seconds=budget)
                sub = type(self)(replace(self.data, solver_params=sub_params))
                sub.tier_profile = key
                out = sub.build_and_solve()
                if out.pillars and out.status in ('OPTIMAL', 'FEASIBLE'):
                    alts.append({'key': key, 'label': label, 'pillars': out.pillars})
            except Exception as exc:  # never let an alternative break the main solve
                logger.warning('[ModelBuilder] alternative %s failed: %s', key, exc)
        return alts

    def _solve_weekly_decomposition(self) -> Optional[OptimizerOutput]:
        """Month-long rosters: solve each ISO week in sequence, pinning each
        week's assignments as `existing_shifts` for all later weeks.

        Pinning is what makes this safe: every cross-week hard constraint
        (rest-gap via existing_blocks_proposal, no-overlap intervals, the
        28-day/14-day rolling caps, daily spread, min-contract) already accounts
        for existing_shifts, and the workload accumulator adds existing minutes —
        so cumulative fairness carries forward too. No global constraint is lost;
        each week is just small enough that all three lexicographic tiers reach
        optimality inside the budget instead of the fairness/cost tiers being
        time-starved on one monolithic month-long solve.

        Returns None when the horizon spans <2 ISO weeks, so the caller falls
        back to the normal monolithic solve."""
        weeks: dict[tuple[int, int], list] = {}
        for s in self.data.shifts:
            weeks.setdefault(_iso_week_key(s.shift_date), []).append(s)
        if len(weeks) < 2:
            return None

        t_start = time.perf_counter()
        n_weeks = len(weeks)
        # Even split of the wall budget across weeks; each week is small so this
        # is ample. The per-week solver still front-loads its own tiers and keeps
        # the greedy-incumbent safety net.
        per_week_budget = max(1.0, self.data.solver_params.max_time_seconds / n_weeks)

        # Carry-forward: seed with each employee's REAL pinned shifts, then append
        # every solved week's assignments so later weeks see (and respect) them.
        carried: dict[str, list] = {
            e.id: list(e.existing_shifts) for e in self.data.employees
        }

        all_assignments: list[AssignmentProposal] = []
        all_unassigned: list[str] = []
        all_binding: list[dict] = []
        week_statuses: list[str] = []
        agg_breakdown: dict[str, int] = {}

        for wk in sorted(weeks):
            wk_shifts = weeks[wk]
            sub_emps = [replace(e, existing_shifts=carried[e.id])
                        for e in self.data.employees]
            sub_params = replace(
                self.data.solver_params,
                max_time_seconds=per_week_budget,
                compute_alternatives=False,
                decompose_by_week=False,  # never recurse
            )
            sub_data = replace(self.data, shifts=wk_shifts,
                               employees=sub_emps, solver_params=sub_params)
            try:
                out = type(self)(sub_data).build_and_solve()
            except Exception as exc:
                logger.warning('[ModelBuilder] decomposition: week %s failed (%s); '
                               'its shifts are left uncovered', wk, exc)
                all_unassigned.extend(s.id for s in wk_shifts)
                week_statuses.append('UNKNOWN')
                continue

            week_statuses.append(out.status)
            all_assignments.extend(out.assignments)
            all_unassigned.extend(out.unassigned_shift_ids)
            if out.binding_constraints:
                all_binding.extend(out.binding_constraints)
            if out.objective_breakdown:
                for k, v in out.objective_breakdown.items():
                    agg_breakdown[k] = agg_breakdown.get(k, 0) + v

            # Pin this week's assignments for every later week.
            by_id = {s.id: s for s in wk_shifts}
            for a in out.assignments:
                s = by_id.get(a.shift_id)
                if s is None:
                    continue
                s_abs, e_abs = shift_window(s)
                carried[a.employee_id].append(ExistingShiftInput(
                    id=s.id, shift_date=s.shift_date, start_time=s.start_time,
                    end_time=s.end_time, duration_minutes=s.duration_minutes,
                    unpaid_break_minutes=getattr(s, 'unpaid_break_minutes', 0),
                    start_abs=s_abs, end_abs=e_abs,
                ))

        # Aggregate status: OPTIMAL only if every week proved optimal; FEASIBLE if
        # we covered anything; else UNKNOWN. proven_optimal stays False — a
        # per-week sequential optimum is not a proven GLOBAL month-long optimum.
        if week_statuses and all(st == 'OPTIMAL' for st in week_statuses):
            status = 'OPTIMAL'
        elif all_assignments:
            status = 'FEASIBLE'
        else:
            status = 'UNKNOWN'

        # Pillars/binding over the FULL horizon (cumulative fairness + per-week
        # fatigue). self.data holds the whole month, so _compute_pillars sees
        # every shift; it needs no model state.
        pillars = None
        try:
            pillars = self._compute_pillars(all_assignments, all_unassigned)
        except Exception as exc:
            logger.warning('[ModelBuilder] decomposed pillar computation failed: %s', exc)

        self._metrics.raw_pairs = len(self.data.employees) * len(self.data.shifts)
        self._metrics.solve_ms = round((time.perf_counter() - t_start) * 1000, 2)

        logger.info('[ModelBuilder] weekly-decomposition: weeks=%d status=%s '
                    'assignments=%d/%d (%.0f%% coverage) per_week_budget=%.1fs',
                    n_weeks, status, len(all_assignments), len(self.data.shifts),
                    100 * len(all_assignments) / max(len(self.data.shifts), 1),
                    per_week_budget)

        return OptimizerOutput(
            status=status,
            assignments=all_assignments,
            unassigned_shift_ids=all_unassigned,
            objective_value=float(sum(agg_breakdown.values())) if agg_breakdown else 0.0,
            best_objective_bound=0.0,
            proven_optimal=False,
            metrics=self._metrics,
            objective_breakdown=(agg_breakdown or None),
            tier_values=None,
            pillars=pillars,
            binding_constraints=(all_binding or None),
        )

    # -- Public entry ----------------------------------------------------------

    def build_and_solve(self) -> OptimizerOutput:
        # Month-long decomposition: when enabled AND the horizon spans >=2 ISO
        # weeks, solve each week in sequence (see _solve_weekly_decomposition).
        # Only for the live 'balanced' profile — the Pareto sub-profiles
        # (cheapest/fairest) always solve monolithically so they never recurse.
        if (self.data.solver_params.decompose_by_week
                and self.tier_profile == 'balanced'):
            decomposed = self._solve_weekly_decomposition()
            if decomposed is not None:
                return decomposed

        t_pre = time.perf_counter()

        # A: Compute eligible pairs
        self._compute_eligibility()

        # Horizon-derived bounds for per-employee minute accumulators.
        # The old code hard-coded these IntVar domains at 5000 minutes (~83h)
        # and day vars at 720 (12h). On any multi-week window (the UI defaults
        # to ~16 days) or with high prior-fatigue inputs, an `==`-constrained
        # accumulator could exceed its domain and make the WHOLE model
        # INFEASIBLE — or silently cap hours, masquerading as a soft penalty
        # (audit C3/C4). No employee can be assigned more than the sum of all
        # shift durations, so that (plus their pinned existing minutes) is a
        # safe, never-infeasible ceiling.
        self._total_shift_minutes = sum(s.duration_minutes for s in self.data.shifts)
        self._max_existing_minutes = max(
            (sum(es.duration_minutes for es in e.existing_shifts)
             for e in self.data.employees),
            default=0,
        )
        # Generic per-employee minute upper bound (work totals, overtime,
        # fairness deviation). +1 keeps the bound strictly above any feasible
        # value.
        self._minute_ub = self._total_shift_minutes + self._max_existing_minutes + 1
        # Circadian-weighted "effective" minutes peak at 1.5x raw duration.
        self._eff_ub = int(self._total_shift_minutes * 1.5) + 1

        # B: Create variables (only for surviving pairs)
        self._create_variables()

        # D: Add hard constraints
        self._add_coverage()
        self._add_overlap_and_rest()    # HC-2 + HC-3 via AddNoOverlap intervals
        self._add_workload_limits()     # HC-4: Rolling EBA + 20-in-28
        # HC-6 removed: _add_time_capacity duplicated HC-2 (no-overlap) and
        # collapsed unassignable pools when employment_type strings drifted
        # (e.g. 'Full-time' vs 'FT'). HC-2 alone is sufficient — an employee
        # cannot be on two overlapping shifts, so cluster-level pool caps
        # add no information.
        self._add_min_contract_hours()  # HC-7: FT/PT minimum utilization
        # HC-8 (minimum engagement) is not modelled here: it is a SHAPE rule,
        # enforced BLOCKING when a shift is created, so no shift reaching the
        # solver can be below its own minimum. See the degenerate-shift guard
        # in `employee_eligible` (and the 7.6h cl 35.1(c) guard in FT_STANDARD).
        if not self.is_ft_mode:
            self._add_spread_of_hours()     # HC-9: 12h daily spread (PT / Casual Security)
            self._add_daily_pairing_rules() # HC-13: 2-shift/day rules (unreachable under FT 1-shift/day)
        self._add_objective()

        self._metrics.num_constraints = len(self.model.proto.constraints)
        self._metrics.preprocess_ms = round((time.perf_counter() - t_pre) * 1000, 2)

        # E: Greedy hint
        if self.data.solver_params.enable_greedy_hint:
            self._apply_greedy_hint()

        # Search strategy: declared inside _add_objective() — uncovered vars
        # first (force coverage), then x vars. Under FIXED_SEARCH only the
        # first declared strategy is honored, so a duplicate strategy here
        # would be ignored anyway. Keeping ordering centralized in the
        # objective makes the priority obvious.

        # F: Solve
        t_solve = time.perf_counter()
        output = self._solve()
        self._metrics.solve_ms = round((time.perf_counter() - t_solve) * 1000, 2)

        logger.info(
            '[ModelBuilder] raw_pairs=%d eligible=%d rest_elim=%d vars=%d constraints=%d '
            'preprocess_ms=%.1f solve_ms=%.1f status=%s assignments=%d coverage=%.0f%%',
            self._metrics.raw_pairs,
            self._metrics.eligible_pairs,
            self._metrics.rest_eliminated_pairs,
            self._metrics.final_variables,
            self._metrics.num_constraints,
            self._metrics.preprocess_ms,
            self._metrics.solve_ms,
            output.status,
            len(output.assignments),
            (len(output.assignments) / max(len(self.data.shifts), 1)) * 100,
        )

        output.metrics = self._metrics

        # B4 — Pareto "what-if" alternatives for the trade-off explorer. Only on
        # explicit request, only for the live 'balanced' profile (so the
        # sub-solves below don't themselves spawn alternatives).
        if (self.data.solver_params.compute_alternatives
                and self.tier_profile == 'balanced'
                and output.status in ('OPTIMAL', 'FEASIBLE')):
            output.alternatives = self._compute_alternatives()

        return output

    # -- A: Eligibility filtering ----------------------------------------------

    def _compute_eligibility(self):
        """Build eligibility_map[shift_id] = [eligible employees].

        Improvement: variable count drops from ExS to ~6xS (avg 6 eligible/shift).
        """
        c = self.data.constraints
        self._metrics.raw_pairs = len(self.data.employees) * len(self.data.shifts)
        # Forbidden (employee_id, shift_id) pairs — excluded from candidacy so the
        # solver never re-proposes a pair the compliance engine already rejected.
        excluded = {tuple(p) for p in (self.data.excluded_pairs or [])}

        for shift in self.data.shifts:
            eligible = [
                e for e in self.data.employees
                if employee_eligible(e, shift, c) and (e.id, shift.id) not in excluded
            ]
            self._eligibility_map[shift.id] = eligible

        self._metrics.eligible_pairs = sum(
            len(v) for v in self._eligibility_map.values()
        )

        # HC-5d mode split, plus the count of employees this run could not place
        # anywhere. Both exist to make a silent wipe-out loud:
        #
        #   • An employee eligible for NOTHING contributes no variables, so HC-7
        #     skips them (`if not terms: continue`) and they vanish from the
        #     roster with no penalty and no diagnostic. That is precisely how a
        #     full-timer with a stale 2-hour availability rule disappears.
        #   • `opt_out=0` when the client believes it sent OPT_OUT employees means
        #     the field was dropped at the wire — the usual cause being a solver
        #     image built before `availability_mode` existed, since the Pydantic
        #     models ignore unknown fields rather than rejecting them.
        placeable = {e.id for v in self._eligibility_map.values() for e in v}
        opt_out = sum(1 for e in self.data.employees if e.availability_mode == 'OPT_OUT')
        unplaceable = [e for e in self.data.employees if e.id not in placeable]
        logger.info(
            '[ModelBuilder] HC-5d: %d/%d employees OPT_OUT (absent slot = available); '
            '%d eligible for NO shift in this run',
            opt_out, len(self.data.employees), len(unplaceable),
        )
        if unplaceable:
            logger.warning(
                '[ModelBuilder] HC-5d: %d employee(s) unplaceable — %s%s',
                len(unplaceable),
                ', '.join(
                    f'{e.id}({e.employment_type}/{e.availability_mode}'
                    f'{",owes " + str(e.min_contract_minutes) + "m" if e.min_contract_minutes > 0 else ""})'
                    for e in unplaceable[:10]
                ),
                ' ...' if len(unplaceable) > 10 else '',
            )

    # -- C: Variable creation --------------------------------------------------

    def _create_variables(self):
        for shift in self.data.shifts:
            for emp in self._eligibility_map[shift.id]:
                self._x[emp.id, shift.id] = self.model.NewBoolVar(
                    f'x_{emp.id[:6]}_{shift.id[:6]}'
                )
            self._uncovered[shift.id] = self.model.NewBoolVar(f'u_{shift.id[:8]}')

        self._metrics.final_variables = len(self._x)
        
        # C2: Create Workload Variables (shared by limits and objective)
        # Measured in NET paid/worked minutes (excluding unpaid breaks for
        # non-Security per cl 36.1; full duration for Security per Sch 3 §3.2(a))
        # so HC-4 max weekly, HC-7 min contract (38h = 2280m), and SC-5 overtime
        # agree with V8 and contract obligations.
        for emp in self.data.employees:
            wterms = [
                net_shift_minutes(s, emp.is_security_role) * self._x[emp.id, s.id]
                for s in self.data.shifts
                if (emp.id, s.id) in self._x
            ]
            existing_minutes = sum(
                net_shift_minutes(es, emp.is_security_role) for es in emp.existing_shifts
            )
            # Domain = everything this employee could possibly accrue (all
            # shift minutes + their pinned existing minutes). The old
            # `max_weekly_minutes + 10000` bound both under-bounded long
            # horizons and acted as a stealth 166h-above-contract cap.
            w = self.model.NewIntVar(0, self._total_shift_minutes + existing_minutes, f'w_{emp.id[:6]}')
            self.model.Add(w == cp_model.LinearExpr.Sum(wterms) + existing_minutes)
            self._emp_workload_vars[emp.id] = w

    # -- HC-1: Coverage --------------------------------------------------------

    def _add_coverage(self):
        for shift in self.data.shifts:
            eligible_vars = [
                self._x[emp.id, shift.id]
                for emp in self._eligibility_map[shift.id]
                if (emp.id, shift.id) in self._x
            ]
            if not eligible_vars:
                self.model.Add(self._uncovered[shift.id] == 1)
            else:
                self.model.Add(cp_model.LinearExpr.Sum(eligible_vars) + self._uncovered[shift.id] == 1)

    # -- HC-2 + HC-3: No overlap AND minimum rest gap ------------------------
    #
    # The CP-SAT idiom is `AddNoOverlap` on `OptionalIntervalVar`s. Each
    # shift becomes one optional interval per eligible employee, padded on
    # the trailing edge by `min_rest_minutes` so that "no two intervals
    # overlap" simultaneously enforces:
    #   - HC-2 (real shift times can't overlap)
    #   - HC-3 (rest gap before the next shift must be >= min_rest)
    #
    # DELIVERABLE 3 — MULTI-HIRE REST GAP (480m vs 600m)
    # The ICC EBA requires only 480m (8h) rest when EITHER shift is
    # MULTI_HIRE, versus 600m (10h) for two NORMAL shifts.
    #
    # AddNoOverlap cannot express per-pair variable padding in a single list.
    # Approach: build one AddNoOverlap per employee that uses the CORRECT
    # padding for each shift.  The padding for shift S is:
    #   - 600m (standard) if S is NORMAL
    #   - 480m (multi-hire) if S is MULTI_HIRE
    #
    # However, the padding on S governs the gap AFTER S ends.  When a NORMAL
    # shift S1 (padded 600m) is followed by a MULTI_HIRE shift S2 (padded
    # 480m) with a gap of 520m, S1's padded interval extends 600m past its
    # end and overlaps S2's start — AddNoOverlap fires and BLOCKS the pair.
    # That's WRONG if S2 is MULTI_HIRE (rule says 480m is sufficient).
    #
    # To correctly handle the "EITHER shift is MULTI_HIRE" rule, we use a
    # hybrid approach:
    #
    #   1. Build the main AddNoOverlap with per-shift padding:
    #      - NORMAL shift → 600m pad
    #      - MULTI_HIRE shift → 480m pad
    #      This correctly handles:
    #        - NORMAL → NORMAL: 600m enforced (S1 padded 600m blocks S2 at <600m)
    #        - MH → MH: 480m enforced (S1 padded 480m blocks S2 at <480m)
    #        - MH → NORMAL: 480m enforced (S1 padded 480m, fine)
    #        - NORMAL → MH: OVER-CONSTRAINS if gap in [480,600) because
    #          S1 padded 600m blocks S2 even though S2 is MH.
    #
    #   2. For "borderline" pairs (NORMAL → MULTI_HIRE with gap in [480,600)):
    #      Add a per-pair explicit boolean relaxation:
    #        x[e,sa] + x[e,sb] <= 2  -- effectively no constraint, but this
    #      can't un-fire AddNoOverlap.  We need a different strategy.
    #
    # FINAL CORRECT APPROACH:
    # Use per-shift padding of min(480, required_for_this_shift):
    #   - ALL shifts use 480m padding in the primary AddNoOverlap.
    #   - For NORMAL→NORMAL pairs where gap is in [480,600), we add an
    #     EXPLICIT pairwise constraint: x[e,sa] + x[e,sb] <= 1.
    #   This way:
    #     - MH pairs: 480m AddNoOverlap handles them correctly.
    #     - NORMAL-NORMAL gaps in [480,600): explicitly blocked pairwise.
    #     - NORMAL-NORMAL gaps >= 600m: fine (480m no-overlap doesn't fire).
    #     - Any pair with gap < 480m: blocked by both.
    #
    # This approach is O(P_normal) extra pairwise constraints where P_normal
    # is the count of Normal-Normal pairs in the [480,600) gap zone (typically
    # very few in real schedules — these are back-to-back 8h shifts with no
    # handover gap).

    def _add_overlap_and_rest(self):
        if self.data.constraints.relax_constraints:
            # Relax mode: keep the legacy pairwise formulation so we can
            # surface specific overlap/rest violations in the objective.
            # AddNoOverlap is "all-or-nothing" — softening it requires
            # one indicator var per pair anyway, which negates the
            # constraint-count win.
            self._add_overlap_pairwise_relaxed()
            self._add_rest_gap_pairwise_relaxed()
            return

        min_rest = self.data.constraints.min_rest_minutes
        # DELIVERABLE 3: the multi-hire rest gap is the policy's; normal is `min_rest`.
        multi_hire_rest = self.data.constraints.compliance_policy.multi_hire_min_rest_minutes

        # Pre-index shift windows and types
        _sw: dict[str, tuple[int, int]] = {s.id: shift_window(s) for s in self.data.shifts}
        _is_mh: dict[str, bool] = {s.id: (s.shift_type == 'MULTI_HIRE') for s in self.data.shifts}

        # 1. OVERLAP — AddNoOverlap on UNPADDED real intervals. Rest gap is added
        #    SEPARATELY (step 2) rather than folded into interval padding, so a
        #    SAME-DAY non-overlapping pair (a legal split shift, cl. 39) is NOT
        #    blocked by rest padding (audit H4). Candidate-vs-existing rest is
        #    enforced at eligibility (existing_blocks_proposal), so existing
        #    shifts here only need overlap protection.
        for emp in self.data.employees:
            intervals = []
            for s in self.data.shifts:
                v = self._x.get((emp.id, s.id))
                if v is None:
                    continue
                s_start, s_end = _sw[s.id]
                intervals.append(self.model.NewOptionalIntervalVar(
                    s_start, s_end - s_start, s_end, v,
                    f'iv_{emp.id[:6]}_{s.id[:6]}',
                ))
            for ex in emp.existing_shifts:
                ex_start, ex_end = shift_window(ex)
                intervals.append(self.model.NewIntervalVar(
                    ex_start, ex_end - ex_start, ex_end,
                    f'iv_ex_{emp.id[:6]}_{ex.id[:6]}',
                ))
            if intervals:
                self.model.AddNoOverlap(intervals)

        # 2. REST GAP — explicit pairwise, CROSS-DAY candidate pairs only. Clause
        #    40 governs "one day … the next day"; same-start-day pairs are a
        #    split-shift/spread concern (handled by AddNoOverlap + the 12h spread
        #    cap). Sorted with an early break, so this stays ~O(N) tight pairs —
        #    it does NOT reintroduce the pairwise overlap blow-up the interval
        #    refactor removed (that was O(N^2) overlap pairs; this is only the
        #    handful of cross-day boundary pairs within the rest window).
        shifts_sorted = sorted(self.data.shifts, key=lambda s: _sw[s.id][0])
        for i, sa in enumerate(shifts_sorted):
            sa_start, sa_end = _sw[sa.id]
            for j in range(i + 1, len(shifts_sorted)):
                sb = shifts_sorted[j]
                sb_start, sb_end = _sw[sb.id]
                if sb_start >= sa_end + min_rest:
                    break  # every later shift is beyond the widest (600m) rest window
                if sb_start < sa_end:
                    continue  # overlap — already handled by AddNoOverlap
                if sa_start // 1440 == sb_start // 1440:
                    continue  # H4: same start day — not a rest-gap concern
                required = multi_hire_rest if (_is_mh.get(sa.id) or _is_mh.get(sb.id)) else min_rest
                if (sb_start - sa_end) < required:
                    for emp in self.data.employees:
                        v1 = self._x.get((emp.id, sa.id))
                        v2 = self._x.get((emp.id, sb.id))
                        if v1 is not None and v2 is not None:
                            self.model.Add(v1 + v2 <= 1)

    def _add_overlap_pairwise_relaxed(self):
        """Legacy pairwise overlap, used only under relax_constraints=true.

        Necessary because softening AddNoOverlap requires per-pair
        indicators anyway, and tracking which specific pair was relaxed
        is cleaner with explicit booleans.
        """
        shifts_sorted = sorted(self.data.shifts, key=lambda s: shift_window(s)[0])
        for i, s1 in enumerate(shifts_sorted):
            _, s1_end = shift_window(s1)
            for j in range(i + 1, len(shifts_sorted)):
                s2 = shifts_sorted[j]
                s2_start, _ = shift_window(s2)
                if s2_start >= s1_end:
                    break
                if shifts_overlap(s1, s2):
                    for emp in self.data.employees:
                        v1 = self._x.get((emp.id, s1.id))
                        v2 = self._x.get((emp.id, s2.id))
                        if v1 is not None and v2 is not None:
                            violation = self.model.NewBoolVar(
                                f'v_overlap_{emp.id[:4]}_{s1.id[:4]}_{s2.id[:4]}',
                            )
                            self.model.Add(v1 + v2 <= 1 + violation)
                            self._relaxed_violations_vars.append(violation)

    def _add_rest_gap_pairwise_relaxed(self):
        """Legacy pairwise rest gap, used only under relax_constraints=true."""
        min_rest = self.data.constraints.min_rest_minutes
        shifts_sorted = sorted(self.data.shifts, key=lambda s: shift_window(s)[0])
        for i, s1 in enumerate(shifts_sorted):
            s1_start, s1_end = shift_window(s1)
            for j in range(i + 1, len(shifts_sorted)):
                s2 = shifts_sorted[j]
                s2_start, s2_end = shift_window(s2)
                if s2_start >= s1_end + min_rest:
                    break
                if rest_gap_violated(s1, s2, min_rest):
                    for emp in self.data.employees:
                        v1 = self._x.get((emp.id, s1.id))
                        v2 = self._x.get((emp.id, s2.id))
                        if v1 is not None and v2 is not None:
                            required = self.data.constraints.compliance_policy.multi_hire_min_rest_minutes if (
                                s1.shift_type == 'MULTI_HIRE'
                                or s2.shift_type == 'MULTI_HIRE'
                            ) else min_rest
                            gap = abs(s2_start - s1_end) if s2_start > s1_end else abs(s1_start - s2_end)
                            if gap < required:
                                violation = self.model.NewBoolVar(
                                    f'v_rest_{emp.id[:4]}_{s1.id[:4]}_{s2.id[:4]}',
                                )
                                self.model.Add(v1 + v2 <= 1 + violation)
                                self._relaxed_violations_vars.append(violation)

    # -- HC-4: V8 Workload Limits (EBA + 20-in-28) --------------------------
    def _add_workload_limits(self):
        """
        Implements:
        1. EBA ordinary hours: each ANCHORED work cycle <= its ceiling (cl 35.x(a))
        2. Workday window: sum(work_day[d]) over any `workdays_window_days`
           <= `max_workdays_in_window` (V8_20_IN_28)
        """
        policy = self.data.constraints.compliance_policy
        all_dates = set()
        for s in self.data.shifts: all_dates.add(s.shift_date)
        for e in self.data.employees:
            for ex in e.existing_shifts: all_dates.add(ex.shift_date)
        
        if not all_dates: return
        
        sorted_dates = sorted(list(all_dates))
        first_date = sorted_dates[0]
        last_date = sorted_dates[-1]
        
        d0_abs = _time_to_abs_minutes(first_date, "00:00") // 1440
        dN_abs = _time_to_abs_minutes(last_date, "00:00") // 1440
        num_calendar_days = dN_abs - d0_abs + 1

        first_d_global = datetime.date.fromisoformat(str(first_date)[:10])
        day_strs = [
            (first_d_global + datetime.timedelta(days=i)).isoformat()
            for i in range(num_calendar_days)
        ]
        day_ub = max(1440, self._minute_ub)

        for emp in self.data.employees:
            # day_vars[i] = total NET minutes worked for shifts starting on
            # calendar day (d0 + i), matching V8 `maxDailyHoursRule`,
            # `ordinaryHoursAvgRule`, and `studentVisaRule` (locked 2026-08-15).
            day_vars = [self.model.NewIntVar(0, day_ub, f'd_{emp.id[:4]}_{i}') for i in range(num_calendar_days)]
            work_day_vars = [self.model.NewBoolVar(f'wd_{emp.id[:4]}_{i}') for i in range(num_calendar_days)]
            
            for i in range(num_calendar_days):
                day_str = day_strs[i]
                day_start_abs = (d0_abs + i) * 1440
                shift_terms = []
                for s in self.data.shifts:
                    if (emp.id, s.id) in self._x and s.shift_date == day_str:
                        net_dur = net_shift_minutes(s, emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
                        if net_dur > 0:
                            shift_terms.append((net_dur, self._x[emp.id, s.id]))
                
                existing_mins = sum(
                    net_shift_minutes(ex, emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
                    for ex in emp.existing_shifts
                    if ex.shift_date == day_str
                )
                
                # Link day_vars
                self.model.Add(day_vars[i] == cp_model.LinearExpr.Sum([dur * var for dur, var in shift_terms]) + existing_mins)

                # 12h/day ordinary cap (cl. 35.1(d)/35.2(d)/35.3(d)/35.4(c)) — SOFT
                # so a single pinned 12h+ existing shift can't make the model
                # infeasible (that INFEASIBILITY is exactly why the old hard 720
                # cap was removed). Matches the V8 auditor's maxDailyHours block
                # (audit M2): the solver now prefers to spread a day's minutes
                # across people rather than pile >12h on one.
                day_over = self.model.NewIntVar(0, day_ub, f'daycap_{emp.id[:4]}_{i}')
                daily_cap = self.data.constraints.compliance_policy.daily_cap_minutes(emp.is_security_role)
                self.model.Add(day_vars[i] - day_over <= daily_cap)
                # Tier 0: Hard Legal Compliance (100,000,000 penalty per minute)
                self._hard_legal_slack_terms.append(100_000_000 * day_over)

                # Link work_day_vars (Precision Fix #7: mark BOTH days for cross-midnight,
                # matching V8 `maxWorkdayLimitsRule` and `ftDaysOffRule`). Bound from
                # BOTH sides so work_day_vars[i] == 1 iff day i is actually occupied.
                wd_touch_vars = []
                for s in self.data.shifts:
                    if (emp.id, s.id) in self._x and minutes_on_day(s, day_start_abs) > 0:
                        v_s = self._x[emp.id, s.id]
                        self.model.Add(work_day_vars[i] >= v_s)
                        wd_touch_vars.append(v_s)
                
                if any(minutes_on_day(ex, day_start_abs) > 0 for ex in emp.existing_shifts):
                    self.model.Add(work_day_vars[i] == 1)
                elif wd_touch_vars:
                    self.model.Add(work_day_vars[i] <= cp_model.LinearExpr.Sum(wd_touch_vars))
                else:
                    self.model.Add(work_day_vars[i] == 0)

            S = [self.model.NewIntVar(0, num_calendar_days * day_ub, f'S_{emp.id[:4]}_{i}') for i in range(num_calendar_days)]
            self.model.Add(S[0] == day_vars[0])
            for i in range(1, num_calendar_days):
                self.model.Add(S[i] == S[i-1] + day_vars[i])

            # 3. Ordinary Hours Averaging (Precision Fix #1: Keep ONLY the
            #    declared work cycle — no short-window caps, which cl 35.1(a)
            #    permits to average out.)
            #
            #    TWO CYCLES, not one. cl 35 gives the general population 38h/week
            #    averaged over 4 weeks. EBA Schedule 3 §3.1 gives FULL-TIME
            #    Security an "even time" 8-week cycle averaging 42h/week (38
            #    ordinary + 4 reasonable additional), and Sch 3 §1.1 makes the
            #    schedule prevail wherever it conflicts with the Agreement — as
            #    it does here, in both the rate and the window.
            #
            #    Part-time and casual EVENT security (Sch 3 §5) are NOT covered
            #    by §3.1 and keep the general structure, which is why the branch
            #    below tests full-time as well as the role. This matches
            #    `ordinaryHoursAvgRule`'s `isFtSecurity` exactly; the two must
            #    agree or the solver proposes rosters the labour layer rejects.
            # EVERY employment type, casuals included. cl 35.4(a) states the
            # ordinary-hours ladder for casuals in the same words as 35.1(a)
            # does for full-timers; the old `in ('FT','PT')` gate had no basis
            # in the Agreement and left the cap unenforced on the population
            # that actually carries most of the hours.
            if emp.employment_type in ('FT', 'PT', 'Casual'):
                is_ft_security = emp.is_security_role and emp.employment_type == 'FT'
                cycle_weeks, limit_mins = self.data.constraints.compliance_policy.ord_avg_cycle(
                    is_ft_security, emp.ordinary_hours_cycle_weeks,
                )

                # ANCHORED, not rolling. cl 35.x(a) caps the work CYCLE; a
                # rolling window caps every N consecutive days, which is
                # strictly stricter and rejects rosters that satisfy both
                # cycles they straddle. cl 42.6 ("during the work cycle") and
                # cl 35.1(e) ("during each work cycle") both presuppose edges.
                #
                # This must agree with `ordinaryHoursAvgRule` and the
                # Availability Manager exactly, or the solver proposes rosters
                # the labour layer then rejects. All three anchor on the same
                # Monday epoch.
                try:
                    anchor_d = datetime.date.fromisoformat(
                        str(emp.ordinary_hours_cycle_anchor or '2024-01-01')[:10]
                    )
                except ValueError:
                    anchor_d = datetime.date(2024, 1, 1)
                first_d = datetime.date.fromisoformat(str(first_date)[:10])
                span_days = cycle_weeks * 7

                cycle_days_map: dict[int, list[int]] = {}
                for i in range(num_calendar_days):
                    d = first_d + datetime.timedelta(days=i)
                    idx = (d - anchor_d).days // span_days
                    cycle_days_map.setdefault(idx, []).append(i)

                # A cycle only partly inside the horizon is PARTIAL and can only
                # under-count — the safe direction, and the same choice the two
                # TypeScript layers make.
                for idx, day_idxs in cycle_days_map.items():
                    slack = self.model.NewIntVar(0, 100_000, f'slack_h_{emp.id[:4]}_c{idx}')
                    self.model.Add(
                        sum(day_vars[i] for i in day_idxs) - slack <= limit_mins
                    )
                    # Tier 0: Hard Legal Compliance (100,000,000 penalty)
                    self._hard_legal_slack_terms.append(100_000_000 * slack)
            
            # 4. Consecutive-days streak — FLEXIBLE PART-TIME ONLY (cl. 35.3(g),
            #    max 10). FT/PT/casual consecutive-day density is governed solely
            #    by the 20-in-28 cap (4b) below; the EBA gives no basis for an
            #    arbitrary standard streak cap, and the old 7/casual-12 caps
            #    disagreed with the V8 auditor (audit H2). Policy locked 2026-07-05.
            if policy.enforce_streak_limit and emp.employment_type == 'PT' and emp.is_flexible:
                max_streak = policy.max_consecutive_days_flexi_pt
                for i in range(num_calendar_days):
                    if i >= max_streak:
                        streak_over = self.model.NewIntVar(0, 7, f'streak_{emp.id[:4]}_{i}')
                        self.model.Add(sum(work_day_vars[i-max_streak:i+1]) - streak_over <= max_streak)
                        # Tier 0: Hard Legal Compliance (100,000,000 penalty)
                        self._hard_legal_slack_terms.append(100_000_000 * streak_over)

            if policy.enforce_20_in_28:
                max_wd, wd_window = policy.max_workdays_in_window, policy.workdays_window_days
                for i in range(num_calendar_days):
                    if i >= max_wd:
                        lo = max(0, i - (wd_window - 1))
                        wd_over = self.model.NewIntVar(0, max(1, wd_window - max_wd), f'wd28_{emp.id[:4]}_{i}')
                        self.model.Add(sum(work_day_vars[lo:i+1]) - wd_over <= max_wd)
                        # Tier 0: Hard Legal Compliance (100,000,000 penalty)
                        self._hard_legal_slack_terms.append(100_000_000 * wd_over)

            if policy.overtime_cap is not None:
                self._add_overtime_cap(emp, policy.overtime_cap, day_vars, day_strs, day_ub)
            if policy.weekly_rest is not None:
                self._add_weekly_rest(emp, policy.weekly_rest, work_day_vars, day_strs)

            if policy.enforce_casual_max_daily_engagements and emp.employment_type == 'Casual':
                max_eng = policy.casual_max_daily_engagements
                eng_new: dict[int, list] = {}
                eng_existing: dict[int, int] = {}
                for s in self.data.shifts:
                    if getattr(s, 'is_training', False):
                        continue  # training exempt
                    var = self._x.get((emp.id, s.id))
                    if var is None:
                        continue
                    di = (shift_window(s)[0] // 1440) - d0_abs
                    if 0 <= di < num_calendar_days:
                        eng_new.setdefault(di, []).append(var)
                for ex in emp.existing_shifts:
                    di = (shift_window(ex)[0] // 1440) - d0_abs
                    if 0 <= di < num_calendar_days:
                        eng_existing[di] = eng_existing.get(di, 0) + 1
                for di, vars_on_day in eng_new.items():
                    existing_ct = eng_existing.get(di, 0)
                    if len(vars_on_day) + existing_ct <= max_eng:
                        continue
                    engage_over = self.model.NewIntVar(
                        0, len(vars_on_day) + existing_ct, f'eng2_{emp.id[:4]}_{di}')
                    self.model.Add(
                        cp_model.LinearExpr.Sum(vars_on_day) + existing_ct - engage_over <= max_eng)
                    # Tier 0: Hard Legal Compliance (100,000,000 penalty)
                    self._hard_legal_slack_terms.append(100_000_000 * engage_over)

            if policy.enforce_ft_one_shift_per_day and emp.employment_type == 'FT':
                ft_new: dict[int, list] = {}
                ft_existing: set[int] = set()
                for s in self.data.shifts:
                    if not self.is_ft_mode and s.target_employment_type != 'FT':
                        continue
                    var = self._x.get((emp.id, s.id))
                    if var is None:
                        continue
                    di = (shift_window(s)[0] // 1440) - d0_abs
                    if 0 <= di < num_calendar_days:
                        ft_new.setdefault(di, []).append(var)
                for ex in emp.existing_shifts:
                    di = (shift_window(ex)[0] // 1440) - d0_abs
                    if 0 <= di < num_calendar_days:
                        ft_existing.add(di)
                for di, vars_on_day in ft_new.items():
                    if di in ft_existing:
                        for v in vars_on_day:
                            self.model.Add(v == 0)
                    elif len(vars_on_day) > 1:
                        ft_over = self.model.NewIntVar(
                            0, len(vars_on_day), f'ft1d_{emp.id[:4]}_{di}'
                        )
                        self.model.Add(
                            cp_model.LinearExpr.Sum(vars_on_day) - ft_over <= 1
                        )
                        self._hard_legal_slack_terms.append(100_000_000 * ft_over)

            # 4e. SC-13: Full-Time Paired Consecutive Days Off (ICC EBA cl 35.1(e)
            # ↔ V8_FT_DAYS_OFF). Non-Security full-timers are entitled, on average,
            # to two consecutive days off per week during the work cycle ("unless
            # otherwise mutually agreed", so V8 surfaces this as a WARNING and we
            # place it in the `guardrail` tier — strictly below legal_hard,
            # coverage, and soft contract hours, and strictly above cost).
            #
            # Disjoint adjacent off-day pairs `pair_vars[d]` satisfy:
            #   pair_vars[d] + work_day_vars[d]   <= 1
            #   pair_vars[d] + work_day_vars[d+1] <= 1
            #   pair_vars[d] + pair_vars[d+1]     <= 1
            # A maximal run of L off-days admits at most floor(L / 2) disjoint
            # pairs — matching V8 `ftDaysOffRule`'s `Math.floor(currentRun / 2)`
            # exactly. Exempt for FT Security (Sch 3 §3.1(b) even-time roster).
            if (
                emp.employment_type == 'FT'
                and not emp.is_security_role
                and not self.is_ft_security
                and num_calendar_days >= 7
                and (
                    self.is_ft_standard
                    or any(s.target_employment_type == 'FT' for s in self.data.shifts)
                )
            ):
                required_pairs = num_calendar_days // 7
                pair_vars = [
                    self.model.NewBoolVar(f'rdo2_{emp.id[:4]}_{d}')
                    for d in range(num_calendar_days - 1)
                ]
                for d, p_var in enumerate(pair_vars):
                    self.model.Add(p_var + work_day_vars[d] <= 1)
                    self.model.Add(p_var + work_day_vars[d + 1] <= 1)
                for d in range(len(pair_vars) - 1):
                    self.model.Add(pair_vars[d] + pair_vars[d + 1] <= 1)
                missing_pairs = self.model.NewIntVar(
                    0, required_pairs, f'rdo_miss_{emp.id[:4]}'
                )
                self.model.Add(
                    missing_pairs >= required_pairs - cp_model.LinearExpr.Sum(pair_vars)
                )
                self._rdo_slack_terms.append(FT_PAIRED_RDO_PENALTY_CENTS * missing_pairs)

            # 5. Student Visa Constraint (HC-12: Rolling 14 days, Dynamic Limit)
            # Clip lookback to 0 when num_calendar_days < 14 (e.g. a 7-day or
            # 13-day roster) so a single week exceeding 48h is still caught,
            # matching V8 `studentVisaRule`'s per-end-date 14-day lookback.
            if emp.is_student and num_calendar_days > 0:
                visa_window = policy.student_visa_window_days
                visa_limit = emp.visa_limit if emp.visa_limit is not None else policy.student_visa_max_minutes
                visa_check_days = (
                    range(visa_window - 1, num_calendar_days)
                    if num_calendar_days >= visa_window
                    else [num_calendar_days - 1]
                )
                visa_ub = max(10_000, self._minute_ub)
                for i in visa_check_days:
                    start_idx = max(0, i - (visa_window - 1))
                    start_val = S[start_idx - 1] if start_idx > 0 else 0
                    visa_slack = self.model.NewIntVar(0, visa_ub, f'visa_{emp.id[:4]}_{i}')
                    self.model.Add(S[i] - start_val - visa_slack <= visa_limit)
                    # Tier 0: Hard Legal Compliance (100,000,000 penalty)
                    self._hard_legal_slack_terms.append(100_000_000 * visa_slack)

            # 6. Anti-Hogging Constraint (Precision Fix #7: Ensure Slack)
            # Disabled in permanent modes (FT_STANDARD / FT_SECURITY / PT / FPT): permanent staff
            # have contractual obligations (HC-7), so penalising
            # an employee for carrying >65% of a small demand pool contradicts HC-7.
            if not self.is_permanent_mode:
                total_demand_mins = sum(s.duration_minutes for s in self.data.shifts)
                if total_demand_mins > 0:
                    share_limit = int(0.65 * total_demand_mins)
                    w_var = self._emp_workload_vars.get(emp.id)
                    if w_var is not None:
                        hog_slack = self.model.NewIntVar(0, self._minute_ub, f'hog_{emp.id[:6]}')
                        self.model.Add(w_var - hog_slack <= share_limit)
                        # Tier 2: Fairness Slack (Reduced from 1,000 to 10 to prioritize coverage)
                        self._workload_slack_terms.append(10 * hog_slack)

            # 7. HC-4: Maximum hours over the window (audit fix — previously
            # NEVER enforced; only the `w` variable's loose upper bound capped
            # it, ~166h above contract). max_weekly_minutes is pre-scaled to
            # the window by the caller. Softened with a Tier-0 (legal) penalty
            # rather than a hard `<=` so that pinned existing shifts already
            # exceeding the max cannot make the whole model INFEASIBLE.
            w_var_max = self._emp_workload_vars.get(emp.id)
            if w_var_max is not None and emp.max_weekly_minutes > 0:
                max_slack = self.model.NewIntVar(0, self._minute_ub, f'maxh_{emp.id[:6]}')
                self.model.Add(w_var_max - max_slack <= emp.max_weekly_minutes)
                self._workload_slack_terms.append(100_000_000 * max_slack)

    # -- HC-9: Daily Spread (cl 39.2 + Sch 3 §5.3(g)) --------------------------
    def _hard_slack(self, name: str, ub: int):
        """A Tier-0 slack: legal limits stay soft so pinned history alone can
        never make the model infeasible, at the hard-legal penalty."""
        v = self.model.NewIntVar(0, max(1, ub), name)
        self._hard_legal_slack_terms.append(100_000_000 * v)
        return v

    def _add_overtime_cap(self, emp, p: 'OvertimeCapPolicy', day_vars, day_strs, day_ub):
        """V8_OVERTIME_CAP (`overtimeCapRule`). Per date: at most
        `max_daily_overtime_minutes` past the normal day and `max_daily_total_minutes`
        in all. Per calendar month and year: the overtime minutes within the caps.

        Two deliberate over-counts, both in the safe direction (the solver may
        refuse a roster the rule allows, never the reverse):
          - a week's excess over `normal_weekly_minutes` counts against EVERY
            month and year the week touches, where the rule books it on the
            week's last worked date, which the solver has not decided yet;
          - with `requires_consent`, D5: a date without a covering consent gets
            no overtime, and a week with any such date gets no weekly excess.
        Minutes already worked count through `existing_shifts`, which reach 28
        days behind the horizon; months and years before that are not seen
        (things-we-flag #57), by the solver or by the re-check.
        """
        tag = emp.id[:4]
        consented = set(emp.overtime_consent_dates or [])
        ot_day = []
        for i, day in enumerate(day_strs):
            ok = (not p.requires_consent) or day in consented
            cap = min(p.normal_daily_minutes + (p.max_daily_overtime_minutes if ok else 0), p.max_daily_total_minutes)
            self.model.Add(day_vars[i] - self._hard_slack(f'otd_{tag}_{i}', day_ub) <= cap)
            ot = self.model.NewIntVar(0, day_ub, f'ot_{tag}_{i}')
            self.model.AddMaxEquality(ot, [0, day_vars[i] - p.normal_daily_minutes])
            ot_day.append(ot)

        weeks: dict[str, list[int]] = {}
        for i, day in enumerate(day_strs):
            d = datetime.date.fromisoformat(day)
            ws = d - datetime.timedelta(days=(d.isoweekday() % 7 - p.week_start_dow) % 7)
            weeks.setdefault(ws.isoformat(), []).append(i)
        week_excess: list[tuple[list[int], Any]] = []
        for w, idxs in weeks.items():
            normal = cp_model.LinearExpr.Sum([day_vars[i] - ot_day[i] for i in idxs])
            ex = self.model.NewIntVar(0, 7 * day_ub, f'otw_{tag}_{w}')
            self.model.AddMaxEquality(ex, [0, normal - p.normal_weekly_minutes])
            if p.requires_consent and any(day_strs[i] not in consented for i in idxs):
                self.model.Add(ex - self._hard_slack(f'otwc_{tag}_{w}', 7 * day_ub) <= 0)
            week_excess.append((idxs, ex))

        for width, limit, label in ((7, p.max_monthly_overtime_minutes, 'm'), (4, p.max_annual_overtime_minutes, 'y')):
            periods: dict[str, list[int]] = {}
            for i, day in enumerate(day_strs):
                periods.setdefault(day[:width], []).append(i)
            for key, idxs in periods.items():
                inside = set(idxs)
                terms = [ot_day[i] for i in idxs] + [ex for w_idxs, ex in week_excess if inside.intersection(w_idxs)]
                ub = len(terms) * 7 * day_ub
                self.model.Add(cp_model.LinearExpr.Sum(terms) - self._hard_slack(f'ot{label}_{tag}_{key}', ub) <= limit)

    def _add_weekly_rest(self, emp, p: 'WeeklyRestPolicy', work_day_vars, day_strs):
        """V8_WEEKLY_REST (`weeklyRestRule`) as whole days off: every 7-day
        window (rolling, or the calendar weeks from `week_start_dow`) holds
        ceil(min_rest_minutes / 1440) consecutive days no shift touches.
        Whole free days are at least that much unbroken rest, so this is the
        rule or stricter (it ignores rest that straddles midnights).

        Windows reaching past the horizon are not constrained: no shift lies
        out there, so the rule counts that time as rest too. With
        `consent_waivable`, a window every one of whose days a `work_on_rest_day`
        consent covers is skipped (the rule waives the dates it covers; a
        window with one uncovered date still needs its rest). With
        `continuous_contract_only`, the rule is applied to everyone: the solver
        cannot know the status, so it takes the stricter reading.
        """
        n = len(day_strs)
        need = max(1, -(-p.min_rest_minutes // 1440))
        if need > 7 or n < 7:
            return
        tag = emp.id[:4]
        waived = set(emp.rest_day_consent_dates or []) if p.consent_waivable else set()
        if p.rolling_window:
            starts = range(0, n - 6)
        else:
            starts = [i for i, day in enumerate(day_strs)
                      if datetime.date.fromisoformat(day).isoweekday() % 7 == p.week_start_dow and i + 6 < n]
        for a in starts:
            window = range(a, a + 7)
            if waived and all(day_strs[i] in waived for i in window):
                continue
            runs = []
            for j in range(a, a + 8 - need):
                run = self.model.NewBoolVar(f'rest_{tag}_{a}_{j}')
                for t in range(j, j + need):
                    self.model.Add(work_day_vars[t] == 0).OnlyEnforceIf(run)
                runs.append(run)
            self.model.Add(cp_model.LinearExpr.Sum(runs) + self._hard_slack(f'restw_{tag}_{a}', 1) >= 1)

    def _add_spread_of_hours(self):
        """Daily spread caps — two clauses, two populations, two measures.

        cl 39.2: "Where SPLIT SHIFTS are worked, the total spread of hours over
        which work is performed cannot exceed 12 hours EXCLUDING meal and rest
        breaks." Two limits follow from the wording and both used to be wrong
        here, in the same two ways `spreadOfHoursRule` was wrong on the TS side:

          * SCOPE. Split shifts are a part-time / flexible part-time structure
            (cl 39.1, cl 7.14); cl 28.4 excludes casuals from it outright. This
            constraint applied to every employment type, so a full-timer with an
            early and a late shift on one day was charged 100M/minute against a
            clause that does not reach them.

          * MEASURE. "Excluding meal and rest breaks" is NET. This measured
            first-start to last-end and subtracted nothing, so an 06:00-19:00
            pair carrying an hour of unpaid break — twelve hours worked, lawful
            under cl 35.1(d) — was penalised as a 13h breach.

        A casual's two-engagements-in-a-day case is not unregulated: cl 35.4(f)
        caps them at two (section 4c of _add_workload_limits) and the 12h daily
        WORKED ceiling applies to everyone (the day_over term above). Neither is
        a spread cap, and neither belongs here.

        Formulation. For each (employee, day) define d_start / d_end; for each
        assigned shift s: d_start <= s.start, d_end >= s.end. The unpaid break
        deduction is a linear term over the same assignment vars, so the whole
        constraint stays linear.
        """
        shifts_by_day = {}
        for s in self.data.shifts:
            shifts_by_day.setdefault(s.shift_date, []).append(s)

        for date, day_shifts in shifts_by_day.items():
            for emp in self.data.employees:
                # TWO populations, TWO measures — see the docstring.
                #
                #   cl 39.2   part-time and flexible part-time, NET of breaks.
                #             `normalize_employment_type` collapses 'Flexible
                #             Part-Time' onto 'PT', so one test covers both —
                #             exactly the pair `dailySpreadRule` gates on.
                #   §5.3(g)   casual EVENT SECURITY, GROSS.
                #
                # A general casual is governed by cl 35.4(f) instead: at most two
                # engagements (section 4c above) whose TOTAL ENGAGEMENT — hours
                # worked, not span — stays under 12h (the day_over term). Neither
                # is a spread cap, and neither belongs here.
                policy = self.data.constraints.compliance_policy
                is_split_shift_population = emp.employment_type == 'PT'
                is_casual_security = (
                    emp.employment_type == 'Casual' and emp.is_security_role
                )
                if not (
                    (is_split_shift_population and policy.enforce_split_shift_spread)
                    or (is_casual_security and policy.enforce_casual_security_spread)
                ):
                    continue

                ex_shifts = [ex for ex in emp.existing_shifts if ex.shift_date == date]

                active_vars = []
                for s in day_shifts:
                    var = self._x.get((emp.id, s.id))
                    if var is not None:
                        active_vars.append((s, var))
                
                if len(active_vars) + len(ex_shifts) < 2:
                    continue
                if not active_vars:
                    continue

                # CRITICAL: compare day-relative minutes (0..2880), NOT
                # absolute minutes since 1970. shift_window() returns
                # absolute minutes (millions); using those values against
                # `d_end <= 2880` makes `d_end >= s_end` infeasible whenever
                # v=1, which the solver "satisfies" by leaving every shift
                # unassigned. That bug single-handedly produces
                # status=OPTIMAL with 0 assignments on any day with two or
                # more shifts that share an employee candidate.
                d_start = self.model.NewIntVar(0, 2880, f'spread_start_{emp.id[:4]}_{date}')
                d_end = self.model.NewIntVar(0, 2880, f'spread_end_{emp.id[:4]}_{date}')

                for s, v in active_vars:
                    s_abs_start, s_abs_end = shift_window(s)
                    day_base = (s_abs_start // 1440) * 1440
                    s_start_rel = s_abs_start - day_base   # 0..1440
                    s_end_rel = s_abs_end - day_base       # may exceed 1440 for overnight
                    self.model.Add(d_start <= s_start_rel).OnlyEnforceIf(v)
                    self.model.Add(d_end >= s_end_rel).OnlyEnforceIf(v)

                any_active = None
                if ex_shifts:
                    any_active = self.model.NewBoolVar(f'spread_active_{emp.id[:4]}_{date}')
                    for _, v in active_vars:
                        self.model.Add(any_active >= v)
                    self.model.Add(any_active <= cp_model.LinearExpr.Sum([v for _, v in active_vars]))
                    for ex in ex_shifts:
                        ex_abs_start, ex_abs_end = shift_window(ex)
                        ex_day_base = (ex_abs_start // 1440) * 1440
                        ex_start_rel = ex_abs_start - ex_day_base
                        ex_end_rel = ex_abs_end - ex_day_base
                        self.model.Add(d_start <= ex_start_rel).OnlyEnforceIf(any_active)
                        self.model.Add(d_end >= ex_end_rel).OnlyEnforceIf(any_active)

                # cl 39.2 says "excluding meal AND rest breaks", so BOTH fields
                # come out — not just the unpaid meal. Reading only the unpaid
                # half measured a longer spread than the labour layer did and
                # refused pairings V8 would have accepted. Only breaks on shifts
                # this employee is actually assigned count, hence a linear term
                # over the same vars rather than a constant.
                #
                # Sch 3 §5.3(g) deducts nothing: it states no exclusion, and the
                # casual security meal break is already paid under §5.3(a).
                if is_split_shift_population:
                    break_terms = [
                        (mins, v) for mins, v in (
                            ((getattr(s, 'unpaid_break_minutes', 0) or 0)
                             + (getattr(s, 'paid_break_minutes', 0) or 0), v)
                            for s, v in active_vars
                        ) if mins > 0
                    ]
                    break_components = [mins * v for mins, v in break_terms]
                    if ex_shifts and any_active is not None:
                        ex_break_sum = sum(
                            (getattr(ex, 'unpaid_break_minutes', 0) or 0)
                            + (getattr(ex, 'paid_break_minutes', 0) or 0)
                            for ex in ex_shifts
                        )
                        if ex_break_sum > 0:
                            break_components.append(ex_break_sum * any_active)

                    break_expr = cp_model.LinearExpr.Sum(
                        break_components
                    ) if break_components else 0
                    limit = self.data.constraints.compliance_policy.split_shift_spread_minutes
                else:
                    break_expr = 0
                    limit = self.data.constraints.compliance_policy.casual_security_spread_minutes

                # Softened with a Tier-0 penalty, like every other legal cap here.
                spread_slack = self.model.NewIntVar(0, 1440, f'spread_slack_{emp.id[:4]}_{date}')
                self.model.Add(d_end - d_start - break_expr - spread_slack <= limit)
                # Tier 0: Hard Legal Compliance (100,000,000 penalty per minute).
                # Collected here and added to the objective by the SC-8 loop in
                # _add_objective(), which drains every _workload_slack_terms entry.
                self._hard_legal_slack_terms.append(100_000_000 * spread_slack)

    # -- HC-13: Daily pairing rules (Sch 3 §5.3(g) + cl 36.1) ------------------

    def _add_daily_pairing_rules(self):
        """Two BLOCKING labour rules the solver could otherwise walk into.

        Both are properties of a PAIR of same-day engagements, not of either
        shift alone, so neither the shape gate at creation nor a per-shift
        solver constraint can see them. Left unmodelled the solver proposes a
        roster, `dailySpreadRule` / `dailyMealBreakRule` reject it at commit
        time, and nothing connects the two events — the operator sees a
        proposal that will not save and no reason why.

        (a) Sch 3 §5.3(g). "A casual Event Security Team Member may work up to
            two (2) shifts in one day, provided that EACH ENGAGEMENT IS NOT
            LESS THAN THREE (3) HOURS." Reachable exactly when a two-hour
            non-event-day training block is paired with a second shift: §5.3(e)
            allows that block on its own, and this clause withdraws the
            concession the moment a second engagement appears.

        (b) cl 36.1. More than five hours worked "on any one day" requires a
            meal break of at least thirty minutes. Two engagements that abut —
            or nearly — cross the threshold together while each stays under it,
            so both pass HC-8 and the shape gate.

            The gap BETWEEN engagements counts as the break, matching
            `dailyMealBreakRule`: someone rostered 06:00-09:00 and again
            11:00-14:00 has plainly had a meal break, and reading it otherwise
            would make every split shift a breach of a clause cl 39 expressly
            permits.

        Formulated PAIRWISE, which is exact for every quantity involved:
        starts, ends, durations and declared breaks are all fixed inputs, so
        whether a given pair breaches is decided before the solve and the only
        variable left is whether one employee holds both.

        RESIDUAL, stated. Three or more engagements in a day whose breach
        emerges only from the total — 2h + 2h + 2h with fifteen-minute gaps is
        six hours worked with no qualifying break, while no PAIR of them
        exceeds five hours. cl 35.4(f) caps casuals at two engagements and
        permanents effectively never hold three in a day, so this is out of
        reach in practice rather than merely unlikely; the labour layer catches
        it at commit either way. Recorded rather than papered over.
        """
        policy = self.data.constraints.compliance_policy
        shifts_by_day = {}
        for s in self.data.shifts:
            shifts_by_day.setdefault(s.shift_date, []).append(s)

        for date, day_shifts in shifts_by_day.items():
            for emp in self.data.employees:
                is_casual_security = (
                    emp.employment_type == 'Casual' and emp.is_security_role
                )
                is_split_pop = emp.employment_type == 'PT'
                def in_shift_break(sh):
                    if emp.is_security_role and policy.security_meal_break_paid:
                        return min(
                            getattr(sh, 'paid_break_minutes', 0) or 0,
                            60,
                        )
                    return getattr(sh, 'unpaid_break_minutes', 0) or 0

                def worked(sh):
                    return max(0, sh.duration_minutes - in_shift_break(sh))

                ex_shifts = [ex for ex in emp.existing_shifts if ex.shift_date == date]

                active = []
                for s in day_shifts:
                    var = self._x.get((emp.id, s.id))
                    if var is not None:
                        active.append((s, var))
                if len(active) + len(ex_shifts) < 2:
                    continue
                if not active:
                    continue

                for i in range(len(active)):
                    for j in range(i + 1, len(active)):
                        s_i, v_i = active[i]
                        s_j, v_j = active[j]

                        breaches = []

                        if is_casual_security and policy.enforce_casual_security_engagement and (
                            worked(s_i) < policy.casual_security_min_engagement_minutes
                            or worked(s_j) < policy.casual_security_min_engagement_minutes
                        ):
                            breaches.append('sec3h')

                        # Order the pair in time before measuring the gap.
                        a_start, a_end = shift_window(s_i)
                        b_start, b_end = shift_window(s_j)
                        if b_start < a_start:
                            a_start, a_end, b_start, b_end = b_start, b_end, a_start, a_end
                        gap = max(0, b_start - a_end)

                        longest_break = max(
                            in_shift_break(s_i), in_shift_break(s_j), gap
                        )
                        if (
                            policy.enforce_daily_meal_break
                            and worked(s_i) + worked(s_j) > policy.daily_meal_break_threshold_minutes
                            and longest_break < policy.daily_meal_break_min_minutes
                        ):
                            breaches.append('meal')

                        if (
                            is_split_pop
                            and policy.split_shift_gap_blocking
                            and getattr(s_i, 'shift_type', 'NORMAL') != 'MULTI_HIRE'
                            and getattr(s_j, 'shift_type', 'NORMAL') != 'MULTI_HIRE'
                            and gap > policy.split_shift_max_gap_minutes
                        ):
                            breaches.append('splitgap')

                        if not breaches:
                            continue

                        # One penalty per breaching pair. `pair >= v_i + v_j - 1`
                        # forces it to 1 only when this employee holds both.
                        pair = self.model.NewBoolVar(
                            f'pair_{"_".join(breaches)}_{emp.id[:4]}_{s_i.id[:4]}_{s_j.id[:4]}'
                        )
                        self.model.Add(pair >= v_i + v_j - 1)
                        # Tier 0: Hard Legal Compliance, same weight as every
                        # other legal cap here.
                        self._hard_legal_slack_terms.append(100_000_000 * pair)

                # Pairings between candidate shift and pinned existing shift
                for s_i, v_i in active:
                    for ex in ex_shifts:
                        breaches = []
                        if is_casual_security and policy.enforce_casual_security_engagement and (
                            worked(s_i) < policy.casual_security_min_engagement_minutes
                            or worked(ex) < policy.casual_security_min_engagement_minutes
                        ):
                            breaches.append('sec3h')

                        a_start, a_end = shift_window(s_i)
                        b_start, b_end = shift_window(ex)
                        if b_start < a_start:
                            a_start, a_end, b_start, b_end = b_start, b_end, a_start, a_end
                        gap = max(0, b_start - a_end)

                        longest_break = max(
                            in_shift_break(s_i), in_shift_break(ex), gap
                        )
                        if (
                            policy.enforce_daily_meal_break
                            and worked(s_i) + worked(ex) > policy.daily_meal_break_threshold_minutes
                            and longest_break < policy.daily_meal_break_min_minutes
                        ):
                            breaches.append('meal')

                        if (
                            is_split_pop
                            and policy.split_shift_gap_blocking
                            and getattr(s_i, 'shift_type', 'NORMAL') != 'MULTI_HIRE'
                            and gap > policy.split_shift_max_gap_minutes
                        ):
                            breaches.append('splitgap')

                        if not breaches:
                            continue

                        # ex is fixed (1), so if v_i == 1, pair is breached
                        pair = self.model.NewBoolVar(
                            f'pair_{"_".join(breaches)}_{emp.id[:4]}_{s_i.id[:4]}_{ex.id[:4]}'
                        )
                        self.model.Add(pair >= v_i)
                        self._hard_legal_slack_terms.append(100_000_000 * pair)

    # -- HC-7: Minimum Contract Hours ------------------------------------------

    def _add_min_contract_hours(self):
        """FT/PT employees must be assigned at least their contracted minimum
        hours. This prevents the solver from ignoring expensive-but-obligated
        staff in favor of cheaper casuals.

        Only applied when min_contract_minutes > 0 (Casuals default to 0).
        Existing committed shifts count toward the minimum.
        """
        for emp in self.data.employees:
            if emp.min_contract_minutes <= 0:
                continue
            terms = [
                net_shift_minutes(s, emp.is_security_role) * self._x[emp.id, s.id]
                for s in self.data.shifts
                if (emp.id, s.id) in self._x
            ]
            if not terms:
                continue
            existing_minutes = sum(
                net_shift_minutes(es, emp.is_security_role) for es in emp.existing_shifts
            )
            remaining_min = max(0, emp.min_contract_minutes - existing_minutes)
            if remaining_min > 0:
                # Soften min contract hours with Tier 1 penalty
                min_h_slack = self.model.NewIntVar(0, remaining_min, f'min_h_slack_{emp.id[:4]}')
                self.model.Add(cp_model.LinearExpr.Sum(terms) + min_h_slack >= remaining_min)
                # Tier 1: Contractual Obligation (100,000 / min). Sized so a
                # roomful of slack still loses to a single uncovered shift.
                self._workload_slack_terms.append(100_000 * min_h_slack)

        contract_count = sum(1 for e in self.data.employees if e.min_contract_minutes > 0)
        logger.info('[ModelBuilder] HC-7: %d employees with contract minimums', contract_count)

    # -- Objective ------------------------------------------------------------

    def _add_objective(self):
        terms = []

        # Helper to append a term to both the main list and a category bucket.
        def _t(expr, category: str):
            terms.append(expr)
            self._term_categories[category].append(expr)

        # -- SC-1: Base cost + preference discount ----------------------------
        for emp in self.data.employees:
            pref = set(emp.preferred_shift_ids)
            for shift in self.data.shifts:
                var = self._x.get((emp.id, shift.id))
                if var is not None:
                    # Cost in cents to keep integer math. Standard Award
                    # Penalty Rates (ICC EBA cl 41.1/41.2/41.3, precedence
                    # PH > Sunday > Saturday) plus the cl 43 night-shift
                    # allowance (MAX, not cumulative, per cl 41.4) — see
                    # `_assignment_cost_cents_with_night` (audit findings #1
                    # and #3). Must stay identical to _assignment_cost_cents above.
                    cost_cents = _assignment_cost_cents_with_night(
                        emp.hourly_rate,
                        emp.employment_type,
                        shift,
                        is_security=emp.is_security_role,
                        policy=self.data.constraints.pricing_policy,
                    )

                    # Apply cost weight (symmetric: 0% -> 0.5x, 50% -> 1.0x, 100% -> 2.0x)
                    cost_mult = _strategy_mult(self.data.strategy.cost_weight)
                    weighted_cost = int(cost_cents * cost_mult)

                    # Preference gives a small discount
                    discount = 500 if shift.id in pref else 0

                    # SOFT Availability penalty — tracked separately so the
                    # availability category captures the soft-window portion.
                    availability_penalty = 0
                    s0, s1 = shift_window(shift)
                    for ov in emp.availability_overrides:
                        if not override_blocks_shift(ov, shift):
                            continue
                        if ov.severity == 'SOFT': availability_penalty += 5000
                        if ov.severity == 'PREFERENCE': availability_penalty += 1000

                    # Note: relaxed-pair penalties are applied via
                    # _relaxed_violations_vars in the SC-9 block below — those
                    # vars track *actual* per-pair overlap/rest violations
                    # introduced when relax_constraints is true. Don't duplicate
                    # them here.
                    cost_expr = (weighted_cost - discount) * var
                    _t(cost_expr, 'cost')
                    if availability_penalty:
                        avail_expr = availability_penalty * var
                        _t(avail_expr, 'availability')


        # -- SC-12: Split-shift allowance (cl 28.4) --------------------------
        #
        # SC-1 prices a shift on its own: hours x cl 41 loading, plus the cl 43
        # night allowance. cl 28.4 is not a property of any one shift — it is
        # one payment for a DAY worked in two parts, so a per-shift cost
        # function structurally cannot carry it, and did not.
        #
        # That mattered because the solver's cost is the number the AutoScheduler
        # SHOWS. The roster grid and payroll both price this allowance
        # (`split-shift-eligibility.ts`, `aggregatePeriodGrossPay.ts`), so the
        # two disagreed about the same roster — and the solver, seeing a split
        # shift as cheaper than it is, would prefer giving a part-timer a second
        # engagement over spreading the work.
        #
        # cl 39.1 confines split shifts to PT and FPT; cl 28.4 pays the
        # allowance to everyone "other than a casual", and full-timers cannot
        # lawfully work one. `normalize_employment_type` collapses
        # 'Flexible Part-Time' onto 'PT', so that single test covers both —
        # matching `detectSplitShiftEligibleIds`, which excludes Casual and
        # Full-Time by name.
        #
        # ONE payment per qualifying day, not one per segment. With cl 35.4(f)
        # capping engagements at two this is the same thing pairwise, but a
        # third same-day engagement would double-count, so the pairs are
        # collapsed onto a single per-day indicator.
        allowance_cents = max(0, self.data.constraints.split_shift_allowance_cents)
        if allowance_cents > 0:
            cost_mult = _strategy_mult(self.data.strategy.cost_weight)
            weighted_allowance = int(allowance_cents * cost_mult)

            shifts_by_day_sc12: dict[str, list] = {}
            for sh in self.data.shifts:
                shifts_by_day_sc12.setdefault(sh.shift_date, []).append(sh)

            for emp in self.data.employees:
                if emp.employment_type != 'PT':
                    continue

                emp_existing_by_date: dict[str, list] = {}
                for ex in emp.existing_shifts:
                    emp_existing_by_date.setdefault(ex.shift_date, []).append(ex)

                all_dates = set(shifts_by_day_sc12.keys()) | set(emp_existing_by_date.keys())
                for date in all_dates:
                    day_shifts = shifts_by_day_sc12.get(date, [])
                    ex_shifts = emp_existing_by_date.get(date, [])

                    active = [
                        (sh, self._x[(emp.id, sh.id)])
                        for sh in day_shifts
                        if (emp.id, sh.id) in self._x
                    ]
                    if len(active) + len(ex_shifts) < 2:
                        continue
                    if not active:
                        continue

                    # Which PAIRS are close enough to be a split shift is fixed
                    # before the solve — only who holds them is a variable.
                    pair_vars = []
                    for i in range(len(active)):
                        for j in range(i + 1, len(active)):
                            s_i, v_i = active[i]
                            s_j, v_j = active[j]
                            a_start, a_end = shift_window(s_i)
                            b_start, b_end = shift_window(s_j)
                            if b_start < a_start:
                                a_start, a_end, b_start, b_end = b_start, b_end, a_start, a_end
                            gap = b_start - a_end
                            cp = self.data.constraints.compliance_policy
                            if gap < 0 or (cp.enforce_split_shift_gap and gap > cp.split_shift_max_gap_minutes):
                                continue
                            pv = self.model.NewBoolVar(
                                f'split_pair_{emp.id[:4]}_{s_i.id[:4]}_{s_j.id[:4]}'
                            )
                            self.model.Add(pv >= v_i + v_j - 1)
                            pair_vars.append(pv)

                    # Candidate vs pinned existing shifts
                    for s_i, v_i in active:
                        for ex in ex_shifts:
                            a_start, a_end = shift_window(s_i)
                            b_start, b_end = shift_window(ex)
                            if b_start < a_start:
                                a_start, a_end, b_start, b_end = b_start, b_end, a_start, a_end
                            gap = b_start - a_end
                            cp = self.data.constraints.compliance_policy
                            if gap < 0 or (cp.enforce_split_shift_gap and gap > cp.split_shift_max_gap_minutes):
                                continue
                            # ex is already committed (indicator 1), so pv >= v_i + 1 - 1 => pv >= v_i
                            pair_vars.append(v_i)

                    if not pair_vars:
                        continue

                    # `day_var >= each pair` charges the allowance once however
                    # many qualifying pairs the day contains. It is only pushed
                    # DOWN by the objective, so the >= direction is enough — the
                    # minimiser will never set it above what a pair forces.
                    day_var = self.model.NewBoolVar(f'split_day_{emp.id[:4]}_{date}')
                    for pv in pair_vars:
                        self.model.Add(day_var >= pv)
                    _t(weighted_allowance * day_var, 'cost')

        # -- SC-3: Uncovered penalty (Tier -1: highest) ----------------------
        # Coverage MUST outrank every soft/softened-hard constraint. A single
        # uncovered priority-1 shift has to be more expensive than any
        # plausible accumulation of legal-tier slack, otherwise the solver
        # chooses "leave shifts uncovered" to satisfy slack on workload,
        # spread, visa, or min-contract limits.
        #
        # Sizing:
        #   Tier 0 (legal): 1e8 / min        → up to ~1e10 per emp per shift
        #   Tier 1 (contract): 1e5 / min     → up to ~1e8 per emp per shift
        #   Coverage base: 1e8 per priority-1 shift  → 1e9+ at priority 10
        #   With weight=100 default → multiplier 1.0; coverage_weight=200 doubles.
        coverage_penalty = int(1_000_000 * self.data.strategy.coverage_weight)
        for shift in self.data.shifts:
            _t(coverage_penalty * shift.priority * self._uncovered[shift.id], 'coverage')

        # -- Layer 3: Fairness Plugin (SC-4, SC-10, SC-11, SC-11b) ------------
        # Strictly disabled in permanent modes (casual-only fairness; active in CASUAL and ALL).
        if not self.is_permanent_mode:
            FairnessPlugin.apply(self, _t)

        # -- SC-5: Overtime penalty (EBA cl 42.2 — tiered, the card's tiers) ---
        policy = self.data.constraints.pricing_policy
        OT_TIER1_MINUTES = policy.overtime_tier1_minutes  # ICC: 3h
        for emp in self.data.employees:
            if emp.min_contract_minutes <= 0:
                continue
            w_var = self._emp_workload_vars.get(emp.id)
            if w_var is None:
                continue
            overtime = self.model.NewIntVar(0, self._minute_ub, f'ot_{emp.id[:6]}')
            self.model.AddMaxEquality(overtime, [w_var - emp.min_contract_minutes, 0])

            tier1 = self.model.NewIntVar(0, OT_TIER1_MINUTES, f'ot_t1_{emp.id[:6]}')
            self.model.AddMinEquality(tier1, [overtime, OT_TIER1_MINUTES])
            tier2 = self.model.NewIntVar(0, self._minute_ub, f'ot_t2_{emp.id[:6]}')
            self.model.AddMaxEquality(tier2, [overtime - OT_TIER1_MINUTES, 0])

            rate_cents_per_min = emp.hourly_rate / 60.0 * 100
            tier1_surcharge_cents_per_min = int(round(rate_cents_per_min * policy.overtime_tier1_surcharge))  # ICC +50%
            tier2_surcharge_cents_per_min = int(round(rate_cents_per_min * policy.overtime_tier2_surcharge))  # ICC +100%

            if tier1_surcharge_cents_per_min > 0:
                _t(tier1_surcharge_cents_per_min * tier1, 'cost')
            if tier2_surcharge_cents_per_min > 0:
                _t(tier2_surcharge_cents_per_min * tier2, 'cost')

        # -- Layer 3: Fatigue Plugin (SC-7 weekly circadian bands) ------------
        FatiguePlugin.apply(self, _t)

        # -- SC-13: FT Paired Consecutive Days Off (cl 35.1(e) guardrail) -----
        for rdo_term in self._rdo_slack_terms:
            _t(rdo_term, 'ft_days_off')

        # -- SC-6: Shift Continuity - reward keeping same employee on adjacent
        shifts_sorted = sorted(self.data.shifts, key=lambda s: shift_window(s)[0])
        continuity_bonus = 200  # cents
        for i in range(len(shifts_sorted) - 1):
            s1 = shifts_sorted[i]
            s2 = shifts_sorted[i + 1]
            _, s1_end = shift_window(s1)
            s2_start, _ = shift_window(s2)
            # Adjacent = s2 starts within 30 min of s1 ending (no gap or tiny gap)
            if 0 <= (s2_start - s1_end) <= 30:
                for emp in self.data.employees:
                    v1 = self._x.get((emp.id, s1.id))
                    v2 = self._x.get((emp.id, s2.id))
                    if v1 is not None and v2 is not None:
                        # 'both' is true if employee works both adjacent shifts
                        both = self.model.NewBoolVar(f'cont_{emp.id[:4]}_{i}')
                        self.model.Add(both == 1).OnlyEnforceIf([v1, v2])
                        self.model.Add(both == 0).OnlyEnforceIf(v1.Not())
                        self.model.Add(both == 0).OnlyEnforceIf(v2.Not())
                        _t(-continuity_bonus * both, 'continuity')

        # -- SC-8: Workload Slack Penalties --------------------------------
        # Slack vars collected during constraint construction; without this
        # loop they would never enter the objective and the "softened" hard
        # constraints would silently be free to violate. Two buckets:
        #   'legal_hard' — 12h/day, 152h/28d, 20-in-28, flexi streak, student
        #                  visa, spread, casual max-2/day. Tiered ABOVE coverage.
        #   'other'      — availability max, contract min, anti-hogging. Soft;
        #                  tiered BELOW coverage (they yield to coverage).
        for slack_term in self._hard_legal_slack_terms:
            _t(slack_term, 'legal_hard')
        for slack_term in self._workload_slack_terms:
            _t(slack_term, 'other')

        # -- SC-9: Relaxed Violations penalty (added in _add_overlap/rest_gap) ---
        if self.data.constraints.relax_constraints:
            for v_var in self._relaxed_violations_vars:
                # $10M penalty per internal overlap
                _t(1_000_000_000 * v_var, 'relaxed_violations')

        # -- B3: Lexicographic objective tiers --------------------------------
        # Single-mode autoscheduler: rather than a manager-tuned weighted sum,
        # the solver optimises three tiers in STRICT priority order (see
        # _solve), locking each at its optimum before moving on:
        #   Tier 1  feasibility + coverage — uncovered shifts, softened-hard
        #           legal/contract slacks ('other'), relaxed-constraint violations.
        #   Tier 2  guardrails — fatigue, fairness/balance, availability & quality.
        #   Tier 3  cost — labour $, the residual tie-breaker.
        # A cheaper roster can therefore NEVER be bought at the price of coverage
        # or a blown fatigue/fairness guardrail. Tiers are assembled from the same
        # per-category term buckets, so objective_breakdown() still itemises every
        # line. ('other' holds only the workload-slack terms appended in SC-8.)
        cat = self._term_categories

        def _cat_sum(names: list[str]):
            exprs = [t for n in names for t in cat[n]]
            return cp_model.LinearExpr.Sum(exprs) if exprs else 0

        # CRIT-1/CRIT-2 fix + policy (2026-07-05): the objective is a strict
        # lexicographic ladder. Previously coverage and ALL workload slacks
        # ('other') shared ONE weighted-sum tier; because a legal slack is 1e8
        # PER MINUTE while an uncovered shift is only ~1e8 total, the solver
        # could buy down legal slack by LEAVING SHIFTS UNCOVERED (once the caps
        # actually computed — CRIT-1). The tiers are now fully separated:
        #
        #   1. legal_hard  — HARD legal caps. ABOVE coverage: the solver never
        #                    auto-generates an illegal roster; an unavoidable
        #                    breach is left uncovered for escalation.
        #   2. coverage    — uncovered shifts + relaxed-constraint violations.
        #   3. soft        — availability max, contract min, anti-hog. These
        #                    YIELD to coverage (cover past someone's stated max
        #                    if that's the only way to staff a shift).
        #   4. guardrail   — fatigue, fairness/balance, availability & quality.
        #   5. cost        — labour $, the residual tie-breaker.
        #
        # Each tier is locked at its optimum before the next (see _solve), so a
        # lawful roster is never traded for coverage/cost/wellbeing, coverage is
        # never traded for anything below it, and so on down the ladder.
        legal_hard_t = _cat_sum(['legal_hard'])
        coverage_t = _cat_sum(['coverage', 'relaxed_violations'])
        soft_t = _cat_sum(['other'])
        guardrail_t = _cat_sum(['fatigue', 'ft_days_off', 'fairness',
                                'undesirable_balance', 'longitudinal_fairness',
                                'availability', 'employment_mix', 'continuity'])
        cost_t = _cat_sum(['cost'])
        fairness_only_t = _cat_sum(['fairness', 'undesirable_balance',
                                    'longitudinal_fairness'])

        # tier_profile selects the priority order of the LOWER tiers only;
        # legal_hard » coverage » soft is invariant across all profiles (a
        # lawful, covered, availability-respecting roster is non-negotiable).
        # 'cheapest' / 'fairest' exist only to generate Pareto alternatives (B4).
        if self.tier_profile == 'cheapest':
            # Cost beats wellbeing → the cheapest lawful, covered roster.
            self._objective_tiers = [
                ('legal', legal_hard_t), ('coverage', coverage_t),
                ('soft', soft_t), ('cost', cost_t), ('guardrail', guardrail_t)]
        elif self.tier_profile == 'fairest':
            # Push balance hardest (fairness as the sole wellbeing objective).
            self._objective_tiers = [
                ('legal', legal_hard_t), ('coverage', coverage_t),
                ('soft', soft_t), ('guardrail', fairness_only_t), ('cost', cost_t)]
        else:  # 'balanced' — the live single-mode policy
            self._objective_tiers = [
                ('legal', legal_hard_t), ('coverage', coverage_t),
                ('soft', soft_t), ('guardrail', guardrail_t), ('cost', cost_t)]

        # Requirement #1 (policy 2026-07): COST IS A PURE TIE-BREAKER. In the live
        # 'balanced' profile cost MUST be the terminal tier, so a cheaper roster can
        # never be bought at the expense of feasibility (legal), coverage, stated
        # availability/contract limits (soft), or the wellbeing guardrails above it.
        # Among rosters that tie on every higher tier, the solver then picks the
        # lowest total labour cost (overtime already priced into the cost tier by
        # SC-5, so marginal hours flow to cheaper labour, e.g. casuals over FT/PT
        # overtime). The 'cheapest'/'fairest' profiles exist ONLY to generate Pareto
        # alternatives (B4) and are never the live solve — see _solve_alternatives.
        if self.tier_profile == 'balanced':
            assert self._objective_tiers[-1][0] == 'cost', (
                "balanced profile must keep 'cost' as the terminal tie-breaker tier"
            )
        # NOTE: the objective itself is set per-tier inside _solve(); we do not
        # call self.model.Minimize() here.

        # -- Search Strategy (Symmetry & Pruning) ----------------------------
        # Prioritize assigning uncovered shifts (biggest impact on objective)
        uncovered_vars = [self._uncovered[s.id] for s in self.data.shifts]
        self.model.AddDecisionStrategy(uncovered_vars, cp_model.CHOOSE_FIRST, cp_model.SELECT_MAX_VALUE)
        
        # Then branch on assignment variables
        x_vars = list(self._x.values())
        self.model.AddDecisionStrategy(x_vars, cp_model.CHOOSE_LOWEST_MIN, cp_model.SELECT_MAX_VALUE)

    # -- E: Greedy warm-start --------------------------------------------------

    def _apply_greedy_hint(self):
        hints = compute_greedy_hint(
            self.data.shifts,
            self.data.employees,
            self._eligibility_map,
            self._rest_eliminated,
            scheduler_mode=self.data.constraints.scheduler_mode,
            min_rest=self.data.constraints.min_rest_minutes,
            policy=self.data.constraints.compliance_policy,
        )
        for (emp_id, shift_id), value in hints.items():
            var = self._x.get((emp_id, shift_id))
            if var is not None:
                self.model.AddHint(var, value)
        # Modern OR-Tools guidance: only hint the assignments we trust.
        # Setting non-hinted vars to 0 over-constrains search.

        # FIX (B): stash the greedy roster so _solve() can fall back to it as a
        # feasible incumbent if CP-SAT times out with no solution on a large
        # model. Only retain the pairs that correspond to a real variable AND
        # were actually assigned (value == 1) — these are the trusted, rest- and
        # eligibility-respecting assignments computed by compute_greedy_hint.
        self._greedy_hint = {
            (emp_id, shift_id): value
            for (emp_id, shift_id), value in hints.items()
            if value == 1 and (emp_id, shift_id) in self._x
        }

        self._metrics.greedy_hint_applied = True

    # -- F: Solve --------------------------------------------------------------

    def _solve(self) -> OptimizerOutput:
        # DELIVERABLE 1 — DETERMINISM
        # CP-SAT's wall-clock limit (`max_time_in_seconds`) introduces
        # hardware/load-dependent nondeterminism: a fast machine can explore
        # more of the search tree before the clock fires, producing a
        # different assignment than a loaded one even with random_seed=42.
        #
        # `max_deterministic_time` is measured in a solver-internal,
        # hardware-independent unit (roughly "work items") so two runs on
        # the same model always explore the same prefix of the search tree
        # and return an identical solution whenever the problem is solved
        # before the deterministic budget is exhausted.
        #
        # TRADEOFF: deterministic time is calibrated on a reference machine;
        # on a slower machine the wall-clock spend per deterministic unit is
        # higher, so a tight `max_deterministic_time` may leave wall-clock
        # budget unused. We therefore set it proportionally to
        # `max_time_seconds * 1000` (empirically ~10× the wall-clock budget
        # in deterministic units) and keep `max_time_in_seconds` as a safety
        # backstop so production runs never spin indefinitely on slow hardware.
        #
        # With `num_workers > 1` each worker runs its own deterministic
        # clock; the first to finish wins, which can reintroduce
        # nondeterminism across hardware. Capping workers to 1 for
        # deterministic operation is the cleanest fix, but is too slow for
        # production. We keep `num_workers` from params (production uses 8)
        # and rely on `random_seed=42` + `max_deterministic_time` to make
        # the portfolio's first solution deterministic on the same hardware.
        # For the regression-test suite `num_workers=2` and short time limits
        # produce fully reproducible results on any single machine.
        params = self.data.solver_params
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = params.max_time_seconds
        # DELIVERABLE 1: deterministic time budget (in solver-internal units)
        solver.parameters.max_deterministic_time = params.max_time_seconds * 1000
        solver.parameters.num_workers = params.num_workers
        solver.parameters.log_search_progress = params.log_search
        solver.parameters.random_seed = 42  # Ensure reproducibility
        # AUTOMATIC_SEARCH lets the multi-worker portfolio (LNS, fixed,
        # core-based, etc.) run in parallel. The AddDecisionStrategy calls
        # in _add_objective remain useful as prioritized hints; FIXED_SEARCH
        # would have honored only the first declared strategy and starved
        # the LNS workers, contributing to UNKNOWN time-outs on busy days.
        solver.parameters.search_branching = cp_model.AUTOMATIC_SEARCH
        # FIX (B): make the greedy warm-start a USABLE incumbent.
        #
        # The greedy hint (`_apply_greedy_hint` -> AddHint) only pins the
        # assignments we trust, leaving the rest of the hint partial. On a large
        # model where tier-1 can't prove feasibility inside the budget, CP-SAT
        # can run the clock out with NO incumbent at all -> status UNKNOWN with 0
        # assignments, and the TS controller then falls back to its own greedy
        # first-fit engine (never taking the optimizer path).
        #
        # The textbook fix is `solver.parameters.repair_hint = True` (repair the
        # partial hint into a complete feasible incumbent). On THIS OR-Tools
        # build (9.15.6755) repair_hint triggers a native LOG(FATAL) abort in
        # MinimizeL1DistanceWithHint / ConfigureSearchHeuristics on the *second*
        # solve in a process -- it crashes the whole worker, which is fatal for
        # the long-lived uvicorn service. So we DO NOT set repair_hint.
        #
        # Instead we keep the greedy roster as an explicit FALLBACK INCUMBENT:
        # the greedy hint is stashed in `_apply_greedy_hint`, and the
        # lexicographic loop below materialises a solution from it if the
        # feasibility-critical FIRST tier ever returns a non-(OPTIMAL|FEASIBLE)
        # status with no incumbent -- reporting FEASIBLE with the greedy roster
        # rather than UNKNOWN/0. Combined with the front-loaded budget (FIX A),
        # this guarantees the solver never silently degrades to UNKNOWN/0 when a
        # greedy-feasible roster exists.

        # -- B3: Lexicographic (preemptive) optimisation ----------------------
        # Optimise each tier in strict priority order, locking it at its optimum
        # before the next is touched. The model is built once and re-solved per
        # tier; the wall/deterministic budget is split across tiers so total
        # solve time stays bounded. Defensive fallback to a single combined solve
        # if tiers were never assembled.
        tiers = self._objective_tiers or [
            ('all', cp_model.LinearExpr.Sum(
                [t for lst in self._term_categories.values() for t in lst]))
        ]
        n_tiers = len(tiers)

        # FIX (A): front-load the per-tier budget instead of splitting it evenly.
        # The first tier (coverage) is the feasibility-critical one: it must find
        # a first feasible solution for the WHOLE model. An even split (e.g. 90s/3
        # = 30s) starves it on large production problems (806 shifts / 103 staff),
        # so tier-1 returns UNKNOWN and the lexicographic loop breaks with 0
        # assignments. We give the first tier the bulk of the budget and split the
        # remainder evenly across the lower-priority refinement tiers.
        #
        # Allocation is a PURE FUNCTION of params.max_time_seconds and tier index
        # (no wall-clock carry-over) so the deterministic budget — and therefore
        # the regression suite's reproducibility — is preserved. The weights sum
        # to 1.0, so the total across tiers stays <= params.max_time_seconds and
        # the TS client's `solverBudgetSec*1000 + 30_000` timeout is never blown.
        # CRIT-2: coverage is no longer tier-1 (the hard-legal tier now precedes
        # it), but legal-slack minimisation is cheap (drive slack to its floor),
        # so we hand the COVERAGE tier the bulk and give the cheap tiers around
        # it a thin slice. Located by name so it survives tier-order changes;
        # coverage absorbs the remainder, guaranteeing it the majority share.
        if n_tiers <= 1:
            tier_weights = [1.0]
        else:
            cov_idx = next((i for i, (name, _) in enumerate(tiers)
                            if name == 'coverage'), 0)
            PRE, AFTER = 0.1, 0.1  # cheap tiers before/after coverage
            n_after = n_tiers - cov_idx - 1
            tier_weights = [PRE if i < cov_idx else AFTER for i in range(n_tiers)]
            tier_weights[cov_idx] = max(0.05, 1.0 - PRE * cov_idx - AFTER * n_after)

        status_code = cp_model.UNKNOWN
        self._tier_values: dict[str, float] = {}
        # FIX (B) — best feasible solution found across the tiers. A LATER tier
        # timing out (UNKNOWN) must NOT discard the feasible solution a PRIOR
        # tier already proved: on this large production model tier-1 (coverage)
        # reaches OPTIMAL but tier-2 (guardrail) then times out, and reading
        # solver.value() after that failed solve would lose tier-1's roster. We
        # therefore snapshot the (emp_id,shift_id) assignment values and the set
        # of uncovered shifts after every OPTIMAL/FEASIBLE tier, and report the
        # most-refined snapshot. `best_status_code` is the status of that
        # snapshot (the prior good tier), not the failed final solve.
        best_solution: Optional[dict[tuple[str, str], int]] = None
        best_uncovered: Optional[set[str]] = None
        best_status_code = cp_model.UNKNOWN
        completed_all_tiers = True
        for idx, (tier_name, tier_expr) in enumerate(tiers):
            per_tier_wall = max(0.05, params.max_time_seconds * tier_weights[idx])
            solver.parameters.max_time_in_seconds = per_tier_wall
            solver.parameters.max_deterministic_time = per_tier_wall * 1000
            self.model.Minimize(tier_expr)
            status_code = solver.solve(self.model)
            if status_code not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                # This tier produced no usable solution within its budget.
                #   - If a PRIOR tier already found one (best_solution is set),
                #     stop refining and keep that feasible roster — the
                #     lexicographic guarantee (coverage locked first) still holds.
                #   - If this is the FIRST tier and it found nothing, CP-SAT has
                #     no incumbent at all (a time-out on a huge model, NOT a proof
                #     of infeasibility). We leave best_solution=None and let the
                #     greedy fallback (below) materialise an incumbent rather than
                #     returning UNKNOWN/0 and forcing the controller off the
                #     optimizer path.
                completed_all_tiers = False
                break
            # Snapshot this tier's (more-refined) feasible solution.
            best_solution = {
                key: solver.value(var) for key, var in self._x.items()
            }
            best_uncovered = {
                s.id for s in self.data.shifts
                if solver.value(self._uncovered[s.id]) == 1
            }
            best_status_code = status_code
            opt_val = solver.objective_value
            self._tier_values[tier_name] = opt_val
            # Lock this tier at its optimum so lower-priority tiers cannot regress
            # it. Skip the final tier and constant (empty) tiers. Objective values
            # are integer here, so round() is exact and keeps the optimum feasible.
            if idx < n_tiers - 1 and not isinstance(tier_expr, int):
                self.model.Add(tier_expr <= int(round(opt_val)))
        # Whether the FINAL solver.solve() call itself was feasible — captured
        # BEFORE we overwrite status_code with the best-snapshot status. Only
        # when this is true does the live solver still hold a solution we can
        # read via solver.value() / objective_breakdown().
        final_solve_feasible = status_code in (cp_model.OPTIMAL, cp_model.FEASIBLE)
        # The reported status is that of the best snapshot we actually kept (a
        # later tier may have timed out after an earlier tier solved).
        status_code = best_status_code

        STATUS = {
            cp_model.OPTIMAL:    'OPTIMAL',
            cp_model.FEASIBLE:   'FEASIBLE',
            cp_model.INFEASIBLE: 'INFEASIBLE',
            cp_model.UNKNOWN:    'UNKNOWN',
            cp_model.MODEL_INVALID: 'MODEL_INVALID',
        }
        status = STATUS.get(status_code, 'UNKNOWN')

        # `solver_solved` == we kept a real CP-SAT solution snapshot (from this
        # tier or a prior one). `last_solve_feasible` == the FINAL solve call
        # itself was feasible, so the live solver state still holds a solution and
        # solver.value()/objective_breakdown() are safe to read directly.
        solver_solved = best_solution is not None
        last_solve_feasible = final_solve_feasible

        # FIX (B) — greedy fallback incumbent. Only when CP-SAT found NOTHING at
        # all (no snapshot from any tier) AND the model wasn't proven INFEASIBLE
        # / MODEL_INVALID: a tier-1 time-out (UNKNOWN) on a huge model. Rather
        # than degrading to UNKNOWN/0 (which makes the controller discard the
        # optimizer entirely), materialise the greedy warm-start roster — a real,
        # rest-/eligibility-respecting assignment — and report FEASIBLE.
        used_greedy_fallback = (
            not solver_solved
            and status_code not in (cp_model.INFEASIBLE, cp_model.MODEL_INVALID)
            and bool(self._greedy_hint)
        )
        if used_greedy_fallback:
            logger.warning(
                '[ModelBuilder] CP-SAT found no incumbent (%s); falling back to '
                'greedy warm-start roster (%d assignments).',
                status, len(self._greedy_hint),
            )
            status = 'FEASIBLE'
        elif solver_solved:
            # Report the kept snapshot's status (OPTIMAL/FEASIBLE), which may
            # differ from the final tier's UNKNOWN time-out.
            status = STATUS.get(best_status_code, status)

        assignments: list[AssignmentProposal] = []
        unassigned: list[str] = []

        if solver_solved or used_greedy_fallback:
            emp_map = {e.id: e for e in self.data.employees}
            shift_map = {s.id: s for s in self.data.shifts}
            # Source of the roster: the best CP-SAT snapshot when one exists,
            # otherwise the stashed greedy roster.
            assigned_shift_ids: set[str] = set()
            if solver_solved:
                pairs = [key for key, v in best_solution.items() if v == 1]
            else:
                pairs = list(self._greedy_hint.keys())
            for emp_id, shift_id in pairs:
                emp = emp_map[emp_id]
                shift = shift_map[shift_id]
                # The priced cost (cl 41 penalties, cl 43 night, Security
                # annualised) — the same figure the objective's cost tier uses —
                # not paid hours x the flat rate.
                cost = self._assignment_cost_cents(emp, shift, self.data.constraints.pricing_policy) / 100.0
                assignments.append(AssignmentProposal(
                    shift_id=shift_id,
                    employee_id=emp_id,
                    employment_type=emp.employment_type,
                    cost=round(cost, 2),
                    rationale=self._assignment_rationale(emp, shift),
                ))
                assigned_shift_ids.add(shift_id)
            if solver_solved:
                unassigned = sorted(best_uncovered or set())
            else:
                unassigned = [
                    s.id for s in self.data.shifts
                    if s.id not in assigned_shift_ids
                ]

        breakdown: Optional[dict[str, int]] = None
        pillars: Optional[dict] = None
        binding: Optional[list] = None
        if last_solve_feasible:
            # objective_breakdown evaluates the term expressions against the LIVE
            # solver solution; only valid when the final solve itself was
            # feasible (i.e. the solver still holds that solution).
            try:
                breakdown = self.objective_breakdown(solver)
            except Exception as _exc:
                logger.warning('[ModelBuilder] objective_breakdown failed: %s', _exc)
        if solver_solved or used_greedy_fallback:
            # Pillars/binding derive purely from the assignment + unassigned
            # lists, so they are valid for the greedy-fallback roster too.
            try:
                pillars = self._compute_pillars(assignments, unassigned)
                binding = self._compute_binding(unassigned)
            except Exception as _exc:
                logger.warning('[ModelBuilder] pillar/binding computation failed: %s', _exc)

        return OptimizerOutput(
            status=status,
            assignments=assignments,
            unassigned_shift_ids=unassigned,
            # solver.objective_value / best_objective_bound are only valid when
            # the final solve itself was feasible. If we kept an earlier-tier
            # snapshot (or the greedy fallback) they would read stale, so fall
            # back to 0.0 in those cases.
            objective_value=(float(sum(breakdown.values())) if breakdown is not None
                             else (solver.objective_value if last_solve_feasible else 0.0)),
            best_objective_bound=solver.best_objective_bound if last_solve_feasible else 0.0,
            # Truly proven optimal only if EVERY tier completed and the final one
            # was OPTIMAL — a prior-tier OPTIMAL with a later-tier time-out does
            # NOT prove the whole lexicographic objective optimal.
            proven_optimal=(completed_all_tiers and best_status_code == cp_model.OPTIMAL),
            metrics=self._metrics,
            objective_breakdown=breakdown,
            tier_values=(getattr(self, '_tier_values', None) or None),
            pillars=pillars,
            binding_constraints=binding,
        )
