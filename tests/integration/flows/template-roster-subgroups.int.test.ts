/**
 * Shift groups, sub-groups, and templates → shifts over HTTP (dynamic shift groups).
 *
 * Groups belong to the organisation (`shift_groups`), sub-groups belong to the
 * sub-department under a group (`shift_subgroups`), and shifts point straight at
 * `subgroup_id`. Only the organisation's Administrator changes the lists; every
 * sub-group operation stays inside the sub-department and organisation it
 * targets, enforces Office → Administration locking, and blocks archiving while
 * upcoming shifts exist. A template carries exactly its sub-department's list:
 * it never adds a subgroup of its own.
 *
 * Callers: Z is the organisation's zeta (Administrator); G2 is the gamma of S2
 * (target sub-department); G is the gamma of S1 (same department, different
 * sub-department); D is the department's delta (view-only); X is an employee.
 *
 * Works both on Phases 1+2+5+6prep and after Phase 8 retires the legacy
 * `rosters` / `roster_groups` / `roster_subgroups` tables.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { personaClient, personaId, stack } from '../support/clients';
import { psql, resetFixtures } from '../support/stack';

const ORG = '00000000-0000-0000-0000-000000000001';
const D1 = '54c4c466-8d56-41c1-bf36-98ee4d7364f3';
const S2 = 'ed004483-7cb4-40cf-a151-57053e009ea8';

const SH_CONV_F = 'e5000000-0000-4000-8000-000000000001'; // Convention "AM Base", future
const SH_TH_F   = 'e5000000-0000-4000-8000-000000000002'; // Theatre "AM Base", future
const SH_TH_P   = 'e5000000-0000-4000-8000-000000000003'; // Theatre "AM Base", past
const T1 = 'e6000000-0000-4000-8000-000000000001';
const T2 = 'e6000000-0000-4000-8000-000000000002';

function db(sql: string): string[][] {
    return psql(stack().dbContainer, sql);
}

const exists = (table: string, id: string) =>
    db(`SELECT count(*) FROM public.${table} WHERE id = '${id}'`)[0][0] === '1';

let F = '';
let F2 = '';
let P = '';
let GRP_CONV = '';
let GRP_TH = '';
let GRP_OFF = '';
let SG_CONV_AM = '';
let SG_TH_AM = '';
let SG_TH_PM = '';
let SG_OFF_ADMIN = '';

function setUp(): void {
    // Pick future non-Sunday/non-PH days so 3h Casual template shifts are always lawful,
    // plus a past Wednesday for history tests.
    const [[f, f2, p]] = db(`
        WITH future_days AS (
            SELECT d::date AS d
              FROM generate_series(
                       (now() AT TIME ZONE 'Australia/Sydney')::date + 30,
                       (now() AT TIME ZONE 'Australia/Sydney')::date + 60,
                       interval '1 day'
                   ) AS g(d)
             WHERE EXTRACT(DOW FROM d) NOT IN (0, 6)
               AND NOT EXISTS (
                   SELECT 1 FROM public.public_holidays ph
                    WHERE ph.holiday_date = d::date AND ph.jurisdiction = 'AU-NSW'
               )
             ORDER BY d
             LIMIT 2
        ),
        ordered AS (
            SELECT d, row_number() OVER (ORDER BY d) AS rn FROM future_days
        )
        SELECT (SELECT d::text FROM ordered WHERE rn = 1),
               (SELECT d::text FROM ordered WHERE rn = 2),
               ((now() AT TIME ZONE 'Australia/Sydney')::date - 7
                - ((extract(dow FROM (now() AT TIME ZONE 'Australia/Sydney')::date - 7)::int - 3 + 7) % 7))::text
    `);
    F = f; F2 = f2; P = p;

    db(`
        SET app.shift_purge = 'user';
        DELETE FROM public.shifts WHERE id IN ('${SH_CONV_F}', '${SH_TH_F}', '${SH_TH_P}');
        DELETE FROM public.shifts WHERE template_id IN ('${T1}', '${T2}');
        DELETE FROM public.roster_templates WHERE id IN ('${T1}', '${T2}');
        DELETE FROM public.shift_subgroups
         WHERE sub_department_id = '${S2}'
           AND lower(name) IN ('am base', 'pm base', 'morning', 'unused bar', 'front desk');
        RESET app.shift_purge;

        INSERT INTO public.shift_groups (organization_id, name, color, sort_order)
        VALUES ('${ORG}', 'Convention Centre', 'blue', 1),
               ('${ORG}', 'Theatre', 'red', 2)
        ON CONFLICT (organization_id, lower(name)) DO NOTHING;

        INSERT INTO public.shift_subgroups (organization_id, sub_department_id, group_id, name, sort_order)
        SELECT '${ORG}', '${S2}', g.id, s.name, s.ord
          FROM (VALUES ('Convention Centre', 'AM Base', 1),
                       ('Theatre',           'AM Base', 1),
                       ('Theatre',           'PM Base', 2)) AS s(gname, name, ord)
          JOIN public.shift_groups g ON g.organization_id = '${ORG}' AND lower(g.name) = lower(s.gname)
        ON CONFLICT (sub_department_id, group_id, lower(name)) DO NOTHING;
    `);

    const [[conv, th, off, sgConv, sgThAm, sgThPm, sgOff]] = db(`
        SELECT
            (SELECT id FROM public.shift_groups WHERE organization_id = '${ORG}' AND lower(name) = 'convention centre'),
            (SELECT id FROM public.shift_groups WHERE organization_id = '${ORG}' AND lower(name) = 'theatre'),
            (SELECT id FROM public.shift_groups WHERE organization_id = '${ORG}' AND system_key = 'office'),
            (SELECT x.id FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
              WHERE x.sub_department_id = '${S2}' AND lower(g.name) = 'convention centre' AND lower(x.name) = 'am base'),
            (SELECT x.id FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
              WHERE x.sub_department_id = '${S2}' AND lower(g.name) = 'theatre' AND lower(x.name) = 'am base'),
            (SELECT x.id FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
              WHERE x.sub_department_id = '${S2}' AND lower(g.name) = 'theatre' AND lower(x.name) = 'pm base'),
            (SELECT id FROM public.shift_subgroups
              WHERE sub_department_id = '${S2}' AND system_key = 'administration')
    `);
    GRP_CONV = conv; GRP_TH = th; GRP_OFF = off;
    SG_CONV_AM = sgConv; SG_TH_AM = sgThAm; SG_TH_PM = sgThPm; SG_OFF_ADMIN = sgOff;

    db(`
        -- SH_TH_P stands for a shift written before its day passed. Nothing may
        -- create one now (trg_shift_not_started), so only that trigger is off,
        -- and only inside this transaction: an error rolls the DISABLE back too.
        BEGIN;
        ALTER TABLE public.shifts DISABLE TRIGGER trg_shift_not_started;
        INSERT INTO public.shifts (id, subgroup_id, organization_id, department_id, sub_department_id,
                                   shift_date, start_time, end_time, target_employment_type)
        VALUES ('${SH_CONV_F}', '${SG_CONV_AM}', '${ORG}', '${D1}', '${S2}', '${F}', '09:00', '12:00', 'Casual'),
               ('${SH_TH_F}',   '${SG_TH_AM}',   '${ORG}', '${D1}', '${S2}', '${F}', '09:00', '12:00', 'Casual'),
               ('${SH_TH_P}',   '${SG_TH_AM}',   '${ORG}', '${D1}', '${S2}', '${P}', '09:00', '12:00', 'Casual');
        SET CONSTRAINTS ALL IMMEDIATE;
        ALTER TABLE public.shifts ENABLE TRIGGER trg_shift_not_started;
        COMMIT;
    `);
}

beforeEach(() => {
    resetFixtures(stack().dbContainer);
    setUp();
});

describe('managing sub-department shift_subgroups over HTTP', () => {
    it('enforces case-insensitive uniqueness inside a group and relabels across shifts on rename', async () => {
        const dup = await personaClient('Z')
            .from('shift_subgroups')
            .update({ name: 'pm base' })
            .eq('id', SG_TH_AM);
        expect(dup.error?.code).toBe('23505');

        const renamed = await personaClient('Z')
            .from('shift_subgroups')
            .update({ name: '  Morning  ' })
            .eq('id', SG_TH_AM);
        expect(renamed.error).toBeNull();
        expect(db(`SELECT name FROM public.shift_subgroups WHERE id = '${SG_TH_AM}'`)[0][0]).toBe('Morning');
        // Convention's same-named subgroup is a distinct row and stays untouched.
        expect(db(`SELECT name FROM public.shift_subgroups WHERE id = '${SG_CONV_AM}'`)[0][0]).toBe('AM Base');
        // Both future and past shifts pointing at SG_TH_AM remain intact.
        expect(exists('shifts', SH_TH_F)).toBe(true);
        expect(exists('shifts', SH_TH_P)).toBe(true);
    });

    it('blocks archiving while upcoming shifts exist, and blocks deleting any referenced subgroup', async () => {
        const archBlocked = await personaClient('Z')
            .from('shift_subgroups')
            .update({ archived_at: new Date().toISOString() })
            .eq('id', SG_TH_AM);
        expect(archBlocked.error?.code).toBe('23514');

        // Delete only the future shift; the past shift remains, so archiving is now allowed,
        // while hard-deleting is still refused by FK integrity.
        db(`DELETE FROM public.shifts WHERE id = '${SH_TH_F}'`);
        const delBlocked = await personaClient('Z')
            .from('shift_subgroups')
            .delete()
            .eq('id', SG_TH_AM);
        expect(delBlocked.error?.code).toBe('23503');

        const archived = await personaClient('Z')
            .from('shift_subgroups')
            .update({ archived_at: new Date().toISOString() })
            .eq('id', SG_TH_AM);
        expect(archived.error).toBeNull();
        expect(exists('shifts', SH_TH_P)).toBe(true);
    });

    it.each([
        ['X', 'an employee'],
        ['G2', 'the gamma of S2 itself — the list is the Administrator\'s'],
        ['G', 'the gamma of another sub-department'],
        ['D', 'the department\'s delta — view-only'],
    ] as const)('refuses %s (%s) from inserting, renaming, or deleting subgroups in S2', async (p, _who) => {
        const ins = await personaClient(p).from('shift_subgroups').insert({
            organization_id: ORG, sub_department_id: S2, group_id: GRP_TH, name: 'Unused Bar',
        });
        expect(ins.error?.code).toBe('42501');

        await personaClient(p).from('shift_subgroups').update({ name: 'Hijacked' }).eq('id', SG_TH_PM);
        await personaClient(p).from('shift_subgroups').delete().eq('id', SG_TH_PM);
        expect(db(`SELECT name FROM public.shift_subgroups WHERE id = '${SG_TH_PM}'`)[0][0]).toBe('PM Base');
    });
});

describe('Office keeps one locked sub-group, Administration', () => {
    it('refuses another Office sub-group, even through the table', async () => {
        const r = await personaClient('Z').from('shift_subgroups').insert({
            organization_id: ORG, sub_department_id: S2, group_id: GRP_OFF, name: 'Front desk',
        });
        expect(r.error?.code).toBe('23514');
    });

    it('refuses renaming, archiving, or deleting Administration', async () => {
        const ren = await personaClient('Z').from('shift_subgroups').update({ name: 'Ops' }).eq('id', SG_OFF_ADMIN);
        expect(ren.error?.code).toBe('23514');

        const arch = await personaClient('Z')
            .from('shift_subgroups')
            .update({ archived_at: new Date().toISOString() })
            .eq('id', SG_OFF_ADMIN);
        expect(arch.error?.code).toBe('23514');

        const del = await personaClient('Z').from('shift_subgroups').delete().eq('id', SG_OFF_ADMIN);
        expect(del.error?.code).toBe('23514');
        expect(exists('shift_subgroups', SG_OFF_ADMIN)).toBe(true);
    });

    it('gives every new template Office with Administration', () => {
        db(`INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
            VALUES ('${T1}', 'Int T1', '${ORG}', '${D1}', '${S2}', 'draft')`);
        expect(db(`
            SELECT ts.name
              FROM public.template_subgroups ts
              JOIN public.template_groups tg ON tg.id = ts.group_id
              JOIN public.shift_groups g ON g.id = tg.group_id
             WHERE tg.template_id = '${T1}' AND g.system_key = 'office'`)).toEqual([['Administration']]);
    });
});

describe('a template carries exactly its sub-department\'s list', () => {
    const templateSubgroups = (id: string) => db(`
        SELECT tg.group_id::text, ts.subgroup_id::text
          FROM public.template_subgroups ts JOIN public.template_groups tg ON tg.id = ts.group_id
         WHERE tg.template_id = '${id}' ORDER BY 1, 2`);
    const activeList = () => db(`
        SELECT x.group_id::text, x.id::text
          FROM public.shift_subgroups x JOIN public.shift_groups g ON g.id = x.group_id
         WHERE x.sub_department_id = '${S2}' AND x.archived_at IS NULL AND g.archived_at IS NULL
         ORDER BY 1, 2`);

    it('is born with every active subgroup, and gains one the Administrator adds later', async () => {
        db(`INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
            VALUES ('${T1}', 'Int T1', '${ORG}', '${D1}', '${S2}', 'draft')`);
        expect(templateSubgroups(T1)).toEqual(activeList());

        const added = await personaClient('Z').from('shift_subgroups').insert({
            organization_id: ORG, sub_department_id: S2, group_id: GRP_TH, name: 'Front Desk',
        }).select('id').single();
        expect(added.error).toBeNull();
        expect(templateSubgroups(T1)).toContainEqual([GRP_TH, added.data!.id]);
        expect(templateSubgroups(T1)).toEqual(activeList());
    });

    it('keeps its structure when a manager deletes or renames it; deleting the template removes it', async () => {
        db(`INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
            VALUES ('${T1}', 'Int T1', '${ORG}', '${D1}', '${S2}', 'draft')`);
        const [[tsg, tg]] = db(`
            SELECT ts.id, tg.id FROM public.template_subgroups ts JOIN public.template_groups tg ON tg.id = ts.group_id
             WHERE tg.template_id = '${T1}' AND ts.subgroup_id = '${SG_TH_AM}'`);

        await personaClient('G2').from('template_subgroups').delete().eq('id', tsg);
        await personaClient('G2').from('template_groups').delete().eq('id', tg);
        await personaClient('G2').from('template_subgroups').update({ name: 'Hijacked', subgroup_id: SG_TH_PM }).eq('id', tsg);
        expect(db(`SELECT name, subgroup_id FROM public.template_subgroups WHERE id = '${tsg}'`)).toEqual([['AM Base', SG_TH_AM]]);
        expect(exists('template_groups', tg)).toBe(true);
        expect(templateSubgroups(T1)).toEqual(activeList());

        db(`DELETE FROM public.roster_templates WHERE id = '${T1}'`);
        expect(exists('template_subgroups', tsg)).toBe(false);
        expect(exists('template_groups', tg)).toBe(false);
    });

    it('cannot invent a subgroup the list does not have', () => {
        db(`INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
            VALUES ('${T1}', 'Int T1', '${ORG}', '${D1}', '${S2}', 'draft')`);
        expect(() => db(`
            INSERT INTO public.template_subgroups (group_id, name)
            SELECT id, 'Unused Bar' FROM public.template_groups WHERE template_id = '${T1}' AND group_id = '${GRP_TH}'
        `)).toThrow(/no subgroup called "Unused Bar"/);
        expect(db(`SELECT count(*) FROM public.shift_subgroups
                    WHERE sub_department_id = '${S2}' AND lower(name) = 'unused bar'`)).toEqual([['0']]);
    });
});

describe('a second template adds on top', () => {
    // Each template is born holding Theatre › AM Base; the shift goes in there.
    function makeTemplate(id: string, name: string) {
        db(`
            INSERT INTO public.roster_templates (id, name, organization_id, department_id, sub_department_id, status)
            VALUES ('${id}', '${name}', '${ORG}', '${D1}', '${S2}', 'draft');
            INSERT INTO public.template_shifts (subgroup_id, start_time, end_time, target_employment_type, day_of_week)
            SELECT ts.id, '14:00', '17:00', 'Casual', NULL
              FROM public.template_subgroups ts JOIN public.template_groups tg ON tg.id = ts.group_id
             WHERE tg.template_id = '${id}' AND ts.subgroup_id = '${SG_TH_AM}';
        `);
    }
    const apply = (templateId: string) => personaClient('G2').rpc('apply_template_to_date_range_v2', {
        p_template_id: templateId, p_start_date: F2, p_end_date: F2, p_user_id: personaId('G2'),
        p_source: 'roster_modal', p_target_department_id: D1, p_target_sub_department_id: S2,
    });
    const preview = (templateId: string) => personaClient('G2').rpc('preview_template_application', {
        p_template_id: templateId, p_start_date: F2, p_end_date: F2,
        p_target_department_id: D1, p_target_sub_department_id: S2,
    });
    const amBaseOnF2 = () => db(`
        SELECT count(DISTINCT x.id), count(s.id)
          FROM public.shift_subgroups x
          LEFT JOIN public.shifts s ON s.subgroup_id = x.id AND s.shift_date = '${F2}'
         WHERE x.sub_department_id = '${S2}' AND x.group_id = '${GRP_TH}' AND lower(x.name) = 'am base'`)[0];

    it('lands in the one list subgroup, stacks, previews honestly, and undoes one application', async () => {
        makeTemplate(T1, 'Int T1');
        makeTemplate(T2, 'Int T2');

        expect((await preview(T1)).data).toMatchObject({ would_create: 1, already_applied: 0, duplicates: 0 });
        const a1 = await apply(T1);
        expect(a1.error).toBeNull();
        expect(a1.data).toMatchObject({ shifts_created: 1 });
        expect(amBaseOnF2()).toEqual(['1', '1']); // into the existing "AM Base", no second sub-group

        expect((await apply(T1)).data).toMatchObject({ shifts_created: 0 }); // same template again: skipped

        const p2 = await preview(T2);
        expect(p2.data).toMatchObject({ would_create: 1, duplicates: 1 });
        expect(p2.data.existing_templates).toEqual([expect.objectContaining({ template_id: T1, is_this_template: false })]);
        const a2 = await apply(T2);
        expect(amBaseOnF2()).toEqual(['1', '2']); // on top, not instead

        const dry = await personaClient('G2').rpc('undo_template_batch', { p_batch_id: a2.data.batch_id, p_dry_run: true });
        expect(dry.data).toMatchObject({ success: true, shifts_deleted: 1, shifts_kept: 0 });
        expect(amBaseOnF2()).toEqual(['1', '2']);

        const undo = await personaClient('G2').rpc('undo_template_batch', { p_batch_id: a2.data.batch_id });
        expect(undo.error).toBeNull();
        expect(undo.data).toMatchObject({ success: true, shifts_deleted: 1 });
        expect(amBaseOnF2()).toEqual(['1', '1']); // T1's shift is untouched
    });
});

describe('client grants', () => {
    it('no client role can run the unguarded legacy writers', () => {
        const rows = db(`
            SELECT p.oid::regprocedure::text
              FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public'
               AND p.proname IN ('clone_roster_subgroup', 'apply_monthly_template')
               AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))`);
        expect(rows).toEqual([]);
    });
});
