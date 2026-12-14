-- ============================================================================
-- E-INSTITUTE: FRONTEND-DATABASE COMPATIBILITY SYNC & LAYER 3 RLS HARDENING
-- Migration: 031_compatibility_and_security_hardening.sql
-- Date: 2026-12-14
-- Description:
--   1. Idempotently adds missing additive columns from skipped migration 014
--      expected by Campus Settings, Admin Institute Sessions, Classrooms & Labs
--      (preserving all 027-030 Subject Master, Semester, and Auth tables/data).
--   2. Upgrades public.is_account_active() so INACTIVE/DISABLED Faculty,
--      Lab Assistants, and Students are blocked at PostgreSQL RLS layer.
--   3. Tightens cross-branch HOD/Faculty isolation on profiles,
--      report_templates, lab_status_logs, seating_allocations,
--      lab_assistant_allocations, and faculty student roster reads.
--   4. Adds atomic transactional RPCs `save_theory_attendance_atomic` and
--      `submit_practical_with_attendance` eliminating dual-write partial state.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Safe Additive Schema Sync (Missing 014 Columns Used by Frontend)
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

ALTER TABLE IF EXISTS public.campus_settings
  ADD COLUMN IF NOT EXISTS attendance_threshold numeric(5,2) NOT NULL DEFAULT 75.00;

DO $$
BEGIN
  IF to_regclass('public.campus_settings') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'campus_settings_threshold_range_check'
      AND conrelid = 'public.campus_settings'::regclass
  ) THEN
    ALTER TABLE public.campus_settings
      ADD CONSTRAINT campus_settings_threshold_range_check
      CHECK (attendance_threshold > 0 AND attendance_threshold <= 100);
  END IF;
END $$;

ALTER TABLE IF EXISTS public.theory_attendance_sessions
  ADD COLUMN IF NOT EXISTS session_status text NOT NULL DEFAULT 'CONDUCTED';

DO $$
BEGIN
  IF to_regclass('public.theory_attendance_sessions') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'theory_sessions_status_check'
      AND conrelid = 'public.theory_attendance_sessions'::regclass
  ) THEN
    ALTER TABLE public.theory_attendance_sessions
      ADD CONSTRAINT theory_sessions_status_check
      CHECK (session_status IN ('SCHEDULED', 'CONDUCTED', 'CANCELLED'));
  END IF;
END $$;

ALTER TABLE IF EXISTS public.practicals
  ADD COLUMN IF NOT EXISTS session_status text NOT NULL DEFAULT 'CONDUCTED';

DO $$
BEGIN
  IF to_regclass('public.practicals') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'practicals_status_check'
      AND conrelid = 'public.practicals'::regclass
  ) THEN
    ALTER TABLE public.practicals
      ADD CONSTRAINT practicals_status_check
      CHECK (session_status IN ('SCHEDULED', 'CONDUCTED', 'CANCELLED'));
  END IF;
END $$;

ALTER TABLE IF EXISTS public.classrooms
  ADD COLUMN IF NOT EXISTS building_floor text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT timezone('utc'::text, now());

DO $$
BEGIN
  IF to_regclass('public.classrooms') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'classrooms_status_check'
      AND conrelid = 'public.classrooms'::regclass
  ) THEN
    ALTER TABLE public.classrooms
      ADD CONSTRAINT classrooms_status_check
      CHECK (status IN ('ACTIVE', 'INACTIVE'));
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_classrooms_updated_at ON public.classrooms;
CREATE TRIGGER trg_classrooms_updated_at
  BEFORE UPDATE ON public.classrooms
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE IF EXISTS public.labs
  ADD COLUMN IF NOT EXISTS lab_code text,
  ADD COLUMN IF NOT EXISTS capacity integer,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT timezone('utc'::text, now());

DO $$
BEGIN
  IF to_regclass('public.labs') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'labs_status_check'
      AND conrelid = 'public.labs'::regclass
  ) THEN
    ALTER TABLE public.labs
      ADD CONSTRAINT labs_status_check
      CHECK (status IN ('ACTIVE', 'INACTIVE'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS unique_lab_code_idx
  ON public.labs (lower(trim(lab_code)))
  WHERE lab_code IS NOT NULL AND trim(lab_code) <> '';

DROP TRIGGER IF EXISTS trg_labs_updated_at ON public.labs;
CREATE TRIGGER trg_labs_updated_at
  BEFORE UPDATE ON public.labs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Harden is_account_active() Across Profiles, HODs, Faculty & Students
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_account_active()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_role text := '';
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT upper(trim(coalesce(p.role, '')))
  INTO v_role
  FROM public.profiles p
  WHERE p.id = v_uid
     OR (v_email <> '' AND lower(trim(p.email)) = v_email)
  ORDER BY (p.id = v_uid) DESC
  LIMIT 1;

  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE (p.id = v_uid OR (v_email <> '' AND lower(trim(p.email)) = v_email))
      AND upper(trim(coalesce(p.account_status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE')
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.hods h
    WHERE (h.user_id = v_uid OR (v_email <> '' AND lower(trim(h.email)) = v_email))
      AND upper(trim(coalesce(h.account_status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE')
  ) THEN
    RETURN false;
  END IF;

  IF v_role IN ('FACULTY', 'LAB_ASSISTANT') AND EXISTS (
    SELECT 1 FROM public.faculty f
    WHERE (f.id = v_uid OR (v_email <> '' AND lower(trim(f.email)) = v_email))
      AND upper(trim(coalesce(f.account_status, 'ACTIVE'))) IN ('INACTIVE', 'DISABLED')
  ) THEN
    RETURN false;
  END IF;

  IF v_role = 'STUDENT' AND EXISTS (
    SELECT 1 FROM public.students st
    WHERE (
      st.user_id = v_uid
      OR (st.user_id IS NULL AND v_email <> '' AND lower(trim(st.email)) = v_email)
    )
      AND upper(trim(coalesce(st.status, 'ACTIVE'))) IN ('INACTIVE', 'DISABLED')
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Branch-Scoped RLS Hardening (Zero Cross-Branch Privilege Creep)
-- ----------------------------------------------------------------------------

-- [PROFILES]: Prevent an HOD from editing/deleting Faculty/Lab Assistant profiles of another branch
CREATE OR REPLACE FUNCTION public.hod_can_manage_staff_profile(
  p_profile_id uuid,
  p_profile_email text,
  p_role text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF public.is_admin() THEN
    RETURN true;
  END IF;

  IF NOT public.is_account_active() OR NOT public.is_hod() THEN
    RETURN false;
  END IF;

  IF upper(trim(coalesce(p_role, ''))) NOT IN ('FACULTY', 'LAB_ASSISTANT') THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1 FROM public.faculty fx
    WHERE (
      fx.id = p_profile_id
      OR (NULLIF(trim(coalesce(p_profile_email, '')), '') IS NOT NULL AND lower(trim(fx.email)) = lower(trim(p_profile_email)))
    )
      AND (fx.department IS NOT NULL OR fx.branch_id IS NOT NULL)
      AND NOT public.hod_matches_branch_scope(fx.department, fx.branch_id, fx.academic_level)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hod_can_manage_staff_profile(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hod_can_manage_staff_profile(uuid, text, text) TO authenticated;

DROP POLICY IF EXISTS "hod_manage_staff_profiles" ON public.profiles;
CREATE POLICY "hod_manage_staff_profiles" ON public.profiles
  FOR ALL TO authenticated
  USING (public.hod_can_manage_staff_profile(id, email, role))
  WITH CHECK (public.hod_can_manage_staff_profile(id, email, role));

-- [REPORT_TEMPLATES]: Branch-scoped HOD write isolation; safe read for authorized roles
DROP POLICY IF EXISTS "hod_all_report_templates" ON public.report_templates;
DROP POLICY IF EXISTS "authenticated_select_report_templates" ON public.report_templates;
DROP POLICY IF EXISTS "report_templates_admin_all" ON public.report_templates;
DROP POLICY IF EXISTS "report_templates_hod_branch" ON public.report_templates;
DROP POLICY IF EXISTS "report_templates_select_scoped" ON public.report_templates;

CREATE POLICY "report_templates_admin_all" ON public.report_templates
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "report_templates_hod_branch" ON public.report_templates
  FOR ALL TO authenticated
  USING (
    public.is_hod()
    AND (
      (branch IS NULL AND branch_id IS NULL)
      OR public.hod_matches_branch_scope(branch, branch_id, academic_level)
    )
  )
  WITH CHECK (
    public.is_hod()
    AND public.hod_matches_branch_scope(branch, branch_id, academic_level)
  );

CREATE POLICY "report_templates_select_scoped" ON public.report_templates
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND (
        (branch IS NULL AND branch_id IS NULL)
        OR public.hod_matches_branch_scope(branch, branch_id, academic_level)
      )
    )
    OR public.is_lab_assistant()
  );

-- [LAB_STATUS_LOGS]: Branch-scoped HOD & Lab Assistant isolation
DROP POLICY IF EXISTS "hod_admin_all_lab_status_logs" ON public.lab_status_logs;
DROP POLICY IF EXISTS "authenticated_select_lab_status_logs" ON public.lab_status_logs;
DROP POLICY IF EXISTS "lab_status_logs_admin_all" ON public.lab_status_logs;
DROP POLICY IF EXISTS "lab_status_logs_hod_branch" ON public.lab_status_logs;
DROP POLICY IF EXISTS "lab_status_logs_lab_assistant_select" ON public.lab_status_logs;

CREATE POLICY "lab_status_logs_admin_all" ON public.lab_status_logs
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "lab_status_logs_hod_branch" ON public.lab_status_logs
  FOR ALL TO authenticated
  USING (
    public.is_hod()
    AND EXISTS (
      SELECT 1 FROM public.labs l
      WHERE l.id = lab_status_logs.lab_id
        AND public.hod_matches_branch_scope(l.department, l.branch_id, l.academic_level)
    )
  )
  WITH CHECK (
    public.is_hod()
    AND EXISTS (
      SELECT 1 FROM public.labs l
      WHERE l.id = lab_status_logs.lab_id
        AND public.hod_matches_branch_scope(l.department, l.branch_id, l.academic_level)
    )
  );

CREATE POLICY "lab_status_logs_lab_assistant_select" ON public.lab_status_logs
  FOR SELECT TO authenticated
  USING (
    public.is_lab_assistant()
    AND EXISTS (
      SELECT 1 FROM public.lab_assistant_allocations a
      WHERE a.lab_id = lab_status_logs.lab_id
        AND a.lab_assistant_id = auth.uid()
    )
  );

-- [SEATING_ALLOCATIONS]: HOD isolation via faculty branch
DROP POLICY IF EXISTS "hod_branch_seating_allocations" ON public.seating_allocations;
DROP POLICY IF EXISTS "authenticated_select_seating_allocations" ON public.seating_allocations;
DROP POLICY IF EXISTS "seating_allocations_hod_branch" ON public.seating_allocations;
DROP POLICY IF EXISTS "seating_allocations_faculty_select" ON public.seating_allocations;

CREATE POLICY "seating_allocations_hod_branch" ON public.seating_allocations
  FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = seating_allocations.faculty_id
          AND public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = seating_allocations.faculty_id
          AND public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
      )
    )
  );

CREATE POLICY "seating_allocations_faculty_select" ON public.seating_allocations
  FOR SELECT TO authenticated
  USING (public.is_faculty() AND faculty_id = public.current_faculty_id());

-- [LAB_ASSISTANT_ALLOCATIONS]: HOD isolation via joined labs branch
DROP POLICY IF EXISTS "hod_all_lab_assistant_allocations" ON public.lab_assistant_allocations;
DROP POLICY IF EXISTS "authenticated_select_lab_assistant_allocations" ON public.lab_assistant_allocations;
DROP POLICY IF EXISTS "lab_assistant_allocations_admin_all" ON public.lab_assistant_allocations;
DROP POLICY IF EXISTS "lab_assistant_allocations_hod_branch" ON public.lab_assistant_allocations;

CREATE POLICY "lab_assistant_allocations_admin_all" ON public.lab_assistant_allocations
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "lab_assistant_allocations_hod_branch" ON public.lab_assistant_allocations
  FOR ALL TO authenticated
  USING (
    public.is_hod()
    AND EXISTS (
      SELECT 1 FROM public.labs l
      WHERE l.id = lab_assistant_allocations.lab_id
        AND public.hod_matches_branch_scope(l.department, l.branch_id, l.academic_level)
    )
  )
  WITH CHECK (
    public.is_hod()
    AND EXISTS (
      SELECT 1 FROM public.labs l
      WHERE l.id = lab_assistant_allocations.lab_id
        AND public.hod_matches_branch_scope(l.department, l.branch_id, l.academic_level)
    )
  );

-- [STUDENTS]: Restrict faculty student reads to own branch or active class/subject/timetable allocations
DROP POLICY IF EXISTS "students_faculty_select" ON public.students;
DROP POLICY IF EXISTS "faculty_select_assigned_students" ON public.students;
CREATE POLICY "students_faculty_select" ON public.students
  FOR SELECT TO authenticated
  USING (
    public.is_faculty()
    AND (
      EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = public.current_faculty_id()
          AND (
            (f.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND f.branch_id = students.branch_id)
            OR (
              (f.branch_id IS NULL OR students.branch_id IS NULL)
              AND NULLIF(trim(f.department), '') IS NOT NULL
              AND lower(trim(f.department)) = lower(trim(students.branch))
              AND (f.academic_level IS NULL OR students.academic_level IS NULL OR f.academic_level = students.academic_level)
            )
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.subject_allocations sa
        WHERE sa.faculty_id = public.current_faculty_id()
          AND COALESCE(sa.status, 'ACTIVE') = 'ACTIVE'
          AND lower(trim(sa.class_name)) = lower(trim(students.class_name))
          AND (
            (sa.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND sa.branch_id = students.branch_id)
            OR lower(trim(sa.branch)) = lower(trim(students.branch))
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.class_allocations ca
        WHERE ca.faculty_id = public.current_faculty_id()
          AND lower(trim(ca.class_name)) = lower(trim(students.class_name))
          AND (
            (ca.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND ca.branch_id = students.branch_id)
            OR lower(trim(ca.branch)) = lower(trim(students.branch))
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.timetables tt
        WHERE tt.faculty_id = public.current_faculty_id()
          AND lower(trim(tt.class_name)) = lower(trim(students.class_name))
          AND (
            (tt.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND tt.branch_id = students.branch_id)
            OR lower(trim(tt.branch)) = lower(trim(students.branch))
          )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Atomic Transactional RPCs for Multi-Table Attendance Writes
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_theory_attendance_atomic(
  p_faculty_id uuid,
  p_subject_allocation_id uuid,
  p_subject_id uuid,
  p_subject_name text,
  p_year text,
  p_branch text,
  p_branch_id uuid,
  p_academic_level text,
  p_semester text,
  p_class_name text,
  p_lecture_date date,
  p_start_time time,
  p_end_time time,
  p_faculty_lat double precision,
  p_faculty_lng double precision,
  p_records jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_session_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_records IS NULL OR jsonb_typeof(p_records) <> 'array' OR jsonb_array_length(p_records) = 0 THEN
    RAISE EXCEPTION 'Attendance records payload cannot be empty.';
  END IF;

  INSERT INTO public.theory_attendance_sessions (
    faculty_id,
    subject_allocation_id,
    subject_id,
    subject_name,
    year,
    branch,
    branch_id,
    academic_level,
    semester,
    class_name,
    lecture_date,
    start_time,
    end_time,
    faculty_lat,
    faculty_lng
  ) VALUES (
    p_faculty_id,
    p_subject_allocation_id,
    p_subject_id,
    p_subject_name,
    p_year,
    p_branch,
    p_branch_id,
    p_academic_level,
    p_semester,
    p_class_name,
    p_lecture_date,
    p_start_time,
    p_end_time,
    p_faculty_lat,
    p_faculty_lng
  )
  RETURNING id INTO v_session_id;

  INSERT INTO public.theory_attendance_records (session_id, student_id, status)
  SELECT
    v_session_id,
    r.student_id,
    r.status
  FROM jsonb_to_recordset(p_records) AS r(student_id uuid, status text);

  RETURN v_session_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_theory_attendance_atomic(
  uuid, uuid, uuid, text, text, text, uuid, text, text, text, date, time, time, double precision, double precision, jsonb
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_theory_attendance_atomic(
  uuid, uuid, uuid, text, text, text, uuid, text, text, text, date, time, time, double precision, double precision, jsonb
) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_practical_with_attendance(
  p_practical_id uuid,
  p_student_id uuid,
  p_submission_text text,
  p_file_url text,
  p_student_lat double precision,
  p_student_lng double precision
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_submission_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  INSERT INTO public.practical_submissions (
    practical_id,
    student_id,
    submission_text,
    file_url,
    status
  ) VALUES (
    p_practical_id,
    p_student_id,
    p_submission_text,
    p_file_url,
    'SUBMITTED'
  )
  RETURNING id INTO v_submission_id;

  INSERT INTO public.practical_attendance (
    practical_id,
    student_id,
    status,
    student_lat,
    student_lng
  ) VALUES (
    p_practical_id,
    p_student_id,
    'PRESENT',
    p_student_lat,
    p_student_lng
  );

  RETURN v_submission_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_practical_with_attendance(
  uuid, uuid, text, text, double precision, double precision
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_practical_with_attendance(
  uuid, uuid, text, text, double precision, double precision
) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
