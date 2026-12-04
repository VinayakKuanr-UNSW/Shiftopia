-- Scale bench, stage 6: the calendar jobs production runs (cron.job), each timed
-- once against the full history.
--   psql -f 60_nightly.sql                          (stage 'nightly')
--   psql -v stage=nightly_under_load -f 60_nightly.sql   (during the mixed phase)
\set ON_ERROR_STOP on
\if :{?stage}
\else
\set stage nightly
\endif

CREATE OR REPLACE PROCEDURE bench.time_job(p_stage text, p_name text, p_sql text)
LANGUAGE plpgsql AS $$
DECLARE v_t0 timestamptz := clock_timestamp(); v_err text;
BEGIN
    BEGIN
        EXECUTE p_sql;
    EXCEPTION WHEN OTHERS THEN
        v_err := left(SQLERRM, 300);
    END;
    INSERT INTO bench.results (stage, op, ok, code, err, ms)
    VALUES (p_stage, p_name, v_err IS NULL, CASE WHEN v_err IS NOT NULL THEN 'ERROR' END, v_err,
            extract(epoch FROM clock_timestamp() - v_t0) * 1000);
    COMMIT;
END $$;

-- Same commands as production's cron.job rows.
CALL bench.time_job(:'stage', 'contract_lifecycle_hourly',    'SELECT hr.run_contract_lifecycle()');
CALL bench.time_job(:'stage', 'nightly_leave_accrual',        'SELECT accrue_leave_balances()');
CALL bench.time_job(:'stage', 'nightly_contract_envelope',    'SELECT public.sm_materialize_contract_envelope()');
CALL bench.time_job(:'stage', 'toil_nightly_expiry',          'SELECT public.toil_process_expiries()');
CALL bench.time_job(:'stage', 'nightly_fairness_recompute',   'SELECT public.recompute_all_fairness_ledgers()');
CALL bench.time_job(:'stage', 'weekly_fairness_ledger_prune', 'SELECT public.prune_fairness_ledger()');

SELECT op AS job, ok, round(ms / 1000.0, 2) AS seconds, err FROM bench.results
 WHERE stage = :'stage' ORDER BY id;
