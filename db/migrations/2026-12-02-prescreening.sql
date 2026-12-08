-- ============================================================================
-- Migration 2026-12-02: pre-screening (AI pre-score + staff verification).
-- ----------------------------------------------------------------------------
-- After the application window closed, staff narrow the pool to the 25
-- finalists that go to the judges. Two things are recorded per application:
--
--   1. A PRE-SCORE on the judges' own rubric (five criteria, 0-10 each,
--      weighted to a total out of 100). Claude suggests it
--      (`admin-prescore` function); staff can replace it with their own
--      scores (`admin-prescreen` function).
--   2. A VERIFICATION checklist staff fill in by hand: nonprofit status,
--      organization identity, eligibility, conflicts, content, duplicates.
--
-- Shown in the admin dashboard under "Pre-screening".
--
-- Safe to re-run. Apply in Supabase BEFORE (or together with) deploying the
-- site: until these columns exist the admin dashboard still works and the
-- Pre-screening panel says the migration is missing.
--
-- Judges never see any of this. Their access to `applications` is a
-- column-level GRANT (see db/security-model.sql) that lists the columns one by
-- one, so new columns are withheld from the `authenticated` role unless
-- granted. Do NOT add these columns to that grant: an AI or staff pre-score
-- would bias a judge.
-- ============================================================================

ALTER TABLE public.applications
  -- Claude's suggestion: { dims: {community, feasibility, innovation,
  -- sustainability, founder_team}, total, rationale: {...}, strengths: [],
  -- concerns: [], verify: [], model, scored_at }
  ADD COLUMN IF NOT EXISTS prescore_ai jsonb,
  -- Staff override: { dims: {...}, total, note, updated_at }. NULL = none.
  ADD COLUMN IF NOT EXISTS prescore_admin jsonb,
  -- The score the ranking uses: the staff total when there is an override,
  -- otherwise Claude's total. Written by both functions.
  ADD COLUMN IF NOT EXISTS prescore_total numeric(5,2),
  ADD COLUMN IF NOT EXISTS prescore_at timestamptz,
  -- Staff checklist: { checks: { nonprofit, organization, eligibility, coi,
  -- content, duplicate } each 'ok' | 'issue' | null, notes }
  ADD COLUMN IF NOT EXISTS verification jsonb,
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS verified_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'applications_verification_status_check'
  ) THEN
    ALTER TABLE public.applications
      ADD CONSTRAINT applications_verification_status_check
      CHECK (verification_status IN ('unverified', 'in_progress', 'verified', 'issue'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS applications_prescore_total_idx
  ON public.applications (prescore_total DESC NULLS LAST);
