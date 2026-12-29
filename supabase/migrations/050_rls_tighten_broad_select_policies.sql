-- ============================================================================
-- E-INSTITUTE: TIGHTEN 17 BROAD auth.uid() IS NOT NULL SELECT POLICIES
-- Migration: 050_rls_tighten_broad_select_policies.sql
-- Date: 2026-12-29
-- Status: PREPARED LOCALLY ONLY — APPLY ONLY AFTER 047, 048, 049 & STAGING QA.
--
-- Scope:
--   - Drops & replaces 17 non-lookup broad SELECT policies from 016/017:
--       hods, faculty, classrooms, labs, subject_allocations, class_allocations,
--       timetables, theory_attendance_sessions, theory_attendance_records,
--       practicals, assignments, notes, announcements, activities, course_files,
--       event_attendance, event_feedback.
--   - Keeps benign lookup tables untouched: campus_settings, department_groups,
--     department_group_branches, semesters.
--   - Does NOT touch storage.objects (live pg_policies evidence required first).
--
-- Rollback: Snapshot pg_policies BEFORE running this file.
-- ============================================================================

BEGIN;

-- Preflight guard: require 049 helpers
DO $$
BEGIN
  IF to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL
     OR to_regprocedure('public.is_hod_group_hod()') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 047, 048, and 049 before 050.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Recursion-Safe SECURITY DEFINER STABLE Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lab_assistant_has_lab(p_lab_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.lab_assistant_allocations a
    WHERE a.lab_id = p_lab_id AND a.lab_assistant_id = (SELECT auth.uid())
  );
$$;
REVOKE ALL ON FUNCTION public.lab_assistant_has_lab(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lab_assistant_has_lab(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.faculty_has_adjustment_for_timetable(p_tt_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.faculty_adjustments fa
    WHERE fa.timetable_id = p_tt_id
      AND (fa.original_faculty_id = (SELECT public.current_faculty_id())
           OR fa.replacement_faculty_id = (SELECT public.current_faculty_id()))
  );
$$;
REVOKE ALL ON FUNCTION public.faculty_has_adjustment_for_timetable(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_has_adjustment_for_timetable(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.student_matches_class(
  p_branch text, p_branch_id uuid, p_level text, p_sem text, p_class text, p_year text DEFAULT NULL
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.student_matches_branch_semester(p_branch, p_branch_id, p_level, p_sem)
    AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = (SELECT public.current_student_id())
        AND (NULLIF(trim(coalesce(p_class, '')), '') IS NULL OR lower(trim(st.class_name)) = lower(trim(p_class)))
        AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR lower(trim(st.year)) = lower(trim(p_year)))
    );
$$;
REVOKE ALL ON FUNCTION public.student_matches_class(text, uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_matches_class(text, uuid, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.faculty_visible_to_current_student(p_faculty_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.timetables t
    WHERE t.faculty_id = p_faculty_id
      AND public.student_matches_class(t.branch, t.branch_id, t.academic_level, t.semester, t.class_name, NULL)
  );
$$;
REVOKE ALL ON FUNCTION public.faculty_visible_to_current_student(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_visible_to_current_student(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.faculty_visible_to_current_faculty(p_faculty_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_faculty_id = (SELECT public.current_faculty_id())
    OR EXISTS (
      SELECT 1 FROM public.faculty_adjustments fa
      WHERE (fa.original_faculty_id = (SELECT public.current_faculty_id()) AND fa.replacement_faculty_id = p_faculty_id)
         OR (fa.replacement_faculty_id = (SELECT public.current_faculty_id()) AND fa.original_faculty_id = p_faculty_id)
    );
$$;
REVOKE ALL ON FUNCTION public.faculty_visible_to_current_faculty(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.faculty_visible_to_current_faculty(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Replace 17 Broad SELECT Policies
-- ----------------------------------------------------------------------------

-- 2.1 hods (017:235)
DROP POLICY IF EXISTS "hods_select_all" ON public.hods;
DROP POLICY IF EXISTS "hods_select_self" ON public.hods;
CREATE POLICY "hods_select_self" ON public.hods FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR ((SELECT public.is_hod()) AND (
      user_id = (SELECT auth.uid())
      OR lower(trim(email)) = lower(trim(coalesce((SELECT auth.jwt())->>'email', '')))
    ))
  );

-- 2.2 faculty (017:250)
DROP POLICY IF EXISTS "faculty_select_all" ON public.faculty;
DROP POLICY IF EXISTS "faculty_self_select" ON public.faculty;
CREATE POLICY "faculty_self_select" ON public.faculty FOR SELECT TO authenticated
  USING (
    ((SELECT public.is_faculty()) AND (SELECT public.faculty_visible_to_current_faculty(id)))
    OR ((SELECT public.is_lab_assistant()) AND (
      id = (SELECT auth.uid())
      OR lower(trim(email)) = lower(trim(coalesce((SELECT auth.jwt())->>'email', '')))
    ))
  );
DROP POLICY IF EXISTS "faculty_ttc_select" ON public.faculty;
CREATE POLICY "faculty_ttc_select" ON public.faculty FOR SELECT TO authenticated
  USING ((SELECT public.is_timetable_coordinator()));
DROP POLICY IF EXISTS "faculty_student_select_timetable" ON public.faculty;
CREATE POLICY "faculty_student_select_timetable" ON public.faculty FOR SELECT TO authenticated
  USING ((SELECT public.is_student()) AND (SELECT public.faculty_visible_to_current_student(id)));

-- 2.3 subject_allocations (017:317) — Admin/HOD/Fac/TTC/Student already covered
DROP POLICY IF EXISTS "subject_allocations_select_authenticated" ON public.subject_allocations;

-- 2.4 class_allocations (017:327) — Admin/HOD already covered
DROP POLICY IF EXISTS "class_allocations_select_authenticated" ON public.class_allocations;

-- 2.5 classrooms (017:265)
DROP POLICY IF EXISTS "classrooms_select_all" ON public.classrooms;
DROP POLICY IF EXISTS "classrooms_ttc_select" ON public.classrooms;
CREATE POLICY "classrooms_ttc_select" ON public.classrooms FOR SELECT TO authenticated
  USING ((SELECT public.is_timetable_coordinator()));
DROP POLICY IF EXISTS "classrooms_faculty_select" ON public.classrooms;
CREATE POLICY "classrooms_faculty_select" ON public.classrooms FOR SELECT TO authenticated
  USING (
    (SELECT public.is_faculty()) AND EXISTS (
      SELECT 1 FROM public.timetables t
      WHERE t.classroom_id = classrooms.id
        AND (t.faculty_id = (SELECT public.current_faculty_id())
             OR t.original_faculty_id = (SELECT public.current_faculty_id())
             OR (SELECT public.faculty_has_adjustment_for_timetable(t.id)))
    )
  );
DROP POLICY IF EXISTS "classrooms_student_select" ON public.classrooms;
CREATE POLICY "classrooms_student_select" ON public.classrooms FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student()) AND EXISTS (
      SELECT 1 FROM public.timetables t
      WHERE t.classroom_id = classrooms.id
        AND (SELECT public.student_matches_class(t.branch, t.branch_id, t.academic_level, t.semester, t.class_name, NULL))
    )
  );

-- 2.6 labs (017:280)
DROP POLICY IF EXISTS "labs_select_all" ON public.labs;
DROP POLICY IF EXISTS "labs_lab_assistant_select" ON public.labs;
CREATE POLICY "labs_lab_assistant_select" ON public.labs FOR SELECT TO authenticated
  USING ((SELECT public.is_lab_assistant()) AND (SELECT public.lab_assistant_has_lab(id)));

-- 2.7 timetables (017:337)
DROP POLICY IF EXISTS "timetables_select_authenticated" ON public.timetables;
DROP POLICY IF EXISTS "timetables_faculty_select" ON public.timetables;
CREATE POLICY "timetables_faculty_select" ON public.timetables FOR SELECT TO authenticated
  USING (
    (SELECT public.is_faculty()) AND (
      faculty_id = (SELECT public.current_faculty_id())
      OR original_faculty_id = (SELECT public.current_faculty_id())
      OR (SELECT public.faculty_has_adjustment_for_timetable(id))
    )
  );
DROP POLICY IF EXISTS "timetables_student_select" ON public.timetables;
CREATE POLICY "timetables_student_select" ON public.timetables FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND (SELECT public.student_matches_class(branch, branch_id, academic_level, semester, class_name, NULL))
  );

-- 2.8 theory_attendance_sessions (017:357) — Admin/HOD/Fac already covered
DROP POLICY IF EXISTS "theory_sessions_select_authenticated" ON public.theory_attendance_sessions;

-- 2.9 theory_attendance_records (017:401)
DROP POLICY IF EXISTS "theory_records_select_authenticated" ON public.theory_attendance_records;
DROP POLICY IF EXISTS "theory_records_student_select_own" ON public.theory_attendance_records;
CREATE POLICY "theory_records_student_select_own" ON public.theory_attendance_records FOR SELECT TO authenticated
  USING ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()));

-- 2.10 practicals (017:406)
DROP POLICY IF EXISTS "practicals_select_all" ON public.practicals;
DROP POLICY IF EXISTS "student_select_assigned_practicals" ON public.practicals;
CREATE POLICY "student_select_assigned_practicals" ON public.practicals FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND (SELECT public.student_matches_class(branch, branch_id, academic_level, semester, class_name, year))
  );

-- 2.11 assignments (017:411)
DROP POLICY IF EXISTS "assignments_select_all" ON public.assignments;
DROP POLICY IF EXISTS "student_select_assigned_assignments" ON public.assignments;
CREATE POLICY "student_select_assigned_assignments" ON public.assignments FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND (SELECT public.student_matches_class(branch, branch_id, academic_level, semester, class_name, year))
  );

-- 2.12 notes (017:416)
DROP POLICY IF EXISTS "notes_select_all" ON public.notes;
DROP POLICY IF EXISTS "student_select_assigned_notes" ON public.notes;
CREATE POLICY "student_select_assigned_notes" ON public.notes FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND (SELECT public.student_matches_class(branch, branch_id, academic_level, semester, class_name, year))
  );

-- 2.13 announcements (017:421)
DROP POLICY IF EXISTS "announcements_select_all" ON public.announcements;
DROP POLICY IF EXISTS "student_select_published_announcements" ON public.announcements;
CREATE POLICY "student_select_published_announcements" ON public.announcements FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND is_published = true
    AND (
      (branch_id IS NULL AND NULLIF(trim(coalesce(branch, '')), '') IS NULL AND academic_level IS NULL)
      OR (SELECT public.student_matches_branch_semester(
            branch, branch_id, academic_level, NULLIF(trim(coalesce(semester, '')), '')
          ))
    )
    AND (
      (NULLIF(trim(coalesce(class_name, '')), '') IS NULL AND NULLIF(trim(coalesce(year, '')), '') IS NULL)
      OR EXISTS (
        SELECT 1 FROM public.students st
        WHERE st.id = (SELECT public.current_student_id())
          AND (NULLIF(trim(coalesce(announcements.class_name, '')), '') IS NULL OR lower(trim(st.class_name)) = lower(trim(announcements.class_name)))
          AND (NULLIF(trim(coalesce(announcements.year, '')), '') IS NULL OR lower(trim(st.year)) = lower(trim(announcements.year)))
      )
    )
  );

-- 2.14 activities (017:426) — strict Diploma/Degree isolation on text fallback
DROP POLICY IF EXISTS "activities_select_all" ON public.activities;
DROP POLICY IF EXISTS "hod_select_institute_activities" ON public.activities;
CREATE POLICY "hod_select_institute_activities" ON public.activities FOR SELECT TO authenticated
  USING (
    (SELECT public.is_hod())
    AND branch_id IS NULL
    AND NULLIF(trim(coalesce(target_branch, '')), '') IS NULL
    AND academic_level IS NULL
  );
DROP POLICY IF EXISTS "student_select_activities" ON public.activities;
CREATE POLICY "student_select_activities" ON public.activities FOR SELECT TO authenticated
  USING (
    (SELECT public.is_student())
    AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = (SELECT public.current_student_id())
        AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
        AND (
          (activities.branch_id IS NULL AND NULLIF(trim(coalesce(activities.target_branch, '')), '') IS NULL AND activities.academic_level IS NULL)
          OR (activities.branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND activities.branch_id = st.branch_id
              AND (activities.academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(activities.academic_level)) = upper(trim(st.academic_level))))
          OR (
            (activities.branch_id IS NULL OR st.branch_id IS NULL)
            AND activities.academic_level IS NOT NULL AND st.academic_level IS NOT NULL
            AND upper(trim(activities.academic_level)) = upper(trim(st.academic_level))
            AND NULLIF(trim(coalesce(activities.target_branch, '')), '') IS NOT NULL
            AND lower(trim(activities.target_branch)) = lower(trim(st.branch))
          )
        )
        AND (NULLIF(trim(coalesce(activities.target_class, '')), '') IS NULL OR lower(trim(activities.target_class)) = lower(trim(st.class_name)))
    )
  );

-- 2.15 course_files (016:756) — Admin/HOD/Fac already covered (048:1650)
DROP POLICY IF EXISTS "authenticated_select_course_files" ON public.course_files;

-- 2.16 event_attendance (016:798)
DROP POLICY IF EXISTS "authenticated_select_event_attendance" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_scoped_select" ON public.event_attendance;
CREATE POLICY "event_attendance_scoped_select" ON public.event_attendance FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
    OR ((SELECT public.is_hod()) AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = event_attendance.student_id
        AND public.hod_matches_branch_year_semester_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false, false)
    ))
  );

-- 2.17 event_feedback (016:812)
DROP POLICY IF EXISTS "authenticated_select_event_feedback" ON public.event_feedback;
DROP POLICY IF EXISTS "event_feedback_scoped_select" ON public.event_feedback;
CREATE POLICY "event_feedback_scoped_select" ON public.event_feedback FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
    OR ((SELECT public.is_hod()) AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = event_feedback.student_id
        AND public.hod_matches_branch_year_semester_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false, false)
    ))
  );

NOTIFY pgrst, 'reload schema';

COMMIT;
