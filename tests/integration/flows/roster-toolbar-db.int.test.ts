/**
 * The database half of the Roster Planner toolbar audit (2026-10-18), over
 * HTTP — migration 20261018075304_roster_toolbar_audit_db_fixes.
 *
 * Persona fixtures as in shift-lifecycle.int.test.ts: S1 (assigned X, Casual)
 * and S2 (unassigned) are Draft shifts on 2026-12-01 in department D1; G2 is the
 * gamma of S2's sub-department.
 *
 * Not covered here: the row lock in sm_bulk_publish_shifts (two sessions racing
 * on one shift). It rests on PostgreSQL's FOR UPDATE semantics; the publish
 * results below pin that the lock changed nothing else.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { personaClient, personaId, stack } from '../support/clients';
import { psql, resetFixtures } from '../support/stack';

const ORG = '00000000-0000-0000-0000-000000000001';
const D1 = '54c4c466-8d56-41c1-bf36-98ee4d7364f3';
const SUB_S2 = 'ed004483-7cb4-40cf-a151-57053e009ea8';
const S1 = 'b1000000-0000-4000-8000-000000000001';
const S2 = 'b1000000-0000-4000-8000-000000000002';
const T9 = 'e6000000-0000-4000-8000-000000000009';

function db(sql: string): string[][] {
    return psql(stack().dbContainer, sql);
}

beforeEach(() => resetFixtures(stack().dbContainer));

describe('sm_bulk_publish_shifts — lock first, then decide', () => {
    it('publishes a draft once; a second call changes nothing', async () => {
        const first = await personaClient('G2').rpc('sm_bulk_publish_shifts', { p_shift_ids: [S2], p_actor_id: personaId('G2') });
        expect(first.data).toMatchObject({ success: true, success_count: 1, failure_count: 0 });
        const [[version, publishedAt, bidding]] = db(`SELECT version, published_at, bidding_status FROM public.shifts WHERE id = '${S2}'`);
        expect(bidding).toBe('on_bidding');

        const second = await personaClient('G2').rpc('sm_bulk_publish_shifts', { p_shift_ids: [S2], p_actor_id: personaId('G2') });
        expect(second.data).toMatchObject({ success: true, success_count: 0, failure_count: 1 });
        expect(db(`SELECT version, published_at FROM public.shifts WHERE id = '${S2}'`)).toEqual([[version, publishedAt]]);
    });

    it('still refuses the whole batch when any shift is outside the caller\'s scope', async () => {
        const r = await personaClient('G2').rpc('sm_bulk_publish_shifts', { p_shift_ids: [S2, S1], p_actor_id: personaId('G2') });
        expect(r.data).toMatchObject({ success: false });
        expect(r.data.error).toMatch(/not authorised/i);
        expect(db(`SELECT lifecycle_status FROM public.shifts WHERE id = '${S2}'`)).toEqual([['Draft']]);
    });
});

describe('trg_shift_notifications — confirmed is not an offer', () => {
    const notice = (id: string) => db(`SELECT title, message FROM public.notifications WHERE dedup_key = 'SHIFT_ASSIGNED_${id}'`);

    // The notice is deduped per shift and fixtures reset doesn't clear it: without this the
    // second test reads the first test's row.
    beforeEach(() => { db(`DELETE FROM public.notifications WHERE dedup_key = 'SHIFT_ASSIGNED_${S1}'`); });

    it('a shift published straight to Confirmed tells the employee it is confirmed', () => {
        db(`UPDATE public.shifts
               SET lifecycle_status = 'Published', assignment_outcome = 'confirmed',
                   fulfillment_status = 'scheduled', published_at = now()
             WHERE id = '${S1}'`);

        const [[title, message]] = notice(S1);
        expect(title).toBe('Shift confirmed');
        expect(message).not.toMatch(/accept or decline/i);
    });

    it('a shift published as an offer still asks the employee to accept or decline', () => {
        db(`UPDATE public.shifts
               SET lifecycle_status = 'Published', assignment_outcome = NULL,
                   fulfillment_status = 'offered', published_at = now()
             WHERE id = '${S1}'`);

        const [[title, message]] = notice(S1);
        expect(title).toBe('New shift offer');
        expect(message).toMatch(/accept or decline/i);
    });
});

describe('shift_subgroups — scoped, trimmed, and non-empty', () => {
    const theatreGroupId = () => db(`
        INSERT INTO public.shift_groups (organization_id, name, color, sort_order)
        VALUES ('${ORG}', 'Theatre', 'red', 2)
        ON CONFLICT (organization_id, lower(name)) DO NOTHING;
        SELECT id FROM public.shift_groups WHERE organization_id = '${ORG}' AND lower(name) = 'theatre'
    `)[0][0];

    it('refuses a blank subgroup name', async () => {
        const r = await personaClient('Z').from('shift_subgroups').insert({
            organization_id: ORG, sub_department_id: SUB_S2, group_id: theatreGroupId(), name: '   ',
        });
        expect(r.error?.code).toBe('23514');
    });

    it('trims valid subgroup names and refuses everyone but the Administrator', async () => {
        const gId = theatreGroupId();
        db(`DELETE FROM public.shift_subgroups WHERE sub_department_id = '${SUB_S2}' AND lower(name) = 'int toolbar'`);

        for (const p of ['G', 'G2'] as const) {
            const denied = await personaClient(p).from('shift_subgroups').insert({
                organization_id: ORG, sub_department_id: SUB_S2, group_id: gId, name: 'Int Toolbar',
            });
            expect(denied.error?.code).toBe('42501');
        }

        const ok = await personaClient('Z').from('shift_subgroups').insert({
            organization_id: ORG, sub_department_id: SUB_S2, group_id: gId, name: '  Int Toolbar  ',
        }).select('name').single();
        expect(ok.error).toBeNull();
        expect(ok.data?.name).toBe('Int Toolbar');
    });
});

describe('apply_template_to_date_range_v2 — the caller is the actor', () => {
    it('records the signed-in manager, not the user id the client sent', async () => {
        // Pick a non-Sunday, non-public-holiday date 35+ days ahead in Sydney so
        // the 3h Casual template shift (14:00–17:00) is always lawful (Sunday/PH
        // require a 4h minimum under cl 12.5(c) / cl 56.2).
        const day = db(`
            SELECT d::date::text
              FROM generate_series(
                       (now() AT TIME ZONE 'Australia/Sydney')::date + 35,
                       (now() AT TIME ZONE 'Australia/Sydney')::date + 50,
                       interval '1 day'
                   ) AS g(d)
             WHERE EXTRACT(DOW FROM d) <> 0
               AND NOT EXISTS (
                   SELECT 1 FROM public.public_holidays ph
                    WHERE ph.holiday_date = d::date AND ph.jurisdiction = 'AU-NSW'
               )
             ORDER BY d LIMIT 1
        `)[0][0];
        db(`
            DELETE FROM public.roster_templates WHERE id = '${T9}';
            INSERT INTO public.shift_groups (organization_id, name, color, sort_order)
            VALUES ('${ORG}', 'Theatre', 'red', 2)
            ON CONFLICT (organization_id, lower(name)) DO NOTHING;
            INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name)
            SELECT '${ORG}', '${SUB_S2}', id, 'Int Actor' FROM public.shift_groups
             WHERE organization_id = '${ORG}' AND lower(name) = 'theatre'
            ON CONFLICT (sub_department_id, group_id, lower(name)) DO NOTHING;
            -- The template is born with its sub-department's subgroups, Int Actor among them.
            INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
            VALUES ('${T9}', 'Int T9', '${ORG}', '${D1}', '${SUB_S2}', 'draft');
            INSERT INTO public.template_shifts (subgroup_id, start_time, end_time, target_employment_type, day_of_week)
            SELECT ts.id, '14:00', '17:00', 'Casual', NULL
              FROM public.template_subgroups ts JOIN public.template_groups tg ON tg.id = ts.group_id
             WHERE tg.template_id = '${T9}' AND ts.name = 'Int Actor';
        `);

        const r = await personaClient('G2').rpc('apply_template_to_date_range_v2', {
            p_template_id: T9, p_start_date: day, p_end_date: day, p_user_id: personaId('X'),
            p_source: 'roster_modal', p_target_department_id: D1, p_target_sub_department_id: SUB_S2,
        });
        expect(r.error).toBeNull();
        expect(r.data).toMatchObject({ success: true, shifts_created: 1 });

        const batch = r.data.batch_id as string;
        expect(db(`SELECT applied_by::text FROM public.roster_template_batches WHERE id = '${batch}'`)).toEqual([[personaId('G2')]]);
        expect(db(`SELECT DISTINCT created_by_user_id::text FROM public.shifts WHERE template_batch_id = '${batch}'`)).toEqual([[personaId('G2')]]);
    });
});
