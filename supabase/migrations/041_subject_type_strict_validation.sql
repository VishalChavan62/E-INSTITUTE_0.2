-- ============================================================================
-- Migration 041: Strict Subject Type Validation on public.subjects
-- ============================================================================
-- Classification : REQUIRED (manual execution in Supabase SQL Editor)
-- Prerequisite   : 027_subject_master_and_unique_allocation.sql
--                  028_course_wise_semester_system.sql
-- Execution Mode : Idempotent (safe to re-run)
-- Data Impact    : NONE — does NOT overwrite or convert existing rows to BOTH.
--                  Validates existing rows first and aborts cleanly if any
--                  NULL or invalid subject_type row is discovered.
-- Preserved      : Existing CHECK constraint (THEORY, PRACTICAL, BOTH),
--                  trg_subjects_sync_master, trg_subjects_propagate_allocations,
--                  RLS policies, unique indexes, FKs, and normalized
--                  public.subject_allocations (no duplicate subject_type column).
-- ============================================================================

-- 1. Preflight guard: fail loudly instead of silently converting legacy rows.
DO $preflight$
DECLARE
  v_invalid_count integer;
BEGIN
  IF to_regclass('public.subjects') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: table public.subjects does not exist. Apply migrations 027 and 028 first.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'subjects'
      AND column_name = 'subject_type'
  ) THEN
    RAISE EXCEPTION 'Prerequisite missing: column public.subjects.subject_type does not exist. Apply migration 027 first.';
  END IF;

  EXECUTE $q$
    SELECT count(*)
    FROM public.subjects
    WHERE subject_type IS NULL
       OR upper(trim(subject_type)) NOT IN ('THEORY', 'PRACTICAL', 'BOTH')
       OR subject_type <> upper(trim(subject_type))
  $q$ INTO v_invalid_count;

  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION 'Aborting Migration 041: found % row(s) in public.subjects with NULL, lowercase, untrimmed, or invalid subject_type. Review and update those rows explicitly before re-running (this migration will not silently convert them to BOTH).', v_invalid_count;
  END IF;
END $preflight$;

-- 2. Remove silent 'BOTH' column default so callers must explicitly supply subject_type.
ALTER TABLE public.subjects
  ALTER COLUMN subject_type DROP DEFAULT;

-- 3. Ensure strict CHECK constraint exists (without duplicating an existing identical constraint).
DO $chk$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'subjects'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%subject_type%'
      AND pg_get_constraintdef(c.oid) ILIKE '%THEORY%'
      AND pg_get_constraintdef(c.oid) ILIKE '%PRACTICAL%'
      AND pg_get_constraintdef(c.oid) ILIKE '%BOTH%'
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_subject_type_check
      CHECK (subject_type IN ('THEORY', 'PRACTICAL', 'BOTH'));
  END IF;
END $chk$;

-- 4. Tighten sync_subject_master_before_write() — identical to Migration 028
--    except subject_type is strictly required and never coerced to 'BOTH'.
DO $blk$
BEGIN
  IF to_regclass('public.subjects') IS NOT NULL THEN
    EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.sync_subject_master_before_write()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public
    AS $body$
    DECLARE
      v_scope jsonb;
      v_hod_id uuid;
      v_hod_branch_id uuid;
      v_hod_level text;
      v_hod_dept text;
      v_hod_status text;
      v_branch public.branches%rowtype;
      v_sem_num integer;
      v_sem_row public.semesters%rowtype;
      v_is_admin boolean := public.is_admin();
      v_is_hod boolean := public.is_hod();
    BEGIN
      NEW.subject_name := trim(coalesce(NEW.subject_name, ''));
      NEW.subject_code := NULLIF(trim(coalesce(NEW.subject_code, '')), '');

      IF NEW.subject_name = '' THEN
        RAISE EXCEPTION 'Subject Name is required.';
      END IF;

      IF NEW.subject_code IS NULL THEN
        RAISE EXCEPTION 'Subject Code is required.';
      END IF;

      -- Resolve Semester 1..8 and derive FY / SY / TY / Final Year automatically
      v_sem_num := public.parse_semester_number(NEW.semester);
      IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND 8 THEN
        RAISE EXCEPTION 'Semester must be between Semester 1 and Semester 8.';
      END IF;

      NEW.semester := v_sem_num::text;
      NEW.academic_year := public.get_expected_academic_year_for_semester(v_sem_num);

      SELECT * INTO v_sem_row
      FROM public.semesters
      WHERE semester_number = v_sem_num
        AND status = 'ACTIVE'
      LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Semester % is not active in the semesters master table.', v_sem_num;
      END IF;
      NEW.semester_id := v_sem_row.id;

      -- Enforce Course Type + Branch ownership from authenticated HOD profile when caller is HOD (not Admin)
      IF v_is_hod AND NOT v_is_admin THEN
        v_scope := public.current_hod_scope();
        v_hod_id := NULLIF(v_scope->>'hod_id', '')::uuid;
        v_hod_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
        v_hod_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
        v_hod_dept := NULLIF(trim(coalesce(v_scope->>'department', '')), '');
        v_hod_status := upper(trim(coalesce(v_scope->>'account_status', 'ACTIVE')));

        IF v_hod_status = 'DISABLED' THEN
          RAISE EXCEPTION 'Your HOD account is disabled.';
        END IF;

        IF v_hod_branch_id IS NULL OR v_hod_level IS NULL OR v_hod_dept IS NULL THEN
          RAISE EXCEPTION 'Your HOD account does not have an assigned Course Type and Branch. Contact Administrator.';
        END IF;

        IF NEW.branch_id IS NOT NULL AND NEW.branch_id <> v_hod_branch_id THEN
          RAISE EXCEPTION 'Unauthorized: You can only manage subjects for your assigned branch (% - %).', v_hod_level, v_hod_dept;
        END IF;

        IF NULLIF(trim(coalesce(NEW.academic_level, '')), '') IS NOT NULL
           AND upper(trim(NEW.academic_level)) <> v_hod_level THEN
          RAISE EXCEPTION 'Unauthorized: You cannot switch Course Type away from your assigned wing (%).', v_hod_level;
        END IF;

        IF NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL
           AND lower(trim(NEW.branch)) <> lower(trim(v_hod_dept)) THEN
          RAISE EXCEPTION 'Unauthorized: You can only manage subjects for your assigned branch (%).', v_hod_dept;
        END IF;

        IF TG_OP = 'UPDATE' AND (
          OLD.branch_id IS DISTINCT FROM v_hod_branch_id
          OR upper(trim(coalesce(OLD.academic_level, ''))) IS DISTINCT FROM v_hod_level
        ) THEN
          RAISE EXCEPTION 'Unauthorized: Cannot modify a subject belonging to another Course Type or Branch.';
        END IF;

        NEW.branch_id := v_hod_branch_id;
        NEW.academic_level := v_hod_level;
        NEW.branch := v_hod_dept;
        NEW.department := v_hod_dept;

        IF TG_OP = 'INSERT' THEN
          NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
          NEW.created_by_hod_id := v_hod_id;
        ELSE
          NEW.created_by := OLD.created_by;
          NEW.created_by_hod_id := COALESCE(OLD.created_by_hod_id, v_hod_id);
        END IF;
      ELSE
        -- Admin (or privileged SQL migration): resolve & validate branch cleanly against public.branches
        IF NEW.branch_id IS NOT NULL THEN
          SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Selected branch_id does not exist in branches master.';
          END IF;
          NEW.academic_level := v_branch.academic_level;
          NEW.branch := v_branch.branch_name;
          NEW.department := v_branch.branch_name;
        ELSIF NULLIF(trim(coalesce(NEW.academic_level, '')), '') IS NOT NULL
          AND NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL THEN
          SELECT * INTO v_branch
          FROM public.branches
          WHERE academic_level = upper(trim(NEW.academic_level))
            AND lower(trim(branch_name)) = lower(trim(NEW.branch))
          LIMIT 1;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Branch "%" under "%" does not exist in branches master.', NEW.branch, NEW.academic_level;
          END IF;
          NEW.branch_id := v_branch.id;
          NEW.academic_level := v_branch.academic_level;
          NEW.branch := v_branch.branch_name;
          NEW.department := v_branch.branch_name;
        ELSE
          RAISE EXCEPTION 'Course Type and Branch are required for a Subject record.';
        END IF;

        IF TG_OP = 'INSERT' AND NEW.created_by IS NULL THEN
          NEW.created_by := auth.uid();
        END IF;
      END IF;

      -- Enforce Course Type <-> Semester constraint (Diploma: 1..6, Degree: 1..8)
      IF NOT public.is_semester_valid_for_course(v_sem_num, NEW.academic_level) THEN
        RAISE EXCEPTION 'Diploma courses support only Semester 1 to Semester 6. Semester % (%) is allowed only for Degree courses.', v_sem_num, NEW.academic_year;
      END IF;

      NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
      IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN
        RAISE EXCEPTION 'Subject status must be ACTIVE or INACTIVE.';
      END IF;

      -- Strict Subject Type enforcement: required, uppercase THEORY / PRACTICAL / BOTH
      NEW.subject_type := upper(trim(coalesce(NEW.subject_type, '')));
      IF NEW.subject_type NOT IN ('THEORY', 'PRACTICAL', 'BOTH') THEN
        RAISE EXCEPTION 'Subject Type is required and must be THEORY, PRACTICAL, or BOTH.';
      END IF;

      NEW.updated_at := timezone('utc'::text, now());
      RETURN NEW;
    END;
    $body$;
    $fn$;
  END IF;
END $blk$;

-- ============================================================================
-- VERIFICATION QUERIES (run manually after applying Migration 041)
-- ============================================================================
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'subjects' AND column_name = 'subject_type';
-- -- Expected: text | NO | NULL
--
-- SELECT subject_type, count(*)
-- FROM public.subjects
-- GROUP BY subject_type
-- ORDER BY subject_type;
--
-- SELECT conname, pg_get_constraintdef(oid)
-- FROM pg_constraint
-- WHERE conrelid = 'public.subjects'::regclass AND contype = 'c';
--
-- SELECT tgname, pg_get_triggerdef(oid)
-- FROM pg_trigger
-- WHERE tgrelid = 'public.subjects'::regclass AND NOT tgisinternal;
-- ============================================================================
-- ROLLBACK SQL (manual recovery ONLY if needed — restores Migration 028 default)
-- ============================================================================
-- ALTER TABLE public.subjects
--   ALTER COLUMN subject_type SET DEFAULT 'BOTH';
--
-- -- Then re-run lines 690-847 of 028_course_wise_semester_system.sql to restore
-- -- the prior sync_subject_master_before_write() coercion behavior.
-- ============================================================================
