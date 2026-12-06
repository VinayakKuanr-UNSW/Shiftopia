"""
OR-Tools FastAPI Optimization Service — v2 (Production)

Key improvements over v1:
  - Configurable solver time limit + worker threads
  - Full debug metrics in response (variables, constraints, coverage_rate, timing)
  - INFEASIBLE/UNKNOWN returns graceful response (not 500)
  - Request size guards (max 5000 shifts / 1000 employees)
  - Structured JSON logging

Start:
    pip install -r requirements.txt
    python ortools_runner.py

Or via Docker:
    docker compose up optimizer
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Optional, Union

import anyio
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field

from model_builder import (
    ScheduleModelBuilder,
    OptimizerInput,
    ShiftInput,
    EmployeeInput,
    ExistingShiftInput,
    AvailabilitySlotInput,
    AvailabilityOverrideInput,
    OptimizerConstraints,
    SolverParameters,
    StrategyInput,
    net_shift_minutes,
    existing_blocks_proposal,
    override_blocks_shift,
    envelope_excludes_shift,
    shift_window,
    _slot_covers_shift,
    _slot_in_scope,
    _time_to_abs_minutes,
)
from security import (
    AuthContext,
    install as install_security,
    limiter,
    readiness_status,
    require_auth,
    RATE_OPTIMIZE,
    RATE_AUDIT,
)
from metrics import (
    optimize_requests_total,
    optimize_solve_seconds,
    optimize_coverage_rate,
    optimize_infeasible_total,
    optimize_unknown_total,
    optimize_in_progress,
    audit_requests_total,
    metrics_response,
)

# =============================================================================
# LOGGING
# =============================================================================

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s [%(levelname)s] %(name)s: %(message)s',
)
logger = logging.getLogger('ortools_runner')

# =============================================================================
# CONCURRENCY CAP
# =============================================================================
# Each CP-SAT solve is CPU-bound and can run 30–90 s. Without a cap, N
# simultaneous requests would each spin up `num_workers` OS threads (default 8),
# thrashing the CPU and slowing every solve. The semaphore limits parallel solves
# to OPTIMIZER_MAX_CONCURRENT_SOLVES per process. With gunicorn multi-worker the
# effective cluster-wide cap = WEB_CONCURRENCY × OPTIMIZER_MAX_CONCURRENT_SOLVES.
_MAX_CONCURRENT_SOLVES = int(os.environ.get('OPTIMIZER_MAX_CONCURRENT_SOLVES', '2'))
_solve_semaphore = asyncio.Semaphore(_MAX_CONCURRENT_SOLVES)

# =============================================================================
# PYDANTIC SCHEMAS
# =============================================================================

class ShiftReq(BaseModel):
    id: str
    shift_date: str
    start_time: str
    end_time: str
    duration_minutes: int
    role_id: Optional[str] = None
    required_skill_ids: list[str] = Field(default_factory=list)
    required_license_ids: list[str] = Field(default_factory=list)
    priority: int = 1
    unpaid_break_minutes: int = 0
    # cl 39.2 measures the split-shift spread "excluding meal AND REST breaks",
    # so HC-9 needs the paid pause allotment as well as the unpaid meal break.
    # Without it the solver measures a longer spread than the labour layer does
    # and refuses pairings V8 would accept.
    paid_break_minutes: int = 0
    target_employment_type: Optional[str] = None
    # Narrows a 'PT' target to Flexible Part-Time staff. Declared at the wire
    # boundary (not dataclass-only) so the TS layer's setting actually reaches
    # SC-1 — the same omission that once silently dropped is_sunday.
    target_requires_flexible: bool = False
    level: int = 0
    is_training: bool = False
    # Penalty-rate flags — promoted to the wire boundary so the TS layer
    # can mark a Sunday/PH shift and have the solver actually charge the
    # 1.5×/2.5× rate. Previously these were dataclass-only and silently
    # ignored on the boundary.
    is_sunday: bool = False
    is_saturday: bool = False  # cl 41.1 ×1.25; also derived server-side from shift_date
    is_public_holiday: bool = False
    # The next calendar day is a PH — fairness counts post-midnight minutes as PH.
    is_public_holiday_next_day: bool = False
    # 'NORMAL' or 'MULTI_HIRE' — affects the rest-gap rule (480m vs 600m).
    # MULTI_HIRE handling is currently approximated by AddNoOverlap with
    # the 600m pad; flag is here for forward-compat.
    shift_type: str = 'NORMAL'
    # WHICH JOB this shift belongs to. Availability is declared per job now, so
    # HC-5d cannot decide whether a slot applies without it: a run spans several
    # sub-departments, and a Set-up declaration must not satisfy a Security
    # shift. Declared HERE as well as on the dataclass because pydantic drops
    # undeclared keys silently — the same wire-boundary omission that once made
    # `is_sunday` and `is_security_role` inert. None means unscoped, which
    # matches every slot (legacy behaviour).
    sub_department_id: Optional[str] = None


class ExistingShiftReq(BaseModel):
    """A shift already committed to the employee. Pinned — the optimizer
    treats it as immutable when proposing new assignments."""
    id: str
    shift_date: str
    start_time: str
    end_time: str
    duration_minutes: int
    unpaid_break_minutes: int = 0
    paid_break_minutes: int = 0


class AvailabilityOverrideReq(BaseModel):
    """A window that blocks (HARD) or discourages (SOFT / PREFERENCE)
    assignment. `date` scopes it to one day; omit it for every day."""
    start_time: str
    end_time: str
    severity: str = 'SOFT'
    date: Optional[str] = None


class AvailabilitySlotReq(BaseModel):
    """A declared availability window for an employee on a given date."""
    slot_date: str
    start_time: str
    end_time: str
    # WHICH JOB the employee declared this for. None means every job they hold —
    # that is what every pre-scoping slot carries, so omitting it preserves the
    # old behaviour exactly. See `_slot_in_scope` in model_builder.
    sub_department_id: Optional[str] = None


class EmployeeReq(BaseModel):
    id: str
    name: str
    role_id: Optional[str] = None
    contracted_role_ids: list[str] = Field(default_factory=list)
    employment_type: str = 'Casual'
    hourly_rate: float = 25.0
    max_weekly_minutes: int = 2400
    min_contract_minutes: int = 0
    skill_ids: list[str] = Field(default_factory=list)
    license_ids: list[str] = Field(default_factory=list)
    preferred_shift_ids: list[str] = Field(default_factory=list)
    unavailable_dates: list[str] = Field(default_factory=list)
    # Severity-based availability windows. Objects carry an optional `date`;
    # the legacy `(start, end, severity)` tuple is still accepted and keeps its
    # every-day meaning. See AvailabilityOverrideInput in model_builder.py —
    # without a date this channel could not express a dated one-off exception
    # or leave that has been requested but not yet approved, which are the two
    # things it is most obviously for.
    availability_overrides: list[
        Union[AvailabilityOverrideReq, tuple[str, str, str]]
    ] = Field(default_factory=list)
    # Declared availability slots in the optimization window. When
    # `has_availability_data` is True, these become the only times the
    # employee may be assigned (hard filter).
    availability_slots: list[AvailabilitySlotReq] = Field(default_factory=list)
    has_availability_data: bool = False
    # 'OPT_IN' (casual — an absent slot means unavailable) or 'OPT_OUT' (FT/PT —
    # an absent slot means available, and unavailability must be stated via
    # `unavailable_dates` or a HARD `availability_overrides` entry). See
    # `normalize_availability_mode` in model_builder.py. Defaults to the strict
    # reading, so a client that does not send it behaves exactly as before.
    availability_mode: str = 'OPT_IN'
    # Contract ordinary-hours envelope (HC-5e) — when this contract may be
    # rostered at all, as opposed to what the employee declared. MUST be declared
    # here or Pydantic drops it at the wire boundary and the envelope silently
    # stops binding, which for an FT (who has no slots) means available 24/7.
    # None = unrestricted, the state of every contract in production today.
    ordinary_span_start: Optional[str] = None
    ordinary_span_end: Optional[str] = None
    ordinary_days: list[int] = Field(default_factory=list)
    existing_shifts: list[ExistingShiftReq] = Field(default_factory=list)
    level: int = 0
    is_flexible: bool = False
    is_student: bool = False
    visa_limit: Optional[int] = Field(None, ge=0)  # None ⇒ compliance_policy.student_visa_max_minutes
    contract_weekly_minutes: int = 2280
    # ICC EBA cl 35.x(a) / 12.2(b) — the DECLARED ordinary-hours work cycle.
    # MUST be declared here and not only on the dataclass: pydantic silently
    # drops undeclared keys, which is precisely how is_security_role went
    # missing at the wire and left Sch 3 unenforced on every run.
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
    # Casual fairness-ledger debts: confidence-weighted HOURS per metric
    # (model_builder.FAIRNESS_METRICS). Declared so it survives the wire and
    # reaches EmployeeInput.fairness_debts (consumed by SC-11/SC-11b). Without
    # this the controller's debts are silently dropped here.
    fairness_debts: dict[str, float] = Field(default_factory=dict)
    # Prior-week circadian load in EFFECTIVE MINUTES — SC-7's own unit. Preferred
    # over `initial_fatigue_score * 60`, which overstated prior load ~2.2x and
    # could push an employee past the critical band before any assignment
    # (audit F-07). None = older client; the solver falls back.
    initial_effective_minutes: Optional[float] = None
    # Dates in the horizon an `overtime` / `work_on_rest_day` consent covers
    # (public.compliance_consents, resolved by the controller). D5: without a
    # consent on a date, the solver plans no overtime on it.
    overtime_consent_dates: list[str] = Field(default_factory=list)
    rest_day_consent_dates: list[str] = Field(default_factory=list)


class PricingPolicyReq(BaseModel):
    """The organization's rate-card loadings (pay_rate_card_loadings). Every
    field defaults to ICC Sydney EA 2025, so an older frontend that sends no
    policy prices as before. Bounds mirror the table's CHECK constraints."""
    casual_loading: float = Field(0.25, ge=0, le=1)
    saturday_loading: float = Field(0.25, ge=0, le=3)
    sunday_loading: float = Field(0.50, ge=0, le=3)
    public_holiday_loading: float = Field(1.50, ge=0, le=3)
    night_loading_mon_thu: float = Field(0.20, ge=0, le=3)
    night_loading_fri: float = Field(0.25, ge=0, le=3)
    night_loading_sat_sun: float = Field(0.50, ge=0, le=3)
    overtime_first_hours: float = Field(3.0, ge=0, le=12)
    overtime_first_multiplier: float = Field(1.5, ge=1, le=5)
    overtime_after_multiplier: float = Field(2.0, ge=1, le=5)


class OvertimeCapPolicyReq(BaseModel):
    """V8_OVERTIME_CAP params (Vietnam Labour Code 2019 Art 107)."""
    normal_daily_minutes: int = Field(..., gt=0, le=1440)
    normal_weekly_minutes: int = Field(..., gt=0, le=10080)
    max_daily_overtime_minutes: int = Field(..., ge=0, le=1440)
    max_daily_total_minutes: int = Field(..., gt=0, le=1440)
    max_monthly_overtime_minutes: int = Field(..., ge=0, le=44640)
    max_annual_overtime_minutes: int = Field(..., ge=0, le=527040)
    week_start_dow: int = Field(..., ge=0, le=6)
    requires_consent: bool


class WeeklyRestPolicyReq(BaseModel):
    """V8_WEEKLY_REST params (VN Art 111; HK EO s 17)."""
    min_rest_minutes: int = Field(..., gt=0, le=10080)
    rolling_window: bool
    week_start_dow: int = Field(..., ge=0, le=6)
    continuous_contract_only: bool
    consent_waivable: bool


class CompliancePolicyReq(BaseModel):
    """The organization's compliance rule set, as the solver reads it (see
    model_builder.CompliancePolicy, which owns the meaning and the ICC defaults
    this repeats). None of it is pay: pricing_policy carries the card."""
    multi_hire_min_rest_minutes: int = Field(480, ge=0, le=1440)
    ord_avg_cycle_weeks: int = Field(4, ge=1, le=52)
    ord_avg_weekly_limit_hours: float = Field(38.0, gt=0, le=168)
    security_ord_avg_cycle_weeks: int = Field(8, ge=1, le=52)
    security_ord_avg_weekly_limit_hours: float = Field(42.0, gt=0, le=168)
    max_daily_minutes: int = Field(720, gt=0, le=1440)
    security_max_daily_minutes: int = Field(720, gt=0, le=1440)
    max_shift_minutes: int = Field(720, gt=0, le=1440)
    security_max_shift_minutes: int = Field(720, gt=0, le=1440)
    split_shift_spread_minutes: int = Field(720, gt=0, le=1440)
    casual_security_spread_minutes: int = Field(720, gt=0, le=1440)
    casual_security_min_engagement_minutes: int = Field(180, ge=0, le=720)
    casual_max_daily_engagements: int = Field(2, ge=1, le=10)
    split_shift_max_gap_minutes: int = Field(180, ge=0, le=1440)
    daily_meal_break_threshold_minutes: int = Field(300, ge=0, le=1440)
    daily_meal_break_min_minutes: int = Field(30, ge=0, le=240)
    ft_min_day_minutes: int = Field(456, ge=0, le=1440)
    min_engagement_minutes: int = Field(180, ge=0, le=720)
    min_engagement_sunday_minutes: int = Field(240, ge=0, le=720)
    min_engagement_training_minutes: int = Field(120, ge=0, le=720)
    min_engagement_public_holiday_minutes: int = Field(240, ge=0, le=720)
    max_workdays_in_window: int = Field(20, ge=1, le=366)
    workdays_window_days: int = Field(28, ge=1, le=366)
    max_consecutive_days_flexi_pt: int = Field(10, ge=1, le=366)
    student_visa_max_minutes: int = Field(2880, ge=0, le=40320)
    student_visa_window_days: int = Field(14, ge=1, le=366)
    casual_event_security_min_engagement_minutes: int = Field(240, ge=0, le=720)
    enforce_casual_max_daily_engagements: bool = Field(True)
    enforce_20_in_28: bool = Field(True)
    enforce_streak_limit: bool = Field(True)
    enforce_casual_security_spread: bool = Field(True)
    enforce_casual_security_engagement: bool = Field(True)
    enforce_daily_meal_break: bool = Field(True)
    security_meal_break_paid: bool = Field(True)
    enforce_split_shift_spread: bool = Field(True)
    enforce_split_shift_gap: bool = Field(True)
    split_shift_gap_blocking: bool = Field(False)
    enforce_ft_one_shift_per_day: bool = Field(True)
    overtime_cap: Optional[OvertimeCapPolicyReq] = None
    weekly_rest: Optional[WeeklyRestPolicyReq] = None


class ConstraintsReq(BaseModel):
    min_rest_minutes: int = 600
    enforce_role_match: bool = True
    enforce_skill_match: bool = True
    allow_partial: bool = True
    relax_constraints: bool = False
    # HARD availability + "unset = unavailable" for the auto-scheduler (see
    # OptimizerConstraints.enforce_availability). The live scheduler sends True.
    enforce_availability: bool = False
    # cl 28.4 split-shift allowance in CENTS for the roster's date. MUST be
    # declared here or pydantic drops it at the wire boundary and the objective
    # silently reverts to under-pricing every split shift — the same failure
    # mode that hid `is_security_role` for as long as it went undeclared.
    #
    # Effective-dated on the TypeScript side ($11.13 under EA 2025, $11.70 from
    # 6 Jul 2026, CPI-indexed after that), so it is sent rather than defined
    # here. Default 0 = "caller did not price it", which leaves the objective
    # exactly as it was rather than inventing a rate.
    split_shift_allowance_cents: int = 0
    # Dedicated employment-mode partition ('FT_STANDARD', 'FT_SECURITY', 'PT',
    # 'FPT', 'CASUAL', or None/'ALL' for legacy mixed runs). Declared here so
    # Pydantic forwards it across the wire to OptimizerConstraints.
    scheduler_mode: Optional[str] = None
    # The organization's rate card (see PricingPolicyReq). None = ICC defaults.
    pricing_policy: Optional[PricingPolicyReq] = None
    # The organization's compliance rule set (see CompliancePolicyReq). None =
    # ICC Sydney EA 2025, the one ICC default left outside the seed.
    compliance_policy: Optional[CompliancePolicyReq] = None


class StrategyReq(BaseModel):
    fatigue_weight: int = 50
    fairness_weight: int = 50
    cost_weight: int = 50
    coverage_weight: int = 100


class SolverParamsReq(BaseModel):
    max_time_seconds: float = 30.0
    num_workers: int = 8
    enable_greedy_hint: bool = True
    # Surface the solver's verbose search log when debugging a stuck
    # problem. Off by default — produces ~MB of output per second.
    log_search: bool = False
    # B4 — also compute Pareto "what-if" alternatives (cheapest / most-balanced)
    # for the trade-off explorer. Off by default (adds extra solves).
    compute_alternatives: bool = False
    # Month-long rosters: solve each ISO week in sequence (pinning prior weeks as
    # existing_shifts) so the fairness/cost tiers aren't time-starved on one
    # large monolithic solve. Auto-skipped (monolithic) when <2 ISO weeks.
    decompose_by_week: bool = False


class ExcludedPairReq(BaseModel):
    employee_id: str
    shift_id: str


class OptimizeReq(BaseModel):
    shifts: list[ShiftReq]
    employees: list[EmployeeReq]
    constraints: ConstraintsReq = Field(default_factory=ConstraintsReq)
    strategy: StrategyReq = Field(default_factory=StrategyReq)
    solver_params: SolverParamsReq = Field(default_factory=SolverParamsReq)
    # Forbidden (employee, shift) pairs for the compliance-repair re-solve.
    excluded_pairs: list[ExcludedPairReq] = Field(default_factory=list)


class DebugMetricsRes(BaseModel):
    raw_pairs: int
    eligible_pairs: int
    rest_eliminated_pairs: int
    final_variables: int
    num_constraints: int
    greedy_hint_applied: bool
    preprocess_ms: float
    solve_ms: float
    coverage_rate: float  # assignments / shifts


class AssignmentRes(BaseModel):
    shift_id: str
    employee_id: str
    employment_type: str
    cost: float
    # B5 — per-assignment "why this person" factors (optional).
    rationale: Optional[dict] = None


class OptimizeRes(BaseModel):
    status: str
    assignments: list[AssignmentRes]
    unassigned_shift_ids: list[str]
    objective_value: float
    best_objective_bound: float
    proven_optimal: bool
    debug: DebugMetricsRes
    objective_breakdown: Optional[dict[str, int]] = None
    # B3/B5 — single-mode transparency for the UI.
    tier_values: Optional[dict[str, float]] = None
    pillars: Optional[dict] = None
    binding_constraints: Optional[list[dict]] = None
    # B4 — Pareto "what-if" alternatives for the trade-off explorer.
    alternatives: Optional[list[dict]] = None


# ---- /audit (server-side eligibility audit) -------------------------------
#
# Replaces the controller's per-(employee, shift) `simulate()` fan-out
# (~5 000 round-trips for a 50-shift × 103-employee audit) with a single
# server-side computation. Uses the same `employee_eligible` filter the
# solver uses, plus identifies the *specific* reason each pair was
# rejected so the UI can show a meaningful violation type.

class AuditReq(BaseModel):
    """Audit a target subset of shifts against a candidate employee pool.

    `target_shift_ids` is the subset to audit (typically the uncovered
    shifts from a previous /optimize run). When omitted, every shift is
    audited.
    """
    shifts: list[ShiftReq]
    employees: list[EmployeeReq]
    constraints: ConstraintsReq = Field(default_factory=ConstraintsReq)
    target_shift_ids: Optional[list[str]] = None


class AuditEmployeeRow(BaseModel):
    employee_id: str
    status: str            # 'PASS' | 'FAIL'
    rejection_reasons: list[str]


class AuditShiftRow(BaseModel):
    shift_id: str
    rejection_summary: dict[str, int]  # reason → count
    employees: list[AuditEmployeeRow]


class AuditRes(BaseModel):
    audited_shift_count: int
    rows: list[AuditShiftRow]
    elapsed_ms: float


# =============================================================================
# APP
# =============================================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info('Superman OR-Tools optimizer service v2 started')
    yield
    logger.info('Superman OR-Tools optimizer service stopped')


app = FastAPI(
    title='Superman Workforce Optimizer v2',
    description=(
        'Production CP-SAT solver for shift assignment optimization.\n\n'
        'PROPOSALS ONLY — never writes to the database.\n'
        'TypeScript compliance engine validates every proposal before DB commit.'
    ),
    version='2.0.0',
    lifespan=lifespan,
)

# Phase 3: install CORS allowlist, rate limiter, OpenTelemetry, and the
# auth-posture banner all in one call. Replaces the previous wide-open
# `allow_origins=['*']` middleware. See `security.py` for the env-driven
# config (OPTIMIZER_CORS_ORIGINS, OPTIMIZER_RATE_*, SUPABASE_JWT_SECRET,
# OTEL_EXPORTER_OTLP_ENDPOINT).
install_security(app)

# =============================================================================
# ROUTES
# =============================================================================

@app.get('/metrics', include_in_schema=False)
def prometheus_metrics():
    """Prometheus scrape endpoint — no auth required (standard scraper contract).

    Returns all registered metrics in the Prometheus text exposition format.
    Should be scraped by your Prometheus/VictoriaMetrics instance, NOT
    exposed to the public internet — protect it at the network/firewall layer.
    """
    body, content_type = metrics_response()
    return Response(content=body, media_type=content_type)


@app.get('/health')
def health_check():
    """Liveness probe — process is up. Cheap; no auth, no rate limit.

    K8s should use this for `livenessProbe`. Use `/ready` for
    `readinessProbe` (which also checks JWT + OR-Tools availability).
    """
    try:
        from ortools.sat.python import cp_model  # noqa: F401
        return {
            'status': 'ok',
            'engine': 'CP-SAT',
            'version': '2.0.0',
            'or_tools': 'available',
        }
    except ImportError:
        raise HTTPException(status_code=503, detail='OR-Tools not available')


@app.get('/ready')
def ready_check():
    """Readiness probe — service can actually accept traffic.

    K8s should use this for `readinessProbe`. Returns 503 (not 200)
    when JWT is misconfigured, so the deployment manager refuses to
    route traffic to a misconfigured pod.
    """
    status = readiness_status()
    if not status['ready']:
        raise HTTPException(status_code=503, detail=status)
    return status


@app.post('/optimize', response_model=OptimizeRes)
@limiter.limit(RATE_OPTIMIZE)
async def optimize(
    request: Request,
    auth: AuthContext = Depends(require_auth),
) -> OptimizeRes:
    """
    Run the CP-SAT optimizer and return proposed shift assignments.

    Requires a valid Supabase JWT in `Authorization: Bearer <token>`
    (or OPTIMIZER_AUTH_DISABLED=true for dev). Rate-limited per principal
    (JWT sub, falling back to IP) via OPTIMIZER_RATE_OPTIMIZE (default
    30/minute). Concurrency-capped per process via
    OPTIMIZER_MAX_CONCURRENT_SOLVES (default 2); returns 429 when
    saturated so the caller can retry or fall back to greedy.

    The CP-SAT solve is offloaded to a worker thread via
    anyio.to_thread.run_sync so the event loop remains responsive to
    /health, /ready, and /metrics during a long 30–90 s solve.
    """
    # Correlation ID — accept the client's X-Request-ID and prefix every
    # log line for this request. When a user reports a bad run, grep this
    # ID across browser console, optimizer container logs, and any
    # downstream writers.
    request_id = request.headers.get('X-Request-ID') or '-'
    rid = f'[rid={request_id[:8]} sub={auth.subject[:8]}]'

    try:
        raw_body = await request.json()
        logger.info("%s [optimize] Raw request body received", rid)
        req = OptimizeReq(**raw_body)
    except Exception as e:
        logger.error("%s [optimize] Pydantic validation failed: %s", rid, e)
        raise HTTPException(status_code=400, detail=f"Validation Error: {e}")
    if not req.shifts:
        raise HTTPException(status_code=400, detail='shifts list is empty')
    if not req.employees:
        raise HTTPException(status_code=400, detail='employees list is empty')
    if len(req.shifts) > 5000:
        raise HTTPException(status_code=400, detail='Max 5000 shifts per request')
    if len(req.employees) > 1000:
        raise HTTPException(status_code=400, detail='Max 1000 employees per request')

    logger.info(
        '%s [optimize] %d shifts × %d employees | time_limit=%.1fs workers=%d hint=%s',
        rid, len(req.shifts), len(req.employees),
        req.solver_params.max_time_seconds,
        req.solver_params.num_workers,
        req.solver_params.enable_greedy_hint,
    )

    # ── Concurrency cap ─────────────────────────────────────────────────────
    # Try to acquire immediately (non-blocking). If the semaphore is
    # saturated, return 429 so the caller can retry or fall back to greedy.
    if _solve_semaphore.locked():
        optimize_requests_total.labels(status='rejected_capacity').inc()
        raise HTTPException(
            status_code=429,
            detail=(
                f'Optimizer at capacity ({_MAX_CONCURRENT_SOLVES} concurrent solves). '
                'Retry after the current solves complete.'
            ),
        )

    def _build_employee(e: EmployeeReq) -> EmployeeInput:
        payload = e.model_dump()
        existing = [
            ExistingShiftInput(**{
                k: v for k, v in es.items()
                if k in ExistingShiftInput.__dataclass_fields__
            })
            for es in payload.pop('existing_shifts', []) or []
        ]
        slots = [
            AvailabilitySlotInput(**{
                k: v for k, v in s.items()
                if k in AvailabilitySlotInput.__dataclass_fields__
            })
            for s in payload.pop('availability_slots', []) or []
        ]
        return EmployeeInput(
            **{
                k: v for k, v in payload.items()
                if k in EmployeeInput.__dataclass_fields__
                and k not in ('existing_shifts', 'availability_slots')
            },
            existing_shifts=existing,
            availability_slots=slots,
        )

    data = OptimizerInput(
        shifts=[ShiftInput(**{k: v for k, v in s.model_dump().items() if k in ShiftInput.__dataclass_fields__}) for s in req.shifts],
        employees=[_build_employee(e) for e in req.employees],
        constraints=OptimizerConstraints(**{k: v for k, v in req.constraints.model_dump().items() if k in OptimizerConstraints.__dataclass_fields__}),
        strategy=StrategyInput(**{k: v for k, v in req.strategy.model_dump().items() if k in StrategyInput.__dataclass_fields__}) if hasattr(req, 'strategy') else StrategyInput(),
        solver_params=SolverParameters(**{k: v for k, v in req.solver_params.model_dump().items() if k in SolverParameters.__dataclass_fields__}),
        excluded_pairs=[(p.employee_id, p.shift_id) for p in (req.excluded_pairs or [])],
    )

    # ── Offload CPU-bound solve to a worker thread ───────────────────────────
    # anyio.to_thread.run_sync releases the event loop for the entire
    # duration of build_and_solve (30–90 s), keeping /health, /ready, and
    # /metrics responsive under load.
    t_start = time.perf_counter()
    try:
        async with _solve_semaphore:
            optimize_in_progress.inc()
            try:
                builder = ScheduleModelBuilder(data)
                output = await anyio.to_thread.run_sync(
                    builder.build_and_solve,
                    abandon_on_cancel=False,  # CP-SAT manages its own timeout
                )
            finally:
                optimize_in_progress.dec()
    except Exception as exc:
        logger.exception('%s [optimize] Unexpected error: %s', rid, exc)
        optimize_requests_total.labels(status='error').inc()
        raise HTTPException(status_code=500, detail=f'Solver error: {exc}')

    solve_wall_seconds = time.perf_counter() - t_start

    m = output.metrics
    coverage_rate = len(output.assignments) / max(len(req.shifts), 1)

    # ── Record Prometheus metrics ────────────────────────────────────────────
    optimize_requests_total.labels(status=output.status).inc()
    optimize_solve_seconds.observe(solve_wall_seconds)
    optimize_coverage_rate.observe(coverage_rate)
    if output.status == 'INFEASIBLE':
        optimize_infeasible_total.inc()
    elif output.status == 'UNKNOWN':
        optimize_unknown_total.inc()

    logger.info(
        '%s [optimize] status=%s assignments=%d unassigned=%d coverage=%.0f%% '
        'vars=%d constraints=%d pre=%.1fms solve=%.1fms wall=%.1fs obj=%.1f',
        rid,
        output.status, len(output.assignments), len(output.unassigned_shift_ids),
        coverage_rate * 100,
        m.final_variables, m.num_constraints,
        m.preprocess_ms, m.solve_ms, solve_wall_seconds, output.objective_value,
    )

    return OptimizeRes(
        status=output.status,
        assignments=[
            AssignmentRes(shift_id=a.shift_id, employee_id=a.employee_id,
                          employment_type=a.employment_type, cost=a.cost,
                          rationale=getattr(a, 'rationale', None))
            for a in output.assignments
        ],
        unassigned_shift_ids=output.unassigned_shift_ids,
        objective_value=output.objective_value,
        best_objective_bound=output.best_objective_bound,
        proven_optimal=output.proven_optimal,
        debug=DebugMetricsRes(
            raw_pairs=m.raw_pairs,
            eligible_pairs=m.eligible_pairs,
            rest_eliminated_pairs=m.rest_eliminated_pairs,
            final_variables=m.final_variables,
            num_constraints=m.num_constraints,
            greedy_hint_applied=m.greedy_hint_applied,
            preprocess_ms=m.preprocess_ms,
            solve_ms=m.solve_ms,
            coverage_rate=round(coverage_rate, 3),
        ),
        objective_breakdown=output.objective_breakdown,
        tier_values=getattr(output, 'tier_values', None),
        pillars=getattr(output, 'pillars', None),
        binding_constraints=getattr(output, 'binding_constraints', None),
        alternatives=getattr(output, 'alternatives', None),
    )


# =============================================================================
# AUDIT
# =============================================================================
#
# This is the C3 fix from the audit doc. Previously the TS controller
# made one bulk-assignment-controller.simulate() call per (employee,
# shift) pair to populate the "why is this shift uncovered?" report —
# at 50 audited shifts × 103 employees that's ~5 000 round-trips,
# typically 2+ minutes wall-clock. The same eligibility logic already
# runs in the solver's `employee_eligible()`. Exposing it via /audit
# collapses everything into a single server-side computation.
#
# The handler returns one row per audited shift, with a per-employee
# breakdown of the rejection reason (or PASS).
#
# Note: this audit covers SOLVER-SIDE eligibility only. The downstream
# V8 compliance engine still runs in the browser to catch divergent
# rules (qualifications expiry, complex multi-rule interactions).
# C3 reduces the *bulk* of audit work from O(N×M) RPCs to O(1).

def _explain_eligibility(
    emp: EmployeeInput, shift: ShiftInput, c: OptimizerConstraints,
) -> list[str]:
    """Run the same checks as `employee_eligible` but return REASON CODES
    instead of a bool. Empty list = eligible.

    Reason codes intentionally mirror the violation types surfaced by the
    TS bulk-validator so the UI can render them with existing labels.
    """
    reasons: list[str] = []

    # Layer 1 (Mode Isolation) — mirrors `employee_eligible` using the compliance policy.
    policy = c.compliance_policy
    if c.scheduler_mode == 'FT_STANDARD':
        if emp.employment_type != 'FT' or emp.is_flexible or emp.is_security_role:
            reasons.append('MODE_MISMATCH')
        if shift.target_employment_type not in (None, 'FT') or shift.target_requires_flexible:
            reasons.append('EMPLOYMENT_TARGET')
        net_mins = net_shift_minutes(shift, is_security=False)
        if net_mins < policy.ft_min_day_minutes:
            reasons.append('FT_MIN_DAILY_HOURS')
        elif net_mins > policy.shift_ceiling_minutes(False):
            reasons.append('MAX_DAILY_HOURS')
    elif c.scheduler_mode == 'FT_SECURITY':
        if emp.employment_type != 'FT' or emp.is_flexible or not emp.is_security_role:
            reasons.append('MODE_MISMATCH')
        if shift.target_employment_type not in (None, 'FT') or shift.target_requires_flexible:
            reasons.append('EMPLOYMENT_TARGET')
        paid_mins = net_shift_minutes(shift, is_security=True, security_meal_break_paid=policy.security_meal_break_paid)
        if paid_mins < policy.ft_min_day_minutes:
            reasons.append('FT_MIN_DAILY_HOURS')
        elif paid_mins > policy.shift_ceiling_minutes(True):
            reasons.append('MAX_DAILY_HOURS')
    elif c.scheduler_mode == 'PT':
        if emp.employment_type != 'PT' or emp.is_flexible:
            reasons.append('MODE_MISMATCH')
        if shift.target_employment_type not in (None, 'PT') or shift.target_requires_flexible:
            reasons.append('EMPLOYMENT_TARGET')
        worked_mins = net_shift_minutes(shift, is_security=emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
        min_req = policy.min_engagement_for(
            'PT', is_security=emp.is_security_role, is_public_holiday=shift.is_public_holiday,
        )
        if worked_mins < min_req:
            reasons.append('MIN_ENGAGEMENT')
        elif worked_mins > policy.shift_ceiling_minutes(emp.is_security_role):
            reasons.append('MAX_DAILY_HOURS')
    elif c.scheduler_mode == 'FPT':
        if emp.employment_type != 'PT' or not emp.is_flexible:
            reasons.append('MODE_MISMATCH')
        if shift.target_employment_type not in (None, 'PT') or (
            shift.target_employment_type == 'PT' and not shift.target_requires_flexible
        ):
            reasons.append('EMPLOYMENT_TARGET')
        worked_mins = net_shift_minutes(shift, is_security=emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
        min_req = policy.min_engagement_for(
            'FPT',
            is_security=emp.is_security_role,
            is_training=shift.is_training,
            is_sunday=shift.is_sunday,
            is_public_holiday=shift.is_public_holiday,
        )
        if worked_mins < min_req:
            reasons.append('MIN_ENGAGEMENT')
        elif worked_mins > policy.shift_ceiling_minutes(emp.is_security_role):
            reasons.append('MAX_DAILY_HOURS')
    elif c.scheduler_mode == 'CASUAL':
        if emp.employment_type != 'Casual':
            reasons.append('MODE_MISMATCH')
        if shift.target_employment_type not in (None, 'Casual') or shift.target_requires_flexible:
            reasons.append('EMPLOYMENT_TARGET')
        worked_mins = net_shift_minutes(shift, is_security=emp.is_security_role, security_meal_break_paid=policy.security_meal_break_paid)
        min_req = policy.min_engagement_for(
            'CASUAL',
            is_security=emp.is_security_role,
            is_training=shift.is_training,
            is_sunday=shift.is_sunday,
            is_public_holiday=shift.is_public_holiday,
        )
        if worked_mins < min_req:
            reasons.append('MIN_ENGAGEMENT')
        elif worked_mins > policy.shift_ceiling_minutes(emp.is_security_role):
            reasons.append('MAX_DAILY_HOURS')

    # Calendar-day unavailability
    if shift.shift_date in emp.unavailable_dates:
        reasons.append('UNAVAILABLE_DATE')

    # Role / skill / license
    if c.enforce_role_match and shift.role_id:
        if shift.role_id not in emp.contracted_role_ids:
            reasons.append('ROLE_MISMATCH')
    if c.enforce_skill_match and shift.required_skill_ids:
        if not set(shift.required_skill_ids).issubset(set(emp.skill_ids)):
            reasons.append('QUALIFICATION_MISSING')
    if c.enforce_skill_match and shift.required_license_ids:
        if not set(shift.required_license_ids).issubset(set(emp.license_ids)):
            reasons.append('QUALIFICATION_MISSING')

    # Existing-shift overlap / rest gap / same-day labour rules
    if emp.existing_shifts and existing_blocks_proposal(
        shift,
        emp.existing_shifts,
        c.min_rest_minutes,
        emp=emp,
        scheduler_mode=c.scheduler_mode,
        policy=c.compliance_policy,
    ):
        if not c.relax_constraints:
            reasons.append('REST_GAP')

    # HC-5c: Employment Isolation. This mirrors `employee_eligible` and MUST
    # stay in step with it — a gap here is worse than a missing reason code: it
    # reports an off-target employee as PASS, so the audit report tells a
    # manager that someone the solver can never place was "eligible, the solver
    # just chose otherwise". Compare the (type, is_flexible) TUPLE for the same
    # reason employee_eligible does: `normalize_employment_type()` collapses
    # 'Flexible Part-Time' onto 'PT'.
    if shift.target_employment_type:
        if emp.employment_type != shift.target_employment_type:
            if 'EMPLOYMENT_TARGET' not in reasons:
                reasons.append('EMPLOYMENT_TARGET')
        elif shift.target_requires_flexible and not emp.is_flexible:
            reasons.append('EMPLOYMENT_TARGET_FLEXIBLE')

    # Degenerate duration guard — mirrors `employee_eligible` (`<= 0`).
    if shift.duration_minutes <= 0:
        reasons.append('SHIFT_TOO_SHORT')

    # HARD availability override windows
    for ov in emp.availability_overrides:
        if ov.severity == 'HARD' and override_blocks_shift(ov, shift):
            reasons.append('HARD_AVAILABILITY_BLOCK')
            break

    # HC-5e: contract ordinary-hours envelope. Reported separately from
    # OUTSIDE_DECLARED_AVAILABILITY because the fix differs — a declaration can be
    # widened by the employee, a contract span cannot.
    if envelope_excludes_shift(emp, shift):
        reasons.append('OUTSIDE_CONTRACT_ORDINARY_HOURS')

    # Declared availability slots (HC-5d). MUST mirror `employee_eligible`,
    # including its OPT_IN / OPT_OUT split — this block previously carried only
    # the OPT_IN half, so every permanent the solver could legitimately place
    # was reported to the manager as OUTSIDE_DECLARED_AVAILABILITY. That is the
    # failure this function's own header warns about, inverted: the audit
    # claiming someone is ineligible when the solver knows they are not.
    #
    # Scoped by JOB as well, on both halves — `_slot_in_scope` is imported from
    # the same module the solver uses rather than reimplemented here, because
    # the two drifting apart is precisely the failure the paragraph above
    # describes: an audit that disagrees with the model tells the manager a
    # confident story about a decision that was never made.
    s0, s1 = shift_window(shift)
    covered = any(
        slot.slot_date == shift.shift_date
        and _slot_in_scope(slot, shift)
        and _slot_covers_shift(slot, s0, s1)
        for slot in emp.availability_slots
    )

    if emp.availability_mode == 'OPT_OUT':
        # Per-date: a declaration on this date binds it; silence leaves it open.
        declared_today = any(
            s.slot_date == shift.shift_date and _slot_in_scope(s, shift)
            for s in emp.availability_slots
        )
        if declared_today and not covered:
            reasons.append('OUTSIDE_DECLARED_AVAILABILITY')
    elif c.enforce_availability or emp.has_availability_data:
        if not covered:
            reasons.append('OUTSIDE_DECLARED_AVAILABILITY')

    return reasons


@app.post('/audit', response_model=AuditRes)
@limiter.limit(RATE_AUDIT)
async def audit(
    request: Request,
    auth: AuthContext = Depends(require_auth),
) -> AuditRes:
    """Server-side eligibility audit — replaces the per-pair TS RPC fan-out.

    Returns, for each requested shift, the eligibility status of every
    employee in the candidate pool plus the specific rejection reason(s).

    Auth: same Supabase JWT contract as /optimize. Rate limit:
    OPTIMIZER_RATE_AUDIT (default 60/minute per principal).

    For large payloads (50 shifts × 1000 employees = 50 000 comparisons)
    the Python loop can occupy the thread for tens of milliseconds. The
    computation is offloaded to a worker thread so the event loop stays
    responsive.
    """
    request_id = request.headers.get('X-Request-ID') or '-'
    rid = f'[rid={request_id[:8]} sub={auth.subject[:8]}]'

    try:
        raw_body = await request.json()
        req = AuditReq(**raw_body)
    except Exception as e:
        logger.error('%s [audit] Pydantic validation failed: %s', rid, e)
        raise HTTPException(status_code=400, detail=f'Validation Error: {e}')

    if not req.shifts:
        raise HTTPException(status_code=400, detail='shifts list is empty')
    if not req.employees:
        raise HTTPException(status_code=400, detail='employees list is empty')

    # Reuse the optimize endpoint's payload→dataclass adapter so the
    # eligibility logic sees identical inputs to the solver.
    def _build_employee(e: EmployeeReq) -> EmployeeInput:
        payload = e.model_dump()
        existing = [
            ExistingShiftInput(**{
                k: v for k, v in es.items()
                if k in ExistingShiftInput.__dataclass_fields__
            })
            for es in payload.pop('existing_shifts', []) or []
        ]
        slots = [
            AvailabilitySlotInput(**{
                k: v for k, v in s.items()
                if k in AvailabilitySlotInput.__dataclass_fields__
            })
            for s in payload.pop('availability_slots', []) or []
        ]
        return EmployeeInput(
            **{
                k: v for k, v in payload.items()
                if k in EmployeeInput.__dataclass_fields__
                and k not in ('existing_shifts', 'availability_slots')
            },
            existing_shifts=existing,
            availability_slots=slots,
        )

    shifts_dc = [
        ShiftInput(**{
            k: v for k, v in s.model_dump().items()
            if k in ShiftInput.__dataclass_fields__
        })
        for s in req.shifts
    ]
    employees_dc = [_build_employee(e) for e in req.employees]
    constraints_dc = OptimizerConstraints(**{
        k: v for k, v in req.constraints.model_dump().items()
        if k in OptimizerConstraints.__dataclass_fields__
    })

    target_ids = set(req.target_shift_ids) if req.target_shift_ids else None
    targets = [s for s in shifts_dc if target_ids is None or s.id in target_ids]

    def _run_audit() -> tuple[list[AuditShiftRow], float]:
        """Pure-Python eligibility loop — runs in a worker thread."""
        t0 = time.perf_counter()
        rows: list[AuditShiftRow] = []
        for shift in targets:
            summary: dict[str, int] = {}
            emp_rows: list[AuditEmployeeRow] = []
            for emp in employees_dc:
                reasons = _explain_eligibility(emp, shift, constraints_dc)
                if reasons:
                    for r in reasons:
                        summary[r] = summary.get(r, 0) + 1
                    emp_rows.append(AuditEmployeeRow(
                        employee_id=emp.id, status='FAIL', rejection_reasons=reasons,
                    ))
                else:
                    # Pass at the eligibility level — solver still chose not
                    # to assign, which is recorded by the controller as
                    # OPTIMIZER_TRADEOFF in the final UI summary.
                    emp_rows.append(AuditEmployeeRow(
                        employee_id=emp.id, status='PASS', rejection_reasons=[],
                    ))
            rows.append(AuditShiftRow(
                shift_id=shift.id,
                rejection_summary=summary,
                employees=emp_rows,
            ))
        elapsed = round((time.perf_counter() - t0) * 1000, 2)
        return rows, elapsed

    try:
        rows, elapsed_ms = await anyio.to_thread.run_sync(_run_audit, abandon_on_cancel=False)
        audit_requests_total.labels(status='ok').inc()
    except Exception as exc:
        logger.exception('%s [audit] Unexpected error: %s', rid, exc)
        audit_requests_total.labels(status='error').inc()
        raise HTTPException(status_code=500, detail=f'Audit error: {exc}')

    logger.info(
        '%s [audit] %d targets × %d employees → %d rows in %.1fms',
        rid, len(targets), len(employees_dc), len(rows), elapsed_ms,
    )

    return AuditRes(
        audited_shift_count=len(rows),
        rows=rows,
        elapsed_ms=elapsed_ms,
    )


# =============================================================================
# MAIN
# =============================================================================

if __name__ == '__main__':
    import uvicorn
    uvicorn.run(
        'ortools_runner:app',
        host='0.0.0.0',
        port=5005,
        reload=True,
        log_level='info',
    )
