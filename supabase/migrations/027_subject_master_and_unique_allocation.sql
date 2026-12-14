-- ============================================================================
-- E-INSTITUTE: BRANCH & SEMESTER WISE SUBJECT MASTER + UNIQUE FACULTY ALLOCATION
-- Migration: 027_subject_master_and_unique_allocation.sql
-- Date: 2026-12-09
--
-- Requirements Covered:
--   1. Branch + Course Type + Semester wise Subject Master (`public.subjects`)
--      storing subject_name, subject_code, academic_level (DIPLOMA/DEGREE),
--      branch_id, branch, semester (1..6), academic_year (FY/SY/TY derived),
--      created_by, created_by_hod_id, status, created_at, updated_at.
--   2. Scoped uniqueness on `(academic_level, branch_id, semester, subject_code)`
--      and `(academic_level, branch_id, semester, subject_name)` allowing identical
--      subject names/codes across different branches, course types, or semesters
--      while blocking duplicates within the same academic scope.
--   3. Strict UNIQUE active faculty allocation constraint on `subject_allocations`
--      so one subject in an academic scope cannot be actively allocated to
--      multiple faculty members at the same time.
--   4. Atomic faculty reallocation RPC (`hod_reassign_subject_allocation`) that
--      preserves historical allocation records (`status = 'INACTIVE'`).
--   5. Strict HOD branch/course-type RLS isolation across `subjects` &
--      `subject_allocations`, plus cross-branch faculty validation.
--   6. Safe, non-destructive migration & unambiguous backfill of existing rows.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ----------------------------------------------------------------------------
-- 0. Ensure prerequisite helpers exist
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

-- Safe student scope matcher helper for RLS without cross-table RLS recursion
CREATE OR REPLACE FUNCTION public.student_matches_branch_semester(
  p_branch text,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_semester text DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.students st
    WHERE lower(trim(st.email)) = lower(trim(coalesce(auth.jwt()->>'email', '')))
      AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
      AND (
        (p_branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND st.branch_id = p_branch_id)
        OR (
          (p_branch_id IS NULL OR st.branch_id IS NULL)
          AND (p_academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(st.academic_level)) = upper(trim(p_academic_level)))
          AND NULLIF(trim(p_branch), '') IS NOT NULL
          AND lower(trim(st.branch)) = lower(trim(p_branch))
        )
      )
      AND (
        p_semester IS NULL
        OR public.parse_semester_number(st.semester) = public.parse_semester_number(p_semester)
      )
  );
$$;

REVOKE ALL ON FUNCTION public.student_matches_branch_semester(text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_matches_branch_semester(text, uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 1. Subject Master Table (`public.subjects`)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subjects (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  subject_name text NOT NULL,
  subject_code text,
  academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE')),
  branch_id uuid REFERENCES public.branches(id) ON DELETE RESTRICT,
  branch text,
  semester text,
  academic_year text,
  semester_id uuid REFERENCES public.semesters(id) ON DELETE SET NULL,
  subject_type text NOT NULL DEFAULT 'BOTH' CHECK (subject_type IN ('THEORY', 'PRACTICAL', 'BOTH')),
  department text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_by_hod_id uuid REFERENCES public.hods(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

-- If an earlier 014 schema existed without the new Subject Master columns, add safely
ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS academic_level text,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS branch text,
  ADD COLUMN IF NOT EXISTS semester text,
  ADD COLUMN IF NOT EXISTS academic_year text,
  ADD COLUMN IF NOT EXISTS semester_id uuid REFERENCES public.semesters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subject_type text NOT NULL DEFAULT 'BOTH',
  ADD COLUMN IF NOT EXISTS department text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  ADD COLUMN IF NOT EXISTS created_by_hod_id uuid REFERENCES public.hods(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now());

-- Drop old 014 unique index that lacked academic_level and semester isolation
DROP INDEX IF EXISTS public.unique_subject_master_idx;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subjects_name_nonempty_check' AND conrelid = 'public.subjects'::regclass
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_name_nonempty_check CHECK (trim(subject_name) <> '');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subjects_code_nonempty_check' AND conrelid = 'public.subjects'::regclass
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_code_nonempty_check CHECK (subject_code IS NULL OR trim(subject_code) <> '');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subjects_academic_level_check' AND conrelid = 'public.subjects'::regclass
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_academic_level_check CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subjects_semester_check' AND conrelid = 'public.subjects'::regclass
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_semester_check CHECK (semester IS NULL OR semester IN ('1', '2', '3', '4', '5', '6'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subjects_academic_year_check' AND conrelid = 'public.subjects'::regclass
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_academic_year_check CHECK (academic_year IS NULL OR academic_year IN ('FY', 'SY', 'TY'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subjects_year_semester_mapping_check' AND conrelid = 'public.subjects'::regclass
  ) THEN
    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_year_semester_mapping_check CHECK (
        semester IS NULL OR academic_year IS NULL OR
        (semester IN ('1', '2') AND academic_year = 'FY') OR
        (semester IN ('3', '4') AND academic_year = 'SY') OR
        (semester IN ('5', '6') AND academic_year = 'TY')
      );
  END IF;
END $$;

-- Unique rules: allow same name/code across different branches, course types, or semesters,
-- while strictly preventing duplicates within the same (Course Type + Branch + Semester).
CREATE UNIQUE INDEX IF NOT EXISTS unique_subjects_scope_code_idx
  ON public.subjects (academic_level, branch_id, semester, lower(trim(subject_code)))
  WHERE academic_level IS NOT NULL
    AND branch_id IS NOT NULL
    AND semester IS NOT NULL
    AND NULLIF(trim(subject_code), '') IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS unique_subjects_scope_name_idx
  ON public.subjects (academic_level, branch_id, semester, lower(trim(subject_name)))
  WHERE academic_level IS NOT NULL
    AND branch_id IS NOT NULL
    AND semester IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subjects_scope_sort
  ON public.subjects (branch_id, academic_level, semester, status, subject_name);

-- Trigger: enforce HOD scope lock, canonicalize Branch + Course Type, derive Academic Year from Semester
CREATE OR REPLACE FUNCTION public.sync_subject_master_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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

  -- Resolve Semester 1..6 and derive FY / SY / TY automatically
  v_sem_num := public.parse_semester_number(NEW.semester);
  IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND 6 THEN
    RAISE EXCEPTION 'Semester must be between Semester 1 and Semester 6.';
  END IF;

  NEW.semester := v_sem_num::text;
  NEW.academic_year := public.get_expected_academic_year_for_semester(v_sem_num);

  SELECT * INTO v_sem_row
  FROM public.semesters
  WHERE semester_number = v_sem_num
  LIMIT 1;
  IF FOUND THEN
    NEW.semester_id := v_sem_row.id;
  END IF;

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

    -- Block attempts to supply another branch or course type via tampered client payloads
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

  NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
  IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN
    RAISE EXCEPTION 'Subject status must be ACTIVE or INACTIVE.';
  END IF;

  NEW.subject_type := upper(trim(coalesce(NEW.subject_type, 'BOTH')));
  IF NEW.subject_type NOT IN ('THEORY', 'PRACTICAL', 'BOTH') THEN
    NEW.subject_type := 'BOTH';
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_subjects_updated_at ON public.subjects;
DROP TRIGGER IF EXISTS trg_subjects_sync_master ON public.subjects;
CREATE TRIGGER trg_subjects_sync_master
  BEFORE INSERT OR UPDATE ON public.subjects
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_subject_master_before_write();

-- Propagate Subject Name / Code edits safely to linked allocations
CREATE OR REPLACE FUNCTION public.sync_allocations_when_subject_updated()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.subject_name IS DISTINCT FROM OLD.subject_name
     OR NEW.subject_code IS DISTINCT FROM OLD.subject_code THEN
    UPDATE public.subject_allocations
    SET
      subject_name = NEW.subject_name,
      subject_code = NEW.subject_code,
      updated_at = timezone('utc'::text, now())
    WHERE subject_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_subjects_propagate_allocations ON public.subjects;
CREATE TRIGGER trg_subjects_propagate_allocations
  AFTER UPDATE OF subject_name, subject_code ON public.subjects
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_allocations_when_subject_updated();

-- ----------------------------------------------------------------------------
-- 2. Extend `public.subject_allocations` & Secondary Module References
-- ----------------------------------------------------------------------------
ALTER TABLE public.subject_allocations
  ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.subjects(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE')),
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS allocated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  ADD COLUMN IF NOT EXISTS reassigned_from_allocation_id uuid REFERENCES public.subject_allocations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now());

-- Replace nullable/weak delete rule on subject_id if 014 previously added ON DELETE SET NULL
DO $$
DECLARE
  v_conname text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subject_allocations_status_check'
      AND conrelid = 'public.subject_allocations'::regclass
  ) THEN
    ALTER TABLE public.subject_allocations
      ADD CONSTRAINT subject_allocations_status_check CHECK (status IN ('ACTIVE', 'INACTIVE'));
  END IF;

  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'public.subject_allocations'::regclass
    AND confrelid = 'public.subjects'::regclass
    AND contype = 'f'
  LIMIT 1;

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.subject_allocations DROP CONSTRAINT %I', v_conname);
  END IF;

  ALTER TABLE public.subject_allocations
    ADD CONSTRAINT subject_allocations_subject_id_fkey
    FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE RESTRICT;
END $$;

-- Optional relational links across timetables, practicals, attendance, assignments & notes
ALTER TABLE IF EXISTS public.timetables
  ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL;
ALTER TABLE IF EXISTS public.practicals
  ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL;
ALTER TABLE IF EXISTS public.theory_attendance_sessions
  ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL;
ALTER TABLE IF EXISTS public.assignments
  ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL;
ALTER TABLE IF EXISTS public.notes
  ADD COLUMN IF NOT EXISTS subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_subject_allocations_subject_id ON public.subject_allocations (subject_id, status);
CREATE INDEX IF NOT EXISTS idx_timetables_subject_id ON public.timetables (subject_id);
CREATE INDEX IF NOT EXISTS idx_practicals_subject_id ON public.practicals (subject_id);
CREATE INDEX IF NOT EXISTS idx_theory_sessions_subject_id ON public.theory_attendance_sessions (subject_id);

-- ----------------------------------------------------------------------------
-- 3. Non-Destructive Backfill & Safe Deduplication of Historical Allocations
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  rec record;
  v_sub_id uuid;
  v_code text;
BEGIN
  -- 3a. Backfill unambiguous existing subject_allocations into public.subjects
  --     Only when branch_id + academic_level + semester (1..6) + subject_name are all valid & unambiguous.
  FOR rec IN
    SELECT DISTINCT ON (
      sa.academic_level,
      sa.branch_id,
      public.parse_semester_number(sa.semester),
      lower(trim(sa.subject_name))
    )
      sa.academic_level,
      sa.branch_id,
      b.branch_name,
      public.parse_semester_number(sa.semester) AS sem_num,
      trim(sa.subject_name) AS s_name,
      NULLIF(trim(sa.subject_code), '') AS s_code
    FROM public.subject_allocations sa
    JOIN public.branches b ON b.id = sa.branch_id
    WHERE sa.branch_id IS NOT NULL
      AND sa.academic_level IN ('DIPLOMA', 'DEGREE')
      AND public.parse_semester_number(sa.semester) BETWEEN 1 AND 6
      AND NULLIF(trim(sa.subject_name), '') IS NOT NULL
    ORDER BY
      sa.academic_level,
      sa.branch_id,
      public.parse_semester_number(sa.semester),
      lower(trim(sa.subject_name)),
      (NULLIF(trim(sa.subject_code), '') IS NOT NULL) DESC,
      sa.created_at ASC NULLS LAST
  LOOP
    SELECT id INTO v_sub_id
    FROM public.subjects s
    WHERE s.academic_level = rec.academic_level
      AND s.branch_id = rec.branch_id
      AND s.semester = rec.sem_num::text
      AND lower(trim(s.subject_name)) = lower(rec.s_name)
    LIMIT 1;

    IF v_sub_id IS NULL THEN
      -- Preserve existing subject_code when present; only synthesize a legacy migration code
      -- if a valid pre-existing allocation had NULL subject_code, avoiding collisions.
      v_code := rec.s_code;
      IF v_code IS NULL THEN
        v_code := 'LEG-' || rec.sem_num::text || '-' || substr(md5(rec.academic_level || ':' || rec.branch_id::text || ':' || lower(rec.s_name)), 1, 5);
      END IF;

      -- Guard against duplicate subject_code in the same (academic_level, branch_id, semester)
      IF EXISTS (
        SELECT 1 FROM public.subjects s2
        WHERE s2.academic_level = rec.academic_level
          AND s2.branch_id = rec.branch_id
          AND s2.semester = rec.sem_num::text
          AND lower(trim(s2.subject_code)) = lower(trim(v_code))
      ) THEN
        v_code := v_code || '-' || substr(md5(lower(rec.s_name)), 1, 3);
      END IF;

      INSERT INTO public.subjects (
        subject_name,
        subject_code,
        academic_level,
        branch_id,
        branch,
        semester,
        academic_year,
        department,
        status
      )
      VALUES (
        rec.s_name,
        v_code,
        rec.academic_level,
        rec.branch_id,
        rec.branch_name,
        rec.sem_num::text,
        public.get_expected_academic_year_for_semester(rec.sem_num),
        rec.branch_name,
        'ACTIVE'
      )
      ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;

  -- 3b. Link subject_id on unambiguous subject_allocations rows
  UPDATE public.subject_allocations sa
  SET
    subject_id = s.id,
    subject_code = COALESCE(NULLIF(trim(sa.subject_code), ''), s.subject_code)
  FROM public.subjects s
  WHERE sa.subject_id IS NULL
    AND sa.branch_id = s.branch_id
    AND sa.academic_level = s.academic_level
    AND public.parse_semester_number(sa.semester)::text = s.semester
    AND lower(trim(sa.subject_name)) = lower(trim(s.subject_name));

  -- 3c. Preserve historical duplicates safely before applying unique active allocation index:
  --     If multiple ACTIVE allocations exist in the exact same scope, keep only the newest row ACTIVE
  --     and mark older rows INACTIVE instead of deleting historical records.
  WITH ranked AS (
    SELECT
      id,
      ROW_NUMBER() OVER (
        PARTITION BY
          COALESCE(branch_id::text, COALESCE(upper(trim(academic_level)), '') || '::' || lower(trim(branch))),
          COALESCE(public.normalize_academic_year(year), upper(trim(year))),
          COALESCE(public.parse_semester_number(semester)::text, lower(trim(semester))),
          lower(trim(class_name)),
          lower(trim(subject_name))
        ORDER BY created_at DESC NULLS LAST, id DESC
      ) AS rn
    FROM public.subject_allocations
    WHERE COALESCE(status, 'ACTIVE') = 'ACTIVE'
  )
  UPDATE public.subject_allocations sa
  SET
    status = 'INACTIVE',
    deactivated_at = COALESCE(sa.deactivated_at, timezone('utc'::text, now()))
  FROM ranked r
  WHERE sa.id = r.id
    AND r.rn > 1;
END $$;

-- Drop weak 014 unique index (which previously allowed two different faculty for the same subject/scope!)
DROP INDEX IF EXISTS public.unique_active_faculty_subject_allocation;

-- Enforce STRICT uniqueness: at most ONE active faculty allocation per Subject in an Academic Scope
CREATE UNIQUE INDEX IF NOT EXISTS unique_active_subject_allocation_scope
  ON public.subject_allocations (
    COALESCE(branch_id::text, COALESCE(upper(trim(academic_level)), '') || '::' || lower(trim(branch))),
    COALESCE(public.normalize_academic_year(year), upper(trim(year))),
    COALESCE(public.parse_semester_number(semester)::text, lower(trim(semester))),
    lower(trim(class_name)),
    COALESCE(subject_id::text, lower(trim(subject_name)))
  )
  WHERE status = 'ACTIVE';

CREATE UNIQUE INDEX IF NOT EXISTS unique_active_subject_allocation_name_scope
  ON public.subject_allocations (
    COALESCE(branch_id::text, COALESCE(upper(trim(academic_level)), '') || '::' || lower(trim(branch))),
    COALESCE(public.normalize_academic_year(year), upper(trim(year))),
    COALESCE(public.parse_semester_number(semester)::text, lower(trim(semester))),
    lower(trim(class_name)),
    lower(trim(subject_name))
  )
  WHERE status = 'ACTIVE';

-- ----------------------------------------------------------------------------
-- 4. Validation & Cross-Branch Security Trigger on `public.subject_allocations`
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_subject_allocation_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.subjects%rowtype;
  v_fac public.faculty%rowtype;
  v_branch public.branches%rowtype;
  v_sem_num integer;
  v_expected_year text;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
BEGIN
  NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
  IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN
    RAISE EXCEPTION 'Allocation status must be ACTIVE or INACTIVE.';
  END IF;

  NEW.class_name := trim(coalesce(NEW.class_name, ''));
  IF NEW.class_name = '' THEN
    RAISE EXCEPTION 'Class is required for subject allocation.';
  END IF;

  -- Skip strict active-subject binding when an allocation is simply being archived/deactivated
  IF TG_OP = 'UPDATE' AND NEW.status = 'INACTIVE' AND OLD.status = 'ACTIVE' THEN
    NEW.deactivated_at := COALESCE(NEW.deactivated_at, timezone('utc'::text, now()));
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
  END IF;

  -- Validate Faculty record exists & belongs to the same Course Type + Branch as the allocation
  SELECT * INTO v_fac FROM public.faculty WHERE id = NEW.faculty_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected faculty member does not exist.';
  END IF;

  IF v_is_hod AND NOT v_is_admin THEN
    IF NOT public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level) THEN
      RAISE EXCEPTION 'Unauthorized: Selected faculty member (%) does not belong to your assigned Course Type and Branch.', coalesce(v_fac.name, 'Unknown');
    END IF;
  END IF;

  -- Bind & verify Subject Master record when subject_id is supplied (mandatory for all new Subject Allocation UI writes)
  IF NEW.subject_id IS NOT NULL THEN
    SELECT * INTO v_sub FROM public.subjects WHERE id = NEW.subject_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected subject does not exist in Subject Master.';
    END IF;

    IF NEW.status = 'ACTIVE' AND upper(trim(v_sub.status)) <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Cannot allocate an INACTIVE subject (%). Activate it in Subject Management first.', v_sub.subject_name;
    END IF;

    IF v_is_hod AND NOT v_is_admin THEN
      IF NOT public.hod_matches_branch_scope(v_sub.branch, v_sub.branch_id, v_sub.academic_level) THEN
        RAISE EXCEPTION 'Unauthorized: Selected subject "%" belongs to another branch (% - %).', v_sub.subject_name, v_sub.academic_level, v_sub.branch;
      END IF;
    END IF;

    -- Verify branch/course consistency
    IF NEW.branch_id IS NOT NULL AND v_sub.branch_id IS NOT NULL AND NEW.branch_id <> v_sub.branch_id THEN
      RAISE EXCEPTION 'Selected subject "%" belongs to branch "%" (%), not the selected branch.', v_sub.subject_name, v_sub.branch, v_sub.academic_level;
    END IF;

    -- Verify semester/year consistency if caller explicitly provided them
    v_sem_num := public.parse_semester_number(NEW.semester);
    IF v_sem_num IS NOT NULL AND v_sem_num::text <> v_sub.semester THEN
      RAISE EXCEPTION 'Selected subject "%" belongs to Semester %, not Semester %.', v_sub.subject_name, v_sub.semester, v_sem_num;
    END IF;

    IF NULLIF(trim(coalesce(NEW.year, '')), '') IS NOT NULL THEN
      v_expected_year := COALESCE(public.normalize_academic_year(NEW.year), upper(trim(NEW.year)));
      IF v_expected_year <> v_sub.academic_year THEN
        RAISE EXCEPTION 'Selected subject "%" belongs to Academic Year %, not %.', v_sub.subject_name, v_sub.academic_year, v_expected_year;
      END IF;
    END IF;

    NEW.subject_name := v_sub.subject_name;
    NEW.subject_code := v_sub.subject_code;
    NEW.branch_id := v_sub.branch_id;
    NEW.academic_level := v_sub.academic_level;
    NEW.branch := v_sub.branch;
    NEW.semester := v_sub.semester;
    NEW.year := v_sub.academic_year;
  ELSE
    -- Legacy text-only rows: require branch & faculty alignment if branch_id is available
    IF NEW.branch_id IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id;
      IF FOUND THEN
        NEW.academic_level := COALESCE(NEW.academic_level, v_branch.academic_level);
        NEW.branch := COALESCE(NULLIF(trim(NEW.branch), ''), v_branch.branch_name);
      END IF;
    END IF;
  END IF;

  -- Double-check faculty branch/course matches resolved allocation branch/course
  IF NEW.branch_id IS NOT NULL AND v_fac.branch_id IS NOT NULL AND NEW.branch_id <> v_fac.branch_id THEN
    RAISE EXCEPTION 'Cross-branch faculty allocation blocked: Faculty "%" belongs to a different branch/course wing.', v_fac.name;
  ELSIF NEW.academic_level IS NOT NULL AND v_fac.academic_level IS NOT NULL AND upper(trim(NEW.academic_level)) <> upper(trim(v_fac.academic_level)) THEN
    RAISE EXCEPTION 'Cross-course faculty allocation blocked: Faculty "%" belongs to % instead of %.', v_fac.name, v_fac.academic_level, NEW.academic_level;
  ELSIF NULLIF(trim(coalesce(v_fac.department, '')), '') IS NOT NULL AND NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL
    AND lower(trim(v_fac.department)) <> lower(trim(NEW.branch)) THEN
    RAISE EXCEPTION 'Cross-branch faculty allocation blocked: Faculty "%" belongs to "%", not "%".', v_fac.name, v_fac.department, NEW.branch;
  END IF;

  IF TG_OP = 'INSERT' AND NEW.allocated_by IS NULL THEN
    NEW.allocated_by := auth.uid();
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_subject_allocations_updated_at ON public.subject_allocations;
DROP TRIGGER IF EXISTS trg_subject_allocations_validate_scope ON public.subject_allocations;
CREATE TRIGGER trg_subject_allocations_validate_scope
  BEFORE INSERT OR UPDATE ON public.subject_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_subject_allocation_before_write();

-- ----------------------------------------------------------------------------
-- 5. Atomic Faculty Reallocation RPC (Preserves Historical Allocation Record)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hod_reassign_subject_allocation(
  p_allocation_id uuid,
  p_new_faculty_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.subject_allocations%rowtype;
  v_fac public.faculty%rowtype;
  v_new_id uuid;
BEGIN
  IF NOT (public.is_admin() OR public.is_hod()) THEN
    RAISE EXCEPTION 'Unauthorized: Only Administrators or authorized HODs can reassign subject allocations.';
  END IF;

  SELECT * INTO v_old
  FROM public.subject_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subject allocation record not found.';
  END IF;

  IF v_old.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Only an ACTIVE allocation can be reassigned.';
  END IF;

  IF NOT public.is_admin() THEN
    IF NOT public.hod_matches_branch_scope(v_old.branch, v_old.branch_id, v_old.academic_level) THEN
      RAISE EXCEPTION 'Unauthorized: You cannot reassign an allocation outside your assigned Course Type and Branch.';
    END IF;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_new_faculty_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected replacement faculty member does not exist.';
  END IF;

  IF NOT public.is_admin() THEN
    IF NOT public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level) THEN
      RAISE EXCEPTION 'Unauthorized: Replacement faculty must belong to your assigned Course Type and Branch.';
    END IF;
  END IF;

  IF v_old.faculty_id = p_new_faculty_id THEN
    RETURN v_old.id;
  END IF;

  -- Preserve historical record as INACTIVE before creating the new ACTIVE row
  UPDATE public.subject_allocations
  SET
    status = 'INACTIVE',
    deactivated_at = timezone('utc'::text, now()),
    updated_at = timezone('utc'::text, now())
  WHERE id = v_old.id;

  INSERT INTO public.subject_allocations (
    faculty_id,
    subject_id,
    subject_name,
    subject_code,
    year,
    branch,
    branch_id,
    academic_level,
    semester,
    semester_id,
    class_name,
    status,
    allocated_by,
    reassigned_from_allocation_id
  )
  VALUES (
    p_new_faculty_id,
    v_old.subject_id,
    v_old.subject_name,
    v_old.subject_code,
    v_old.year,
    v_old.branch,
    v_old.branch_id,
    v_old.academic_level,
    v_old.semester,
    v_old.semester_id,
    v_old.class_name,
    'ACTIVE',
    auth.uid(),
    v_old.id
  )
  RETURNING id INTO v_new_id;

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Strict RLS Policies on `public.subjects` and `public.subject_allocations`
-- ----------------------------------------------------------------------------
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.subjects;
CREATE POLICY "active_account_only_restrictive" ON public.subjects
  AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (public.is_account_active())
  WITH CHECK (public.is_account_active());

DROP POLICY IF EXISTS "admin_all_subjects" ON public.subjects;
CREATE POLICY "admin_all_subjects" ON public.subjects
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "hod_branch_subjects" ON public.subjects;
CREATE POLICY "hod_branch_subjects" ON public.subjects
  FOR ALL TO authenticated
  USING (public.is_hod() AND public.hod_matches_branch_scope(branch, branch_id, academic_level))
  WITH CHECK (public.is_hod() AND public.hod_matches_branch_scope(branch, branch_id, academic_level));

DROP POLICY IF EXISTS "authenticated_select_subjects" ON public.subjects;
DROP POLICY IF EXISTS "faculty_select_allocated_subjects" ON public.subjects;
CREATE POLICY "faculty_select_allocated_subjects" ON public.subjects
  FOR SELECT TO authenticated
  USING (
    public.is_faculty()
    AND EXISTS (
      SELECT 1
      FROM public.subject_allocations sa
      WHERE sa.faculty_id = public.current_faculty_id()
        AND COALESCE(sa.status, 'ACTIVE') = 'ACTIVE'
        AND (
          sa.subject_id = subjects.id
          OR (
            lower(trim(sa.subject_name)) = lower(trim(subjects.subject_name))
            AND (sa.branch_id IS NOT DISTINCT FROM subjects.branch_id)
          )
        )
    )
  );

DROP POLICY IF EXISTS "ttc_select_subjects" ON public.subjects;
CREATE POLICY "ttc_select_subjects" ON public.subjects
  FOR SELECT TO authenticated
  USING (public.is_timetable_coordinator());

DROP POLICY IF EXISTS "student_select_branch_subjects" ON public.subjects;
CREATE POLICY "student_select_branch_subjects" ON public.subjects
  FOR SELECT TO authenticated
  USING (
    public.is_student()
    AND public.student_matches_branch_semester(branch, branch_id, academic_level, semester)
  );

-- Upgrade subject_allocations RLS: eliminate unconstrained authenticated_select policy from 016
ALTER TABLE public.subject_allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.subject_allocations;
CREATE POLICY "active_account_only_restrictive" ON public.subject_allocations
  AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (public.is_account_active())
  WITH CHECK (public.is_account_active());

DROP POLICY IF EXISTS "authenticated_select_subject_allocations" ON public.subject_allocations;
DROP POLICY IF EXISTS "admin_all_subject_allocations" ON public.subject_allocations;
CREATE POLICY "admin_all_subject_allocations" ON public.subject_allocations
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "hod_branch_subject_allocations" ON public.subject_allocations;
CREATE POLICY "hod_branch_subject_allocations" ON public.subject_allocations
  FOR ALL TO authenticated
  USING (public.is_hod() AND public.hod_matches_branch_scope(branch, branch_id, academic_level))
  WITH CHECK (public.is_hod() AND public.hod_matches_branch_scope(branch, branch_id, academic_level));

DROP POLICY IF EXISTS "faculty_select_own_subject_allocations" ON public.subject_allocations;
CREATE POLICY "faculty_select_own_subject_allocations" ON public.subject_allocations
  FOR SELECT TO authenticated
  USING (public.is_faculty() AND faculty_id = public.current_faculty_id());

DROP POLICY IF EXISTS "ttc_select_subject_allocations" ON public.subject_allocations;
CREATE POLICY "ttc_select_subject_allocations" ON public.subject_allocations
  FOR SELECT TO authenticated
  USING (public.is_timetable_coordinator());

DROP POLICY IF EXISTS "student_select_class_subject_allocations" ON public.subject_allocations;
CREATE POLICY "student_select_class_subject_allocations" ON public.subject_allocations
  FOR SELECT TO authenticated
  USING (
    public.is_student()
    AND COALESCE(status, 'ACTIVE') = 'ACTIVE'
    AND public.student_matches_branch_semester(branch, branch_id, academic_level, semester)
  );

NOTIFY pgrst, 'reload schema';
