-- Compliance Phase 4, step 1: consents.
--
-- A consent is an employee's recorded agreement that lets a consent-gated rule
-- allow something it would otherwise block: overtime (VN Art 107(2)(a)), work on
-- a rest day (HK s 18), weekend days past BCEC's cap (cl 4.13(4)), an extra
-- consecutive day (BCEC cl 4.1(2), 4.3(6)), a shorter rest gap (ICC cl 40.2,
-- BCEC cl 4.10), or shorter notice of a roster change (BCEC cl 4.8).
--
-- Decision D2 (2026-12-05): the employee consents in the app; a manager in scope
-- may record a consent given on paper, with the paper attached. A withdrawal
-- looks forward: from the day it is withdrawn, the consent covers nothing, and
-- shifts dated before it keep it.
--
-- Writes go through the definer RPCs below only; there is no table grant.
-- ICC's existing written agreements (profiles.rest_gap_agreement_8h, 166 people)
-- become `shorter_rest_gap` consents, and the engine reads consents from here on.

CREATE TABLE public.compliance_consents (
    id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id     uuid        NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    organization_id uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    kind            text        NOT NULL CHECK (kind IN ('overtime', 'work_on_rest_day', 'weekend_over_cap',
                                                         'extra_consecutive_day', 'shorter_rest_gap', 'short_notice_change')),
    valid_from      date,
    valid_to        date,
    shift_ids       uuid[],
    given_at        timestamptz NOT NULL DEFAULT now(),
    given_by        uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
    method          text        NOT NULL CHECK (method IN ('in_app', 'recorded_by_manager', 'migrated')),
    evidence_path   text,
    note            text,
    withdrawn_at    timestamptz,
    withdrawn_by    uuid        REFERENCES public.profiles(id) ON DELETE SET NULL,
    CONSTRAINT compliance_consents_range CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_from <= valid_to),
    CONSTRAINT compliance_consents_paper_needs_evidence CHECK (method <> 'recorded_by_manager' OR evidence_path IS NOT NULL),
    CONSTRAINT compliance_consents_attributed CHECK (method = 'migrated' OR given_by IS NOT NULL),
    CONSTRAINT compliance_consents_shift_scope CHECK (shift_ids IS NULL OR cardinality(shift_ids) > 0)
);

COMMENT ON TABLE public.compliance_consents IS
    'Recorded employee consents that consent-gated compliance rules honour (compliance-module-phase-4-plan.md). Written only through give/record/withdraw_compliance_consent.';

CREATE INDEX compliance_consents_employee_kind_idx ON public.compliance_consents (employee_id, kind);
CREATE INDEX compliance_consents_organization_idx ON public.compliance_consents (organization_id);

ALTER TABLE public.compliance_consents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.compliance_consents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.compliance_consents TO authenticated;
GRANT ALL ON public.compliance_consents TO service_role;

-- The employee sees their own; a manager sees those of people whose schedule they can see.
CREATE POLICY compliance_consents_select ON public.compliance_consents
    FOR SELECT TO authenticated
    USING (employee_id = (SELECT auth.uid()) OR public.can_view_employee_schedule(employee_id));

-- ── Who may record a consent for someone else ─────────────────────────────────

CREATE OR REPLACE FUNCTION internal.can_record_compliance_consent(p_employee_id uuid, p_organization_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT auth.uid() IS NOT NULL AND EXISTS (
        SELECT 1 FROM hr.user_contracts uc
         WHERE uc.user_id = p_employee_id
           AND uc.organization_id = p_organization_id
           AND uc.status = 'Active'
           AND public.user_has_action_in_scope('shift.assign', uc.organization_id, uc.department_id, uc.sub_department_id));
$function$;
REVOKE ALL ON FUNCTION internal.can_record_compliance_consent(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.can_record_compliance_consent(uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION internal.compliance_consent_scope_check(
    p_kind text, p_valid_from date, p_valid_to date, p_shift_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
    IF p_shift_ids IS NOT NULL AND cardinality(p_shift_ids) > 0 AND (p_valid_from IS NOT NULL OR p_valid_to IS NOT NULL) THEN
        RAISE EXCEPTION 'A consent names shifts or a date range, not both' USING ERRCODE = '22023';
    END IF;
    IF (p_shift_ids IS NULL OR cardinality(p_shift_ids) = 0) AND p_valid_from IS NULL THEN
        RAISE EXCEPTION 'A standing consent needs a start date' USING ERRCODE = '22023';
    END IF;
    IF p_kind NOT IN ('overtime', 'work_on_rest_day', 'weekend_over_cap', 'extra_consecutive_day',
                      'shorter_rest_gap', 'short_notice_change') THEN
        RAISE EXCEPTION 'Unknown consent kind %', p_kind USING ERRCODE = '22023';
    END IF;
END;
$function$;
REVOKE ALL ON FUNCTION internal.compliance_consent_scope_check(text, date, date, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_consent_scope_check(text, date, date, uuid[]) TO authenticated, service_role;

-- ── The employee's own consent ────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.give_compliance_consent(
    p_organization_id uuid,
    p_kind            text,
    p_valid_from      date   DEFAULT NULL,
    p_valid_to        date   DEFAULT NULL,
    p_shift_ids       uuid[] DEFAULT NULL,
    p_note            text   DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_me uuid := auth.uid();
    v_id uuid;
BEGIN
    IF v_me IS NULL THEN
        RAISE EXCEPTION 'Sign in to give a consent' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM hr.user_contracts uc
                    WHERE uc.user_id = v_me AND uc.organization_id = p_organization_id AND uc.status = 'Active') THEN
        RAISE EXCEPTION 'You have no active contract with this organisation' USING ERRCODE = '42501';
    END IF;
    IF p_shift_ids IS NOT NULL AND EXISTS (
        SELECT 1 FROM unnest(p_shift_ids) sid
         WHERE NOT EXISTS (SELECT 1 FROM public.shifts s
                            WHERE s.id = sid AND s.organization_id = p_organization_id
                              AND (s.assigned_employee_id IS NULL OR s.assigned_employee_id = v_me))) THEN
        RAISE EXCEPTION 'A consent can only name your own or open shifts in this organisation' USING ERRCODE = '42501';
    END IF;
    PERFORM internal.compliance_consent_scope_check(p_kind, p_valid_from, p_valid_to, p_shift_ids);

    INSERT INTO public.compliance_consents (employee_id, organization_id, kind, valid_from, valid_to, shift_ids,
                                            given_by, method, note)
    VALUES (v_me, p_organization_id, p_kind, p_valid_from, p_valid_to, NULLIF(p_shift_ids, '{}'),
            v_me, 'in_app', NULLIF(btrim(p_note), ''))
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$function$;

-- ── A manager records a consent given on paper ────────────────────────────────

CREATE OR REPLACE FUNCTION public.record_compliance_consent(
    p_employee_id     uuid,
    p_organization_id uuid,
    p_kind            text,
    p_evidence_path   text,
    p_valid_from      date   DEFAULT NULL,
    p_valid_to        date   DEFAULT NULL,
    p_shift_ids       uuid[] DEFAULT NULL,
    p_note            text   DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_id uuid;
BEGIN
    IF NOT internal.can_record_compliance_consent(p_employee_id, p_organization_id) THEN
        RAISE EXCEPTION 'Only a manager who can assign this person''s shifts can record their consent' USING ERRCODE = '42501';
    END IF;
    IF p_evidence_path IS NULL
       OR p_evidence_path NOT LIKE p_organization_id::text || '/' || p_employee_id::text || '/%'
       OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'compliance-evidence' AND o.name = p_evidence_path) THEN
        RAISE EXCEPTION 'Attach the signed consent before recording it' USING ERRCODE = '22023';
    END IF;
    IF p_shift_ids IS NOT NULL AND EXISTS (
        SELECT 1 FROM unnest(p_shift_ids) sid
         WHERE NOT EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = sid AND s.organization_id = p_organization_id)) THEN
        RAISE EXCEPTION 'A consent can only name shifts in this organisation' USING ERRCODE = '22023';
    END IF;
    PERFORM internal.compliance_consent_scope_check(p_kind, p_valid_from, p_valid_to, p_shift_ids);

    INSERT INTO public.compliance_consents (employee_id, organization_id, kind, valid_from, valid_to, shift_ids,
                                            given_by, method, evidence_path, note)
    VALUES (p_employee_id, p_organization_id, p_kind, p_valid_from, p_valid_to, NULLIF(p_shift_ids, '{}'),
            auth.uid(), 'recorded_by_manager', p_evidence_path, NULLIF(btrim(p_note), ''))
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$function$;

-- ── Withdrawal (the employee, or a manager in scope) ──────────────────────────

CREATE OR REPLACE FUNCTION public.withdraw_compliance_consent(p_consent_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_row public.compliance_consents%ROWTYPE;
BEGIN
    SELECT * INTO v_row FROM public.compliance_consents c WHERE c.id = p_consent_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No such consent' USING ERRCODE = 'P0002';
    END IF;
    IF auth.uid() IS NULL OR NOT (v_row.employee_id = auth.uid()
                                  OR internal.can_record_compliance_consent(v_row.employee_id, v_row.organization_id)) THEN
        RAISE EXCEPTION 'Only the employee or their manager can withdraw this consent' USING ERRCODE = '42501';
    END IF;
    IF v_row.withdrawn_at IS NOT NULL THEN
        RAISE EXCEPTION 'This consent was already withdrawn' USING ERRCODE = '55000';
    END IF;
    UPDATE public.compliance_consents c SET withdrawn_at = now(), withdrawn_by = auth.uid() WHERE c.id = p_consent_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.give_compliance_consent(uuid, text, date, date, uuid[], text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_compliance_consent(uuid, uuid, text, text, date, date, uuid[], text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.withdraw_compliance_consent(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.give_compliance_consent(uuid, text, date, date, uuid[], text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_compliance_consent(uuid, uuid, text, text, date, date, uuid[], text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_compliance_consent(uuid) TO authenticated, service_role;

-- ── The engine's view: an employee's consents as facts ────────────────────────

CREATE OR REPLACE FUNCTION internal.compliance_consent_facts(p_employee_id uuid, p_organization_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', c.id, 'kind', c.kind, 'from', c.valid_from, 'to', c.valid_to,
               'shift_ids', to_jsonb(c.shift_ids), 'withdrawn_at', c.withdrawn_at)
             ORDER BY c.given_at, c.id), '[]'::jsonb)
      FROM public.compliance_consents c
     WHERE c.employee_id = p_employee_id
       AND (p_organization_id IS NULL OR c.organization_id = p_organization_id);
$function$;
REVOKE ALL ON FUNCTION internal.compliance_consent_facts(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION internal.compliance_consent_facts(uuid, uuid) TO service_role;

-- Mirrors consentCovers in src/modules/compliance/v8/utils/calendar.ts.
CREATE OR REPLACE FUNCTION internal.compliance_consent_covers(
    p_consents jsonb, p_kind text, p_date date, p_shift_ids uuid[] DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_consents, '[]'::jsonb)) c
         WHERE c ->> 'kind' = p_kind
           AND (NULLIF(c ->> 'withdrawn_at', '') IS NULL OR left(c ->> 'withdrawn_at', 10)::date > p_date)
           AND CASE
                 WHEN jsonb_typeof(c -> 'shift_ids') = 'array' AND jsonb_array_length(c -> 'shift_ids') > 0
                   THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(c -> 'shift_ids') s
                                 WHERE s::uuid = ANY (COALESCE(p_shift_ids, '{}'::uuid[])))
                 ELSE (NULLIF(c ->> 'from', '') IS NULL OR (c ->> 'from')::date <= p_date)
                  AND (NULLIF(c ->> 'to', '') IS NULL OR p_date <= (c ->> 'to')::date)
               END);
$function$;
REVOKE ALL ON FUNCTION internal.compliance_consent_covers(jsonb, text, date, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_consent_covers(jsonb, text, date, uuid[]) TO authenticated, service_role;

-- ── Evidence: a private bucket, <organization>/<employee>/<file> ──────────────

INSERT INTO storage.buckets (id, name, public)
VALUES ('compliance-evidence', 'compliance-evidence', false)
ON CONFLICT (id) DO NOTHING;

-- Whether the caller may reach an evidence object. The policies sit on every
-- bucket's objects, so this must never raise: CASE fixes the evaluation order
-- (other buckets never reach the casts) and malformed paths are simply refused.
CREATE OR REPLACE FUNCTION internal.compliance_evidence_access(p_bucket text, p_name text, p_read boolean)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_parts text[];
    v_uuid  constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
    IF p_bucket IS DISTINCT FROM 'compliance-evidence' THEN
        RETURN false;
    END IF;
    v_parts := string_to_array(p_name, '/');
    IF COALESCE(array_length(v_parts, 1), 0) < 3 OR v_parts[1] !~ v_uuid OR v_parts[2] !~ v_uuid THEN
        RETURN false;
    END IF;
    RETURN (p_read AND v_parts[2]::uuid = auth.uid())
        OR internal.can_record_compliance_consent(v_parts[2]::uuid, v_parts[1]::uuid);
END;
$function$;
REVOKE ALL ON FUNCTION internal.compliance_evidence_access(text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.compliance_evidence_access(text, text, boolean) TO authenticated, service_role;

CREATE POLICY "Managers upload compliance evidence" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (CASE WHEN bucket_id = 'compliance-evidence'
                     THEN internal.compliance_evidence_access(bucket_id, name, false)
                     ELSE false END);

CREATE POLICY "Employee and managers read compliance evidence" ON storage.objects
    FOR SELECT TO authenticated
    USING (CASE WHEN bucket_id = 'compliance-evidence'
                THEN internal.compliance_evidence_access(bucket_id, name, true)
                ELSE false END);

-- ── ICC's written agreements become consents ─────────────────────────────────
-- Open-ended (no start date), as the profile flag was, so no verdict changes.

INSERT INTO public.compliance_consents (employee_id, organization_id, kind, valid_from, method, note)
SELECT DISTINCT p.id, uc.organization_id, 'shorter_rest_gap', NULL::date, 'migrated',
       'Migrated from profiles.rest_gap_agreement_8h (ICC cl 40.2 written agreement)'
  FROM public.profiles p
  JOIN hr.user_contracts uc ON uc.user_id = p.id
 WHERE p.rest_gap_agreement_8h;

COMMENT ON COLUMN public.profiles.rest_gap_agreement_8h IS
    'DEPRECATED 2026-12-05: migrated to public.compliance_consents (kind shorter_rest_gap). Nothing reads it; drop it once confirmed.';
