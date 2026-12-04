-- Compliance Phase 2, step 7: register what was unregistered.
--
-- trg_shift_ft_one_per_day (cl 39.1) is registry rule 38, FT_ONE_SHIFT_PER_DAY,
-- with params { max_shifts }. It stays enforced by the database only, as
-- before: showing it in the app's labour layer would be a behaviour change and
-- waits for Phase 3. What changes is where its number and citation come from —
-- the organization's rule set for the shift's date, not a literal.
--
-- Rewritten from the live definition (2026-12-05, md5 06c6afa4a4a4c5ba3082ec069299d5b2).
-- Differences, all deliberate:
--   - The limit is FT_ONE_SHIFT_PER_DAY.max_shifts. Under ICC's set (1) the
--     verdict is the old one: any other shift that day refuses the write.
--   - The citation in the message is the rule's, not "ICC EBA cl 39.1".
--   - The set is resolved only when the person already holds a shift that
--     day, so every other write costs nothing extra.
-- The advisory lock, the trigger, its column list and the function's ACL are
-- unchanged (CREATE OR REPLACE keeps the grants).
--
-- fn_full_time_shift_rules (full-time shifts cannot be bid on, traded or
-- cancelled by hand) is workflow policy, not compliance: it is recorded in the
-- workflow-settings inventory and not moved.
--
-- Requires 20261204140000_compliance_rule_sets.sql (rule 38 seeded) and
-- 20261204150000_eba_evaluate_reads_rule_set.sql (compliance_require_rules).

CREATE OR REPLACE FUNCTION public.fn_shift_ft_one_per_day()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_rules       jsonb;
    v_max         integer;
    v_count       integer;
    v_other_start time;
    v_other_end   time;
BEGIN
    IF NEW.target_employment_type IS DISTINCT FROM 'FT'
       OR NEW.assigned_employee_id IS NULL
       OR COALESCE(NEW.is_cancelled, false) THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE'
       AND OLD.assigned_employee_id   IS NOT DISTINCT FROM NEW.assigned_employee_id
       AND OLD.shift_date             IS NOT DISTINCT FROM NEW.shift_date
       AND OLD.target_employment_type IS NOT DISTINCT FROM NEW.target_employment_type THEN
        RETURN NEW;
    END IF;

    -- Two concurrent writes for the same person and day must not both pass.
    PERFORM pg_advisory_xact_lock(
        hashtextextended('ft_one_per_day:' || NEW.assigned_employee_id::text || ':' || NEW.shift_date::text, 0));

    SELECT count(*) INTO v_count
      FROM public.shifts s
     WHERE s.assigned_employee_id = NEW.assigned_employee_id
       AND s.shift_date = NEW.shift_date
       AND s.id <> NEW.id
       AND NOT COALESCE(s.is_cancelled, false);

    IF v_count = 0 THEN
        RETURN NEW;
    END IF;

    v_rules := internal.compliance_rule_set_for(NEW.organization_id, NEW.shift_date);
    PERFORM internal.compliance_require_rules(v_rules, ARRAY['FT_ONE_SHIFT_PER_DAY']);
    v_max := internal.compliance_rule_param_int(v_rules, 'FT_ONE_SHIFT_PER_DAY', 'max_shifts');

    IF v_count >= v_max THEN
        SELECT s.start_time, s.end_time
          INTO v_other_start, v_other_end
          FROM public.shifts s
         WHERE s.assigned_employee_id = NEW.assigned_employee_id
           AND s.shift_date = NEW.shift_date
           AND s.id <> NEW.id
           AND NOT COALESCE(s.is_cancelled, false)
         ORDER BY s.start_time
         LIMIT 1;
        RAISE EXCEPTION 'Already rostered on %: % – %. A full-time employee works at most % shift(s) a day; a split shift is not permitted (%). Edit that shift instead.',
            to_char(NEW.shift_date, 'Dy DD Mon'),
            to_char(v_other_start, 'HH24:MI'),
            to_char(v_other_end, 'HH24:MI'),
            v_max,
            internal.compliance_rule_citation(v_rules, 'FT_ONE_SHIFT_PER_DAY')
            USING ERRCODE = 'check_violation', HINT = 'FT_ONE_SHIFT_PER_DAY';
    END IF;

    RETURN NEW;
END;
$function$;
