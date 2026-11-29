-- Dynamic shift groups, phase 8 prep (expand): synthesis_runs.roster_id is no
-- longer required once shifts are placed by subgroup_id directly (flag #7).
-- Dropping NOT NULL before the frontend deploy lets LaborDemandForecastingPage
-- stop calling the retired roster resolver before phase 8 drops public.rosters.

ALTER TABLE public.synthesis_runs ALTER COLUMN roster_id DROP NOT NULL;
