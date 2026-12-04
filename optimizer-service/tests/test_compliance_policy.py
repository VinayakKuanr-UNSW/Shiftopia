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
