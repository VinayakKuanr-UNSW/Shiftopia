-- The gateway edit moves a shift into and out of Office in one write
-- (things-we-flag #8). Covers 20261129090000_shift_edit_carries_target. Checks:
--   A. a non-Office casual/PT draft moves to Office as FT in ONE edit
--   B. and back to its old subgroup with its old target in ONE edit
--   C. the change log records the target change
--   D. subgroup alone still refused (the Office rule still holds)
-- Runs as the system (no JWT). Ends by raising, so every fixture is rolled back.
--
-- Expected output (as the error text):  PASSED (rolled back): A B C D

DO $$
DECLARE
    v_passed text := '';
    v_src    public.shifts%ROWTYPE;
    v_admin  uuid;
    v_id     uuid;
    v_ver    integer;
    v_res    jsonb;
BEGIN
    SELECT s.* INTO v_src
      FROM public.shifts s
      JOIN public.shift_subgroups x ON x.id = s.subgroup_id
      JOIN public.shift_groups g    ON g.id = x.group_id
     WHERE s.shift_date > (now() AT TIME ZONE 'Australia/Sydney')::date + 1
       AND g.system_key IS NULL AND NOT s.is_cancelled AND s.target_employment_type <> 'FT'
     ORDER BY s.shift_date LIMIT 1;
    IF v_src.id IS NULL THEN
        RAISE EXCEPTION 'FAILED (rolled back): fixture — no future non-Office shift to copy';
    END IF;
    SELECT id INTO v_admin FROM public.shift_subgroups
     WHERE sub_department_id = v_src.sub_department_id AND system_key = 'administration';

    v_id := public.sm_create_shift(jsonb_build_object(
        'organization_id', v_src.organization_id, 'department_id', v_src.department_id,
        'sub_department_id', v_src.sub_department_id, 'subgroup_id', v_src.subgroup_id,
        'role_id', v_src.role_id, 'target_employment_type', v_src.target_employment_type,
        'shift_date', v_src.shift_date, 'start_time', v_src.start_time, 'end_time', v_src.end_time,
        'break_start', v_src.break_start, 'break_end', v_src.break_end, 'unpaid_breaks', v_src.unpaid_breaks,
        'paid_break_minutes', v_src.paid_break_minutes, 'unpaid_break_minutes', v_src.unpaid_break_minutes), NULL);

    -- A
    SELECT version INTO v_ver FROM public.shifts WHERE id = v_id;
    v_res := public.sm_apply_shift_op(v_id, v_ver, 'edit', jsonb_build_object(
        'subgroup_id', v_admin, 'target_employment_type', 'FT', 'target_requires_flexible', false));
    IF NOT coalesce((v_res->>'ok')::boolean, false)
       OR (SELECT (subgroup_id, target_employment_type) FROM public.shifts WHERE id = v_id)
          IS DISTINCT FROM (v_admin, 'FT'::text) THEN
        RAISE EXCEPTION 'FAILED (rolled back): A — could not move into Office as FT in one edit: %', v_res;
    END IF;
    v_passed := v_passed || 'A ';

    -- B
    SELECT version INTO v_ver FROM public.shifts WHERE id = v_id;
    v_res := public.sm_apply_shift_op(v_id, v_ver, 'edit', jsonb_build_object(
        'subgroup_id', v_src.subgroup_id, 'target_employment_type', v_src.target_employment_type));
    IF NOT coalesce((v_res->>'ok')::boolean, false)
       OR (SELECT (subgroup_id, target_employment_type) FROM public.shifts WHERE id = v_id)
          IS DISTINCT FROM (v_src.subgroup_id, v_src.target_employment_type) THEN
        RAISE EXCEPTION 'FAILED (rolled back): B — could not move back out of Office in one edit: %', v_res;
    END IF;
    v_passed := v_passed || 'B ';

    -- C
    IF NOT EXISTS (SELECT 1 FROM public.shift_events e
                    WHERE e.shift_id = v_id AND e.metadata->'changes' ? 'target_employment_type') THEN
        RAISE EXCEPTION 'FAILED (rolled back): C — the change log did not record the target change';
    END IF;
    v_passed := v_passed || 'C ';

    -- D
    SELECT version INTO v_ver FROM public.shifts WHERE id = v_id;
    v_res := public.sm_apply_shift_op(v_id, v_ver, 'edit', jsonb_build_object('subgroup_id', v_admin));
    IF coalesce((v_res->>'ok')::boolean, false)
       OR (SELECT subgroup_id FROM public.shifts WHERE id = v_id) = v_admin THEN
        RAISE EXCEPTION 'FAILED (rolled back): D — a non-FT shift went into Office: %', v_res;
    END IF;
    v_passed := v_passed || 'D';

    RAISE EXCEPTION 'PASSED (rolled back): %', v_passed;
END
$$;
