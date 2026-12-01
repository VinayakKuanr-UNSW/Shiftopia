-- LOCAL TEST DB ONLY. Fixture rows are inserted with triggers and FK checks off
-- (session_replication_role = replica); RLS and CHECK constraints still apply.
SET session_replication_role = replica;

-- a second organization, for cross-org checks
-- (Perth: no daylight saving and two to three hours from Sydney, so venue time is visible)
INSERT INTO public.organizations (id, name, code, is_active, timezone) VALUES
 ('00000000-0000-0000-0000-0000000000f2','Other Org','OTH',true,'Australia/Perth') ON CONFLICT DO NOTHING;
INSERT INTO public.departments (id, organization_id, name, is_active) VALUES
 ('d2000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-0000000000f2','Other Dept',true) ON CONFLICT DO NOTHING;
INSERT INTO public.sub_departments (id, department_id, name, is_active) VALUES
 ('52000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-000000000001','Other Sub',true) ON CONFLICT DO NOTHING;

-- the role every fixture contract is for
INSERT INTO hr.roles (id, subdepartment_id, name) VALUES
 ('e0000000-0000-4000-8000-000000000001','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Fixture Team Member') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public._t_persona (n text PRIMARY KEY, id uuid NOT NULL);
TRUNCATE public._t_persona;
INSERT INTO public._t_persona VALUES
 ('A',  'a0000000-0000-4000-8000-000000000001'),  -- no contract: no access at all
 ('G',  'a0000000-0000-4000-8000-000000000002'),  -- gamma   contract @ S1
 ('D',  'a0000000-0000-4000-8000-000000000003'),  -- delta   contract @ S1 (reaches D1)
 ('E',  'a0000000-0000-4000-8000-000000000004'),  -- epsilon contract @ S1 (reaches O)
 ('Z',  'a0000000-0000-4000-8000-000000000005'),  -- zeta    contract @ S1
 ('X',  'a0000000-0000-4000-8000-000000000006'),  -- alpha   contract @ S1 (an employee)
 ('E2', 'a0000000-0000-4000-8000-000000000007'),  -- epsilon contract @ S1, the second one
 ('F',  'a0000000-0000-4000-8000-000000000008'),  -- epsilon contract in the other organization
 ('DD', 'a0000000-0000-4000-8000-000000000009'),  -- delta   contract @ S3 (reaches D2)
 ('G2', 'a0000000-0000-4000-8000-00000000000a'),  -- gamma   contract @ S2 (same department as S1)
 ('B',  'a0000000-0000-4000-8000-00000000000b');  -- beta contract @ S1, alpha contract @ S3 (D2)
GRANT SELECT ON public._t_persona TO authenticated;

-- Shaped so GoTrue can load them too (tests/integration calls edge functions,
-- which check the caller with auth.getUser()): GoTrue looks users up by the
-- default instance_id and cannot read NULL token columns.
INSERT INTO auth.users (instance_id, id, email, aud, role, raw_app_meta_data, raw_user_meta_data,
                        email_confirmed_at, created_at, updated_at,
                        confirmation_token, recovery_token, email_change_token_new, email_change)
SELECT '00000000-0000-0000-0000-000000000000', id, lower(n) || '.persona@test.invalid', 'authenticated', 'authenticated',
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), now(), '', '', '', ''
  FROM public._t_persona
ON CONFLICT (id) DO UPDATE SET instance_id = EXCLUDED.instance_id,
    raw_app_meta_data = EXCLUDED.raw_app_meta_data,
    email_confirmed_at = coalesce(auth.users.email_confirmed_at, now()),
    created_at = coalesce(auth.users.created_at, now()), updated_at = now(),
    confirmation_token = '', recovery_token = '', email_change_token_new = '', email_change = '';
INSERT INTO public.profiles (id, email, first_name, last_name)
SELECT id, lower(n) || '.persona@test.invalid', 'P-' || n, 'Test' FROM public._t_persona
ON CONFLICT (id) DO NOTHING;

-- Contracts carry access (one row per position; the certificate rows are their mirror,
-- rebuilt at the end of this file with triggers on).
DELETE FROM public.app_access_certificates WHERE user_id IN (SELECT id FROM public._t_persona);
DELETE FROM hr.user_contracts WHERE user_id IN (SELECT id FROM public._t_persona);
INSERT INTO hr.user_contracts (id, user_id, role_id, organization_id, department_id, sub_department_id, status, employment_status, pay_basis, remuneration_level, contracted_weekly_hours, access_level) VALUES
 ('c0c00000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000006','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'alpha'),
 ('c0c00000-0000-4000-8000-0000000000b1','a0000000-0000-4000-8000-00000000000b','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'beta'),
 ('c0c00000-0000-4000-8000-0000000000b3','a0000000-0000-4000-8000-00000000000b','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000003','6fefad95-9cf9-468c-8724-424cc2f7b640','Active','Casual','eba_level',2,0,'alpha'),
 ('c0c00000-0000-4000-8000-000000000011','a0000000-0000-4000-8000-000000000002','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'gamma'),
 ('c0c00000-0000-4000-8000-000000000012','a0000000-0000-4000-8000-000000000003','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'delta'),
 ('c0c00000-0000-4000-8000-000000000013','a0000000-0000-4000-8000-000000000004','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'epsilon'),
 ('c0c00000-0000-4000-8000-000000000014','a0000000-0000-4000-8000-000000000005','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'zeta'),
 ('c0c00000-0000-4000-8000-000000000015','a0000000-0000-4000-8000-000000000007','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd','Active','Casual','eba_level',2,0,'epsilon'),
 ('c0c00000-0000-4000-8000-000000000016','a0000000-0000-4000-8000-000000000008','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-0000000000f2','d2000000-0000-4000-8000-000000000001','52000000-0000-4000-8000-000000000001','Active','Casual','eba_level',2,0,'epsilon'),
 ('c0c00000-0000-4000-8000-000000000017','a0000000-0000-4000-8000-000000000009','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000003','6fefad95-9cf9-468c-8724-424cc2f7b640','Active','Casual','eba_level',2,0,'delta'),
 ('c0c00000-0000-4000-8000-000000000018','a0000000-0000-4000-8000-00000000000a','e0000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','ed004483-7cb4-40cf-a151-57053e009ea8','Active','Casual','eba_level',2,0,'gamma');

-- Fixture groups & subgroups (with triggers off under replica, seed Other Org's Office/Admin
-- and one non-Office subgroup per fixture sub-department so every shift carries a valid subgroup_id).
INSERT INTO public.shift_groups (id, organization_id, name, color, sort_order, system_key) VALUES
 ('f2000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','Fixture Group','blue',90,NULL),
 ('f2000000-0000-4000-8000-0000000000f0','00000000-0000-0000-0000-0000000000f2','Office','cyan',0,'office'),
 ('f2000000-0000-4000-8000-0000000000f2','00000000-0000-0000-0000-0000000000f2','Fixture Group','blue',90,NULL)
ON CONFLICT DO NOTHING;

INSERT INTO public.shift_subgroups (id, organization_id, sub_department_id, group_id, name, sort_order, system_key) VALUES
 ('f1000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','707b57f8-77f5-4751-8bfd-5f652ef84fcd','f2000000-0000-4000-8000-000000000001','Fixture Sub',1,NULL),
 ('f1000000-0000-4000-8000-000000000002','00000000-0000-0000-0000-000000000001','ed004483-7cb4-40cf-a151-57053e009ea8','f2000000-0000-4000-8000-000000000001','Fixture Sub',1,NULL),
 ('f1000000-0000-4000-8000-000000000003','00000000-0000-0000-0000-000000000001','6fefad95-9cf9-468c-8724-424cc2f7b640','f2000000-0000-4000-8000-000000000001','Fixture Sub',1,NULL),
 ('f1000000-0000-4000-8000-0000000000f0','00000000-0000-0000-0000-0000000000f2','52000000-0000-4000-8000-000000000001','f2000000-0000-4000-8000-0000000000f0','Administration',0,'administration'),
 ('f1000000-0000-4000-8000-000000000004','00000000-0000-0000-0000-0000000000f2','52000000-0000-4000-8000-000000000001','f2000000-0000-4000-8000-0000000000f2','Fixture Sub',1,NULL)
ON CONFLICT DO NOTHING;

-- The fixture day: the Tuesday 9-15 days ahead in Sydney. Fixture shifts must
-- stay in the future (a started shift is locked: no publish, move or delete),
-- and keep their weekdays (Tue, Tue, Wed, Thu; tests move one to Saturday),
-- which day-typed shape rules depend on. Every dated fixture is an offset from it.
CREATE OR REPLACE FUNCTION public._t_anchor() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT date_trunc('week', (now() AT TIME ZONE 'Australia/Sydney')::date + 14)::date + 1
$$;
REVOKE ALL ON FUNCTION public._t_anchor() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._t_anchor() TO authenticated;

-- Replica mode skips ON DELETE CASCADE, so a shift's events would outlive it
-- and the re-inserted shift would inherit them. The gateway answers a repeated
-- idempotency key (shift, version, winner) from those events as a replay and
-- writes nothing, so clear them first.
DELETE FROM public.shift_events WHERE shift_id::text LIKE 'b1000000-%';
DELETE FROM public.shifts WHERE id::text LIKE 'b1000000-%';
INSERT INTO public.shifts (id, subgroup_id, organization_id, department_id, sub_department_id, shift_date, start_time, end_time, target_employment_type, assigned_employee_id, assignment_status, version) VALUES
 ('b1000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-000000000001','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','707b57f8-77f5-4751-8bfd-5f652ef84fcd',public._t_anchor(),'09:00','12:00','Casual','a0000000-0000-4000-8000-000000000006','assigned',1),
 ('b1000000-0000-4000-8000-000000000002','f1000000-0000-4000-8000-000000000002','00000000-0000-0000-0000-000000000001','54c4c466-8d56-41c1-bf36-98ee4d7364f3','ed004483-7cb4-40cf-a151-57053e009ea8',public._t_anchor(),'09:00','12:00','Casual',NULL,'unassigned',1),
 ('b1000000-0000-4000-8000-000000000003','f1000000-0000-4000-8000-000000000003','00000000-0000-0000-0000-000000000001','c0000000-0000-0000-0000-000000000003','6fefad95-9cf9-468c-8724-424cc2f7b640',public._t_anchor() + 1,'09:00','12:00','Casual','a0000000-0000-4000-8000-000000000006','assigned',1),
 ('b1000000-0000-4000-8000-000000000004','f1000000-0000-4000-8000-000000000004','00000000-0000-0000-0000-0000000000f2','d2000000-0000-4000-8000-000000000001','52000000-0000-4000-8000-000000000001',public._t_anchor() + 2,'09:00','12:00','Casual',NULL,'unassigned',1);

DELETE FROM public.billables WHERE employee_id IN (SELECT id FROM public._t_persona);
DELETE FROM public.timesheets WHERE employee_id IN (SELECT id FROM public._t_persona);
INSERT INTO public.timesheets (id, employee_id, organization_id, shift_id, clock_in, arrival_track) VALUES
 ('70000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000006','00000000-0000-0000-0000-000000000001','b1000000-0000-4000-8000-000000000001',((public._t_anchor() + 0 + time '09:00') AT TIME ZONE 'Australia/Sydney'),'on_time'),
 ('70000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000006','00000000-0000-0000-0000-000000000001','b1000000-0000-4000-8000-000000000003',((public._t_anchor() + 1 + time '09:00') AT TIME ZONE 'Australia/Sydney'),'on_time');

DELETE FROM public.shift_bids WHERE employee_id IN (SELECT id FROM public._t_persona);
INSERT INTO public.shift_bids (id, shift_id, employee_id) VALUES
 ('b0b00000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000006'),
 ('b0b00000-0000-4000-8000-000000000003','b1000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000006');

DELETE FROM public.shift_swaps WHERE requester_id IN (SELECT id FROM public._t_persona);
INSERT INTO public.shift_swaps (id, requester_id, requester_shift_id, status) VALUES
 ('5a000000-0000-4000-8000-000000000001','a0000000-0000-4000-8000-000000000006','b1000000-0000-4000-8000-000000000001','OPEN'),
 ('5a000000-0000-4000-8000-000000000003','a0000000-0000-4000-8000-000000000006','b1000000-0000-4000-8000-000000000003','OPEN');

RESET session_replication_role;

-- Mirror every contract's access into app_access_certificates, with the triggers that
-- validate and audit it.
SELECT hr.reconcile_contract_access() AS mirrored \gset
