// k6 read load against the bench through Kong: PostgREST (with RLS, as each
// signed-in user), the get-roster-view edge function and a KPI RPC — the
// requests the roster, My Roster and Insights pages make.
// Config (/bench/reads-config.json) is written by scripts/bench/run.sh.
//
// Open-loop load: requests arrive at a set rate whatever the latency, so a slow
// server shows as latency and dropped iterations, not as a lower offered load.
//   MODE=ladder  READ_LADDER=10,25,50,100,150 STEP_SEC=300   one scenario per rate, back to back
//   MODE=steady  RATE=50 DURATION_SEC=1800 SCENARIO=mixed    one rate for the whole phase
//   MODE=vu1     DURATION_SEC=120                            one user, one request at a time (cost)
import http from 'k6/http';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import { check } from 'k6';

const cfg = JSON.parse(open('/bench/reads-config.json'));
const REQUESTS = ['roster_subdept_week', 'roster_dept_week', 'my_roster', 'get_roster_view', 'bidding_kpis'];

function arrival(rate, durationSec, startSec) {
  return {
    executor: 'constant-arrival-rate',
    rate, timeUnit: '1s', duration: `${durationSec}s`, startTime: `${startSec}s`,
    preAllocatedVUs: Math.max(10, rate * 2), maxVUs: Math.max(50, rate * 6),
  };
}

function scenarios() {
  const mode = __ENV.MODE || 'ladder';
  const duration = Number(__ENV.DURATION_SEC || 120);
  if (mode === 'vu1') {
    return { vu1: { executor: 'constant-vus', vus: 1, duration: `${duration}s` } };
  }
  if (mode === 'steady') {
    return { [__ENV.SCENARIO || 'steady']: arrival(Number(__ENV.RATE || 50), duration, 0) };
  }
  const step = Number(__ENV.STEP_SEC || 300);
  const out = {};
  (__ENV.READ_LADDER || '10,25,50,100,150').split(',').map(Number).forEach((rate, i) => {
    out[`read_r${String(rate).padStart(3, '0')}`] = arrival(rate, step, i * step);
  });
  return out;
}

// k6 keeps per-tag sub-metrics only for metrics that have a threshold, so every
// scenario x request gets an always-true one; the report judges the numbers.
function thresholds(names) {
  const t = {};
  for (const s of names) {
    t[`http_reqs{scenario:${s}}`] = ['count>=0'];
    t[`http_req_failed{scenario:${s}}`] = ['rate>=0'];
    t[`dropped_iterations{scenario:${s}}`] = ['count>=0'];
    for (const r of REQUESTS) t[`http_req_duration{scenario:${s},name:${r}}`] = ['max>=0'];
  }
  return t;
}

const SCENARIOS = scenarios();
export const options = {
  scenarios: SCENARIOS,
  thresholds: thresholds(Object.keys(SCENARIOS)),
  summaryTrendStats: ['p(50)', 'p(95)', 'p(99)', 'max', 'count'],
};

// PostgREST only verifies the token's signature, so its requests use tokens
// signed with the bench's JWT secret and can act as any of the users. The edge
// function asks GoTrue for the session (auth.getUser), so it gets real sign-ins:
// SESSIONS managers, kept under GoTrue's default sign-in rate limit (30 / 5 min):
// run.sh spaces its k6 runs so each one's sign-ins fit in a fresh window.
const SESSIONS = Number(__ENV.K6_SESSIONS || 20);

export function setup() {
  const sessions = [];
  for (const m of cfg.managers.slice(0, SESSIONS)) {
    const res = http.post(`${cfg.base}/auth/v1/token?grant_type=password`,
      JSON.stringify({ email: m.email, password: 'bench-pass' }),
      { headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' } });
    if (res.status === 200) sessions.push({ ...m, token: res.json('access_token') });
  }
  if (sessions.length === 0) throw new Error('no manager could sign in through GoTrue');
  return { sessions };
}

function b64url(s) { return encoding.b64encode(s, 'rawurl'); }
function jwt(sub) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ sub, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 }));
  const sig = crypto.hmac('sha256', cfg.jwtSecret, `${head}.${body}`, 'base64rawurl');
  return `${head}.${body}.${sig}`;
}
function headers(sub, extra = {}) {
  return { apikey: cfg.anonKey, Authorization: `Bearer ${jwt(sub)}`, ...extra };
}
function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
function day(offset) {
  const d = new Date(Date.now() + offset * 86400000);
  return d.toISOString().slice(0, 10);
}
const rest = `${cfg.base}/rest/v1`;
const listSelect = encodeURIComponent(cfg.selects.list);
const detailSelect = encodeURIComponent(cfg.selects.detail);
const order = 'order=shift_date,display_order,start_time,id';

export default function (data) {
  const r = Math.random();
  // A window within four weeks either side of today, so caches don't answer everything.
  const from = Math.floor(Math.random() * 56) - 28;
  if (r < 0.40) {
    const m = pick(cfg.managers);
    const res = http.get(
      `${rest}/shifts?select=${listSelect}&organization_id=eq.${cfg.org}&sub_department_id=eq.${m.sub}` +
      `&shift_date=gte.${day(from)}&shift_date=lte.${day(from + 6)}&${order}`,
      { headers: headers(m.id, { 'Range-Unit': 'items', Range: '0-999' }), tags: { name: 'roster_subdept_week' } });
    check(res, { ok: (x) => x.status === 200 || x.status === 206 });
  } else if (r < 0.55) {
    const m = pick(cfg.managers);
    const res = http.get(
      `${rest}/shifts?select=${listSelect}&organization_id=eq.${cfg.org}&department_id=eq.${m.dept}` +
      `&shift_date=gte.${day(from)}&shift_date=lte.${day(from + 6)}&${order}`,
      { headers: headers(m.id, { 'Range-Unit': 'items', Range: '0-999' }), tags: { name: 'roster_dept_week' } });
    check(res, { ok: (x) => x.status === 200 || x.status === 206 });
  } else if (r < 0.80) {
    const w = pick(cfg.workers);
    const res = http.get(
      `${rest}/shifts?select=${detailSelect}&assigned_employee_id=eq.${w}` +
      `&lifecycle_status=in.(Published,InProgress,Completed)&shift_date=gte.${day(-7)}&shift_date=lte.${day(28)}` +
      `&order=shift_date,start_time`,
      { headers: headers(w), tags: { name: 'my_roster' } });
    check(res, { ok: (x) => x.status === 200 });
  } else if (r < 0.90) {
    const m = pick(data.sessions);
    const res = http.post(`${cfg.base}/functions/v1/get-roster-view`,
      JSON.stringify({ organization_id: cfg.org, department_ids: [m.dept], sub_department_ids: [m.sub],
                       start_date: day(from), end_date: day(from + 6) }),
      { headers: { apikey: cfg.anonKey, Authorization: `Bearer ${m.token}`, 'Content-Type': 'application/json' },
        tags: { name: 'get_roster_view' } });
    check(res, { ok: (x) => x.status === 200 });
  } else {
    const m = pick(cfg.managers);
    const res = http.post(`${rest}/rpc/get_bidding_kpis`,
      JSON.stringify({ p_from: day(-90), p_to: day(0), p_org_ids: [cfg.org], p_dept_ids: [m.dept],
                       p_subdept_ids: [m.sub] }),
      { headers: headers(m.id, { 'Content-Type': 'application/json' }), tags: { name: 'bidding_kpis' } });
    check(res, { ok: (x) => x.status === 200 });
  }
}

export function handleSummary(data) {
  return { '/bench/k6-summary.json': JSON.stringify(data, null, 2) };
}
