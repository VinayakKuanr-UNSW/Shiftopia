"""
The solver reads the organization's compliance rule set (compliance Phase 2).

`ConstraintsReq.compliance_policy` carries the values the AutoScheduler resolved
from the organization's rule set; its absence means ICC Sydney EA 2025. These
tests prove every field is LIVE: a non-ICC value changes a decision the solver
makes. A threshold still hardcoded somewhere passes every ICC test silently;
this is the test that catches it.

The rate card no longer binds any of it. `pricing_policy` carries pay numbers
only, so a card cannot loosen or tighten what the solver treats as lawful
(things-we-flag #28).
"""
from __future__ import annotations

from dataclasses import replace

import pytest
from pydantic import ValidationError

from .conftest import make_employee, make_shift, solve
from model_builder import (
    ICC_COMPLIANCE,
    CompliancePolicy,
    ExistingShiftInput,
    OptimizerConstraints,
    OvertimeCapPolicy,
    WeeklyRestPolicy,
    employee_eligible,
    existing_blocks_proposal,
)
from ortools_runner import ConstraintsReq, _explain_eligibility

MON, TUE, SUN = "2027-07-05", "2027-07-06", "2027-07-11"


def _constraints(policy: CompliancePolicy = ICC_COMPLIANCE, **kw) -> OptimizerConstraints:
    base = dict(
        min_rest_minutes=600, enforce_role_match=False, enforce_skill_match=False,
        allow_partial=True, relax_constraints=False, compliance_policy=policy,
    )
    base.update(kw)
    return OptimizerConstraints(**base)


def _existing(sid, date, start, end, **kw) -> ExistingShiftInput:
    s = make_shift(sid, date=date, start=start, end=end)
    return ExistingShiftInput(
        id=sid, shift_date=date, start_time=start, end_time=end,
        duration_minutes=s.duration_minutes, **kw,
    )


# ── Verdict probes: each returns something comparable ────────────────────────

def _assigned(shifts, employees, policy, **kw) -> int:
    return len(solve(shifts, employees, constraints=_constraints(policy, **kw)).assignments)


def _blocks(proposed, existing, emp, policy) -> bool:
    return existing_blocks_proposal(
        proposed, existing, 600, emp=emp, scheduler_mode=None, policy=policy,
    )


def _eligible(emp, shift, policy, mode) -> tuple[bool, tuple[str, ...]]:
    c = _constraints(policy, scheduler_mode=mode)
    return employee_eligible(emp, shift, c), tuple(_explain_eligibility(emp, shift, c))


def _split_cost(policy) -> int:
    emp = make_employee("pt", employment_type="PT", hourly_rate=30.0)
    am = make_shift("am", date=MON, start="07:00", end="11:00")
    pm = make_shift("pm", date=MON, start="13:00", end="17:00")
    out = solve([am, pm], [emp], constraints=_constraints(policy, split_shift_allowance_cents=1170))
    assert len(out.assignments) == 2
    return out.objective_breakdown["cost"]


def _multi_hire(sid, date, start, end):
    s = make_shift(sid, date=date, start=start, end=end)
    s.shift_type = 'MULTI_HIRE'
    return s


def _training(sid, date, start, end):
    return make_shift(sid, date=date, start=start, end=end, is_training=True)


def _day_typed(sid, date, start, end, *, sunday=False, ph=False):
    s = make_shift(sid, date=date, start=start, end=end)
    s.is_sunday, s.is_public_holiday = sunday, ph
    return s


def _week(emp_id, n, **emp_kw):
    """`n` consecutive 8-hour days from Monday, for one employee."""
    emp = make_employee(emp_id, **emp_kw)
    days = [f"2027-07-{5 + i:02d}" for i in range(n)]
    return [make_shift(f"d{i}", date=d, start="08:00", end="16:00") for i, d in enumerate(days)], [emp]


def _days(emp, n, start="09:00", end="12:00"):
    """`n` consecutive days from Monday, one short shift a day, for `emp`."""
    days = [f"2027-07-{5 + i:02d}" for i in range(n)]
    return [make_shift(f"d{i}", date=d, start=start, end=end) for i, d in enumerate(days)], [emp]


def _flexi(eid):
    emp = make_employee(eid, employment_type="PT")
    emp.is_flexible = True
    return emp


CASUAL = dict(employment_type="Casual")
CASUAL_SEC = dict(employment_type="Casual", is_security_role=True)
PT = dict(employment_type="PT")

# (field, non-ICC value, probe taking the policy) — one row per field.
LIVENESS = [
    ("multi_hire_min_rest_minutes", 600,   # 9h after a multi-hire shift: lawful at 8h, not at 10h
     lambda p: _blocks(_multi_hire("p", TUE, "08:00", "12:00"), [_existing("x", MON, "14:00", "23:00")],
                       make_employee("c", **CASUAL), p)),
    ("ord_avg_cycle_weeks", 1,            # 40h in one week: within 4 x 38h, over 1 x 38h
     lambda p: _assigned(*_week("ft", 5, employment_type="FT", ordinary_hours_cycle_weeks=0), p)),
    ("ord_avg_weekly_limit_hours", 0.5,   # 3h against a 2h cycle ceiling
     lambda p: _assigned([make_shift("s", date=MON, start="09:00", end="12:00")], [make_employee("c", **CASUAL)], p)),
    ("security_ord_avg_cycle_weeks", 1,   # 48h in one week: within 8 x 42h, over 1 x 42h
     lambda p: _assigned(*_week("sec", 6, employment_type="FT", is_security_role=True, max_weekly_minutes=3000), p)),
    ("security_ord_avg_weekly_limit_hours", 0.5,
     lambda p: _assigned([make_shift("s", date=MON, start="08:00", end="16:00")],
                         [make_employee("sec", employment_type="FT", is_security_role=True)], p)),
    ("max_daily_minutes", 600,            # two 6h shifts in one day
     lambda p: _assigned([make_shift("am", date=MON, start="06:00", end="12:00"),
                          make_shift("pm", date=MON, start="13:00", end="19:00")], [make_employee("c", **CASUAL)], p)),
    ("security_max_daily_minutes", 540,   # two 5h security shifts in one day
     lambda p: _assigned([make_shift("am", date=MON, start="07:00", end="12:00"),
                          make_shift("pm", date=MON, start="13:00", end="18:00")], [make_employee("c", **CASUAL_SEC)], p)),
    ("max_shift_minutes", 600,            # an 11h full-time shift
     lambda p: _eligible(make_employee("ft"), make_shift("s", date=MON, start="07:00", end="18:30",
                         unpaid_break_minutes=30, target_employment_type="FT"), p, "FT_STANDARD")),
    ("security_max_shift_minutes", 480,   # a 9h full-time security shift
     lambda p: _eligible(make_employee("sec", is_security_role=True),
                         make_shift("s", date=MON, start="07:00", end="16:00", target_employment_type="FT"), p, "FT_SECURITY")),
    ("split_shift_spread_minutes", 660,   # part-time 07:00-11:00 + 14:00-19:00: a 12h net spread
     lambda p: _blocks(make_shift("p", date=MON, start="14:00", end="19:00"), [_existing("x", MON, "07:00", "11:00")],
                       make_employee("pt", **PT), p)),
    ("casual_security_spread_minutes", 660,
     lambda p: _blocks(make_shift("p", date=MON, start="14:00", end="19:00"), [_existing("x", MON, "07:00", "11:00")],
                       make_employee("c", **CASUAL_SEC), p)),
    ("casual_security_min_engagement_minutes", 200,   # a 3h part beside a second shift
     lambda p: _blocks(make_shift("p", date=MON, start="13:00", end="17:00"), [_existing("x", MON, "07:00", "10:00")],
                       make_employee("c", **CASUAL_SEC), p)),
    ("casual_max_daily_engagements", 3,   # a third casual engagement
     lambda p: _blocks(make_shift("p", date=MON, start="15:00", end="17:00"),
                       [_existing("x", MON, "06:00", "08:00"), _existing("y", MON, "10:00", "12:00")],
                       make_employee("c", **CASUAL), p)),
    ("split_shift_max_gap_minutes", 60,   # a 2h gap: a split shift at 3h, not at 1h
     _split_cost),
    ("daily_meal_break_threshold_minutes", 360,   # two abutting 3h parts, no break
     lambda p: _blocks(make_shift("p", date=MON, start="12:00", end="15:00"), [_existing("x", MON, "09:00", "12:00")],
                       make_employee("c", **CASUAL), p)),
    ("daily_meal_break_min_minutes", 45,  # a 30-minute gap between parts
     lambda p: _blocks(make_shift("p", date=MON, start="12:30", end="15:30"), [_existing("x", MON, "09:00", "12:00")],
                       make_employee("c", **CASUAL), p)),
    ("ft_min_day_minutes", 400,           # a 7h full-time day
     lambda p: _eligible(make_employee("ft"), make_shift("s", date=MON, start="09:00", end="16:00",
                         target_employment_type="FT"), p, "FT_STANDARD")),
    ("min_engagement_minutes", 240,       # a 3h casual Monday
     lambda p: _eligible(make_employee("c", **CASUAL), make_shift("s", date=MON, start="09:00", end="12:00"), p, "CASUAL")),
    ("min_engagement_sunday_minutes", 300,  # a 4h casual Sunday
     lambda p: _eligible(make_employee("c", **CASUAL), _day_typed("s", SUN, "09:00", "13:00", sunday=True), p, "CASUAL")),
    ("min_engagement_training_minutes", 90,  # 90 minutes of training
     lambda p: _eligible(make_employee("c", **CASUAL), _training("s", MON, "09:00", "10:30"), p, "CASUAL")),
    ("min_engagement_public_holiday_minutes", 300,  # a 4h public holiday
     lambda p: _eligible(make_employee("c", **CASUAL), _day_typed("s", MON, "09:00", "13:00", ph=True), p, "CASUAL")),
    ("max_workdays_in_window", 19,        # 20 consecutive short days
     lambda p: _assigned(*_days(make_employee("c", **CASUAL), 20), p)),
    ("workdays_window_days", 20,          # 21 consecutive days: over 20-in-28, not over 20-in-20
     lambda p: _assigned(*_days(make_employee("c", **CASUAL), 21), p)),
    ("max_consecutive_days_flexi_pt", 9,  # ten days running for flexible part-time
     lambda p: _assigned(*_days(_flexi("fpt"), 10), p)),
    ("student_visa_max_minutes", 600,     # two 8h days for a student with no visa limit of their own
     lambda p: _assigned(*_days(make_employee("c", is_student=True, **CASUAL), 2, "08:00", "16:00"), p)),
    ("student_visa_window_days", 1,       # 10h limit: two 8h days breach it over 14 days, not over 1
     lambda p: _assigned(*_days(make_employee("c", is_student=True, visa_limit=600, **CASUAL), 2, "08:00", "16:00"), p)),
    ("casual_event_security_min_engagement_minutes", 180,  # 3h of casual event security
     lambda p: _eligible(make_employee("c", **CASUAL_SEC), make_shift("s", date=MON, start="09:00", end="12:00"), p, "CASUAL")),
    ("enforce_casual_max_daily_engagements", False,        # 3 casual shifts on one day: blocked at ICC, allowed when disabled
     lambda p: _assigned([make_shift("s1", date=MON, start="06:00", end="09:00"),
                          make_shift("s2", date=MON, start="10:00", end="13:00"),
                          make_shift("s3", date=MON, start="14:00", end="17:00")], [make_employee("c", **CASUAL)], p)),
    ("enforce_20_in_28", False,                            # 21 consecutive days: blocked at ICC, allowed when disabled
     lambda p: _assigned(*_days(make_employee("c", **CASUAL), 21), p)),
    ("enforce_streak_limit", False,                        # 11 consecutive days for flexi PT: blocked at ICC, allowed when disabled
     lambda p: _assigned(*_days(_flexi("fpt"), 11), p)),
    ("enforce_casual_security_spread", False,              # casual security 13h gross spread: blocked at ICC, allowed when disabled
     lambda p: _blocks(make_shift("p", date=MON, start="15:00", end="19:00"), [_existing("x", MON, "06:00", "10:00")],
                       make_employee("c", **CASUAL_SEC), p)),
    ("enforce_casual_security_engagement", False,          # casual security 2h engagement alongside 2nd shift
     lambda p: _blocks(make_shift("p", date=MON, start="13:00", end="17:00"), [_existing("x", MON, "07:00", "09:00")],
                       make_employee("c", **CASUAL_SEC), p)),
    ("enforce_daily_meal_break", False,                    # two abutting 3h shifts (6h no meal break): blocked at ICC, allowed at WARNING/disabled
     lambda p: _assigned([make_shift("am", date=MON, start="08:00", end="11:00"),
                          make_shift("pm", date=MON, start="11:00", end="14:00")], [make_employee("c", **CASUAL)], p)),
    ("security_meal_break_paid", False,                    # 8h FT security shift with 30m unpaid break: 8h paid under ICC vs 7.5h net (<7.6h floor) under BCEC
     lambda p: _eligible(make_employee("sec", is_security_role=True),
                         make_shift("s", date=MON, start="08:00", end="16:00", unpaid_break_minutes=30, target_employment_type="FT"),
                         p, "FT_SECURITY")),
    ("enforce_split_shift_spread", False,                  # PT 13h net spread: blocked at ICC, allowed when disabled
     lambda p: _blocks(make_shift("p", date=MON, start="15:00", end="19:00"), [_existing("x", MON, "06:00", "10:00")],
                       make_employee("pt", **PT), p)),
    ("enforce_split_shift_gap", False,                     # PT 4h gap: no split-shift allowance under ICC (>3h), charged when gap limit disabled (BCEC)
     lambda p: solve([make_shift("am", date=MON, start="07:00", end="10:00"),
                      make_shift("pm", date=MON, start="14:00", end="17:00")],
                     [make_employee("pt", employment_type="PT", hourly_rate=30.0)],
                     constraints=_constraints(p, split_shift_allowance_cents=1170)).objective_breakdown["cost"]),
    ("split_shift_gap_blocking", True,                     # PT 4h gap: allowed when WARNING (ICC), blocked when retiered to BLOCKING
     lambda p: _assigned([make_shift("am", date=MON, start="07:00", end="10:00"),
                          make_shift("pm", date=MON, start="14:00", end="17:00")], [make_employee("pt", **PT)], p)),
    ("enforce_ft_one_shift_per_day", False,                # two FT shifts on one day: blocked at ICC, allowed when disabled
     lambda p: _blocks(make_shift("p", date=MON, start="14:00", end="18:00", target_employment_type="FT"),
                       [_existing("x", MON, "06:00", "10:00")], make_employee("ft", employment_type="FT"), p)),
    ("overtime_cap", OvertimeCapPolicy(                    # 10h day without consent: allowed at ICC, blocked under VN overtime cap
        normal_daily_minutes=480, normal_weekly_minutes=2880,
        max_daily_overtime_minutes=240, max_daily_total_minutes=720,
        max_monthly_overtime_minutes=2400, max_annual_overtime_minutes=12000,
        week_start_dow=1, requires_consent=True,
     ),
     lambda p: _assigned([make_shift("ot", date=MON, start="08:00", end="18:00")],
                         [make_employee("c", **CASUAL)], p)),
    ("weekly_rest", WeeklyRestPolicy(                      # 7 consecutive days: allowed at ICC, capped at 6 under weekly rest
        min_rest_minutes=1440, rolling_window=False,
        week_start_dow=1, continuous_contract_only=False, consent_waivable=False,
     ),
     lambda p: _assigned(*_days(make_employee("c", **CASUAL), 7), p)),
]


@pytest.mark.parametrize("field,value,probe", LIVENESS, ids=[row[0] for row in LIVENESS])
def test_every_field_changes_a_decision(field, value, probe):
    assert getattr(ICC_COMPLIANCE, field) != value
    assert probe(replace(ICC_COMPLIANCE, **{field: value})) != probe(ICC_COMPLIANCE)


def test_every_field_has_a_liveness_row():
    fields = set(CompliancePolicy.__dataclass_fields__)
    assert {row[0] for row in LIVENESS} == fields


def test_a_twelve_hour_rest_gap_changes_the_solution():
    # 11 hours between Monday's finish and Tuesday's start: lawful at 10h, not at 12h.
    shifts = [make_shift("mon", date=MON, start="09:00", end="17:00"),
              make_shift("tue", date=TUE, start="04:00", end="08:00")]
    emp = [make_employee("c", **CASUAL)]
    assert _assigned(shifts, emp, ICC_COMPLIANCE, min_rest_minutes=600) == 2
    assert _assigned(shifts, emp, ICC_COMPLIANCE, min_rest_minutes=720) == 1


def test_the_wire_defaults_to_icc_and_carries_a_policy():
    def through_the_wire(**wire) -> OptimizerConstraints:
        req = ConstraintsReq(**wire)
        return OptimizerConstraints(**{
            k: v for k, v in req.model_dump().items() if k in OptimizerConstraints.__dataclass_fields__
        })
    assert through_the_wire().compliance_policy == ICC_COMPLIANCE
    c = through_the_wire(compliance_policy={'max_daily_minutes': 600, 'ord_avg_weekly_limit_hours': 37.5})
    assert c.compliance_policy == replace(ICC_COMPLIANCE, max_daily_minutes=600, ord_avg_weekly_limit_hours=37.5)


def test_the_wire_model_and_the_policy_agree_field_by_field():
    from ortools_runner import CompliancePolicyReq
    assert CompliancePolicyReq().model_dump() == {
        f: getattr(ICC_COMPLIANCE, f) for f in CompliancePolicy.__dataclass_fields__
    }


@pytest.mark.parametrize('bad', [
    {'max_daily_minutes': 0},
    {'security_max_shift_minutes': 1500},
    {'min_engagement_minutes': 900},
    {'min_engagement_sunday_minutes': -1},
    {'casual_max_daily_engagements': 0},
])
def test_the_wire_refuses_an_impossible_policy(bad):
    with pytest.raises(ValidationError):
        ConstraintsReq(compliance_policy=bad)


def test_the_rate_card_no_longer_binds_compliance():
    # A card that once tightened the daily cap and the engagement floor is now
    # read for pay only: the shift stays eligible. Before Phase 2 it was refused.
    card = {'ordinary_daily_cap_hours': 10.0, 'min_engagement_minutes': 240}
    req = ConstraintsReq(pricing_policy=card, scheduler_mode='CASUAL')
    c = OptimizerConstraints(**{
        k: v for k, v in req.model_dump().items() if k in OptimizerConstraints.__dataclass_fields__
    })
    cas = make_employee("c", **CASUAL)
    assert employee_eligible(cas, make_shift("s", date=MON, start="09:00", end="12:00"), c)
    assert employee_eligible(cas, make_shift("t", date=MON, start="07:00", end="18:00"), c)


BCEC_COMPLIANCE = CompliancePolicy(
    security_ord_avg_cycle_weeks=4,
    security_ord_avg_weekly_limit_hours=40.25,
    daily_meal_break_threshold_minutes=360,
    min_engagement_sunday_minutes=180,
    min_engagement_training_minutes=180,
    enforce_casual_max_daily_engagements=False,
    enforce_20_in_28=False,
    enforce_casual_security_spread=False,
    enforce_casual_security_engagement=False,
    enforce_daily_meal_break=False,
    security_meal_break_paid=False,
    enforce_split_shift_gap=False,
    split_shift_gap_blocking=False,
)


def test_bcec_vs_icc_solver_divergence():
    # 1. Third casual shift in a day: refused at ICC (only 2 assigned), allowed at BCEC (all 3 assigned).
    three_shifts = [
        make_shift("s1", date=MON, start="06:00", end="09:00"),
        make_shift("s2", date=MON, start="10:00", end="13:00"),
        make_shift("s3", date=MON, start="14:00", end="17:00"),
    ]
    assert _assigned(three_shifts, [make_employee("c", **CASUAL)], ICC_COMPLIANCE) == 2
    assert _assigned(three_shifts, [make_employee("c", **CASUAL)], BCEC_COMPLIANCE) == 3

    # 2. 5h30 worked across abutting shifts with no meal break: blocked at ICC (1 assigned), allowed at BCEC (2 assigned).
    abutting_5h30 = [
        make_shift("am", date=MON, start="08:00", end="11:00"),
        make_shift("pm", date=MON, start="11:00", end="13:30"),
    ]
    assert _assigned(abutting_5h30, [make_employee("c", **CASUAL)], ICC_COMPLIANCE) == 1
    assert _assigned(abutting_5h30, [make_employee("c", **CASUAL)], BCEC_COMPLIANCE) == 2

    # 3. 21 consecutive days: capped at 20 under ICC, all 21 allowed under BCEC (no 20-in-28 rule).
    assert _assigned(*_days(make_employee("c", **CASUAL), 21), ICC_COMPLIANCE) == 20
    assert _assigned(*_days(make_employee("c", **CASUAL), 21), BCEC_COMPLIANCE) == 21

    # 4. Split shift with 4h gap: allowed at BCEC and priced as split shift (no 3h max gap).
    split_4h = [
        make_shift("am", date=MON, start="07:00", end="10:00"),
        make_shift("pm", date=MON, start="14:00", end="17:00"),
    ]
    out_icc = solve(split_4h, [make_employee("pt", employment_type="PT", hourly_rate=30.0)],
                    constraints=_constraints(ICC_COMPLIANCE, split_shift_allowance_cents=1170))
    out_bcec = solve(split_4h, [make_employee("pt", employment_type="PT", hourly_rate=30.0)],
                     constraints=_constraints(BCEC_COMPLIANCE, split_shift_allowance_cents=1170))
    assert len(out_icc.assignments) == 2
    assert len(out_bcec.assignments) == 2
    assert out_bcec.objective_breakdown["cost"] > out_icc.objective_breakdown["cost"]


VN_OVERTIME = OvertimeCapPolicy(
    normal_daily_minutes=480,
    normal_weekly_minutes=2880,
    max_daily_overtime_minutes=240,
    max_daily_total_minutes=720,
    max_monthly_overtime_minutes=2400,
    max_annual_overtime_minutes=12000,
    week_start_dow=1,
    requires_consent=True,
)


def _vn_policy(ot: OvertimeCapPolicy = VN_OVERTIME, wr: WeeklyRestPolicy | None = None) -> CompliancePolicy:
    return replace(
        ICC_COMPLIANCE,
        ord_avg_weekly_limit_hours=168.0,
        enforce_casual_max_daily_engagements=False,
        enforce_20_in_28=False,
        enforce_daily_meal_break=False,
        overtime_cap=ot,
        weekly_rest=wr,
    )


def _with_consents(emp, *, overtime=None, rest_day=None):
    if overtime is not None:
        emp.overtime_consent_dates = list(overtime)
    if rest_day is not None:
        emp.rest_day_consent_dates = list(rest_day)
    return emp


def test_vietnam_overtime_cap_enforces_d5_consent_and_daily_monthly_annual_caps():
    # D5: without a standing consent on MON, a 10h shift (2h overtime) is NOT assigned;
    # with an overtime consent covering MON, the 10h shift IS assigned.
    ten_h = [make_shift("ot", date=MON, start="08:00", end="18:00")]
    no_consent = make_employee("vn1", **CASUAL, max_weekly_minutes=4000)
    with_consent = _with_consents(make_employee("vn2", **CASUAL, max_weekly_minutes=4000), overtime=[MON])
    assert _assigned(ten_h, [no_consent], _vn_policy()) == 0
    assert _assigned(ten_h, [with_consent], _vn_policy()) == 1

    # Daily overtime cap (max_daily_overtime_minutes = 120): a 11h shift (3h OT) is refused even with consent.
    tight_daily = replace(VN_OVERTIME, max_daily_overtime_minutes=120)
    eleven_h = [make_shift("ot11", date=MON, start="07:00", end="18:00")]
    assert _assigned(eleven_h, [with_consent], _vn_policy(tight_daily)) == 0
    assert _assigned(ten_h, [with_consent], _vn_policy(tight_daily)) == 1

    # Monthly overtime cap (max_monthly_overtime_minutes = 240): three 10h days (3x2h = 360m OT) -> only 2 assigned.
    three_days = [f"2027-07-{5 + i:02d}" for i in range(3)]
    shifts_3 = [make_shift(f"s{i}", date=d, start="08:00", end="18:00") for i, d in enumerate(three_days)]
    emp_3 = _with_consents(make_employee("vn3", **CASUAL, max_weekly_minutes=4000), overtime=three_days)
    tight_month = replace(VN_OVERTIME, max_monthly_overtime_minutes=240)
    assert _assigned(shifts_3, [emp_3], _vn_policy(tight_month)) == 2
    assert _assigned(shifts_3, [emp_3], _vn_policy(VN_OVERTIME)) == 3

    # Annual overtime cap across a month boundary: Jul 30 (2h OT) + Aug 2 (2h OT) = 240m OT;
    # annual cap 180m allows only 1 even though monthly cap 240m allows both.
    cross_month = ["2027-07-30", "2027-08-02"]
    shifts_xm = [make_shift(f"x{i}", date=d, start="08:00", end="18:00") for i, d in enumerate(cross_month)]
    emp_xm = _with_consents(make_employee("vn4", **CASUAL, max_weekly_minutes=4000), overtime=cross_month)
    tight_year = replace(VN_OVERTIME, max_monthly_overtime_minutes=240, max_annual_overtime_minutes=180)
    assert _assigned(shifts_xm, [emp_xm], _vn_policy(tight_year)) == 1
    assert _assigned(shifts_xm, [emp_xm], _vn_policy(VN_OVERTIME)) == 2


def test_weekly_rest_rolling_fixed_and_consent_waiver():
    # HK rolling 7-day rest day, waivable by work_on_rest_day consent:
    hk_rest = WeeklyRestPolicy(
        min_rest_minutes=1440,
        rolling_window=True,
        week_start_dow=0,
        continuous_contract_only=True,
        consent_waivable=True,
    )
    seven_days = [f"2027-07-{5 + i:02d}" for i in range(7)]
    shifts_7 = [make_shift(f"d{i}", date=d, start="09:00", end="12:00") for i, d in enumerate(seven_days)]
    emp_no_waiver = make_employee("hk1", **CASUAL)
    emp_waived = _with_consents(make_employee("hk2", **CASUAL), rest_day=seven_days)
    assert _assigned(shifts_7, [emp_no_waiver], _vn_policy(ot=None, wr=hk_rest)) == 6
    assert _assigned(shifts_7, [emp_waived], _vn_policy(ot=None, wr=hk_rest)) == 7

    # Wire round-trip for nested overtime_cap and weekly_rest policies:
    req = ConstraintsReq(compliance_policy={
        'overtime_cap': VN_OVERTIME.__dict__,
        'weekly_rest': hk_rest.__dict__,
    })
    c = OptimizerConstraints(**{
        k: v for k, v in req.model_dump().items() if k in OptimizerConstraints.__dataclass_fields__
    })
    assert c.compliance_policy.overtime_cap == VN_OVERTIME
    assert c.compliance_policy.weekly_rest == hk_rest
