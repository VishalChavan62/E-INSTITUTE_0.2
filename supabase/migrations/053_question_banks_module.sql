-- ============================================================================
-- E-INSTITUTE: QUESTION BANK MODULE (SCHEMA, RLS & SCOPED STORAGE POLICIES)
-- Migration: 053_question_banks_module.sql
-- Date: 2026-12-30
-- Status: PREPARED LOCALLY ONLY — DO NOT EXECUTE AUTOMATICALLY ON PRODUCTION.
--
-- Prerequisites:
--   - Migrations 020, 023, 027, 028, 036, 047, 048, 049, 050, 052 applied
--     (specifically `public.branches`, `public.faculty`, `public.students`,
--      `public.subject_allocations`, `public.subjects`, `public.parse_semester_number`,
--      `public.hod_matches_branch_year_semester_scope`, and hardened role helpers).
--   - Snapshot live `pg_policies` on `storage.objects` BEFORE applying:
--       SELECT policyname, cmd, permissive, roles, qual, with_check
--       FROM pg_policies
--       WHERE schemaname = 'storage' AND tablename = 'objects'
--       ORDER BY cmd, policyname;
--
-- Scope:
--   - Creates `public.question_banks` with strict NOT NULL branch/level/class metadata.
--   - Adds branch-consistency trigger `public.validate_question_bank_scope()`.
--   - Enables RLS + restrictive active-account guard + role/class/branch policies:
--       * Admin: full access.
--       * HOD: branch/academic-level/year/semester scoped via
--         `hod_matches_branch_year_semester_scope()` (handles Branch HOD and
--         DESH Group FY Sem 1-2 uniformly; zero DESH-specific bypass).
--       * Faculty: own records; INSERT/UPDATE require an ACTIVE matching row in
--         `public.subject_allocations` for the exact branch_id, academic_level,
--         branch, year, semester, class_name (and subject_id when supplied).
--       * Student: SELECT only published rows matching ALL 6 scope fields strictly
--         (fail-closed on NULL branch_id, academic_level, or invalid semester).
--   - Extends `storage_role_insert` to allow `question-banks/%` uploads ONLY for
--     ADMIN, FACULTY, and HOD (preserving all existing 036 rules verbatim).
--   - Adds dedicated `storage_question_banks_select` strictly scoped to
--     `bucket_id = 'e-institute-files' AND name LIKE 'question-banks/%'`.
--   - Does NOT modify `assignments`, `notes`, `practicals`, or existing SELECT
--     policies on other storage folders.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Preflight Guard
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.branches') IS NULL
     OR to_regclass('public.faculty') IS NULL
     OR to_regclass('public.students') IS NULL
     OR to_regclass('public.subject_allocations') IS NULL
     OR to_regclass('public.subjects') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: required core tables not found before migration 053.';
  END IF;

  IF to_regprocedure('public.is_account_active()') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL
     OR to_regprocedure('public.is_hod()') IS NULL
     OR to_regprocedure('public.is_faculty()') IS NULL
     OR to_regprocedure('public.is_student()') IS NULL
     OR to_regprocedure('public.current_faculty_id()') IS NULL
     OR to_regprocedure('public.current_student_id()') IS NULL
     OR to_regprocedure('public.parse_semester_number(text)') IS NULL
     OR to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: required RLS helper functions not found before migration 053.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Table: public.question_banks
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.question_banks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE CASCADE,
  subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 150),
  description text CHECK (description IS NULL OR char_length(description) <= 2000),
  subject_name text NOT NULL CHECK (char_length(trim(subject_name)) > 0),
  year text NOT NULL CHECK (char_length(trim(year)) > 0),
  branch text NOT NULL CHECK (char_length(trim(branch)) > 0),
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  academic_level text NOT NULL CHECK (academic_level IN ('DIPLOMA', 'DEGREE')),
  semester text NOT NULL CHECK (char_length(trim(semester)) > 0),
  class_name text NOT NULL CHECK (char_length(trim(class_name)) > 0),
  file_url text NOT NULL CHECK (
    file_url LIKE 'question-banks/%'
    AND position('..' IN file_url) = 0
    AND position('\' IN file_url) = 0
    AND left(file_url, 1) <> '/'
    AND lower(file_url) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp)$'
  ),
  is_published boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_question_banks_faculty_created
  ON public.question_banks (faculty_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_question_banks_class_scope
  ON public.question_banks (branch_id, academic_level, semester, year, class_name, created_at DESC)
  WHERE is_published = true;

CREATE INDEX IF NOT EXISTS idx_question_banks_file_url
  ON public.question_banks (file_url);

CREATE INDEX IF NOT EXISTS idx_question_banks_subject_id
  ON public.question_banks (subject_id)
  WHERE subject_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Integrity Trigger: Canonical Branch / Level / Subject / Semester Scope
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_question_bank_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_branch record;
  v_subject record;
BEGIN
  NEW.title := trim(NEW.title);
  NEW.subject_name := trim(NEW.subject_name);
  NEW.year := trim(NEW.year);
  NEW.branch := trim(NEW.branch);
  NEW.academic_level := upper(trim(NEW.academic_level));
  NEW.semester := trim(NEW.semester);
  NEW.class_name := trim(NEW.class_name);
  NEW.file_url := trim(NEW.file_url);

  IF public.parse_semester_number(NEW.semester) IS NULL THEN
    RAISE EXCEPTION 'Invalid semester format for Question Bank.';
  END IF;

  SELECT b.id, b.branch_name, b.academic_level
  INTO v_branch
  FROM public.branches b
  WHERE b.id = NEW.branch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced branch_id does not exist for Question Bank.';
  END IF;

  IF upper(trim(v_branch.academic_level)) <> NEW.academic_level THEN
    RAISE EXCEPTION 'Question Bank academic_level does not match referenced branch.';
  END IF;

  IF lower(trim(v_branch.branch_name)) <> lower(NEW.branch) THEN
    RAISE EXCEPTION 'Question Bank branch name does not match referenced branch_id.';
  END IF;

  NEW.branch := v_branch.branch_name;
  NEW.academic_level := upper(trim(v_branch.academic_level));

  IF NEW.subject_id IS NOT NULL THEN
    SELECT s.id, s.branch_id, s.academic_level
    INTO v_subject
    FROM public.subjects s
    WHERE s.id = NEW.subject_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced subject_id does not exist for Question Bank.';
    END IF;

    IF v_subject.branch_id IS DISTINCT FROM NEW.branch_id
       OR upper(trim(coalesce(v_subject.academic_level, ''))) <> NEW.academic_level THEN
      RAISE EXCEPTION 'Question Bank subject_id does not belong to selected branch and academic level.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_question_bank_scope() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validate_question_bank_scope ON public.question_banks;
CREATE TRIGGER trg_validate_question_bank_scope
  BEFORE INSERT OR UPDATE ON public.question_banks
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_question_bank_scope();

-- ----------------------------------------------------------------------------
-- 3. Row-Level Security on public.question_banks
-- ----------------------------------------------------------------------------
ALTER TABLE public.question_banks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.question_banks;
CREATE POLICY "active_account_only_restrictive" ON public.question_banks
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "admin_all_question_banks" ON public.question_banks;
CREATE POLICY "admin_all_question_banks" ON public.question_banks
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "hod_branch_question_banks" ON public.question_banks;
CREATE POLICY "hod_branch_question_banks" ON public.question_banks
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_hod())
    AND public.hod_matches_branch_year_semester_scope(
      question_banks.branch,
      question_banks.branch_id,
      question_banks.academic_level,
      question_banks.year,
      question_banks.semester,
      false,
      false
    )
  )
  WITH CHECK (
    (SELECT public.is_hod())
    AND public.hod_matches_branch_year_semester_scope(
      question_banks.branch,
      question_banks.branch_id,
      question_banks.academic_level,
      question_banks.year,
      question_banks.semester,
      false,
      true
    )
  );

DROP POLICY IF EXISTS "faculty_select_own_question_banks" ON public.question_banks;
CREATE POLICY "faculty_select_own_question_banks" ON public.question_banks
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_faculty())
    AND question_banks.faculty_id = (SELECT public.current_faculty_id())
  );

DROP POLICY IF EXISTS "faculty_insert_own_question_banks" ON public.question_banks;
CREATE POLICY "faculty_insert_own_question_banks" ON public.question_banks
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_faculty())
    AND question_banks.faculty_id = (SELECT public.current_faculty_id())
    AND EXISTS (
      SELECT 1
      FROM public.subject_allocations sa
      WHERE sa.faculty_id = (SELECT public.current_faculty_id())
        AND upper(trim(coalesce(sa.status, 'ACTIVE'))) = 'ACTIVE'
        AND sa.branch_id = question_banks.branch_id
        AND upper(trim(coalesce(sa.academic_level, ''))) = upper(trim(question_banks.academic_level))
        AND lower(trim(sa.branch)) = lower(trim(question_banks.branch))
        AND lower(trim(sa.year)) = lower(trim(question_banks.year))
        AND public.parse_semester_number(sa.semester) IS NOT NULL
        AND public.parse_semester_number(sa.semester) = public.parse_semester_number(question_banks.semester)
        AND lower(trim(sa.class_name)) = lower(trim(question_banks.class_name))
        AND (question_banks.subject_id IS NULL OR sa.subject_id = question_banks.subject_id)
    )
  );

DROP POLICY IF EXISTS "faculty_update_own_question_banks" ON public.question_banks;
CREATE POLICY "faculty_update_own_question_banks" ON public.question_banks
  FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_faculty())
    AND question_banks.faculty_id = (SELECT public.current_faculty_id())
  )
  WITH CHECK (
    (SELECT public.is_faculty())
    AND question_banks.faculty_id = (SELECT public.current_faculty_id())
    AND EXISTS (
      SELECT 1
      FROM public.subject_allocations sa
      WHERE sa.faculty_id = (SELECT public.current_faculty_id())
        AND upper(trim(coalesce(sa.status, 'ACTIVE'))) = 'ACTIVE'
        AND sa.branch_id = question_banks.branch_id
        AND upper(trim(coalesce(sa.academic_level, ''))) = upper(trim(question_banks.academic_level))
        AND lower(trim(sa.branch)) = lower(trim(question_banks.branch))
        AND lower(trim(sa.year)) = lower(trim(question_banks.year))
        AND public.parse_semester_number(sa.semester) IS NOT NULL
        AND public.parse_semester_number(sa.semester) = public.parse_semester_number(question_banks.semester)
        AND lower(trim(sa.class_name)) = lower(trim(question_banks.class_name))
        AND (question_banks.subject_id IS NULL OR sa.subject_id = question_banks.subject_id)
    )
  );

DROP POLICY IF EXISTS "faculty_delete_own_question_banks" ON public.question_banks;
CREATE POLICY "faculty_delete_own_question_banks" ON public.question_banks
  FOR DELETE TO authenticated
  USING (
    (SELECT public.is_faculty())
    AND question_banks.faculty_id = (SELECT public.current_faculty_id())
  );

DROP POLICY IF EXISTS "student_select_assigned_question_banks" ON public.question_banks;
CREATE POLICY "student_select_assigned_question_banks" ON public.question_banks
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND question_banks.is_published = true
    AND EXISTS (
      SELECT 1
      FROM public.students st
      WHERE st.id = (SELECT public.current_student_id())
        AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
        AND st.branch_id IS NOT NULL
        AND st.academic_level IS NOT NULL
        AND question_banks.branch_id = st.branch_id
        AND upper(trim(question_banks.academic_level)) = upper(trim(st.academic_level))
        AND lower(trim(question_banks.branch)) = lower(trim(st.branch))
        AND lower(trim(question_banks.year)) = lower(trim(st.year))
        AND public.parse_semester_number(question_banks.semester) IS NOT NULL
        AND public.parse_semester_number(question_banks.semester) = public.parse_semester_number(st.semester)
        AND lower(trim(question_banks.class_name)) = lower(trim(st.class_name))
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Storage Policies on storage.objects (`e-institute-files`, `question-banks/%`)
--    - Keeps bucket private (`public = false`)
--    - Preserves all 036 `storage_role_insert` rules verbatim + adds `question-banks/%`
--      for ADMIN, FACULTY, and HOD only (never students).
--    - Adds dedicated `storage_question_banks_select` without touching any other
--      folder's SELECT/UPDATE/DELETE policies.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "storage_role_insert" ON storage.objects;
CREATE POLICY "storage_role_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'e-institute-files'
    AND (SELECT public.is_account_active())
    AND position('..' IN name) = 0
    AND left(name, 1) <> '/'
    AND position('\' IN name) = 0
    AND lower(name) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp|json)$'
    AND (
      (SELECT public.is_admin())
      OR ((SELECT public.is_faculty()) AND (
        name LIKE 'course-files/%'
        OR name LIKE 'notes/%'
        OR name LIKE 'assignments/%'
        OR name LIKE 'question-banks/%'
      ))
      OR ((SELECT public.is_student()) AND (
        name LIKE 'assignment-submissions/%'
        OR name LIKE 'practical-submissions/%'
      ))
      OR ((SELECT public.is_activity_coordinator()) AND name LIKE 'activity-photos/%')
      OR ((SELECT public.is_hod()) AND (
        name LIKE 'course-files/%'
        OR name LIKE 'notes/%'
        OR name LIKE 'assignments/%'
        OR name LIKE 'question-banks/%'
        OR name LIKE 'report-formats/%'
      ))
    )
  );

DROP POLICY IF EXISTS "storage_question_banks_select" ON storage.objects;
CREATE POLICY "storage_question_banks_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'e-institute-files'
    AND name LIKE 'question-banks/%'
    AND position('..' IN name) = 0
    AND position('\' IN name) = 0
    AND (SELECT public.is_account_active())
    AND (
      (SELECT public.is_admin())
      OR (
        owner = (SELECT auth.uid())
        AND ((SELECT public.is_faculty()) OR (SELECT public.is_hod()))
      )
      OR (
        (SELECT public.is_faculty())
        AND EXISTS (
          SELECT 1
          FROM public.question_banks qb
          WHERE qb.file_url = storage.objects.name
            AND qb.faculty_id = (SELECT public.current_faculty_id())
        )
      )
      OR (
        (SELECT public.is_hod())
        AND EXISTS (
          SELECT 1
          FROM public.question_banks qb
          WHERE qb.file_url = storage.objects.name
            AND public.hod_matches_branch_year_semester_scope(
              qb.branch,
              qb.branch_id,
              qb.academic_level,
              qb.year,
              qb.semester,
              false,
              false
            )
        )
      )
      OR (
        (SELECT public.is_student())
        AND EXISTS (
          SELECT 1
          FROM public.question_banks qb
          JOIN public.students st ON st.id = (SELECT public.current_student_id())
          WHERE qb.is_published = true
            AND qb.file_url = storage.objects.name
            AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
            AND st.branch_id IS NOT NULL
            AND st.academic_level IS NOT NULL
            AND qb.branch_id = st.branch_id
            AND upper(trim(qb.academic_level)) = upper(trim(st.academic_level))
            AND lower(trim(qb.branch)) = lower(trim(st.branch))
            AND lower(trim(qb.year)) = lower(trim(st.year))
            AND public.parse_semester_number(qb.semester) IS NOT NULL
            AND public.parse_semester_number(qb.semester) = public.parse_semester_number(st.semester)
            AND lower(trim(qb.class_name)) = lower(trim(st.class_name))
        )
      )
    )
  );

-- Explicit PostgREST schema reload
NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Run manually ONLY if reverting migration 053)
-- ============================================================================
-- BEGIN;
-- DROP POLICY IF EXISTS "storage_question_banks_select" ON storage.objects;
--
-- -- Restore exact migration 036 `storage_role_insert` (or prior snapshot taken before 053):
-- DROP POLICY IF EXISTS "storage_role_insert" ON storage.objects;
-- CREATE POLICY "storage_role_insert" ON storage.objects
--   FOR INSERT TO authenticated
--   WITH CHECK (
--     bucket_id = 'e-institute-files'
--     AND public.is_account_active()
--     AND position('..' IN name) = 0
--     AND left(name, 1) <> '/'
--     AND position('\' IN name) = 0
--     AND lower(name) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp|json)$'
--     AND (
--       public.is_admin()
--       OR (public.is_faculty() AND (name LIKE 'course-files/%' OR name LIKE 'notes/%' OR name LIKE 'assignments/%'))
--       OR (public.is_student() AND (name LIKE 'assignment-submissions/%' OR name LIKE 'practical-submissions/%'))
--       OR (public.is_activity_coordinator() AND name LIKE 'activity-photos/%')
--       OR (public.is_hod() AND (name LIKE 'course-files/%' OR name LIKE 'notes/%' OR name LIKE 'assignments/%' OR name LIKE 'report-formats/%'))
--     )
--   );
--
-- DROP TRIGGER IF EXISTS trg_validate_question_bank_scope ON public.question_banks;
-- DROP FUNCTION IF EXISTS public.validate_question_bank_scope();
-- DROP TABLE IF EXISTS public.question_banks;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- ============================================================================
