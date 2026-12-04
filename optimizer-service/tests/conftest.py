"""
Shared pytest fixtures for the AutoScheduler optimizer service.

Run from the `optimizer-service/` directory:
    pytest                     # all tests
    pytest tests/test_solver.py -v
    pytest -k "penalty"        # name filter
    pytest --co -q             # list test ids without running

The fixtures produce minimal, focused inputs — enough to exercise one
constraint at a time. If a regression slips in, the failing test will
identify the constraint family within seconds.
"""
from __future__ import annotations

import os
import sys

# Ensure test runs default to disabled auth unless overridden
os.environ.setdefault('OPTIMIZER_AUTH_DISABLED', 'true')

import pytest

# Make the model_builder importable from the tests/ subdirectory.
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Tests run with auth bypassed. Production deployments must NOT set this env.
# `security.py` reads it ONCE at import, and test modules such as
# test_audit_endpoint build their TestClient at import — so it has to be set
# here, before any test module is collected, or a plain `pytest` run gets 503s.
# The auth tests in test_phase3_security set it explicitly per test.
os.environ.setdefault('OPTIMIZER_AUTH_DISABLED', 'true')

from model_builder import (  # noqa: E402
    AvailabilitySlotInput,
    EmployeeInput,
    ExistingShiftInput,
    OptimizerConstraints,
    OptimizerInput,
    ScheduleModelBuilder,
    ShiftInput,
    SolverParameters,
    StrategyInput,
)


# ---------------------------------------------------------------------------
# Builder helpers — concise factories so each test reads as a problem
# statement, not a wall of boilerplate.
# ---------------------------------------------------------------------------

def make_shift(
    sid: str = "s1",
    date: str = "2026-05-15",
    start: str = "09:00",
    end: str = "17:00",
    *,
    role_id: str | None = "role-A",
    priority: int = 1,
    duration_minutes: int | None = None,
    level: int = 0,
    is_training: bool = False,
    target_employment_type: str | None = None,
    unpaid_break_minutes: int = 0,
) -> ShiftInput:
    if duration_minutes is None:
        sh, sm = map(int, start.split(":"))
        eh, em = map(int, end.split(":"))
        mins = (eh * 60 + em) - (sh * 60 + sm)
        if mins <= 0:
            mins += 1440
        duration_minutes = mins
    return ShiftInput(
        id=sid, shift_date=date, start_time=start, end_time=end,
        duration_minutes=duration_minutes, role_id=role_id,
        priority=priority, level=level, is_training=is_training,
        target_employment_type=target_employment_type,
        unpaid_break_minutes=unpaid_break_minutes,
    )


def make_employee(
    eid: str = "e1",
    *,
    employment_type: str = "FT",
    hourly_rate: float = 25.65,
    min_contract_minutes: int = 0,
    max_weekly_minutes: int = 2400,
    level: int = 0,
    is_student: bool = False,
    is_security_role: bool = False,
    visa_limit: int | None = None,
    contracted_role_ids: list[str] | None = None,
    skill_ids: list[str] | None = None,
    license_ids: list[str] | None = None,
    existing_shifts: list[ExistingShiftInput] | None = None,
    availability_slots: list[AvailabilitySlotInput] | None = None,
    has_availability_data: bool = False,
    availability_mode: str = "OPT_IN",
    availability_overrides: list | None = None,
    unavailable_dates: list[str] | None = None,
    ordinary_span_start: str | None = None,
    ordinary_span_end: str | None = None,
    ordinary_days: list[int] | None = None,
    ordinary_hours_cycle_weeks: int = 4,
    ordinary_hours_cycle_anchor: str = "2024-01-01",
) -> EmployeeInput:
    return EmployeeInput(
        id=eid, name=f"Emp-{eid}",
        contracted_role_ids=contracted_role_ids or ["role-A"],
        employment_type=employment_type, hourly_rate=hourly_rate,
        min_contract_minutes=min_contract_minutes,
        max_weekly_minutes=max_weekly_minutes,
        level=level, is_student=is_student, visa_limit=visa_limit,
        is_security_role=is_security_role,
        skill_ids=skill_ids or [], license_ids=license_ids or [],
        existing_shifts=existing_shifts or [],
        availability_slots=availability_slots or [],
        has_availability_data=has_availability_data,
        availability_mode=availability_mode,
        # Pass these through the CONSTRUCTOR, not by assigning the field after
        # the fact: `__post_init__` is what coerces a legacy `(start, end,
        # severity)` tuple into an AvailabilityOverrideInput, and a
        # post-construction assignment skips it.
        availability_overrides=availability_overrides or [],
        unavailable_dates=unavailable_dates or [],
        ordinary_span_start=ordinary_span_start,
        ordinary_span_end=ordinary_span_end,
        ordinary_days=ordinary_days or [],
        ordinary_hours_cycle_weeks=ordinary_hours_cycle_weeks,
        ordinary_hours_cycle_anchor=ordinary_hours_cycle_anchor
    )


def solve(
    shifts: list[ShiftInput],
    employees: list[EmployeeInput],
    *,
    constraints: OptimizerConstraints | None = None,
    strategy: StrategyInput | None = None,
    max_time_seconds: float = 5.0,
):
    """Build + solve, return the OptimizerOutput.

    Tests should assert on `output.status`, `output.assignments`, and
    `output.metrics`. Five-second budget is plenty for these micro-cases.
    """
    data = OptimizerInput(
        shifts=shifts, employees=employees,
        constraints=constraints or OptimizerConstraints(
            min_rest_minutes=600,
            enforce_role_match=False,
            enforce_skill_match=False,
            allow_partial=True,
            relax_constraints=False,
        ),
        strategy=strategy or StrategyInput(),
        solver_params=SolverParameters(
            max_time_seconds=max_time_seconds,
            num_workers=2,
            enable_greedy_hint=True,
            log_search=False,
        ),
    )
    return ScheduleModelBuilder(data).build_and_solve()


# ---------------------------------------------------------------------------
# Common fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def trivial_problem():
    """One shift, one employee, both compatible. Should always solve."""
    return [make_shift()], [make_employee()]
