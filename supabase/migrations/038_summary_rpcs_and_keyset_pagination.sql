-- ============================================================================
-- E-INSTITUTE: PHASE C — SERVER-SIDE SUMMARY RPCs & KEYSET CURSOR PAGINATION
-- Migration: 038_summary_rpcs_and_keyset_pagination.sql
-- Date: 2026-12-16
-- Classification: REQUIRED for 500+ concurrent user scalability
-- Prerequisite: 037_rls_initplan_indexes_and_trigger_fastpath.sql
-- Safe to re-run: Yes (fully idempotent CREATE OR REPLACE FUNCTION)
-- Description:
--   Eliminates browser full-table downloads & O(N) client-side aggregations by
--   moving summary rollups to PostgreSQL and enabling O(1) indexed keyset
--   cursor pagination:
--     1. public.get_my_access_state()         — 1-trip AuthContext hydration
--     2. public.get_student_attendance_summary() — student attendance KPIs
--     3. public.get_admin_dashboard_summary()  — 1-trip Admin KPIs & wing rollup
--     4. public.get_hod_dashboard_metrics()    — branch-isolated HOD metrics
--     5. public.get_faculty_defaulter_tally()  — faculty-scoped student tally
--     6. public.get_sessions_keyset_page()     — keyset cursor pagination
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Single-Round-Trip AuthContext State Hydration
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_access_state()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_role text := NULL;
  v_prof_status text := 'ACTIVE';
  v_must_change boolean := false;
  v_prof_email text := '';
  v_disabled boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('role', NULL, 'disabled', false, 'must_change_password', false);
  END IF;

  SELECT
    NULLIF(upper(trim(coalesce(p.role, ''))), ''),
    upper(trim(coalesce(p.account_status, 'ACTIVE'))),
    coalesce(p.must_change_password, false),
    lower(trim(coalesce(p.email, '')))
  INTO v_role, v_prof_status, v_must_change, v_prof_email
  FROM public.profiles p
  WHERE p.id = v_uid
  LIMIT 1;

  IF v_role IS NULL THEN
    RETURN jsonb_build_object('role', NULL, 'disabled', false, 'must_change_password', false);
  END IF;

  IF v_email = '' THEN
    v_email := v_prof_email;
  END IF;

  IF v_prof_status IN ('DISABLED', 'INACTIVE') THEN
    v_disabled := true;
  ELSIF v_role = 'HOD' AND EXISTS (
    SELECT 1 FROM public.hods h
    WHERE (h.user_id = v_uid OR (v_email <> '' AND lower(trim(h.email)) = v_email))
      AND upper(trim(coalesce(h.account_status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE')
  ) THEN
    v_disabled := true;
  ELSIF v_role IN ('FACULTY', 'LAB_ASSISTANT') AND EXISTS (
    SELECT 1 FROM public.faculty f
    WHERE (f.id = v_uid OR (v_email <> '' AND lower(trim(f.email)) = v_email))
      AND upper(trim(coalesce(f.account_status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE')
  ) THEN
    v_disabled := true;
  ELSIF v_role = 'STUDENT' AND EXISTS (
    SELECT 1 FROM public.students st
    WHERE (
      st.user_id = v_uid
      OR (st.user_id IS NULL AND v_email <> '' AND lower(trim(st.email)) = v_email)
    )
      AND upper(trim(coalesce(st.status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE')
  ) THEN
    v_disabled := true;
  END IF;

  RETURN jsonb_build_object(
    'role', v_role,
    'disabled', v_disabled,
    'must_change_password', v_must_change
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_access_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_access_state() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Student Dashboard Attendance Summary (Replaces 5,000-row download)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_student_attendance_summary()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_student_id uuid := (SELECT public.current_student_id());
  v_total bigint := 0;
  v_present bigint := 0;
  v_absent bigint := 0;
  v_pct numeric(5,1) := 100.0;
  v_subjects jsonb := '[]'::jsonb;
BEGIN
  IF NOT (SELECT public.is_student()) OR v_student_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Active student account required.';
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE r.status = 'PRESENT'),
    count(*) FILTER (WHERE r.status <> 'PRESENT')
  INTO v_total, v_present, v_absent
  FROM public.theory_attendance_records r
  WHERE r.student_id = v_student_id;

  IF v_total > 0 THEN
    v_pct := round((v_present::numeric / v_total::numeric) * 100.0, 1);
  END IF;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY row_obj->>'subject_name'), '[]'::jsonb)
  INTO v_subjects
  FROM (
    SELECT jsonb_build_object(
      'subject_name', coalesce(nullif(trim(s.subject_name), ''), 'Unspecified'),
      'total', count(*),
      'present', count(*) FILTER (WHERE r.status = 'PRESENT'),
      'absent', count(*) FILTER (WHERE r.status <> 'PRESENT')
    ) AS row_obj
    FROM public.theory_attendance_records r
    JOIN public.theory_attendance_sessions s ON s.id = r.session_id
    WHERE r.student_id = v_student_id
    GROUP BY coalesce(nullif(trim(s.subject_name), ''), 'Unspecified')
  ) t;

  RETURN jsonb_build_object(
    'student_id', v_student_id,
    'total_records', v_total,
    'present_count', v_present,
    'absent_count', v_absent,
    'attendance_percentage', v_pct,
    'subject_breakdown', v_subjects
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_attendance_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_attendance_summary() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Admin Dashboard Institute Summary (Single Round-Trip KPIs + Branch Matrix)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_dashboard_summary(
  p_today date DEFAULT CURRENT_DATE,
  p_weekday text DEFAULT NULL,
  p_now_hhmm text DEFAULT '12:00'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_today date := coalesce(p_today, CURRENT_DATE);
  v_weekday text := lower(trim(coalesce(p_weekday, to_char(v_today, 'FMDay'))));
  v_now text := left(trim(coalesce(p_now_hhmm, '12:00')), 5);

  v_total_branches bigint := 0;
  v_dip_branches bigint := 0;
  v_deg_branches bigint := 0;
  v_total_students bigint := 0;
  v_dip_students bigint := 0;
  v_deg_students bigint := 0;
  v_unassigned_students bigint := 0;
  v_total_faculty bigint := 0;
  v_total_hods bigint := 0;
  v_active_hods bigint := 0;
  v_disabled_hods bigint := 0;
  v_unassigned_branches bigint := 0;

  v_today_theory_logged bigint := 0;
  v_today_practical bigint := 0;
  v_today_tt_unlogged bigint := 0;
  v_today_theory_total bigint := 0;
  v_today_total_lectures bigint := 0;
  v_ongoing bigint := 0;
  v_upcoming bigint := 0;

  v_branch_counts jsonb := '[]'::jsonb;
  v_has_fb boolean := to_regclass('public.faculty_branches') IS NOT NULL;
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Unauthorized: Active administrator required.';
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE b.academic_level = 'DIPLOMA'),
    count(*) FILTER (WHERE b.academic_level = 'DEGREE')
  INTO v_total_branches, v_dip_branches, v_deg_branches
  FROM public.branches b;

  WITH unique_named AS (
    SELECT lower(trim(branch_name)) AS nm, max(academic_level) AS lvl
    FROM public.branches
    WHERE upper(trim(coalesce(status, 'ACTIVE'))) = 'ACTIVE'
    GROUP BY lower(trim(branch_name))
    HAVING count(*) = 1
  ),
  stu_resolved AS (
    SELECT
      st.id,
      coalesce(
        nullif(upper(trim(coalesce(st.academic_level, ''))), ''),
        b_id.academic_level,
        un.lvl,
        'UNASSIGNED'
      ) AS lvl
    FROM public.students st
    LEFT JOIN public.branches b_id ON b_id.id = st.branch_id
    LEFT JOIN unique_named un ON st.branch_id IS NULL AND un.nm = lower(trim(coalesce(st.branch, '')))
  )
  SELECT
    count(*),
    count(*) FILTER (WHERE lvl = 'DIPLOMA'),
    count(*) FILTER (WHERE lvl = 'DEGREE'),
    count(*) FILTER (WHERE lvl NOT IN ('DIPLOMA', 'DEGREE'))
  INTO v_total_students, v_dip_students, v_deg_students, v_unassigned_students
  FROM stu_resolved;

  SELECT count(*) INTO v_total_faculty FROM public.faculty;

  SELECT
    count(*),
    count(*) FILTER (WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'),
    count(*) FILTER (WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'DISABLED')
  INTO v_total_hods, v_active_hods, v_disabled_hods
  FROM public.hods h;

  SELECT count(*)
  INTO v_unassigned_branches
  FROM public.branches b
  WHERE upper(trim(coalesce(b.status, 'ACTIVE'))) = 'ACTIVE'
    AND NOT EXISTS (
      SELECT 1 FROM public.hods h
      WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
        AND (
          h.branch_id = b.id
          OR (
            h.branch_id IS NULL
            AND lower(trim(coalesce(h.department, ''))) = lower(trim(b.branch_name))
            AND (h.academic_level IS NULL OR upper(trim(h.academic_level)) = b.academic_level)
          )
        )
    );

  SELECT
    count(*),
    count(*) FILTER (
      WHERE left(coalesce(s.start_time::text, ''), 5) <= v_now
        AND left(coalesce(s.end_time::text, ''), 5) >= v_now
    ),
    count(*) FILTER (
      WHERE left(coalesce(s.start_time::text, ''), 5) > v_now
    )
  INTO v_today_theory_logged, v_ongoing, v_upcoming
  FROM public.theory_attendance_sessions s
  WHERE s.lecture_date = v_today
    AND upper(trim(coalesce(s.session_status, 'CONDUCTED'))) <> 'CANCELLED';

  -- Add future scheduled dates (> v_today)
  SELECT v_upcoming + count(*)
  INTO v_upcoming
  FROM public.theory_attendance_sessions s
  WHERE s.lecture_date > v_today
    AND upper(trim(coalesce(s.session_status, 'CONDUCTED'))) <> 'CANCELLED';

  SELECT count(*)
  INTO v_today_practical
  FROM public.practicals p
  WHERE p.practical_date = v_today
    AND upper(trim(coalesce(p.session_status, 'CONDUCTED'))) <> 'CANCELLED';

  SELECT v_upcoming + count(*)
  INTO v_upcoming
  FROM public.practicals p
  WHERE p.practical_date > v_today
    AND upper(trim(coalesce(p.session_status, 'CONDUCTED'))) <> 'CANCELLED';

  -- Today's unlogged timetables matching exact weekday
  WITH unlogged_tt AS (
    SELECT t.id, left(coalesce(t.start_time::text, ''), 5) AS st, left(coalesce(t.end_time::text, ''), 5) AS et
    FROM public.timetables t
    WHERE lower(trim(coalesce(t.day_of_week, ''))) = v_weekday
      AND NOT EXISTS (
        SELECT 1 FROM public.theory_attendance_sessions s
        WHERE s.lecture_date = v_today
          AND lower(trim(s.subject_name)) = lower(trim(t.subject_name))
          AND lower(trim(s.class_name)) = lower(trim(t.class_name))
          AND lower(trim(s.branch)) = lower(trim(t.branch))
      )
  )
  SELECT
    count(*),
    v_ongoing + count(*) FILTER (WHERE st <= v_now AND et >= v_now),
    v_upcoming + count(*) FILTER (WHERE st > v_now)
  INTO v_today_tt_unlogged, v_ongoing, v_upcoming
  FROM unlogged_tt;

  v_today_theory_total := v_today_theory_logged + v_today_tt_unlogged;
  v_today_total_lectures := v_today_theory_total + v_today_practical;

  IF v_has_fb THEN
    EXECUTE $sql$
      WITH unique_named AS (
        SELECT id, lower(trim(branch_name)) AS nm
        FROM public.branches b1
        WHERE upper(trim(coalesce(b1.status, 'ACTIVE'))) = 'ACTIVE'
          AND (SELECT count(*) FROM public.branches b2 WHERE lower(trim(b2.branch_name)) = lower(trim(b1.branch_name)) AND upper(trim(coalesce(b2.status, 'ACTIVE'))) = 'ACTIVE') = 1
      ),
      fac_links AS (
        SELECT fb.faculty_id, fb.branch_id
        FROM public.faculty_branches fb
        UNION
        SELECT f.id AS faculty_id, COALESCE(f.branch_id, un.id) AS branch_id
        FROM public.faculty f
        LEFT JOIN unique_named un ON f.branch_id IS NULL AND un.nm = lower(trim(coalesce(f.department, '')))
        WHERE COALESCE(f.branch_id, un.id) IS NOT NULL
      ),
      fac_agg AS (
        SELECT branch_id, count(DISTINCT faculty_id) AS cnt FROM fac_links GROUP BY branch_id
      ),
      stu_agg AS (
        SELECT COALESCE(st.branch_id, b_lvl.id, un.id) AS branch_id, count(*) AS cnt
        FROM public.students st
        LEFT JOIN public.branches b_lvl
          ON st.branch_id IS NULL
         AND st.academic_level IS NOT NULL
         AND b_lvl.academic_level = upper(trim(st.academic_level))
         AND lower(trim(b_lvl.branch_name)) = lower(trim(coalesce(st.branch, '')))
        LEFT JOIN unique_named un
          ON st.branch_id IS NULL AND st.academic_level IS NULL AND un.nm = lower(trim(coalesce(st.branch, '')))
        WHERE COALESCE(st.branch_id, b_lvl.id, un.id) IS NOT NULL
        GROUP BY 1
      ),
      today_th AS (
        SELECT COALESCE(s.branch_id, b_lvl.id, un.id) AS branch_id, count(*) AS cnt
        FROM public.theory_attendance_sessions s
        LEFT JOIN public.branches b_lvl
          ON s.branch_id IS NULL AND s.academic_level IS NOT NULL
         AND b_lvl.academic_level = upper(trim(s.academic_level))
         AND lower(trim(b_lvl.branch_name)) = lower(trim(coalesce(s.branch, '')))
        LEFT JOIN unique_named un
          ON s.branch_id IS NULL AND s.academic_level IS NULL AND un.nm = lower(trim(coalesce(s.branch, '')))
        WHERE s.lecture_date = $1 AND COALESCE(s.branch_id, b_lvl.id, un.id) IS NOT NULL
        GROUP BY 1
      ),
      today_pr AS (
        SELECT COALESCE(p.branch_id, b_lvl.id, un.id) AS branch_id, count(*) AS cnt
        FROM public.practicals p
        LEFT JOIN public.branches b_lvl
          ON p.branch_id IS NULL AND p.academic_level IS NOT NULL
         AND b_lvl.academic_level = upper(trim(p.academic_level))
         AND lower(trim(b_lvl.branch_name)) = lower(trim(coalesce(p.branch, '')))
        LEFT JOIN unique_named un
          ON p.branch_id IS NULL AND p.academic_level IS NULL AND un.nm = lower(trim(coalesce(p.branch, '')))
        WHERE p.practical_date = $1 AND COALESCE(p.branch_id, b_lvl.id, un.id) IS NOT NULL
        GROUP BY 1
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'branch_id', b.id,
        'fac_count', coalesce(fa.cnt, 0),
        'stu_count', coalesce(sa.cnt, 0),
        'today_sessions', coalesce(tt.cnt, 0) + coalesce(tp.cnt, 0)
      )), '[]'::jsonb)
      FROM public.branches b
      LEFT JOIN fac_agg fa ON fa.branch_id = b.id
      LEFT JOIN stu_agg sa ON sa.branch_id = b.id
      LEFT JOIN today_th tt ON tt.branch_id = b.id
      LEFT JOIN today_pr tp ON tp.branch_id = b.id
    $sql$
    INTO v_branch_counts
    USING v_today;
  ELSE
    WITH unique_named AS (
      SELECT id, lower(trim(branch_name)) AS nm
      FROM public.branches b1
      WHERE upper(trim(coalesce(b1.status, 'ACTIVE'))) = 'ACTIVE'
        AND (SELECT count(*) FROM public.branches b2 WHERE lower(trim(b2.branch_name)) = lower(trim(b1.branch_name)) AND upper(trim(coalesce(b2.status, 'ACTIVE'))) = 'ACTIVE') = 1
    ),
    fac_agg AS (
      SELECT COALESCE(f.branch_id, un.id) AS branch_id, count(DISTINCT f.id) AS cnt
      FROM public.faculty f
      LEFT JOIN unique_named un ON f.branch_id IS NULL AND un.nm = lower(trim(coalesce(f.department, '')))
      WHERE COALESCE(f.branch_id, un.id) IS NOT NULL
      GROUP BY 1
    ),
    stu_agg AS (
      SELECT COALESCE(st.branch_id, un.id) AS branch_id, count(*) AS cnt
      FROM public.students st
      LEFT JOIN unique_named un ON st.branch_id IS NULL AND un.nm = lower(trim(coalesce(st.branch, '')))
      WHERE COALESCE(st.branch_id, un.id) IS NOT NULL
      GROUP BY 1
    ),
    today_th AS (
      SELECT COALESCE(s.branch_id, un.id) AS branch_id, count(*) AS cnt
      FROM public.theory_attendance_sessions s
      LEFT JOIN unique_named un ON s.branch_id IS NULL AND un.nm = lower(trim(coalesce(s.branch, '')))
      WHERE s.lecture_date = v_today AND COALESCE(s.branch_id, un.id) IS NOT NULL
      GROUP BY 1
    ),
    today_pr AS (
      SELECT COALESCE(p.branch_id, un.id) AS branch_id, count(*) AS cnt
      FROM public.practicals p
      LEFT JOIN unique_named un ON p.branch_id IS NULL AND un.nm = lower(trim(coalesce(p.branch, '')))
      WHERE p.practical_date = v_today AND COALESCE(p.branch_id, un.id) IS NOT NULL
      GROUP BY 1
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'branch_id', b.id,
      'fac_count', coalesce(fa.cnt, 0),
      'stu_count', coalesce(sa.cnt, 0),
      'today_sessions', coalesce(tt.cnt, 0) + coalesce(tp.cnt, 0)
    )), '[]'::jsonb)
    INTO v_branch_counts
    FROM public.branches b
    LEFT JOIN fac_agg fa ON fa.branch_id = b.id
    LEFT JOIN stu_agg sa ON sa.branch_id = b.id
    LEFT JOIN today_th tt ON tt.branch_id = b.id
    LEFT JOIN today_pr tp ON tp.branch_id = b.id;
  END IF;

  RETURN jsonb_build_object(
    'metrics', jsonb_build_object(
      'totalBranches', v_total_branches,
      'diplomaBranchesCount', v_dip_branches,
      'degreeBranchesCount', v_deg_branches,
      'totalStudents', v_total_students,
      'diplomaStudents', v_dip_students,
      'degreeStudents', v_deg_students,
      'unassignedLevelStudents', v_unassigned_students,
      'totalFaculty', v_total_faculty,
      'totalHods', v_total_hods,
      'activeHods', v_active_hods,
      'disabledHods', v_disabled_hods,
      'todayTotalLectures', v_today_total_lectures,
      'todayTheoryCount', v_today_theory_total,
      'todayTheoryLogged', v_today_theory_logged,
      'todayPracticalCount', v_today_practical,
      'ongoingSessions', v_ongoing,
      'upcomingSessions', v_upcoming,
      'unassignedBranchesCount', v_unassigned_branches
    ),
    'branch_counts', v_branch_counts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_summary(date, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_summary(date, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Branch-Isolated HOD Analytics Rollup (Eliminates 50k+ cell transfers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_hod_dashboard_metrics(
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_year text DEFAULT NULL,
  p_semester text DEFAULT NULL,
  p_class text DEFAULT NULL,
  p_date_from date DEFAULT NULL,
  p_date_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_is_admin boolean := (SELECT public.is_admin());
  v_is_hod boolean := CASE WHEN v_is_admin THEN false ELSE (SELECT public.is_hod()) END;
  v_scope jsonb;
  v_branch_id uuid := p_branch_id;
  v_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_branch_name text := NULL;

  v_clean_year text := NULLIF(trim(coalesce(p_year, '')), '');
  v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_sem_num integer := NULL;
  v_clean_class text := NULLIF(lower(trim(coalesce(p_class, ''))), '');

  v_total_records bigint := 0;
  v_present_records bigint := 0;
  v_trend jsonb := '[]'::jsonb;
  v_subjects jsonb := '[]'::jsonb;
  v_students jsonb := '[]'::jsonb;
  v_student_subjects jsonb := '[]'::jsonb;
BEGIN
  IF NOT v_is_admin AND NOT v_is_hod THEN
    RAISE EXCEPTION 'Unauthorized: Active Admin or HOD required.';
  END IF;

  IF v_is_hod THEN
    v_scope := (SELECT public.current_hod_scope());
    IF v_scope IS NULL OR coalesce(v_scope->>'account_status', 'DISABLED') = 'DISABLED' THEN
      RAISE EXCEPTION 'Your HOD account is disabled or unassigned.';
    END IF;
    v_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
    v_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
    v_branch_name := NULLIF(trim(coalesce(v_scope->>'department', '')), '');
  ELSIF v_branch_id IS NOT NULL THEN
    SELECT b.academic_level, b.branch_name
    INTO v_level, v_branch_name
    FROM public.branches b WHERE b.id = v_branch_id;
  END IF;

  IF v_clean_sem IS NOT NULL THEN
    v_sem_num := public.parse_semester_number(v_clean_sem);
  END IF;

  WITH hod_scoped_sess AS (
    SELECT
      s.id AS session_id,
      s.lecture_date,
      coalesce(nullif(trim(s.subject_name), ''), 'Unspecified') AS subject_name
    FROM public.theory_attendance_sessions s
    WHERE (
      (v_branch_id IS NOT NULL AND s.branch_id = v_branch_id)
      OR (
        s.branch_id IS NULL
        AND (v_branch_name IS NULL OR lower(trim(s.branch)) = lower(trim(v_branch_name)))
        AND (v_level IS NULL OR s.academic_level IS NULL OR upper(trim(s.academic_level)) = v_level)
      )
      OR (v_branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(s.branch)) = lower(trim(v_branch_name))))
    )
      AND (v_clean_year IS NULL OR lower(trim(s.year)) = lower(v_clean_year))
      AND (v_clean_sem IS NULL OR lower(trim(s.semester)) = lower(v_clean_sem) OR (v_sem_num IS NOT NULL AND public.parse_semester_number(s.semester) = v_sem_num))
      AND (v_clean_class IS NULL OR lower(trim(s.class_name)) = v_clean_class)
      AND (p_date_from IS NULL OR s.lecture_date >= p_date_from)
      AND (p_date_to IS NULL OR s.lecture_date <= p_date_to)
  ),
  scoped_stu AS (
    SELECT st.id
    FROM public.students st
    WHERE (
      (v_branch_id IS NOT NULL AND st.branch_id = v_branch_id)
      OR (
        st.branch_id IS NULL
        AND (v_branch_name IS NULL OR lower(trim(st.branch)) = lower(trim(v_branch_name)))
        AND (v_level IS NULL OR st.academic_level IS NULL OR upper(trim(st.academic_level)) = v_level)
      )
      OR (v_branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(st.branch)) = lower(trim(v_branch_name))))
    )
      AND (v_clean_year IS NULL OR lower(trim(st.year)) = lower(v_clean_year))
      AND (v_clean_sem IS NULL OR lower(trim(st.semester)) = lower(v_clean_sem) OR (v_sem_num IS NOT NULL AND public.parse_semester_number(st.semester) = v_sem_num))
      AND (v_clean_class IS NULL OR lower(trim(st.class_name)) = v_clean_class)
  ),
  raw_rec AS (
    SELECT r.session_id, r.student_id, r.status, ss.lecture_date, ss.subject_name
    FROM public.theory_attendance_records r
    JOIN hod_scoped_sess ss ON ss.session_id = r.session_id
    JOIN scoped_stu st ON st.id = r.student_id
  )
  SELECT
    (SELECT count(*) FROM raw_rec),
    (SELECT count(*) FROM raw_rec WHERE status = 'PRESENT'),
    (
      SELECT coalesce(jsonb_agg(row_t ORDER BY (row_t->>'date') ASC), '[]'::jsonb)
      FROM (
        SELECT jsonb_build_object(
          'date', lecture_date::text,
          'sessions_count', count(DISTINCT session_id),
          'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
          'total_count', count(*)
        ) AS row_t
        FROM raw_rec
        GROUP BY lecture_date
        ORDER BY lecture_date DESC
        LIMIT 12
      ) td
    ),
    (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'subject_name', subject_name,
        'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
        'total_count', count(*)
      )), '[]'::jsonb)
      FROM raw_rec
      GROUP BY lower(trim(subject_name)), subject_name
    ),
    (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'student_id', student_id,
        'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
        'total_count', count(*)
      )), '[]'::jsonb)
      FROM raw_rec
      GROUP BY student_id
    ),
    (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'student_id', student_id,
        'subject_name', subject_name,
        'latest_date', max(lecture_date)::text,
        'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
        'total_count', count(*)
      )), '[]'::jsonb)
      FROM raw_rec
      GROUP BY student_id, lower(trim(subject_name)), subject_name
    )
  INTO v_total_records, v_present_records, v_trend, v_subjects, v_students, v_student_subjects;

  RETURN jsonb_build_object(
    'total_marked_records', v_total_records,
    'total_present_records', v_present_records,
    'attendance_pct', CASE WHEN v_total_records > 0 THEN round((v_present_records::numeric / v_total_records::numeric) * 100.0, 1) ELSE NULL END,
    'trend_points', coalesce(v_trend, '[]'::jsonb),
    'subject_counts', coalesce(v_subjects, '[]'::jsonb),
    'student_counts', coalesce(v_students, '[]'::jsonb),
    'student_subject_counts', coalesce(v_student_subjects, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_hod_dashboard_metrics(uuid, text, text, text, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_hod_dashboard_metrics(uuid, text, text, text, text, date, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Faculty-Scoped Student Attendance Tally (Replaces raw record downloads)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_faculty_defaulter_tally()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_faculty_id uuid := (SELECT public.current_faculty_id());
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF NOT (SELECT public.is_faculty()) OR v_faculty_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Active faculty account required.';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'student_id', r.student_id,
    'present_count', count(*) FILTER (WHERE r.status = 'PRESENT'),
    'total_count', count(*)
  )), '[]'::jsonb)
  INTO v_rows
  FROM public.theory_attendance_records r
  JOIN public.theory_attendance_sessions s ON s.id = r.session_id
  WHERE s.faculty_id = v_faculty_id
  GROUP BY r.student_id;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.get_faculty_defaulter_tally() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_faculty_defaulter_tally() TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Keyset Cursor Pagination RPC (SECURITY INVOKER — Honors All RLS Policies)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_sessions_keyset_page(
  p_kind text,
  p_limit integer DEFAULT 50,
  p_cursor_date text DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_semester text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_search text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
STABLE
SET search_path = public
AS $$
DECLARE
  v_kind text := lower(trim(coalesce(p_kind, '')));
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 50), 1), 200);
  v_fetch integer := v_limit + 1;
  v_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_status text := NULLIF(upper(trim(coalesce(p_status, ''))), '');
  v_search text := NULLIF(trim(coalesce(p_search, '')), '');
  v_cursor_date date := NULL;
  v_cursor_ts timestamptz := NULL;
  v_items jsonb := '[]'::jsonb;
  v_has_more boolean := false;
  v_last_date text := NULL;
  v_last_id uuid := NULL;
BEGIN
  IF v_kind NOT IN ('theory_sessions', 'practicals', 'attendance_corrections', 'practical_attendance') THEN
    RAISE EXCEPTION 'Unsupported keyset resource kind: %', p_kind;
  END IF;

  IF p_cursor_date IS NOT NULL AND trim(p_cursor_date) <> '' THEN
    IF v_kind IN ('theory_sessions', 'practicals') THEN
      v_cursor_date := p_cursor_date::date;
    ELSE
      v_cursor_ts := p_cursor_date::timestamptz;
    END IF;
  END IF;

  IF v_kind = 'theory_sessions' THEN
    WITH page_rows AS (
      SELECT s.*
      FROM public.theory_attendance_sessions s
      WHERE (p_branch_id IS NULL OR s.branch_id = p_branch_id)
        AND (v_level IS NULL OR upper(trim(coalesce(s.academic_level, ''))) = v_level)
        AND (v_sem IS NULL OR lower(trim(s.semester)) = lower(v_sem))
        AND (v_status IS NULL OR upper(trim(coalesce(s.session_status, 'CONDUCTED'))) = v_status)
        AND (v_search IS NULL OR s.subject_name ILIKE ('%' || v_search || '%') OR s.class_name ILIKE ('%' || v_search || '%') OR s.branch ILIKE ('%' || v_search || '%'))
        AND (
          v_cursor_date IS NULL OR p_cursor_id IS NULL
          OR (s.lecture_date, s.id) < (v_cursor_date, p_cursor_id)
        )
      ORDER BY s.lecture_date DESC, s.id DESC
      LIMIT v_fetch
    ),
    trimmed AS (
      SELECT * FROM page_rows ORDER BY lecture_date DESC, id DESC LIMIT v_limit
    )
    SELECT
      (SELECT count(*) > v_limit FROM page_rows),
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.lecture_date DESC, t.id DESC), '[]'::jsonb) FROM trimmed t),
      (SELECT t.lecture_date::text FROM trimmed t ORDER BY t.lecture_date ASC, t.id ASC LIMIT 1),
      (SELECT t.id FROM trimmed t ORDER BY t.lecture_date ASC, t.id ASC LIMIT 1)
    INTO v_has_more, v_items, v_last_date, v_last_id;

  ELSIF v_kind = 'practicals' THEN
    WITH page_rows AS (
      SELECT p.*
      FROM public.practicals p
      WHERE (p_branch_id IS NULL OR p.branch_id = p_branch_id)
        AND (v_level IS NULL OR upper(trim(coalesce(p.academic_level, ''))) = v_level)
        AND (v_sem IS NULL OR lower(trim(p.semester)) = lower(v_sem))
        AND (v_status IS NULL OR upper(trim(coalesce(p.session_status, 'CONDUCTED'))) = v_status)
        AND (v_search IS NULL OR p.subject_name ILIKE ('%' || v_search || '%') OR p.title ILIKE ('%' || v_search || '%') OR p.class_name ILIKE ('%' || v_search || '%'))
        AND (
          v_cursor_date IS NULL OR p_cursor_id IS NULL
          OR (p.practical_date, p.id) < (v_cursor_date, p_cursor_id)
        )
      ORDER BY p.practical_date DESC, p.id DESC
      LIMIT v_fetch
    ),
    trimmed AS (
      SELECT * FROM page_rows ORDER BY practical_date DESC, id DESC LIMIT v_limit
    )
    SELECT
      (SELECT count(*) > v_limit FROM page_rows),
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.practical_date DESC, t.id DESC), '[]'::jsonb) FROM trimmed t),
      (SELECT t.practical_date::text FROM trimmed t ORDER BY t.practical_date ASC, t.id ASC LIMIT 1),
      (SELECT t.id FROM trimmed t ORDER BY t.practical_date ASC, t.id ASC LIMIT 1)
    INTO v_has_more, v_items, v_last_date, v_last_id;

  ELSIF v_kind = 'attendance_corrections' THEN
    WITH page_rows AS (
      SELECT
        r.id,
        r.original_status,
        r.requested_status,
        r.reason,
        r.status,
        r.rejection_remarks,
        r.reviewed_at,
        r.created_at,
        jsonb_build_object('name', f.name, 'department', f.department, 'branch_id', f.branch_id, 'academic_level', f.academic_level) AS faculty,
        jsonb_build_object('roll_no', st.roll_no, 'branch', st.branch, 'branch_id', st.branch_id, 'academic_level', st.academic_level) AS student,
        jsonb_build_object('email', rv.email) AS reviewer,
        jsonb_build_object(
          'year', s.year,
          'branch', s.branch,
          'branch_id', s.branch_id,
          'academic_level', s.academic_level,
          'semester', s.semester,
          'class_name', s.class_name,
          'subject_name', s.subject_name,
          'lecture_date', s.lecture_date,
          'start_time', s.start_time,
          'end_time', s.end_time
        ) AS session
      FROM public.attendance_correction_requests r
      LEFT JOIN public.faculty f ON f.id = r.faculty_id
      LEFT JOIN public.students st ON st.id = r.student_id
      LEFT JOIN public.profiles rv ON rv.id = r.reviewed_by
      LEFT JOIN public.theory_attendance_sessions s ON s.id = r.session_id
      WHERE (v_status IS NULL OR v_status = 'ALL' OR r.status = v_status)
        AND (p_branch_id IS NULL OR s.branch_id = p_branch_id)
        AND (
          v_cursor_ts IS NULL OR p_cursor_id IS NULL
          OR (r.created_at, r.id) < (v_cursor_ts, p_cursor_id)
        )
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT v_fetch
    ),
    trimmed AS (
      SELECT * FROM page_rows ORDER BY created_at DESC, id DESC LIMIT v_limit
    )
    SELECT
      (SELECT count(*) > v_limit FROM page_rows),
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC, t.id DESC), '[]'::jsonb) FROM trimmed t),
      (SELECT t.created_at::text FROM trimmed t ORDER BY t.created_at ASC, t.id ASC LIMIT 1),
      (SELECT t.id FROM trimmed t ORDER BY t.created_at ASC, t.id ASC LIMIT 1)
    INTO v_has_more, v_items, v_last_date, v_last_id;

  ELSIF v_kind = 'practical_attendance' THEN
    WITH page_rows AS (
      SELECT
        pa.id,
        pa.status,
        pa.recorded_at,
        jsonb_build_object(
          'title', p.title,
          'subject_name', p.subject_name,
          'year', p.year,
          'branch', p.branch,
          'branch_id', p.branch_id,
          'academic_level', p.academic_level,
          'semester', p.semester,
          'class_name', p.class_name,
          'practical_date', p.practical_date,
          'practical_time', p.practical_time
        ) AS practical,
        jsonb_build_object('roll_no', st.roll_no, 'name', st.name) AS student
      FROM public.practical_attendance pa
      JOIN public.practicals p ON p.id = pa.practical_id
      JOIN public.students st ON st.id = pa.student_id
      WHERE (p_branch_id IS NULL OR p.branch_id = p_branch_id)
        AND (v_level IS NULL OR upper(trim(coalesce(p.academic_level, ''))) = v_level)
        AND (v_sem IS NULL OR lower(trim(p.semester)) = lower(v_sem))
        AND (
          v_cursor_ts IS NULL OR p_cursor_id IS NULL
          OR (pa.recorded_at, pa.id) < (v_cursor_ts, p_cursor_id)
        )
      ORDER BY pa.recorded_at DESC, pa.id DESC
      LIMIT v_fetch
    ),
    trimmed AS (
      SELECT * FROM page_rows ORDER BY recorded_at DESC, id DESC LIMIT v_limit
    )
    SELECT
      (SELECT count(*) > v_limit FROM page_rows),
      (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.recorded_at DESC, t.id DESC), '[]'::jsonb) FROM trimmed t),
      (SELECT t.recorded_at::text FROM trimmed t ORDER BY t.recorded_at ASC, t.id ASC LIMIT 1),
      (SELECT t.id FROM trimmed t ORDER BY t.recorded_at ASC, t.id ASC LIMIT 1)
    INTO v_has_more, v_items, v_last_date, v_last_id;
  END IF;

  RETURN jsonb_build_object(
    'items', coalesce(v_items, '[]'::jsonb),
    'has_more', coalesce(v_has_more, false),
    'next_cursor', CASE WHEN v_has_more AND v_last_id IS NOT NULL THEN jsonb_build_object('cursor_date', v_last_date, 'cursor_id', v_last_id) ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_sessions_keyset_page(text, integer, text, uuid, uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sessions_keyset_page(text, integer, text, uuid, uuid, text, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- VERIFICATION QUERIES
-- ============================================================================
-- SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--   AND proname IN ('get_my_access_state','get_student_attendance_summary','get_admin_dashboard_summary','get_hod_dashboard_metrics','get_faculty_defaulter_tally','get_sessions_keyset_page');
-- ============================================================================
-- ROLLBACK SQL
-- ============================================================================
-- DROP FUNCTION IF EXISTS public.get_sessions_keyset_page(text, integer, text, uuid, uuid, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.get_faculty_defaulter_tally();
-- DROP FUNCTION IF EXISTS public.get_hod_dashboard_metrics(uuid, text, text, text, text, date, date);
-- DROP FUNCTION IF EXISTS public.get_admin_dashboard_summary(date, text, text);
-- DROP FUNCTION IF EXISTS public.get_student_attendance_summary();
-- DROP FUNCTION IF EXISTS public.get_my_access_state();
