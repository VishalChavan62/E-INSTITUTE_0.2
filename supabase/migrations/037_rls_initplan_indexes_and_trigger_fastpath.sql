-- ============================================================================
-- E-INSTITUTE: PHASE B — FK/COMPOSITE INDEXES, RLS INITPLAN & TRIGGER FAST-PATH
-- Migration: 037_rls_initplan_indexes_and_trigger_fastpath.sql
-- Date: 2026-12-16
-- Classification: REQUIRED for 500+ concurrent user scalability
-- Prerequisite: 036_enterprise_security_rls_and_storage_hardening.sql
-- Safe to re-run: Yes (fully idempotent)
-- Description:
--   1. Drops redundant idx_theory_records_session_student and creates missing
--      FK & composite covering indexes across hot attendance, roster, lab, and
--      audit tables (transactional IF NOT EXISTS; see companion script
--      037_indexes_concurrent_optional.sql for zero-lock CONCURRENTLY edition).
--   2. Refactors core RLS identity/role/branch helpers to cache auth.uid() &
--      auth.jwt() via single-evaluation local variables / InitPlans and
--      eliminates redundant profiles double-scans inside role checks.
--   3. Upgrades `active_account_only_restrictive` policy expressions across
--      operational tables to `((SELECT public.is_account_active()))` so
--      PostgreSQL caches active-account checks once per query via InitPlan.
--   4. Hardens public.handle_new_user() so unprivileged self-signups clamp
--      strictly to STUDENT unless server-only `raw_app_meta_data->>'trusted_role'`
--      is present (Admin/HOD RPCs continue setting role after auth check).
--   5. Adds PK fast-paths in resolve_and_validate_year_semester() and
--      validate_subject_allocation_before_write() to cut trigger query counts.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Drop Redundant Index & Add Missing FK / Composite Covering Indexes
-- ----------------------------------------------------------------------------
DROP INDEX IF EXISTS public.idx_theory_records_session_student;

CREATE INDEX IF NOT EXISTS idx_theory_records_student_session_status
  ON public.theory_attendance_records (student_id, session_id)
  INCLUDE (status);

CREATE INDEX IF NOT EXISTS idx_hods_user_id
  ON public.hods (user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hods_email_lower
  ON public.hods (lower(trim(email)));

CREATE INDEX IF NOT EXISTS idx_theory_sessions_faculty_date_id
  ON public.theory_attendance_sessions (faculty_id, lecture_date DESC, start_time DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_theory_sessions_branch_date_id
  ON public.theory_attendance_sessions (branch_id, lecture_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_practicals_faculty_date_id
  ON public.practicals (faculty_id, practical_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_practicals_branch_date_id
  ON public.practicals (branch_id, practical_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_students_branch_class_roll_id
  ON public.students (branch_id, class_name, roll_no, id);

CREATE INDEX IF NOT EXISTS idx_students_email_lower
  ON public.students (lower(trim(email)))
  WHERE email IS NOT NULL AND trim(email) <> '';

CREATE INDEX IF NOT EXISTS idx_subject_allocations_faculty_status
  ON public.subject_allocations (faculty_id, status);

CREATE INDEX IF NOT EXISTS idx_class_allocations_faculty_classroom
  ON public.class_allocations (faculty_id, classroom_id);

CREATE INDEX IF NOT EXISTS idx_timetables_faculty_day_time
  ON public.timetables (faculty_id, day_of_week, start_time);

CREATE INDEX IF NOT EXISTS idx_timetables_classroom_id
  ON public.timetables (classroom_id)
  WHERE classroom_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_practical_attendance_student_practical
  ON public.practical_attendance (student_id, practical_id);

CREATE INDEX IF NOT EXISTS idx_practical_submissions_student_practical
  ON public.practical_submissions (student_id, practical_id);

CREATE INDEX IF NOT EXISTS idx_assignment_submissions_student_assignment
  ON public.assignment_submissions (student_id, assignment_id);

CREATE INDEX IF NOT EXISTS idx_assignments_faculty_due_date
  ON public.assignments (faculty_id, due_date DESC);

CREATE INDEX IF NOT EXISTS idx_notes_faculty_created
  ON public.notes (faculty_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_course_files_faculty_created
  ON public.course_files (faculty_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_announcements_faculty_created
  ON public.announcements (faculty_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_defaulter_activities_student_faculty
  ON public.defaulter_activities (student_id, faculty_id, status);

CREATE INDEX IF NOT EXISTS idx_event_attendance_student_activity
  ON public.event_attendance (student_id, activity_id);

CREATE INDEX IF NOT EXISTS idx_event_feedback_student_activity
  ON public.event_feedback (student_id, activity_id);

CREATE INDEX IF NOT EXISTS idx_lab_assistant_allocs_assistant_lab
  ON public.lab_assistant_allocations (lab_assistant_id, lab_id);

CREATE INDEX IF NOT EXISTS idx_lab_status_logs_lab_updated_id
  ON public.lab_status_logs (lab_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_att_corrections_status_created_id
  ON public.attendance_correction_requests (status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_att_corrections_faculty_created
  ON public.attendance_correction_requests (faculty_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_att_corrections_session_status
  ON public.attendance_correction_requests (session_id, status);

CREATE INDEX IF NOT EXISTS idx_seating_allocations_faculty
  ON public.seating_allocations (faculty_id);

DO $$
BEGIN
  IF to_regclass('public.password_reset_audit_logs') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_pw_reset_audit_created_id ON public.password_reset_audit_logs (created_at DESC, id DESC)';
  END IF;
  IF to_regclass('public.faculty_branches') IS NOT NULL THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_faculty_branches_faculty_primary ON public.faculty_branches (faculty_id, is_primary DESC, branch_id)';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Refactor Identity, Role & Branch Scope Helpers (InitPlan + Fewer Scans)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_account_active()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_role text := '';
  v_prof_status text := '';
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  -- Combined single lookup on public.profiles for role + account_status
  SELECT
    upper(trim(coalesce(p.role, ''))),
    upper(trim(coalesce(p.account_status, 'ACTIVE')))
  INTO v_role, v_prof_status
  FROM public.profiles p
  WHERE p.id = v_uid
     OR (v_email <> '' AND lower(trim(p.email)) = v_email)
  ORDER BY (p.id = v_uid) DESC
  LIMIT 1;

  IF v_prof_status IN ('DISABLED', 'INACTIVE') THEN
    RETURN false;
  END IF;

  IF v_role = 'HOD' AND EXISTS (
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

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE (p.id = v_uid OR (v_email <> '' AND lower(trim(p.email)) = v_email))
      AND upper(trim(p.role)) = 'ADMIN'
      AND upper(trim(coalesce(p.account_status, 'ACTIVE'))) = 'ACTIVE'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_hod()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE (p.id = v_uid OR (v_email <> '' AND lower(trim(p.email)) = v_email))
        AND upper(trim(p.role)) = 'HOD'
        AND upper(trim(coalesce(p.account_status, 'ACTIVE'))) = 'ACTIVE'
    )
    OR EXISTS (
      SELECT 1 FROM public.hods h
      WHERE (h.user_id = v_uid OR (v_email <> '' AND lower(trim(h.email)) = v_email))
        AND upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_faculty()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_uid
      AND upper(trim(role)) = 'FACULTY'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_student()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_uid
      AND upper(trim(role)) = 'STUDENT'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_lab_assistant()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_uid
      AND upper(trim(role)) = 'LAB_ASSISTANT'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_activity_coordinator()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_uid
      AND upper(trim(role)) = 'ACTIVITY_COORDINATOR'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_timetable_coordinator()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = v_uid
      AND upper(trim(role)) = 'TIME_TABLE_COORDINATOR'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.current_faculty_id()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  -- Fast primary-key lookup first, fallback to indexed lowercase email
  SELECT f.id INTO v_id
  FROM public.faculty f
  WHERE f.id = v_uid
     OR (v_email <> '' AND lower(trim(f.email)) = v_email)
  ORDER BY (f.id = v_uid) DESC
  LIMIT 1;

  IF v_id IS NULL THEN
    SELECT f.id INTO v_id
    FROM public.faculty f
    JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(f.email))
    WHERE p.id = v_uid
    LIMIT 1;
  END IF;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_hod_scope()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
    'hod_id', h.id,
    'branch_id', h.branch_id,
    'academic_level', upper(trim(coalesce(h.academic_level, b.academic_level, ''))),
    'department', coalesce(b.branch_name, h.department),
    'account_status', upper(trim(coalesce(h.account_status, 'ACTIVE')))
  )
  INTO v_res
  FROM public.hods h
  LEFT JOIN public.branches b ON b.id = h.branch_id
  LEFT JOIN public.profiles p ON p.id = v_uid
  WHERE h.user_id = v_uid
     OR h.id = v_uid
     OR (v_email <> '' AND lower(trim(h.email)) = v_email)
     OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
  ORDER BY (h.user_id = v_uid) DESC NULLS LAST, (h.id = v_uid) DESC
  LIMIT 1;

  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_matches_branch_scope(
  p_branch text,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod_branch_id uuid;
  v_hod_level text;
  v_hod_dept text;
  v_hod_status text;
  v_shared_name_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF (SELECT public.is_admin()) THEN
    RETURN true;
  END IF;

  IF NOT (SELECT public.is_hod()) THEN
    RETURN false;
  END IF;

  SELECT
    h.branch_id,
    NULLIF(upper(trim(coalesce(h.academic_level, b.academic_level, ''))), ''),
    NULLIF(trim(coalesce(b.branch_name, h.department, '')), ''),
    upper(trim(coalesce(h.account_status, 'ACTIVE')))
  INTO v_hod_branch_id, v_hod_level, v_hod_dept, v_hod_status
  FROM public.hods h
  LEFT JOIN public.branches b ON b.id = h.branch_id
  LEFT JOIN public.profiles p ON p.id = v_uid
  WHERE h.user_id = v_uid
     OR h.id = v_uid
     OR (v_email <> '' AND lower(trim(h.email)) = v_email)
     OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
  ORDER BY (h.user_id = v_uid) DESC NULLS LAST, (h.id = v_uid) DESC
  LIMIT 1;

  IF v_hod_status IS NULL OR v_hod_status = 'DISABLED' THEN
    RETURN false;
  END IF;

  IF p_branch_id IS NOT NULL AND v_hod_branch_id IS NOT NULL THEN
    RETURN p_branch_id = v_hod_branch_id;
  END IF;

  IF p_academic_level IS NOT NULL AND v_hod_level IS NOT NULL THEN
    IF upper(trim(p_academic_level)) <> v_hod_level THEN
      RETURN false;
    END IF;
    RETURN v_hod_dept IS NOT NULL
       AND NULLIF(trim(p_branch), '') IS NOT NULL
       AND lower(trim(p_branch)) = lower(trim(v_hod_dept));
  END IF;

  IF v_hod_dept IS NULL OR NULLIF(trim(p_branch), '') IS NULL THEN
    RETURN false;
  END IF;

  IF lower(trim(p_branch)) <> lower(trim(v_hod_dept)) THEN
    RETURN false;
  END IF;

  IF v_hod_branch_id IS NOT NULL OR v_hod_level IS NOT NULL THEN
    SELECT count(*) INTO v_shared_name_count
    FROM public.branches b
    WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
      AND b.status = 'ACTIVE';

    IF v_shared_name_count > 1 THEN
      RETURN false;
    END IF;
  END IF;

  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Upgrade active_account_only_restrictive Across Operational Tables to InitPlan
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  operational_tables text[] := ARRAY[
    'hods',
    'hod_branch_assignments',
    'hod_audit_logs',
    'faculty',
    'faculty_branches',
    'students',
    'classrooms',
    'labs',
    'class_allocations',
    'subject_allocations',
    'subjects',
    'timetables',
    'theory_attendance_sessions',
    'theory_attendance_records',
    'practicals',
    'practical_submissions',
    'practical_attendance',
    'assignments',
    'assignment_submissions',
    'notes',
    'announcements',
    'course_files',
    'defaulter_activities',
    'activities',
    'event_attendance',
    'event_feedback',
    'attendance_correction_requests',
    'lab_assistant_allocations',
    'lab_status_logs',
    'lab_computers',
    'seating_allocations',
    'report_templates',
    'password_reset_audit_logs'
  ];
BEGIN
  FOREACH t IN ARRAY operational_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.%I;', t);
      EXECUTE format(
        'CREATE POLICY "active_account_only_restrictive" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.is_account_active())) WITH CHECK ((SELECT public.is_account_active()));',
        t
      );
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Tighten handle_new_user() Role Assignment Against Raw Signup Escalation
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trusted_role text;
  v_role text;
  v_name text;
  v_dept text;
  v_email text := lower(trim(new.email));
BEGIN
  -- Only trust server-controlled app_metadata->>'trusted_role' during raw user creation.
  -- Authorized Admin/HOD RPCs (admin_register_hod_profile, provision_finalize_staff_atomic,
  -- admin_finalize_user_account, hod_finalize_staff_account) explicitly elevate profiles.role afterwards.
  v_trusted_role := upper(trim(coalesce(new.raw_app_meta_data->>'trusted_role', '')));

  IF v_trusted_role IN (
    'ADMIN',
    'HOD',
    'FACULTY',
    'LAB_ASSISTANT',
    'STUDENT',
    'ACTIVITY_COORDINATOR',
    'TIME_TABLE_COORDINATOR',
    'PARENT'
  ) THEN
    v_role := v_trusted_role;
  ELSE
    v_role := 'STUDENT';
  END IF;

  v_name := coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(v_email, '@', 1));
  v_dept := nullif(trim(new.raw_user_meta_data->>'department'), '');

  INSERT INTO public.profiles (id, email, role, must_change_password)
  VALUES (
    new.id,
    v_email,
    v_role,
    coalesce((new.raw_user_meta_data->>'must_change_password')::boolean, false)
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    role = coalesce(public.profiles.role, EXCLUDED.role);

  IF v_trusted_role IN ('FACULTY', 'LAB_ASSISTANT') AND v_role = v_trusted_role THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.faculty
      WHERE lower(trim(email)) = v_email AND id <> new.id
    ) THEN
      INSERT INTO public.faculty (id, name, email, department)
      VALUES (new.id, v_name, v_email, v_dept)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        email = EXCLUDED.email,
        department = coalesce(EXCLUDED.department, public.faculty.department);
    END IF;
  END IF;

  RETURN new;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Fast-Path Short-Circuiting in Trigger Callees (Cut Per-Row Round-Trips)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_and_validate_year_semester(
  p_raw_year text,
  p_raw_semester text,
  p_semester_id uuid,
  p_sem_id_changed boolean,
  p_sem_text_changed boolean,
  p_mode text DEFAULT 'required',
  p_enforce_year boolean DEFAULT true,
  p_academic_level text DEFAULT NULL,
  p_branch_text text DEFAULT NULL
)
RETURNS TABLE (
  out_year text,
  out_semester text,
  out_semester_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sem public.semesters%rowtype;
  v_num integer;
  v_clean_sem text := NULLIF(trim(coalesce(p_raw_semester, '')), '');
  v_clean_year text := NULLIF(trim(coalesce(p_raw_year, '')), '');
  v_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_norm_year text;
  v_found_by_pk boolean := false;
BEGIN
  IF v_level IS NOT NULL AND v_level NOT IN ('DIPLOMA', 'DEGREE') THEN
    RAISE EXCEPTION 'Invalid Course Type "%". Allowed values are DIPLOMA and DEGREE.', p_academic_level;
  END IF;

  -- Fast-path: When valid PK semester_id is supplied (and caller did not change text away from it),
  -- fetch ONCE by PK and validate consistency in memory without extra fallback queries.
  IF p_semester_id IS NOT NULL AND NOT p_sem_text_changed THEN
    SELECT * INTO v_sem
    FROM public.semesters
    WHERE id = p_semester_id
      AND status = 'ACTIVE'
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invalid semester_id reference. Selected semester must be active.';
    END IF;
    v_found_by_pk := true;

    IF v_clean_sem IS NOT NULL THEN
      v_num := public.parse_semester_number(v_clean_sem);
      IF v_num IS NULL OR v_num <> v_sem.semester_number THEN
        RAISE EXCEPTION 'Mismatched semester_id for %.', v_sem.display_name;
      END IF;
    END IF;
  END IF;

  IF NOT v_found_by_pk THEN
    IF p_semester_id IS NOT NULL AND (v_clean_sem IS NULL OR (p_sem_id_changed AND NOT p_sem_text_changed)) THEN
      SELECT * INTO v_sem
      FROM public.semesters
      WHERE id = p_semester_id
        AND status = 'ACTIVE'
      LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid semester_id reference. Selected semester must be active.';
      END IF;
    ELSIF v_clean_sem IS NULL THEN
      IF p_mode = 'nullable' THEN
        IF p_enforce_year AND v_clean_year IS NOT NULL THEN
          v_norm_year := public.normalize_academic_year(v_clean_year);
          IF v_norm_year IS NULL THEN
            RAISE EXCEPTION 'Invalid Academic Year "%". Allowed values: FY, SY, TY, Final Year (Degree).', v_clean_year;
          END IF;
          IF v_level = 'DIPLOMA' AND v_norm_year = 'Final Year' THEN
            RAISE EXCEPTION 'Invalid Academic Year (Final Year) for Diploma. Diploma supports only FY, SY, and TY (Semesters 1 to 6).';
          END IF;
        ELSE
          v_norm_year := NULL;
        END IF;

        out_year := v_norm_year;
        out_semester := NULL;
        out_semester_id := NULL;
        RETURN NEXT;
        RETURN;
      END IF;

      RAISE EXCEPTION 'Semester is required (1 to 6 for Diploma, 1 to 8 for Degree).';
    ELSE
      v_num := public.parse_semester_number(v_clean_sem);
      IF v_num IS NULL THEN
        RAISE EXCEPTION 'Invalid semester value "%". Allowed semesters are 1 to 6 for Diploma and 1 to 8 for Degree.', v_clean_sem;
      END IF;

      SELECT * INTO v_sem
      FROM public.semesters
      WHERE semester_number = v_num
        AND status = 'ACTIVE'
      LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Semester % is not active in the semesters master table.', v_num;
      END IF;

      IF p_semester_id IS NOT NULL AND p_sem_id_changed AND p_semester_id <> v_sem.id THEN
        RAISE EXCEPTION 'Mismatched semester_id for %.', v_sem.display_name;
      END IF;
    END IF;
  END IF;

  IF v_level IS NOT NULL AND NOT (v_level = ANY(v_sem.academic_levels)) THEN
    RAISE EXCEPTION 'Invalid Course Type and Semester: Diploma courses support only Semester 1 to Semester 6. % belongs to Degree.', v_sem.display_name;
  END IF;

  IF v_sem.semester_number IN (7, 8)
     AND v_level IS NULL
     AND p_enforce_year
     AND NULLIF(trim(coalesce(p_branch_text, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Course Type (DEGREE) or a Degree branch is required to assign %.', v_sem.display_name;
  END IF;

  IF p_enforce_year THEN
    IF v_clean_year IS NULL THEN
      IF p_mode = 'nullable' THEN
        v_norm_year := v_sem.academic_year;
      ELSE
        RAISE EXCEPTION 'Academic Year is required (FY, SY, TY for Diploma; FY, SY, TY, Final Year for Degree).';
      END IF;
    ELSE
      v_norm_year := public.normalize_academic_year(v_clean_year);
      IF v_norm_year IS NULL THEN
        RAISE EXCEPTION 'Invalid Academic Year "%". Allowed values are FY, SY, TY, and Final Year (Degree).', v_clean_year;
      END IF;

      IF v_level = 'DIPLOMA' AND v_norm_year = 'Final Year' THEN
        RAISE EXCEPTION 'Invalid Academic Year (Final Year) for Diploma. Diploma supports only FY, SY, and TY (Semesters 1 to 6).';
      END IF;

      IF v_norm_year <> v_sem.academic_year THEN
        RAISE EXCEPTION 'Invalid Academic Year (%) and % combination. Mapping: FY -> Sem 1 & 2, SY -> Sem 3 & 4, TY -> Sem 5 & 6, Final Year (Degree) -> Sem 7 & 8.', v_norm_year, v_sem.display_name;
      END IF;
    END IF;
  ELSE
    v_norm_year := NULL;
  END IF;

  out_year := v_norm_year;
  out_semester := v_sem.semester_code;
  out_semester_id := v_sem.id;
  RETURN NEXT;
END;
$$;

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
  v_is_admin boolean;
  v_is_hod boolean;
BEGIN
  NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
  IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN
    RAISE EXCEPTION 'Allocation status must be ACTIVE or INACTIVE.';
  END IF;

  NEW.class_name := trim(coalesce(NEW.class_name, ''));
  IF NEW.class_name = '' THEN
    RAISE EXCEPTION 'Class is required for subject allocation.';
  END IF;

  -- Early return BEFORE invoking is_admin()/is_hod() when simply deactivating
  IF TG_OP = 'UPDATE' AND NEW.status = 'INACTIVE' AND OLD.status = 'ACTIVE' THEN
    NEW.deactivated_at := COALESCE(NEW.deactivated_at, timezone('utc'::text, now()));
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
  END IF;

  v_is_admin := (SELECT public.is_admin());
  v_is_hod := CASE WHEN v_is_admin THEN false ELSE (SELECT public.is_hod()) END;

  SELECT * INTO v_fac FROM public.faculty WHERE id = NEW.faculty_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected faculty member does not exist.';
  END IF;

  IF v_is_hod AND NOT v_is_admin THEN
    IF NOT (
      public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
      OR public.faculty_assigned_to_hod_branch(v_fac.id)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: Selected faculty member (%) does not belong to your assigned Course Type and Branch.', coalesce(v_fac.name, 'Unknown');
    END IF;
  END IF;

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

    IF NEW.branch_id IS NOT NULL AND v_sub.branch_id IS NOT NULL AND NEW.branch_id <> v_sub.branch_id THEN
      RAISE EXCEPTION 'Selected subject "%" belongs to branch "%" (%), not the selected branch.', v_sub.subject_name, v_sub.branch, v_sub.academic_level;
    END IF;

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
    IF NEW.branch_id IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id;
      IF FOUND THEN
        NEW.academic_level := COALESCE(NEW.academic_level, v_branch.academic_level);
        NEW.branch := COALESCE(NULLIF(trim(NEW.branch), ''), v_branch.branch_name);
      END IF;
    END IF;
  END IF;

  IF NOT public.faculty_assigned_to_branch(v_fac.id, NEW.branch_id, NEW.branch, NEW.academic_level) THEN
    RAISE EXCEPTION 'Cross-branch faculty allocation blocked: Faculty "%" is not assigned to "% (%)"', v_fac.name, coalesce(NEW.branch, 'Unknown'), coalesce(NEW.academic_level, '');
  END IF;

  IF TG_OP = 'INSERT' AND NEW.allocated_by IS NULL THEN
    NEW.allocated_by := (SELECT auth.uid());
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- VERIFICATION QUERIES (Run manually after executing migration)
-- ============================================================================
-- SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%' ORDER BY indexname;
-- SELECT polname, qual FROM pg_policies WHERE schemaname = 'public' AND polname = 'active_account_only_restrictive' LIMIT 5;

-- ============================================================================
-- ROLLBACK SQL (If ever needed)
-- ============================================================================
-- DROP INDEX IF EXISTS public.idx_theory_records_student_session_status;
-- DROP INDEX IF EXISTS public.idx_hods_user_id;
-- DROP INDEX IF EXISTS public.idx_hods_email_lower;
-- DROP INDEX IF EXISTS public.idx_theory_sessions_faculty_date_id;
-- DROP INDEX IF EXISTS public.idx_theory_sessions_branch_date_id;
-- DROP INDEX IF EXISTS public.idx_practicals_faculty_date_id;
-- DROP INDEX IF EXISTS public.idx_practicals_branch_date_id;
-- DROP INDEX IF EXISTS public.idx_students_branch_class_roll_id;
-- DROP INDEX IF EXISTS public.idx_students_email_lower;
-- DROP INDEX IF EXISTS public.idx_subject_allocations_faculty_status;
-- DROP INDEX IF EXISTS public.idx_class_allocations_faculty_classroom;
-- DROP INDEX IF EXISTS public.idx_timetables_faculty_day_time;
-- DROP INDEX IF EXISTS public.idx_timetables_classroom_id;
-- DROP INDEX IF EXISTS public.idx_practical_attendance_student_practical;
-- DROP INDEX IF EXISTS public.idx_practical_submissions_student_practical;
-- DROP INDEX IF EXISTS public.idx_assignment_submissions_student_assignment;
-- DROP INDEX IF EXISTS public.idx_assignments_faculty_due_date;
-- DROP INDEX IF EXISTS public.idx_notes_faculty_created;
-- DROP INDEX IF EXISTS public.idx_course_files_faculty_created;
-- DROP INDEX IF EXISTS public.idx_announcements_faculty_created;
-- DROP INDEX IF EXISTS public.idx_defaulter_activities_student_faculty;
-- DROP INDEX IF EXISTS public.idx_event_attendance_student_activity;
-- DROP INDEX IF EXISTS public.idx_event_feedback_student_activity;
-- DROP INDEX IF EXISTS public.idx_lab_assistant_allocs_assistant_lab;
-- DROP INDEX IF EXISTS public.idx_lab_status_logs_lab_updated_id;
-- DROP INDEX IF EXISTS public.idx_att_corrections_status_created_id;
-- DROP INDEX IF EXISTS public.idx_att_corrections_faculty_created;
-- DROP INDEX IF EXISTS public.idx_att_corrections_session_status;
-- DROP INDEX IF EXISTS public.idx_seating_allocations_faculty;
-- DROP INDEX IF EXISTS public.idx_pw_reset_audit_created_id;
-- DROP INDEX IF EXISTS public.idx_faculty_branches_faculty_primary;
-- CREATE INDEX IF NOT EXISTS idx_theory_records_session_student ON public.theory_attendance_records (session_id, student_id);
-- To restore prior function definitions, re-run 024, 026, 028, 031, 033, 036 sections as needed.
