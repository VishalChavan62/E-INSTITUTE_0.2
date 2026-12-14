-- ============================================================================
-- E-INSTITUTE: DEFINITIVE RECURSION ELIMINATION & SUBJECT_ALLOCATIONS FIX
-- Migration: 017_fix_recursion_subject_allocations.sql
-- Date: 2026-11-29
-- ============================================================================

-- STEP 1: Dynamically drop ALL existing policies on interrelated tables
-- This wipes out any stale, circular, or recursive policies from earlier scripts.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN (
        SELECT policyname, tablename 
        FROM pg_policies 
        WHERE schemaname = 'public' 
          AND tablename IN (
            'subject_allocations', 
            'students', 
            'class_allocations', 
            'timetables', 
            'theory_attendance_sessions', 
            'theory_attendance_records', 
            'faculty', 
            'hods', 
            'profiles', 
            'classrooms', 
            'labs', 
            'practicals', 
            'assignments', 
            'notes', 
            'announcements', 
            'activities',
            'seating_allocations'
          )
    ) LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', r.policyname, r.tablename);
    END LOOP;
END $$;

-- STEP 2: Non-inlined PL/pgSQL SECURITY DEFINER functions
-- (Guaranteed to execute in superuser context, zero inlining recursion)

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE (id = auth.uid() OR lower(trim(email)) = lower(trim(auth.jwt()->>'email')))
      AND upper(trim(role)) = 'ADMIN'
  ) OR (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) = 'ADMIN');
END;
$$;

CREATE OR REPLACE FUNCTION public.is_hod()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE (id = auth.uid() OR lower(trim(email)) = lower(trim(auth.jwt()->>'email')))
      AND upper(trim(role)) = 'HOD'
  ) OR EXISTS (
    SELECT 1 FROM public.hods
    WHERE lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
  ) OR (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) = 'HOD');
END;
$$;

CREATE OR REPLACE FUNCTION public.is_admin_or_hod()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE (id = auth.uid() OR lower(trim(email)) = lower(trim(auth.jwt()->>'email')))
      AND upper(trim(role)) IN ('ADMIN', 'HOD')
  ) OR EXISTS (
    SELECT 1 FROM public.hods
    WHERE lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
  ) OR (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) IN ('ADMIN', 'HOD'));
END;
$$;

CREATE OR REPLACE FUNCTION public.is_faculty()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND upper(trim(role)) = 'FACULTY'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_student()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND upper(trim(role)) = 'STUDENT'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_lab_assistant()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND upper(trim(role)) = 'LAB_ASSISTANT'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_activity_coordinator()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND upper(trim(role)) = 'ACTIVITY_COORDINATOR'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_timetable_coordinator()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND upper(trim(role)) = 'TIME_TABLE_COORDINATOR'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.current_hod_department()
RETURNS text LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_dept text;
BEGIN
  SELECT trim(h.department) INTO v_dept
  FROM public.hods h
  JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(h.email))
  WHERE p.id = auth.uid()
    AND nullif(trim(h.department), '') IS NOT NULL
  LIMIT 1;
  RETURN v_dept;
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_matches_branch(p_branch text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_hod_dept text;
BEGIN
  IF public.is_admin() THEN
    RETURN true;
  END IF;

  IF NOT public.is_hod() THEN
    RETURN false;
  END IF;

  v_hod_dept := public.current_hod_department();
  IF v_hod_dept IS NULL OR nullif(trim(p_branch), '') IS NULL THEN
    RETURN false;
  END IF;

  RETURN lower(trim(p_branch)) = lower(trim(v_hod_dept));
END;
$$;

CREATE OR REPLACE FUNCTION public.current_faculty_id()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT f.id INTO v_id
  FROM public.faculty f
  JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(f.email))
  WHERE p.id = auth.uid()
  LIMIT 1;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_student_id()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT s.id INTO v_id
  FROM public.students s
  JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(s.email))
  WHERE p.id = auth.uid()
  LIMIT 1;
  RETURN v_id;
END;
$$;

-- STEP 3: Ensure RLS is enabled on all tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.faculty ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.classrooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.labs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seating_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.class_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subject_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timetables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.theory_attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.theory_attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.practicals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activities ENABLE ROW LEVEL SECURITY;

-- STEP 4: Zero-Recursion Policies

-- [PROFILES]
CREATE POLICY "profiles_select_own" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid() OR public.is_admin());

CREATE POLICY "profiles_admin_all" ON public.profiles
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- [HODS]
CREATE POLICY "hods_admin_all" ON public.hods
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "hods_select_all" ON public.hods
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [FACULTY]
CREATE POLICY "faculty_admin_all" ON public.faculty
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "faculty_hod_branch" ON public.faculty
  FOR ALL TO authenticated
  USING (public.hod_matches_branch(department))
  WITH CHECK (public.hod_matches_branch(department));

CREATE POLICY "faculty_select_all" ON public.faculty
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [CLASSROOMS]
CREATE POLICY "classrooms_admin_all" ON public.classrooms
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "classrooms_hod_branch" ON public.classrooms
  FOR ALL TO authenticated
  USING (public.is_admin_or_hod())
  WITH CHECK (public.is_admin_or_hod());

CREATE POLICY "classrooms_select_all" ON public.classrooms
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [LABS]
CREATE POLICY "labs_admin_all" ON public.labs
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "labs_hod_branch" ON public.labs
  FOR ALL TO authenticated
  USING (public.is_admin_or_hod())
  WITH CHECK (public.is_admin_or_hod());

CREATE POLICY "labs_select_all" ON public.labs
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [STUDENTS] (No subqueries to subject_allocations or class_allocations!)
CREATE POLICY "students_admin_all" ON public.students
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "students_hod_branch" ON public.students
  FOR ALL TO authenticated
  USING (public.hod_matches_branch(branch))
  WITH CHECK (public.hod_matches_branch(branch));

CREATE POLICY "students_faculty_select" ON public.students
  FOR SELECT TO authenticated
  USING (public.is_faculty());

CREATE POLICY "students_student_select_own" ON public.students
  FOR SELECT TO authenticated
  USING (
    public.is_student() AND (
      lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND lower(trim(p.email)) = lower(trim(students.email))
      )
    )
  );

-- [SUBJECT_ALLOCATIONS] (Zero subqueries to students!)
CREATE POLICY "subject_allocations_manage" ON public.subject_allocations
  FOR ALL TO authenticated
  USING (public.is_admin_or_hod())
  WITH CHECK (public.is_admin_or_hod());

CREATE POLICY "subject_allocations_select_authenticated" ON public.subject_allocations
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [CLASS_ALLOCATIONS]
CREATE POLICY "class_allocations_manage" ON public.class_allocations
  FOR ALL TO authenticated
  USING (public.is_admin_or_hod())
  WITH CHECK (public.is_admin_or_hod());

CREATE POLICY "class_allocations_select_authenticated" ON public.class_allocations
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [TIMETABLES]
CREATE POLICY "timetables_manage" ON public.timetables
  FOR ALL TO authenticated
  USING (public.is_admin_or_hod() OR public.is_timetable_coordinator())
  WITH CHECK (public.is_admin_or_hod() OR public.is_timetable_coordinator());

CREATE POLICY "timetables_select_authenticated" ON public.timetables
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [THEORY_ATTENDANCE_SESSIONS]
CREATE POLICY "theory_sessions_admin_all" ON public.theory_attendance_sessions
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "theory_sessions_hod_branch" ON public.theory_attendance_sessions
  FOR ALL TO authenticated
  USING (public.hod_matches_branch(branch))
  WITH CHECK (public.hod_matches_branch(branch));

CREATE POLICY "theory_sessions_faculty_manage" ON public.theory_attendance_sessions
  FOR ALL TO authenticated
  USING (public.is_faculty() AND faculty_id = public.current_faculty_id())
  WITH CHECK (public.is_faculty() AND faculty_id = public.current_faculty_id());

CREATE POLICY "theory_sessions_select_authenticated" ON public.theory_attendance_sessions
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [THEORY_ATTENDANCE_RECORDS]
CREATE POLICY "theory_records_admin_all" ON public.theory_attendance_records
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "theory_records_faculty_manage" ON public.theory_attendance_records
  FOR ALL TO authenticated
  USING (
    public.is_faculty() AND EXISTS (
      SELECT 1 FROM public.theory_attendance_sessions s
      WHERE s.id = theory_attendance_records.session_id
        AND s.faculty_id = public.current_faculty_id()
    )
  )
  WITH CHECK (
    public.is_faculty() AND EXISTS (
      SELECT 1 FROM public.theory_attendance_sessions s
      WHERE s.id = theory_attendance_records.session_id
        AND s.faculty_id = public.current_faculty_id()
    )
  );

CREATE POLICY "theory_records_hod_branch" ON public.theory_attendance_records
  FOR ALL TO authenticated
  USING (
    public.is_hod() AND EXISTS (
      SELECT 1 FROM public.theory_attendance_sessions s
      WHERE s.id = theory_attendance_records.session_id
        AND public.hod_matches_branch(s.branch)
    )
  )
  WITH CHECK (
    public.is_hod() AND EXISTS (
      SELECT 1 FROM public.theory_attendance_sessions s
      WHERE s.id = theory_attendance_records.session_id
        AND public.hod_matches_branch(s.branch)
    )
  );

CREATE POLICY "theory_records_select_authenticated" ON public.theory_attendance_records
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);

-- [PRACTICALS, ASSIGNMENTS, NOTES, ANNOUNCEMENTS, ACTIVITIES]
CREATE POLICY "practicals_select_all" ON public.practicals
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
CREATE POLICY "practicals_faculty_all" ON public.practicals
  FOR ALL TO authenticated USING (public.is_faculty() OR public.is_admin_or_hod());

CREATE POLICY "assignments_select_all" ON public.assignments
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
CREATE POLICY "assignments_faculty_all" ON public.assignments
  FOR ALL TO authenticated USING (public.is_faculty() OR public.is_admin_or_hod());

CREATE POLICY "notes_select_all" ON public.notes
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
CREATE POLICY "notes_faculty_all" ON public.notes
  FOR ALL TO authenticated USING (public.is_faculty() OR public.is_admin_or_hod());

CREATE POLICY "announcements_select_all" ON public.announcements
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
CREATE POLICY "announcements_faculty_all" ON public.announcements
  FOR ALL TO authenticated USING (public.is_faculty() OR public.is_admin_or_hod());

CREATE POLICY "activities_select_all" ON public.activities
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
CREATE POLICY "activities_manage" ON public.activities
  FOR ALL TO authenticated USING (public.is_admin_or_hod() OR public.is_activity_coordinator());

-- STEP 5: Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
