-- Adds the forward-looking half of the pipeline listing's DSCR picture.
-- financing_pipeline_listings.dscr (008_lender_pipeline_phase0.sql) is
-- always a snapshot of right now; these two columns carry
-- computeMacroAdjustedDscrStressTest()'s (src/utils/macroAdjustedDscrStressTest.ts)
-- projection of where DSCR lands after projected_dscr_horizon_months of the
-- cost-inflation pressure the business has already logged under Macro
-- Assumptions -- the same "a specific lever moves forward in time" shape
-- the rest of this table's fields follow, never a live query.
--
-- Both nullable: most listings won't have a logged inflation assumption to
-- project from (computeMacroAdjustedDscrStressTest returns
-- available: false in that case), and a listing published before this
-- migration simply has neither value set. LenderPipelineScreen.tsx and
-- describeListingFit() (src/utils/financingPipeline.ts) treat an absent
-- projected_dscr exactly like no further forward signal, not like a flat
-- or healthy one.

ALTER TABLE financing_pipeline_listings
    ADD COLUMN IF NOT EXISTS projected_dscr NUMERIC,
    ADD COLUMN IF NOT EXISTS projected_dscr_horizon_months NUMERIC;
