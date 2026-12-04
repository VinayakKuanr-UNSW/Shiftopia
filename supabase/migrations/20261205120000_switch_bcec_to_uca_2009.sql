-- ============================================================================
-- Compliance Module Phase 3 — Step 3 (D2): Publish BCEC UCA 2009 & switch BCEC
-- ============================================================================
-- Part of docs/architecture/compliance-module-phase-3-plan.md (Step 3, D2).
-- Runs ONLY after all engines (TS shape, TS V8, SQL, CP-SAT solver) honour
-- disabled and retiered rules.
--
-- Pre-switchover read-only breach report on live BCEC shifts (2026-12-05):
--   total_bcec_shifts    = 0
--   total_bcec_templates = 0
--   breaches (all rules) = 0
--
-- Actions:
--   1. Publish `bcec_uca_2009` (10000000-0000-4000-8000-000000000002) through
--      `public.publish_compliance_rule_set`, which checks Statute compliance
--      and locks the published set against mutation.
--   2. Close BCEC's interim Phase 2 ICC mapping (10000000-0000-4000-8000-000000000102)
--      before 2024-01-01 and map `bcec_uca_2009` to BCEC open-ended from 2024-01-01.
-- ============================================================================

DO $$
DECLARE
    v_bcec_org uuid := 'd33e4259-1410-41cc-ab81-ab4f81c77318'::uuid;
    v_bcec_set uuid := '10000000-0000-4000-8000-000000000002'::uuid;
BEGIN
    -- 1. Publish BCEC's Agreement rule set (validates against AU Statute).
    IF EXISTS (
        SELECT 1 FROM public.compliance_rule_sets
         WHERE id = v_bcec_set AND status = 'draft'
    ) THEN
        PERFORM public.publish_compliance_rule_set(v_bcec_set);
    END IF;

    -- 2. Switch BCEC's Agreement mapping from interim ICC to BCEC UCA 2009.
    IF EXISTS (SELECT 1 FROM public.organizations WHERE id = v_bcec_org) THEN
        UPDATE public.organization_compliance_rule_sets
           SET valid_from = DATE '2023-12-31',
               valid_to   = DATE '2023-12-31'
         WHERE id = '10000000-0000-4000-8000-000000000102'::uuid
           AND organization_id = v_bcec_org
           AND rule_set_id = '10000000-0000-4000-8000-000000000001'::uuid;

        INSERT INTO public.organization_compliance_rule_sets (
            id, organization_id, rule_set_id, layer, valid_from, valid_to
        )
        VALUES (
            '10000000-0000-4000-8000-000000000103'::uuid,
            v_bcec_org,
            v_bcec_set,
            'agreement',
            DATE '2024-01-01',
            NULL::date
        )
        ON CONFLICT (id) DO NOTHING;
    END IF;
END $$;
