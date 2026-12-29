-- ============================================================================
-- E-INSTITUTE: COURSE FILES SCOPE COLUMNS & STRICT AUTHORIZATION
-- Migration: 051_course_files_scope_columns.sql
-- Date: 2026-12-29
-- Status: PREPARED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites: 047, 048, and 049 migrations applied.
--
-- Non-Destructive Guarantees:
--   - Additive nullable columns only; existing course_files rows preserved.
--   - Does NOT rewrite migrations 047, 048, 049, or 050.
--   - Does NOT touch storage.objects (live pg_policies evidence required first).
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.course_files') IS NULL
     OR to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL
     OR to_regprocedure('public.is_hod_group_hod()') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 047, 048, and 049 before 051.';
  END IF;
END $$;

ALTER TABLE public.course_files
  ADD COLUMN IF NOT EXISTS branch_id uuid NULL REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text NULL,
  ADD COLUMN IF NOT EXISTS semester text NULL,
  ADD COLUMN IF NOT EXISTS subject_id uuid NULL REFERENCES public.subjects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS class_name text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'course_files_academic_level_check'
      AND conrelid = 'public.course_files'::regclass
  ) THEN
    ALTER TABLE public.course_files
      ADD CONSTRAINT course_files_academic_level_check
      CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_course_files_scope
  ON public.course_files (branch_id, academic_level, semester);

-- Faculty may only manage own course files and write branch_id/academic_level within their assigned scope
DROP POLICY IF EXISTS "faculty_own_course_files" ON public.course_files;
CREATE POLICY "faculty_own_course_files" ON public.course_files
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_faculty())
    AND faculty_id = (SELECT public.current_faculty_id())
  )
  WITH CHECK (
    (SELECT public.is_faculty())
    AND faculty_id = (SELECT public.current_faculty_id())
    AND (
      branch_id IS NULL
      OR (
        EXISTS (
          SELECT 1 FROM public.branches b
          WHERE b.id = course_files.branch_id
            AND (course_files.academic_level IS NULL OR b.academic_level = course_files.academic_level)
        )
        AND (
          EXISTS (
            SELECT 1 FROM public.subject_allocations sa
            WHERE sa.faculty_id = (SELECT public.current_faculty_id())
              AND sa.branch_id = course_files.branch_id
              AND COALESCE(upper(trim(sa.status)), 'ACTIVE') = 'ACTIVE'
          )
          OR EXISTS (
            SELECT 1 FROM public.faculty_branches fb
            WHERE fb.faculty_id = (SELECT public.current_faculty_id())
              AND fb.branch_id = course_files.branch_id
              AND COALESCE(upper(trim(fb.status)), 'ACTIVE') = 'ACTIVE'
          )
          OR EXISTS (
            SELECT 1 FROM public.faculty f
            WHERE f.id = (SELECT public.current_faculty_id())
              AND f.branch_id = course_files.branch_id
          )
        )
      )
    )
  );

-- HODs see scoped files strictly by course_files branch_id/academic_level/semester (FY Sem 1-2 for Group HOD);
-- legacy NULL branch_id rows fall back to faculty association for non-Group HODs only.
DROP POLICY IF EXISTS "hod_branch_course_files" ON public.course_files;
CREATE POLICY "hod_branch_course_files" ON public.course_files
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_hod()) AND (
      (
        course_files.branch_id IS NOT NULL
        AND public.hod_matches_branch_year_semester_scope(
          NULL, course_files.branch_id, course_files.academic_level, NULL, course_files.semester, false, false
        )
      )
      OR (
        course_files.branch_id IS NULL
        AND NOT (SELECT public.is_hod_group_hod())
        AND EXISTS (
          SELECT 1 FROM public.faculty f
          WHERE f.id = course_files.faculty_id
            AND (
              public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
              OR public.faculty_assigned_to_hod_branch(f.id)
            )
        )
      )
    )
  )
  WITH CHECK (
    (SELECT public.is_hod()) AND (
      course_files.branch_id IS NOT NULL
      AND public.hod_matches_branch_year_semester_scope(
        NULL, course_files.branch_id, course_files.academic_level, NULL, course_files.semester, false, false
      )
    )
  );

NOTIFY pgrst, 'reload schema';

COMMIT;
