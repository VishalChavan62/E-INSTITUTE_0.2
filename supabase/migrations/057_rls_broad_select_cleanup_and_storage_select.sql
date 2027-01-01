-- ============================================================================
-- E-INSTITUTE: DROP 11 SURVIVING 016 BROAD SELECT POLICIES, RESTORE SCOPED
--              STORAGE SELECT POLICY & TIGHTEN ACTIVE STUDENT ALLOWLIST
-- Migration: 057_rls_broad_select_cleanup_and_storage_select.sql
-- Date: 2027-01-01
-- Status: IMPLEMENTED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites:
--   - Migrations 048, 049, 050, 052, 053, 054, 055, AND 056 applied.
--   - Mandatory live production pg_policies snapshot captured BEFORE execution
--     (verify exact policy names on all 11 tables + storage.objects).
--
-- Fixes:
--   1. P0-03: Drops exact 11 surviving 016 `authenticated_select_*` policies
--      (050 attempted to drop wrong names `*_select_all` / `*_select_authenticated`).
--      Adds minimal replacement policy for `campus_settings` so zero
--      legitimate active-role reads break (`labs` is queried only by Admin,
--      HOD, and assigned Lab Assistants — already covered).
--   2. P0-02: Replaces stale/missing `storage_role_select` (023:315) with strict
--      path-scoped SELECT access on private bucket `e-institute-files` covering:
--        * owner & admin
--        * practical-submissions/% (owning faculty, own student, scoped HOD)
--        * assignment-submissions/% (owning faculty, own student, scoped HOD)
--        * assignments/% (owning faculty, scoped HOD, eligible student)
--        * notes/% (owning faculty, scoped HOD, eligible student)
--        * course-files/% (owning faculty, scoped HOD)
--        * report-formats/% (admin, HOD, faculty)
--        * activity-photos/% (admin oversight, scoped HOD, eligible student)
--      Note: `question-banks/%` remains governed by 053 `storage_question_banks_select`.
--   3. P0/P1 (full RLS rule audit):
--        * Drops surviving `storage_admin_all` (016:875) right as scoped
--          `storage_role_select` is created (zero Admin read gap; enforces 056
--          Admin activity-photos/% block + active/traversal/extension guards).
--        * Drops 3 surviving legacy text-only `hod_matches_branch()` policies
--          from 016 (`hod_branch_students`, `hod_branch_theory_records`,
--          `hod_branch_theory_sessions`), already superseded by 047/048 strict
--          policies (`students_hod_branch`, `theory_records_hod_branch`,
--          `theory_sessions_hod_branch`).
--   4. P1-05 / P2: Tightens student eligibility status check from `<> 'INACTIVE'`
--      to `= 'ACTIVE'` allowlist across Event functions AND `053` Question Bank
--      policies (`student_select_assigned_question_banks`,
--      `storage_question_banks_select`).
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.question_banks') IS NULL
     OR to_regprocedure('public.is_account_active()') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL
     OR to_regprocedure('public.is_hod()') IS NULL
     OR to_regprocedure('public.is_faculty()') IS NULL
     OR to_regprocedure('public.is_student()') IS NULL
     OR to_regprocedure('public.is_timetable_coordinator()') IS NULL
     OR to_regprocedure('public.current_faculty_id()') IS NULL
     OR to_regprocedure('public.current_student_id()') IS NULL
     OR to_regprocedure('public.student_matches_class(text,uuid,text,text,text,text)') IS NULL
     OR to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL
     OR to_regprocedure('public.hod_can_access_event_scope(text,uuid,text,text,text,boolean)') IS NULL
     OR to_regprocedure('public.event_target_year_matches(text,text)') IS NULL
     OR to_regprocedure('public.parse_semester_number(text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 048-056 before migration 057.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Drop 11 Surviving 016 Broad SELECT Policies + Add Minimal Needed Reads
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "authenticated_select_faculty" ON public.faculty;
DROP POLICY IF EXISTS "authenticated_select_classrooms" ON public.classrooms;
DROP POLICY IF EXISTS "authenticated_select_labs" ON public.labs;
DROP POLICY IF EXISTS "authenticated_select_class_allocations" ON public.class_allocations;
DROP POLICY IF EXISTS "authenticated_select_timetables" ON public.timetables;
DROP POLICY IF EXISTS "authenticated_select_campus_settings" ON public.campus_settings;
DROP POLICY IF EXISTS "authenticated_select_theory_sessions" ON public.theory_attendance_sessions;
DROP POLICY IF EXISTS "authenticated_select_practicals" ON public.practicals;
DROP POLICY IF EXISTS "authenticated_select_assignments" ON public.assignments;
DROP POLICY IF EXISTS "authenticated_select_notes" ON public.notes;
DROP POLICY IF EXISTS "authenticated_select_announcements" ON public.announcements;

-- Drop 3 surviving legacy text-only 016 hod_matches_branch() policies
-- (superseded by 047:439 students_hod_branch & 048:1571/1686 theory_*_hod_branch)
DROP POLICY IF EXISTS "hod_branch_students" ON public.students;
DROP POLICY IF EXISTS "hod_branch_theory_records" ON public.theory_attendance_records;
DROP POLICY IF EXISTS "hod_branch_theory_sessions" ON public.theory_attendance_sessions;

-- campus_settings is read by Login/Dashboards/Geofence across all active roles
DROP POLICY IF EXISTS "campus_settings_select_active_users" ON public.campus_settings;
CREATE POLICY "campus_settings_select_active_users" ON public.campus_settings
  FOR SELECT TO authenticated
  USING ((SELECT public.is_account_active()));

-- ----------------------------------------------------------------------------
-- 2. Restore Complete Path-Scoped storage.objects SELECT Policy
--    (bucket: e-institute-files; question-banks/% covered by 053)
-- ----------------------------------------------------------------------------
-- Drop surviving 016:875 storage_admin_all right before creating storage_role_select
-- (closes Admin activity-photos/% bypass + active/traversal/extension bypass with zero read gap)
DROP POLICY IF EXISTS "storage_admin_all" ON storage.objects;
DROP POLICY IF EXISTS "storage_role_select" ON storage.objects;
CREATE POLICY "storage_role_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'e-institute-files'
    AND (SELECT public.is_account_active())
    AND position('..' IN name) = 0
    AND left(name, 1) <> '/'
    AND position('\' IN name) = 0
    AND (
      owner = (SELECT auth.uid())
      OR (SELECT public.is_admin())

      -- Practical submissions: owning faculty, own student, scoped HOD
      OR (
        name LIKE 'practical-submissions/%'
        AND EXISTS (
          SELECT 1 FROM public.practical_submissions ps
          JOIN public.practicals p ON p.id = ps.practical_id
          WHERE ltrim(trim(coalesce(ps.file_url, '')), '/') = storage.objects.name
            AND (
              ((SELECT public.is_student()) AND ps.student_id = (SELECT public.current_student_id()))
              OR ((SELECT public.is_faculty()) AND p.faculty_id = (SELECT public.current_faculty_id()))
              OR (
                (SELECT public.is_hod())
                AND public.hod_matches_branch_year_semester_scope(
                  p.branch, p.branch_id, p.academic_level, p.year, p.semester, false, false
                )
              )
            )
        )
      )

      -- Assignment submissions: owning faculty, own student, scoped HOD
      OR (
        name LIKE 'assignment-submissions/%'
        AND EXISTS (
          SELECT 1 FROM public.assignment_submissions sub
          JOIN public.assignments a ON a.id = sub.assignment_id
          WHERE ltrim(trim(coalesce(sub.file_url, '')), '/') = storage.objects.name
            AND (
              ((SELECT public.is_student()) AND sub.student_id = (SELECT public.current_student_id()))
              OR ((SELECT public.is_faculty()) AND a.faculty_id = (SELECT public.current_faculty_id()))
              OR (
                (SELECT public.is_hod())
                AND public.hod_matches_branch_year_semester_scope(
                  a.branch, a.branch_id, a.academic_level, a.year, a.semester, false, false
                )
              )
            )
        )
      )

      -- Faculty-uploaded assignments: owning faculty, scoped HOD, eligible student
      OR (
        name LIKE 'assignments/%'
        AND EXISTS (
          SELECT 1 FROM public.assignments a
          WHERE ltrim(trim(coalesce(a.file_url, '')), '/') = storage.objects.name
            AND (
              ((SELECT public.is_faculty()) AND a.faculty_id = (SELECT public.current_faculty_id()))
              OR (
                (SELECT public.is_hod())
                AND public.hod_matches_branch_year_semester_scope(
                  a.branch, a.branch_id, a.academic_level, a.year, a.semester, false, false
                )
              )
              OR (
                (SELECT public.is_student())
                AND (SELECT public.student_matches_class(
                  a.branch, a.branch_id, a.academic_level, a.semester, a.class_name, a.year
                ))
              )
            )
        )
      )

      -- Faculty-uploaded notes: owning faculty, scoped HOD, eligible student
      OR (
        name LIKE 'notes/%'
        AND EXISTS (
          SELECT 1 FROM public.notes n
          WHERE ltrim(trim(coalesce(n.file_url, '')), '/') = storage.objects.name
            AND (
              ((SELECT public.is_faculty()) AND n.faculty_id = (SELECT public.current_faculty_id()))
              OR (
                (SELECT public.is_hod())
                AND public.hod_matches_branch_year_semester_scope(
                  n.branch, n.branch_id, n.academic_level, n.year, n.semester, false, false
                )
              )
              OR (
                (SELECT public.is_student())
                AND (SELECT public.student_matches_class(
                  n.branch, n.branch_id, n.academic_level, n.semester, n.class_name, n.year
                ))
              )
            )
        )
      )

      -- Course files: owning faculty, scoped HOD
      OR (
        name LIKE 'course-files/%'
        AND EXISTS (
          SELECT 1 FROM public.course_files cf
          WHERE ltrim(trim(coalesce(cf.file_url, '')), '/') = storage.objects.name
            AND (
              ((SELECT public.is_faculty()) AND cf.faculty_id = (SELECT public.current_faculty_id()))
              OR (
                (SELECT public.is_hod())
                AND public.hod_matches_branch_year_semester_scope(
                  NULL, cf.branch_id, cf.academic_level, NULL, cf.semester, false, false
                )
              )
            )
        )
      )

      -- Report templates/formats: HOD & Faculty read
      OR (
        name LIKE 'report-formats/%'
        AND ((SELECT public.is_hod()) OR (SELECT public.is_faculty()))
      )

      -- Event photos: scoped HOD & eligible students (Admin covered above)
      OR (
        name LIKE 'activity-photos/%'
        AND EXISTS (
          SELECT 1 FROM public.activities act
          WHERE storage.objects.name = ANY (
            SELECT ltrim(trim(u), '/') FROM unnest(coalesce(act.photo_urls, '{}'::text[])) AS u
          )
          AND (
            (
              (SELECT public.is_hod())
              AND public.hod_can_access_event_scope(
                act.target_branch, act.branch_id, act.academic_level,
                act.target_year, act.target_semester, false
              )
            )
            OR (
              (SELECT public.is_student())
              AND public.student_eligible_for_event(act.id)
            )
          )
        )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 3. Multi-Semester Helper & Explicit 'ACTIVE' Student Allowlist (P1-05)
--    Rejects INACTIVE / DISABLED / SUSPENDED / ARCHIVED; NULL treated as ACTIVE.
--    Also aligns DB multi-semester CSV matching ('1,2') with StudentEventsPage.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.event_target_semester_matches(
  p_target_semester text,
  p_student_semester text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_clean_target text := NULLIF(trim(coalesce(p_target_semester, '')), '');
  v_student_sem integer := public.parse_semester_number(p_student_semester);
  v_has_token boolean := false;
  v_tok text;
  v_tok_sem integer;
BEGIN
  IF v_clean_target IS NULL THEN
    RETURN true;
  END IF;
  IF v_student_sem IS NULL THEN
    RETURN false;
  END IF;

  FOR v_tok IN SELECT trim(t) FROM regexp_split_to_table(v_clean_target, ',') AS t LOOP
    IF v_tok <> '' THEN
      v_has_token := true;
      v_tok_sem := public.parse_semester_number(v_tok);
      IF v_tok_sem IS NOT NULL AND v_tok_sem = v_student_sem THEN
        RETURN true;
      END IF;
    END IF;
  END LOOP;

  IF NOT v_has_token THEN
    RETURN false;
  END IF;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.event_target_semester_matches(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.event_target_semester_matches(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.student_eligible_for_event(p_activity_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (SELECT public.is_student()) AND EXISTS (
    SELECT 1
    FROM public.activities a
    JOIN public.students st ON st.id = (SELECT public.current_student_id())
    WHERE a.id = p_activity_id
      AND a.event_status IN ('Published','Completed')
      AND COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
      AND (
        (
          a.branch_id IS NULL
          AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
          AND (
            a.academic_level IS NULL
            OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
          )
        )
        OR (
          a.branch_id IS NOT NULL
          AND st.branch_id IS NOT NULL
          AND a.branch_id = st.branch_id
          AND (
            a.academic_level IS NULL
            OR st.academic_level IS NULL
            OR upper(trim(a.academic_level)) = upper(trim(st.academic_level))
          )
        )
        OR (
          (a.branch_id IS NULL OR st.branch_id IS NULL)
          AND a.academic_level IS NOT NULL
          AND st.academic_level IS NOT NULL
          AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
          AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
          AND lower(trim(a.target_branch)) = lower(trim(st.branch))
        )
      )
      AND public.event_target_year_matches(a.target_year, st.year)
      AND public.event_target_semester_matches(a.target_semester, st.semester)
      AND (
        NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL
        OR lower(trim(a.target_class)) = lower(trim(st.class_name))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.count_eligible_students_for_event(p_activity_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::integer
  FROM public.activities a
  JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
  WHERE a.id = p_activity_id
    AND (
      (
        a.branch_id IS NULL
        AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
        AND (
          a.academic_level IS NULL
          OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
        )
      )
      OR (
        a.branch_id IS NOT NULL
        AND st.branch_id IS NOT NULL
        AND a.branch_id = st.branch_id
        AND (
          a.academic_level IS NULL
          OR st.academic_level IS NULL
          OR upper(trim(a.academic_level)) = upper(trim(st.academic_level))
        )
      )
      OR (
        (a.branch_id IS NULL OR st.branch_id IS NULL)
        AND a.academic_level IS NOT NULL
        AND st.academic_level IS NOT NULL
        AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
        AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
        AND lower(trim(a.target_branch)) = lower(trim(st.branch))
      )
    )
    AND public.event_target_year_matches(a.target_year, st.year)
    AND public.event_target_semester_matches(a.target_semester, st.semester)
    AND (
      NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL
      OR lower(trim(a.target_class)) = lower(trim(st.class_name))
    );
$$;

CREATE OR REPLACE FUNCTION public.get_event_student_report(
  p_activity_id uuid,
  p_branch_id uuid DEFAULT NULL,
  p_year text DEFAULT NULL,
  p_semester text DEFAULT NULL,
  p_class_name text DEFAULT NULL,
  p_feedback_status text DEFAULT NULL,
  p_attendance_status text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(coalesce(p_limit, 50), 200));
  v_offset integer := GREATEST(0, coalesce(p_offset, 0));
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, false) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  WITH eligible_students AS (
    SELECT st.id, st.roll_no, st.name, st.branch_id, st.branch, st.academic_level, st.year, st.semester, st.class_name
    FROM public.activities a
    JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
    WHERE a.id = p_activity_id
      AND (
        (
          a.branch_id IS NULL AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
          AND (a.academic_level IS NULL OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))))
        )
        OR (
          a.branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND a.branch_id = st.branch_id
          AND (a.academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
        )
        OR (
          (a.branch_id IS NULL OR st.branch_id IS NULL)
          AND a.academic_level IS NOT NULL AND st.academic_level IS NOT NULL
          AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
          AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
          AND lower(trim(a.target_branch)) = lower(trim(st.branch))
        )
      )
      AND public.event_target_year_matches(a.target_year, st.year)
      AND public.event_target_semester_matches(a.target_semester, st.semester)
      AND (NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))
      AND (
        (SELECT public.is_admin())
        OR public.hod_can_access_event_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false)
      )
      AND (p_branch_id IS NULL OR st.branch_id = p_branch_id)
      AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR public.event_target_year_matches(p_year, st.year))
      AND (NULLIF(trim(coalesce(p_semester, '')), '') IS NULL OR public.parse_semester_number(st.semester) = public.parse_semester_number(p_semester))
      AND (NULLIF(trim(coalesce(p_class_name, '')), '') IS NULL OR lower(trim(st.class_name)) = lower(trim(p_class_name)))
  ),
  latest_fb AS (
    SELECT DISTINCT ON (r.student_id)
      r.student_id, r.id AS response_id, r.submitted_at, r.attendance_sync_status
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  ),
  combined AS (
    SELECT
      es.id AS student_id,
      es.roll_no,
      es.name,
      es.branch,
      es.branch_id,
      es.academic_level,
      es.year,
      es.semester,
      es.class_name,
      CASE
        WHEN lf.response_id IS NOT NULL THEN 'SUBMITTED'
        WHEN leg.id IS NOT NULL THEN 'SUBMITTED_LEGACY'
        ELSE 'PENDING'
      END AS feedback_status,
      coalesce(lf.submitted_at, leg.submitted_at) AS feedback_submitted_at,
      lf.response_id,
      lf.attendance_sync_status,
      CASE
        WHEN ea.id IS NULL THEN 'NOT_RECORDED'
        WHEN ea.verification_status = 'VERIFIED' THEN 'VERIFIED'
        ELSE 'RECORDED_UNVERIFIED'
      END AS attendance_status,
      ea.verification_method,
      ea.recorded_at AS attendance_recorded_at,
      ea.verified_at AS attendance_verified_at
    FROM eligible_students es
    LEFT JOIN latest_fb lf ON lf.student_id = es.id
    LEFT JOIN public.event_feedback leg ON leg.activity_id = p_activity_id AND leg.student_id = es.id
    LEFT JOIN public.event_attendance ea ON ea.activity_id = p_activity_id AND ea.student_id = es.id
  ),
  filtered AS (
    SELECT * FROM combined c
    WHERE (NULLIF(upper(trim(coalesce(p_feedback_status, ''))), '') IS NULL OR c.feedback_status = upper(trim(p_feedback_status)))
      AND (NULLIF(upper(trim(coalesce(p_attendance_status, ''))), '') IS NULL OR c.attendance_status = upper(trim(p_attendance_status)))
  )
  SELECT count(*)::integer INTO v_total FROM filtered;

  WITH eligible_students AS (
    SELECT st.id, st.roll_no, st.name, st.branch_id, st.branch, st.academic_level, st.year, st.semester, st.class_name
    FROM public.activities a
    JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
    WHERE a.id = p_activity_id
      AND (
        (
          a.branch_id IS NULL AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
          AND (a.academic_level IS NULL OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))))
        )
        OR (
          a.branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND a.branch_id = st.branch_id
          AND (a.academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
        )
        OR (
          (a.branch_id IS NULL OR st.branch_id IS NULL)
          AND a.academic_level IS NOT NULL AND st.academic_level IS NOT NULL
          AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
          AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
          AND lower(trim(a.target_branch)) = lower(trim(st.branch))
        )
      )
      AND public.event_target_year_matches(a.target_year, st.year)
      AND public.event_target_semester_matches(a.target_semester, st.semester)
      AND (NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))
      AND (
        (SELECT public.is_admin())
        OR public.hod_can_access_event_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false)
      )
      AND (p_branch_id IS NULL OR st.branch_id = p_branch_id)
      AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR public.event_target_year_matches(p_year, st.year))
      AND (NULLIF(trim(coalesce(p_semester, '')), '') IS NULL OR public.parse_semester_number(st.semester) = public.parse_semester_number(p_semester))
      AND (NULLIF(trim(coalesce(p_class_name, '')), '') IS NULL OR lower(trim(st.class_name)) = lower(trim(p_class_name)))
  ),
  latest_fb AS (
    SELECT DISTINCT ON (r.student_id)
      r.student_id, r.id AS response_id, r.submitted_at, r.attendance_sync_status
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  ),
  combined AS (
    SELECT
      es.id AS student_id,
      es.roll_no,
      es.name,
      es.branch,
      es.branch_id,
      es.academic_level,
      es.year,
      es.semester,
      es.class_name,
      CASE
        WHEN lf.response_id IS NOT NULL THEN 'SUBMITTED'
        WHEN leg.id IS NOT NULL THEN 'SUBMITTED_LEGACY'
        ELSE 'PENDING'
      END AS feedback_status,
      coalesce(lf.submitted_at, leg.submitted_at) AS feedback_submitted_at,
      lf.response_id,
      lf.attendance_sync_status,
      CASE
        WHEN ea.id IS NULL THEN 'NOT_RECORDED'
        WHEN ea.verification_status = 'VERIFIED' THEN 'VERIFIED'
        ELSE 'RECORDED_UNVERIFIED'
      END AS attendance_status,
      ea.verification_method,
      ea.recorded_at AS attendance_recorded_at,
      ea.verified_at AS attendance_verified_at
    FROM eligible_students es
    LEFT JOIN latest_fb lf ON lf.student_id = es.id
    LEFT JOIN public.event_feedback leg ON leg.activity_id = p_activity_id AND leg.student_id = es.id
    LEFT JOIN public.event_attendance ea ON ea.activity_id = p_activity_id AND ea.student_id = es.id
  ),
  filtered AS (
    SELECT * FROM combined c
    WHERE (NULLIF(upper(trim(coalesce(p_feedback_status, ''))), '') IS NULL OR c.feedback_status = upper(trim(p_feedback_status)))
      AND (NULLIF(upper(trim(coalesce(p_attendance_status, ''))), '') IS NULL OR c.attendance_status = upper(trim(p_attendance_status)))
    ORDER BY c.roll_no ASC, c.name ASC
    LIMIT v_limit OFFSET v_offset
  )
  SELECT coalesce(jsonb_agg(to_jsonb(filtered)), '[]'::jsonb) INTO v_rows FROM filtered;

  RETURN jsonb_build_object(
    'total_count', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'rows', v_rows
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_verify_event_attendance(
  p_activity_id uuid,
  p_student_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev public.activities%rowtype;
  v_sid uuid;
  v_st public.students%rowtype;
  v_count integer := 0;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may verify attendance.' USING ERRCODE = '42501';
  END IF;
  IF p_student_ids IS NULL OR array_length(p_student_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'verified_count', 0);
  END IF;

  SELECT * INTO v_ev FROM public.activities WHERE id = p_activity_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found.';
  END IF;

  FOREACH v_sid IN ARRAY p_student_ids LOOP
    SELECT * INTO v_st FROM public.students WHERE id = v_sid;
    IF NOT FOUND OR COALESCE(upper(trim(v_st.status)), 'ACTIVE') <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Student % not found or not active.', v_sid USING ERRCODE = '42501';
    END IF;
    IF NOT public.hod_can_access_event_scope(v_st.branch, v_st.branch_id, v_st.academic_level, v_st.year, v_st.semester, false) THEN
      RAISE EXCEPTION 'Student % is outside your authorized branch/academic scope.', v_sid USING ERRCODE = '42501';
    END IF;
    IF NOT (
      (
        (v_ev.branch_id IS NULL AND NULLIF(trim(coalesce(v_ev.target_branch, '')), '') IS NULL
          AND (v_ev.academic_level IS NULL OR (v_st.academic_level IS NOT NULL AND upper(trim(v_ev.academic_level)) = upper(trim(v_st.academic_level)))))
        OR (v_ev.branch_id IS NOT NULL AND v_st.branch_id IS NOT NULL AND v_ev.branch_id = v_st.branch_id
          AND (v_ev.academic_level IS NULL OR v_st.academic_level IS NULL OR upper(trim(v_ev.academic_level)) = upper(trim(v_st.academic_level))))
        OR ((v_ev.branch_id IS NULL OR v_st.branch_id IS NULL) AND v_ev.academic_level IS NOT NULL AND v_st.academic_level IS NOT NULL
          AND upper(trim(v_ev.academic_level)) = upper(trim(v_st.academic_level))
          AND NULLIF(trim(coalesce(v_ev.target_branch, '')), '') IS NOT NULL
          AND lower(trim(v_ev.target_branch)) = lower(trim(v_st.branch)))
      )
      AND public.event_target_year_matches(v_ev.target_year, v_st.year)
      AND public.event_target_semester_matches(v_ev.target_semester, v_st.semester)
      AND (NULLIF(trim(coalesce(v_ev.target_class, '')), '') IS NULL
        OR lower(trim(v_ev.target_class)) = lower(trim(v_st.class_name)))
    ) THEN
      RAISE EXCEPTION 'Student % is not eligible for this event.', v_sid USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.event_attendance (
      activity_id, student_id, status, verification_status, verification_method,
      verified_by, verified_at, recorded_at
    ) VALUES (
      p_activity_id, v_sid, 'PRESENT', 'VERIFIED', 'HOD_MANUAL',
      auth.uid(), timezone('utc'::text, now()), timezone('utc'::text, now())
    )
    ON CONFLICT (activity_id, student_id) DO UPDATE SET
      verification_status = 'VERIFIED',
      verification_method = 'HOD_MANUAL',
      verified_by = auth.uid(),
      verified_at = timezone('utc'::text, now());
    v_count := v_count + 1;
  END LOOP;

  PERFORM public.log_event_audit(
    p_activity_id, 'ATTENDANCE_MANUALLY_VERIFIED', 'activities', p_activity_id,
    jsonb_build_object('verified_count', v_count)
  );
  RETURN jsonb_build_object('ok', true, 'verified_count', v_count);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Tighten Question Bank Student Policies to Explicit 'ACTIVE' Allowlist
-- ----------------------------------------------------------------------------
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
        AND COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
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
            AND COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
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

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only)
-- 1. Restore storage_role_select from live pg_policies snapshot (or 023:315).
-- 2. Restore 055/056 definitions of student_eligible_for_event,
--    count_eligible_students_for_event, get_event_student_report, and
--    hod_verify_event_attendance (`<> 'INACTIVE'`).
-- 3. Drop campus_settings_select_active_users and event_target_semester_matches
--    (AFTER restoring the 4 functions above).
-- 4. Restore 053 student_select_assigned_question_banks & storage_question_banks_select
--    and prior 016 policies (storage_admin_all, hod_branch_students/theory_*)
--    ONLY if required from live snapshot.
-- 5. NOTIFY pgrst, 'reload schema';
-- ============================================================================
