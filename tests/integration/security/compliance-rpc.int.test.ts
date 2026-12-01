/**
 * The compliance RPC that replaced the evaluate-compliance edge function
 * (retired 2026-10-26). The browser and auto-assign-bids now ask the database's
 * EBA engine directly, which carries the same guard (can_view_employee_schedule).
 *
 * The get-roster-view edge function this file also covered was retired
 * 2026-12-01: the Roster Planner reads through PostgREST under RLS instead.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { personaToken, stack, type Persona } from '../support/clients';
import { psql, resetFixtures } from '../support/stack';

const EMPLOYEE_X = 'a0000000-0000-4000-8000-000000000006';

type Caller = Persona | 'anon' | 'none';

// The Saturday after the fixture day (01_fixtures.sql: public._t_anchor()).
let saturday = '';

beforeAll(() => {
    resetFixtures(stack().dbContainer);
    saturday = psql(stack().dbContainer, `SELECT (public._t_anchor() + 4)::text`)[0][0];
});

describe('compliance RPC eba_check_assignment', () => {
    const check = () => ({
        p_shift_id: null, p_employee_id: EMPLOYEE_X, p_shift_date: saturday, p_start_time: '09:00', p_end_time: '12:00',
    });

    async function rpc(caller: Caller): Promise<{ status: number; json: any }> {
        const { apiUrl, anonKey } = stack();
        const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: anonKey };
        if (caller === 'anon') headers.Authorization = `Bearer ${anonKey}`;
        else if (caller !== 'none') headers.Authorization = `Bearer ${personaToken(caller)}`;
        const res = await fetch(`${apiUrl}/rest/v1/rpc/eba_check_assignment`, { method: 'POST', headers, body: JSON.stringify(check()) });
        return { status: res.status, json: await res.json().catch(() => null) };
    }

    it('refuses the anon key', async () => {
        expect((await rpc('anon')).status).toBe(401);
    });

    it('refuses a manager in another organisation', async () => {
        const r = await rpc('F');
        expect(r.status).toBe(403);
        expect(Array.isArray(r.json)).toBe(false);
    });

    it.each([
        ['X', 'the employee themselves'],
        ['D', 'a manager whose scope covers the employee\'s contract'],
    ] as const)('answers %s — %s', async (p, _who) => {
        const r = await rpc(p);
        expect(r.status).toBe(200);
        expect(Array.isArray(r.json) && r.json.length > 0).toBe(true);
    });
});
