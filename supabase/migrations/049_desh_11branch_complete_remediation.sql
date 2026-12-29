-- ============================================================================
-- E-INSTITUTE: DESH 11-BRANCH COMPLETE ARCHITECTURE & SECURITY REMEDIATION
-- Migration: 049_desh_11branch_complete_remediation.sql
-- Date: 2026-12-29
-- Status: PREPARED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites: 047_desh_department_group_hod.sql + 048_desh_group_backend_remediation.sql
--
-- Authoritative DESH Group Structure (11 independent actual branches):
--   DIPLOMA (5): DIP-COMP, DIP-IF, DIP-AIML, DIP-CIVIL, DIP-MECH
--   DEGREE  (6): DEG-COMP, DEG-CSIOT, DEG-AIML, DEG-EXTC, DEG-MECH, DEG-CIVIL
--   EXCLUDED   : DIP-DESH (separate legacy branch — NEVER resolve DESH -> DIP-DESH)
--   SEMESTERS  : 1 and 2 ONLY (Semesters 3-8 DENIED at DB/RPC/RLS layers)
--
-- Non-Destructive Guarantees:
--   - Additive & backward-compatible; does NOT rewrite migrations 047 or 048.
--   - Zero student/faculty/branch/attendance row deletions or backfills.
--   - Does NOT touch storage.objects (live pg_policies evidence required first).
--   - Does NOT drop broad auth.uid() IS NOT NULL SELECT policies (see 050).
-- ============================================================================

BEGIN;

-- 0. Preflight guard: verify 047 & 048 prerequisites exist
DO $$
BEGIN
  IF to_regclass('public.department_groups') IS NULL
     OR to_regclass('public.department_group_branches') IS NULL
     OR to_regclass('public.hod_department_groups') IS NULL
     OR to_regprocedure('public.current_hod_branches()') IS NULL
     OR to_regprocedure('public.is_hod_group_hod()') IS NULL
     OR to_regprocedure('public.parse_is_first_year(text)') IS NULL
     OR to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply and verify migrations 047 and 048 before running 049.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Expand DESH Group to Exact 11 Approved Branches (5 Diploma + 6 Degree)
--    Fixes latent 047 typo 'DEG-CS-IOT' -> 'DEG-CSIOT' and adds 'DEG-EXTC'.
--    DIP-DESH remains separate, ACTIVE, and ungrouped.
-- ----------------------------------------------------------------------------
UPDATE public.department_groups
SET description = 'First Year (Sem 1-2) department group covering 5 Diploma branches (COMP, IF, AIML, CIVIL, MECH) and 6 Degree branches (COMP, CSIOT, AIML, EXTC, MECH, CIVIL). DIP-DESH excluded.',
    first_year_only = true,
    max_semester = 2,
    status = 'ACTIVE',
    updated_at = timezone('utc'::text, now())
WHERE upper(trim(group_code)) = 'DESH';

DO $$
DECLARE
  v_group_id uuid;
  v_mapped_count integer;
  v_dip_desh_leaked integer;
  v_target record;
BEGIN
  SELECT id INTO v_group_id
  FROM public.department_groups
  WHERE upper(trim(group_code)) = 'DESH'
  LIMIT 1;

  IF v_group_id IS NULL THEN
    RAISE EXCEPTION 'DESH department group row not found.';
  END IF;

  -- Clean any stale extra mappings (safety against non-approved branches like DIP-DESH)
  DELETE FROM public.department_group_branches dgb
  USING public.branches b
  WHERE dgb.group_id = v_group_id
    AND dgb.branch_id = b.id
    AND (b.academic_level, upper(trim(b.branch_code))) NOT IN (
      ('DIPLOMA', 'DIP-COMP'),
      ('DIPLOMA', 'DIP-IF'),
      ('DIPLOMA', 'DIP-AIML'),
      ('DIPLOMA', 'DIP-CIVIL'),
      ('DIPLOMA', 'DIP-MECH'),
      ('DEGREE',  'DEG-COMP'),
      ('DEGREE',  'DEG-CSIOT'),
      ('DEGREE',  'DEG-AIML'),
      ('DEGREE',  'DEG-EXTC'),
      ('DEGREE',  'DEG-MECH'),
      ('DEGREE',  'DEG-CIVIL')
    );

  FOR v_target IN
    SELECT * FROM (VALUES
      ('DIPLOMA', 'DIP-COMP',  1),
      ('DIPLOMA', 'DIP-IF',    2),
      ('DIPLOMA', 'DIP-AIML',  3),
      ('DIPLOMA', 'DIP-CIVIL', 4),
      ('DIPLOMA', 'DIP-MECH',  5),
      ('DEGREE',  'DEG-COMP',  6),
      ('DEGREE',  'DEG-CSIOT', 7),
      ('DEGREE',  'DEG-AIML',  8),
      ('DEGREE',  'DEG-EXTC',  9),
      ('DEGREE',  'DEG-MECH',  10),
      ('DEGREE',  'DEG-CIVIL', 11)
    ) AS t(lvl, code, ord)
  LOOP
    INSERT INTO public.department_group_branches (group_id, branch_id, display_order)
    SELECT v_group_id, b.id, v_target.ord
    FROM public.branches b
    WHERE b.academic_level = v_target.lvl
      AND upper(trim(b.branch_code)) = v_target.code
      AND upper(trim(coalesce(b.status, 'ACTIVE'))) = 'ACTIVE'
    ON CONFLICT (group_id, branch_id) DO UPDATE SET display_order = EXCLUDED.display_order;
  END LOOP;

  SELECT count(*) INTO v_mapped_count
  FROM public.department_group_branches
  WHERE group_id = v_group_id;

  IF v_mapped_count <> 11 THEN
    RAISE EXCEPTION 'DESH 11-branch seed expected exactly 11 active branches (5 DIP + 6 DEG), found %.', v_mapped_count;
  END IF;

  SELECT count(*) INTO v_dip_desh_leaked
  FROM public.department_group_branches dgb
  JOIN public.branches b ON b.id = dgb.branch_id
  WHERE dgb.group_id = v_group_id
    AND upper(trim(b.branch_code)) = 'DIP-DESH';

  IF v_dip_desh_leaked > 0 THEN
    RAISE EXCEPTION 'Security violation: DIP-DESH must NOT be mapped inside DESH Group.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'department_groups_fy_max_sem_check'
      AND conrelid = 'public.department_groups'::regclass
  ) THEN
    ALTER TABLE public.department_groups
      ADD CONSTRAINT department_groups_fy_max_sem_check
      CHECK (NOT first_year_only OR (max_semester IS NOT NULL AND max_semester BETWEEN 1 AND 2));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Fail-Closed Mixed-Group Ordering in hod_matches_branch_semester_scope
--    Replaces 047:394 ORDER BY cb.first_year_only ASC -> DESC (FY lock wins).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hod_matches_branch_semester_scope(
  p_branch text, p_branch_id uuid DEFAULT NULL, p_academic_level text DEFAULT NULL,
  p_semester text DEFAULT NULL, p_allow_null_semester boolean DEFAULT false, p_strict_format boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_cb record;
  v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_sem_num integer;
  v_norm_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_norm_branch text := NULLIF(lower(trim(coalesce(p_branch, ''))), '');
BEGIN
  IF (SELECT public.is_admin()) THEN RETURN true; END IF;
  IF NOT (SELECT public.is_hod()) THEN RETURN false; END IF;
  IF NOT public.hod_matches_branch_scope(p_branch, p_branch_id, p_academic_level) THEN RETURN false; END IF;

  SELECT cb.branch_id, cb.academic_level, cb.first_year_only, cb.max_semester
  INTO v_cb
  FROM public.current_hod_branches() cb
  WHERE (p_branch_id IS NOT NULL AND cb.branch_id = p_branch_id)
     OR (p_branch_id IS NULL AND v_norm_level IS NOT NULL AND cb.academic_level = v_norm_level AND lower(trim(cb.branch_name)) = v_norm_branch)
     OR (p_branch_id IS NULL AND v_norm_level IS NULL AND lower(trim(cb.branch_name)) = v_norm_branch)
  ORDER BY cb.first_year_only DESC, coalesce(cb.max_semester, 8) ASC
  LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_clean_sem IS NULL THEN RETURN p_allow_null_semester; END IF;
  v_sem_num := public.parse_semester_number(v_clean_sem);
  IF v_sem_num IS NULL THEN
    IF v_cb.first_year_only THEN RETURN false; END IF;
    RETURN NOT p_strict_format;
  END IF;
  IF NOT public.is_semester_valid_for_course(v_sem_num, v_cb.academic_level) THEN RETURN false; END IF;
  IF v_cb.first_year_only OR v_cb.max_semester IS NOT NULL THEN
    RETURN v_sem_num BETWEEN 1 AND coalesce(v_cb.max_semester, 2);
  END IF;
  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Fix get_admin_dashboard_summary (038:255-266):
--    Exclude active Group HODs so DESH Group HOD is NEVER counted as DIP-DESH.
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
            AND NOT EXISTS (
              SELECT 1 FROM public.hod_department_groups hdg
              WHERE hdg.hod_id = h.id AND hdg.is_active = true
            )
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

  WITH unlogged_tt AS (
    SELECT t.id, left(coalesce(t.start_time::text, ''), 5) AS st, left(coalesce(t.end_time::text, ''), 5) AS et
    FROM public.timetables t
    WHERE lower(trim(coalesce(t.day_of_week, ''))) = v_weekday
      AND NOT EXISTS (
        SELECT 1 FROM public.theory_attendance_sessions s
        WHERE s.lecture_date = v_today
          AND lower(trim(s.subject_name)) = lower(trim(t.subject_name))
          AND lower(trim(s.class_name)) = lower(trim(t.class_name))
          AND (
            (t.branch_id IS NOT NULL AND s.branch_id = t.branch_id)
            OR (t.branch_id IS NULL AND s.branch_id IS NULL AND lower(trim(s.branch)) = lower(trim(t.branch)))
          )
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
        SELECT fb.faculty_id, fb.branch_id FROM public.faculty_branches fb
        UNION
        SELECT f.id AS faculty_id, COALESCE(f.branch_id, un.id) AS branch_id
        FROM public.faculty f
        LEFT JOIN unique_named un ON f.branch_id IS NULL AND un.nm = lower(trim(coalesce(f.department, '')))
        WHERE COALESCE(f.branch_id, un.id) IS NOT NULL
      ),
      fac_agg AS (SELECT branch_id, count(DISTINCT faculty_id) AS cnt FROM fac_links GROUP BY branch_id),
      stu_agg AS (
        SELECT COALESCE(st.branch_id, b_lvl.id, un.id) AS branch_id, count(*) AS cnt
        FROM public.students st
        LEFT JOIN public.branches b_lvl ON st.branch_id IS NULL AND st.academic_level IS NOT NULL AND b_lvl.academic_level = upper(trim(st.academic_level)) AND lower(trim(b_lvl.branch_name)) = lower(trim(coalesce(st.branch, '')))
        LEFT JOIN unique_named un ON st.branch_id IS NULL AND st.academic_level IS NULL AND un.nm = lower(trim(coalesce(st.branch, '')))
        WHERE COALESCE(st.branch_id, b_lvl.id, un.id) IS NOT NULL
        GROUP BY 1
      ),
      today_th AS (
        SELECT COALESCE(s.branch_id, b_lvl.id, un.id) AS branch_id, count(*) AS cnt
        FROM public.theory_attendance_sessions s
        LEFT JOIN public.branches b_lvl ON s.branch_id IS NULL AND s.academic_level IS NOT NULL AND b_lvl.academic_level = upper(trim(s.academic_level)) AND lower(trim(b_lvl.branch_name)) = lower(trim(coalesce(s.branch, '')))
        LEFT JOIN unique_named un ON s.branch_id IS NULL AND s.academic_level IS NULL AND un.nm = lower(trim(coalesce(s.branch, '')))
        WHERE s.lecture_date = $1 AND COALESCE(s.branch_id, b_lvl.id, un.id) IS NOT NULL
        GROUP BY 1
      ),
      today_pr AS (
        SELECT COALESCE(p.branch_id, b_lvl.id, un.id) AS branch_id, count(*) AS cnt
        FROM public.practicals p
        LEFT JOIN public.branches b_lvl ON p.branch_id IS NULL AND p.academic_level IS NOT NULL AND b_lvl.academic_level = upper(trim(p.academic_level)) AND lower(trim(b_lvl.branch_name)) = lower(trim(coalesce(p.branch, '')))
        LEFT JOIN unique_named un ON p.branch_id IS NULL AND p.academic_level IS NULL AND un.nm = lower(trim(coalesce(p.branch, '')))
        WHERE p.practical_date = $1 AND COALESCE(p.branch_id, b_lvl.id, un.id) IS NOT NULL
        GROUP BY 1
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'branch_id', b.id, 'fac_count', coalesce(fa.cnt, 0), 'stu_count', coalesce(sa.cnt, 0),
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
-- 4. Fix provision_finalize_staff_atomic (039:501) & hod_finalize_staff_account (024:124):
--    Block Group HOD 'DESH' -> DIP-DESH bypass; require explicit branch_id in current_hod_branches().
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.provision_finalize_staff_atomic(
  p_user_id uuid,
  p_name text,
  p_email text,
  p_role text,
  p_department text DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_employee_id text DEFAULT NULL,
  p_account_status text DEFAULT 'ACTIVE',
  p_must_change_password boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_name, ''));
  v_role text := upper(trim(coalesce(p_role, '')));
  v_dept text := nullif(trim(coalesce(p_department, '')), '');
  v_branch_id uuid := p_branch_id;
  v_level text := upper(nullif(trim(coalesce(p_academic_level, '')), ''));
  v_emp text := nullif(trim(coalesce(p_employee_id, '')), '');
  v_status text := upper(trim(coalesce(p_account_status, 'ACTIVE')));
  v_prof_status text;
  v_fac_status text;
  v_is_service boolean := (
    coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
  );
  v_is_admin boolean := false;
  v_is_hod boolean := false;
  v_is_group boolean := false;
  v_caller_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod_dept text;
  v_hod_branch_id uuid;
  v_hod_level text;
  v_branch public.branches%rowtype;
  v_auth_user record;
BEGIN
  IF NOT v_is_service THEN
    v_is_admin := (SELECT public.is_admin());
    v_is_hod := (SELECT public.is_hod());
    IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) OR (NOT v_is_admin AND NOT v_is_hod) THEN
      RAISE EXCEPTION 'Only active HODs or Administrators can provision staff accounts.';
    END IF;
  END IF;

  IF p_user_id IS NULL OR v_email = '' OR length(v_name) < 2 THEN
    RAISE EXCEPTION 'Valid user ID, name, and email are required.';
  END IF;
  IF v_role NOT IN ('FACULTY', 'LAB_ASSISTANT') THEN
    RAISE EXCEPTION 'Invalid staff role %. Expected FACULTY or LAB_ASSISTANT.', v_role;
  END IF;
  IF v_status NOT IN ('ACTIVE', 'INACTIVE', 'DISABLED') THEN
    RAISE EXCEPTION 'Invalid account status %.', v_status;
  END IF;

  v_prof_status := CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVE' ELSE 'DISABLED' END;
  v_fac_status := CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVE' ELSE 'INACTIVE' END;

  PERFORM pg_advisory_xact_lock(hashtext('staff_provision:' || v_email));

  IF NOT v_is_service AND NOT v_is_admin THEN
    v_is_group := (SELECT public.is_hod_group_hod());
    IF v_is_group THEN
      IF v_branch_id IS NULL THEN
        RAISE EXCEPTION 'Explicit target branch ID is required for DESH Group HOD provisioning.' USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = v_branch_id) THEN
        RAISE EXCEPTION 'Access denied: branch is outside your assigned DESH Group.' USING ERRCODE = '42501';
      END IF;
      SELECT * INTO v_branch FROM public.branches WHERE id = v_branch_id AND status = 'ACTIVE';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected branch was not found or is inactive.';
      END IF;
      v_dept := v_branch.branch_name;
      v_level := v_branch.academic_level;
    ELSE
      SELECT
        h.branch_id,
        coalesce(b.academic_level, h.academic_level),
        coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
      INTO v_hod_branch_id, v_hod_level, v_hod_dept
      FROM public.hods h
      LEFT JOIN public.branches b ON b.id = h.branch_id
      LEFT JOIN public.profiles p ON p.id = v_uid
      WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
        AND (
          h.user_id = v_uid
          OR (v_caller_email <> '' AND lower(trim(h.email)) = v_caller_email)
          OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
        )
      LIMIT 1;

      IF v_hod_dept IS NULL OR (upper(trim(v_hod_dept)) = 'DESH' AND v_hod_branch_id IS NULL AND v_hod_level IS NULL) THEN
        RAISE EXCEPTION 'Your HOD profile does not have a valid assigned branch.';
      END IF;
      IF v_dept IS NOT NULL AND lower(v_dept) <> lower(v_hod_dept) THEN
        RAISE EXCEPTION 'Access denied: cannot provision staff for department %.', v_dept;
      END IF;
      IF v_branch_id IS NOT NULL AND v_hod_branch_id IS NOT NULL AND v_branch_id <> v_hod_branch_id THEN
        RAISE EXCEPTION 'Access denied: cross-branch staff provisioning blocked.';
      END IF;
      IF v_branch_id IS NOT NULL AND v_hod_branch_id IS NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = v_branch_id) THEN
          RAISE EXCEPTION 'Access denied: cross-branch staff provisioning blocked.' USING ERRCODE = '42501';
        END IF;
      END IF;

      v_dept := v_hod_dept;
      v_branch_id := coalesce(v_hod_branch_id, v_branch_id);
      v_level := coalesce(v_hod_level, v_level);
    END IF;
  ELSE
    IF v_branch_id IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches WHERE id = v_branch_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected branch was not found.';
      END IF;
      v_dept := coalesce(v_dept, v_branch.branch_name);
      v_level := coalesce(v_level, v_branch.academic_level);
    END IF;
    IF v_dept IS NULL THEN
      RAISE EXCEPTION 'Department or branch is required.';
    END IF;
  END IF;

  SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, last_sign_in_at, created_at
  INTO v_auth_user
  FROM auth.users WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Authentication account was not found for this staff user.'; END IF;
  IF v_auth_user.auth_email <> v_email THEN RAISE EXCEPTION 'Authentication email does not match staff email.'; END IF;

  IF v_auth_user.email_confirmed_at IS NULL THEN
    IF NOT v_is_service AND (
      v_auth_user.last_sign_in_at IS NOT NULL
      OR v_auth_user.created_at < (timezone('utc'::text, now()) - interval '15 minutes')
    ) THEN
      RAISE EXCEPTION 'Cannot confirm pre-existing stale authentication account.';
    END IF;
    UPDATE auth.users
    SET email_confirmed_at = timezone('utc'::text, now()),
        updated_at = timezone('utc'::text, now())
    WHERE id = p_user_id AND email_confirmed_at IS NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE lower(trim(email)) = v_email AND id <> p_user_id) THEN
    RAISE EXCEPTION 'A user profile with email % already exists.', v_email USING ERRCODE = '23505';
  END IF;
  IF EXISTS (SELECT 1 FROM public.faculty WHERE lower(trim(email)) = v_email AND id <> p_user_id) THEN
    RAISE EXCEPTION 'A staff directory record with email % already exists.', v_email USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
  VALUES (p_user_id, v_email, v_role, v_prof_status, coalesce(p_must_change_password, false))
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email, role = EXCLUDED.role,
    account_status = EXCLUDED.account_status, must_change_password = EXCLUDED.must_change_password;

  INSERT INTO public.faculty (id, name, email, department, academic_level, branch_id, employee_id, account_status)
  VALUES (p_user_id, v_name, v_email, v_dept, v_level, v_branch_id, v_emp, v_fac_status)
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, email = EXCLUDED.email,
    department = EXCLUDED.department,
    academic_level = coalesce(EXCLUDED.academic_level, public.faculty.academic_level),
    branch_id = coalesce(EXCLUDED.branch_id, public.faculty.branch_id),
    employee_id = coalesce(EXCLUDED.employee_id, public.faculty.employee_id),
    account_status = EXCLUDED.account_status;

  RETURN jsonb_build_object(
    'user_id', p_user_id, 'email', v_email, 'role', v_role,
    'department', v_dept, 'branch_id', v_branch_id, 'academic_level', v_level, 'confirmed', true
  );
END;
$$;
REVOKE ALL ON FUNCTION public.provision_finalize_staff_atomic(uuid, text, text, text, text, uuid, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_finalize_staff_atomic(uuid, text, text, text, text, uuid, text, text, text, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hod_finalize_staff_account(
  p_user_id uuid,
  p_name text,
  p_email text,
  p_role text,
  p_department text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF (SELECT public.is_hod_group_hod()) THEN
    RAISE EXCEPTION 'Legacy staff finalization RPC cannot be used by DESH Group HOD without an explicit branch_id.' USING ERRCODE = '22023';
  END IF;
  RETURN public.provision_finalize_staff_atomic(p_user_id, p_name, p_email, p_role, p_department, NULL, NULL, NULL, 'ACTIVE', false);
END;
$$;
REVOKE ALL ON FUNCTION public.hod_finalize_staff_account(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_finalize_staff_account(uuid, text, text, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Notify Active DESH Group HODs for FY (Sem 1-2) Events Only
--    Keeps existing 12-arg callers backward-compatible via DEFAULT NULL params.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.notify_branch_hods_and_ttc(uuid, text, text, boolean, uuid, text, text, text, text, uuid, text, text);
CREATE OR REPLACE FUNCTION public.notify_branch_hods_and_ttc(
  p_branch_id uuid,
  p_academic_level text,
  p_branch_name text,
  p_include_ttc boolean,
  p_exclude_user_id uuid,
  p_category text,
  p_title text,
  p_body text,
  p_entity_type text,
  p_entity_id uuid,
  p_hod_url text DEFAULT '/hod/adjustments',
  p_ttc_url text DEFAULT '/timetable-coordinator/adjustments',
  p_year text DEFAULT NULL,
  p_semester text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec record;
  v_sem_num integer := public.parse_semester_number(p_semester);
  v_is_fy boolean := (
    (NULLIF(trim(coalesce(p_year, '')), '') IS NOT NULL AND public.parse_is_first_year(p_year))
    OR (v_sem_num IS NOT NULL AND v_sem_num BETWEEN 1 AND 2)
  );
  v_is_non_fy boolean := (
    (NULLIF(trim(coalesce(p_year, '')), '') IS NOT NULL AND NOT public.parse_is_first_year(p_year))
    OR (v_sem_num IS NOT NULL AND v_sem_num > 2)
  );
BEGIN
  FOR v_rec IN
    SELECT DISTINCT uid, url
    FROM (
      -- Individual Branch HODs (never match Group HODs by bare text)
      SELECT COALESCE(h.user_id, p.id) AS uid, p_hod_url AS url
      FROM public.hods h
      LEFT JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(h.email))
      WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
        AND COALESCE(h.user_id, p.id) IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.hod_department_groups hdg
          WHERE hdg.hod_id = h.id AND hdg.is_active = true
        )
        AND (
          (p_branch_id IS NOT NULL AND h.branch_id = p_branch_id)
          OR (
            h.branch_id IS NULL
            AND lower(trim(coalesce(h.department, ''))) = lower(trim(coalesce(p_branch_name, '')))
            AND upper(trim(coalesce(h.academic_level, ''))) = upper(trim(coalesce(p_academic_level, '')))
          )
        )
      UNION ALL
      -- Active Group HODs covering p_branch_id (FY/Sem 1-2 only when group has first_year_only)
      SELECT COALESCE(h.user_id, p.id) AS uid, p_hod_url AS url
      FROM public.hods h
      JOIN public.hod_department_groups hdg ON hdg.hod_id = h.id AND hdg.is_active = true
      JOIN public.department_groups dg ON dg.id = hdg.group_id AND dg.status = 'ACTIVE'
      JOIN public.department_group_branches dgb ON dgb.group_id = dg.id
      LEFT JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(h.email))
      WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
        AND COALESCE(h.user_id, p.id) IS NOT NULL
        AND p_branch_id IS NOT NULL
        AND dgb.branch_id = p_branch_id
        AND (
          NOT dg.first_year_only
          OR (v_is_fy AND NOT v_is_non_fy)
        )
      UNION ALL
      SELECT p2.id AS uid, p_ttc_url AS url
      FROM public.profiles p2
      WHERE p_include_ttc
        AND upper(trim(p2.role)) = 'TIME_TABLE_COORDINATOR'
    ) targets
    WHERE uid IS NOT NULL
      AND (p_exclude_user_id IS NULL OR uid <> p_exclude_user_id)
  LOOP
    PERFORM public.enqueue_notification(
      v_rec.uid, p_category, p_title, p_body, p_entity_type, p_entity_id, v_rec.url
    );
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_branch_hods_and_ttc(uuid, text, text, boolean, uuid, text, text, text, text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. Enforce FY (Sem 1-2) Scope in Practical Compliance RPCs (043:1306,1463)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.evaluate_missed_practical_lectures(
  p_date date DEFAULT NULL,
  p_grace_minutes integer DEFAULT 30
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now_ist timestamp := timezone('Asia/Kolkata', now());
  v_target_date date := COALESCE(p_date, v_now_ist::date);
  v_grace integer := GREATEST(COALESCE(p_grace_minutes, 30), 30);
  v_weekday text;
  v_is_cron boolean := auth.uid() IS NULL;
  v_is_admin boolean := false;
  v_is_hod boolean := false;
  v_is_ttc boolean := false;
  v_slot record;
  v_adj public.faculty_adjustments%rowtype;
  v_has_accepted boolean;
  v_resp_id uuid;
  v_ins_id uuid;
  v_created integer := 0;
BEGIN
  IF NOT v_is_cron THEN
    IF NOT public.is_account_active() THEN RAISE EXCEPTION 'Account is disabled.'; END IF;
    v_is_admin := public.is_admin();
    v_is_hod := public.is_hod();
    v_is_ttc := public.is_timetable_coordinator();
    IF NOT (v_is_admin OR v_is_hod OR v_is_ttc) THEN
      RAISE EXCEPTION 'Unauthorized: Only Admin, HOD, TTC, or scheduler may evaluate missed practical lectures.';
    END IF;
  END IF;

  IF EXTRACT(DOW FROM v_target_date) = 0 OR v_target_date > v_now_ist::date THEN RETURN 0; END IF;
  v_weekday := trim(to_char(v_target_date, 'FMDay'));

  FOR v_slot IN
    SELECT
      t.id, t.faculty_id, t.branch_id, t.academic_level, t.branch, t.year, t.semester,
      t.class_name, t.subject_name, t.start_time, t.end_time, c.name AS classroom_name
    FROM public.timetables t
    JOIN public.subjects s ON s.id = t.subject_id
    LEFT JOIN public.classrooms c ON c.id = t.classroom_id
    WHERE trim(coalesce(t.day_of_week, '')) = v_weekday
      AND upper(trim(coalesce(s.subject_type, ''))) = 'PRACTICAL'
      AND t.faculty_id IS NOT NULL
      AND t.end_time IS NOT NULL
      AND v_now_ist >= ((v_target_date + t.end_time) + make_interval(mins => v_grace))
      AND (
        v_is_cron OR v_is_admin OR v_is_ttc
        OR (v_is_hod AND public.hod_matches_branch_year_semester_scope(
          t.branch, t.branch_id, t.academic_level, t.year, t.semester, false, false))
      )
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('prac_def|' || v_slot.id::text || '|' || v_target_date::text, 0)
    );
    IF EXISTS (SELECT 1 FROM public.practical_lecture_completions plc WHERE plc.timetable_id = v_slot.id AND plc.scheduled_date = v_target_date) THEN
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM public.practical_compliance_defaulters pcd WHERE pcd.timetable_id = v_slot.id AND pcd.scheduled_date = v_target_date) THEN
      CONTINUE;
    END IF;
    SELECT * INTO v_adj
    FROM public.faculty_adjustments fa
    WHERE fa.timetable_id = v_slot.id AND fa.adjustment_date = v_target_date AND fa.status = 'ACCEPTED'
    LIMIT 1;
    v_has_accepted := FOUND;
    v_resp_id := CASE WHEN v_has_accepted THEN v_adj.replacement_faculty_id ELSE v_slot.faculty_id END;

    INSERT INTO public.practical_compliance_defaulters (
      timetable_id, scheduled_date, start_time, end_time,
      responsible_faculty_id, original_faculty_id, adjustment_id,
      branch_id, academic_level, branch, class_name, subject_name, classroom_name,
      defaulter_status, reason_status
    ) VALUES (
      v_slot.id, v_target_date, v_slot.start_time, v_slot.end_time,
      v_resp_id, v_slot.faculty_id,
      CASE WHEN v_has_accepted THEN v_adj.id ELSE NULL END,
      v_slot.branch_id, v_slot.academic_level, v_slot.branch, v_slot.class_name,
      v_slot.subject_name, v_slot.classroom_name, 'DEFAULTER', 'REASON_PENDING'
    )
    ON CONFLICT (timetable_id, scheduled_date) DO NOTHING
    RETURNING id INTO v_ins_id;

    IF v_ins_id IS NOT NULL THEN v_created := v_created + 1; END IF;
  END LOOP;
  RETURN v_created;
END;
$$;
REVOKE ALL ON FUNCTION public.evaluate_missed_practical_lectures(date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.evaluate_missed_practical_lectures(date, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_defaulter_reason(
  p_defaulter_id uuid,
  p_note text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_def public.practical_compliance_defaulters%rowtype;
  v_tt record;
  v_clean_note text := NULLIF(left(trim(coalesce(p_note, '')), 500), '');
  v_fac_uid uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_hod() THEN
    RAISE EXCEPTION 'Unauthorized: Only HOD can review defaulter reasons.';
  END IF;

  SELECT * INTO v_def FROM public.practical_compliance_defaulters WHERE id = p_defaulter_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Defaulter record not found.'; END IF;

  SELECT branch, branch_id, academic_level, year, semester INTO v_tt
  FROM public.timetables WHERE id = v_def.timetable_id;

  IF NOT public.hod_matches_branch_year_semester_scope(
    coalesce(v_def.branch, v_tt.branch),
    coalesce(v_def.branch_id, v_tt.branch_id),
    coalesce(v_def.academic_level, v_tt.academic_level),
    v_tt.year,
    v_tt.semester,
    false,
    false
  ) THEN
    RAISE EXCEPTION 'Unauthorized: HOD can review defaulters only within their assigned branch and semester scope.';
  END IF;

  IF v_def.reason_status <> 'REASON_SUBMITTED' THEN
    RAISE EXCEPTION 'Cannot review: current status is %. Faculty must submit a reason first.', v_def.reason_status;
  END IF;

  UPDATE public.practical_compliance_defaulters
  SET reason_status = 'REVIEWED_BY_HOD',
      hod_review_note = v_clean_note,
      reviewed_by = auth.uid(),
      reviewed_at = timezone('utc'::text, now())
  WHERE id = p_defaulter_id;

  v_fac_uid := public.resolve_faculty_profile_id(v_def.responsible_faculty_id);
  PERFORM public.enqueue_notification(
    v_fac_uid,
    'DEFAULTER_REASON_REVIEWED',
    format('Defaulter Reason Reviewed: %s (%s)', v_def.subject_name, v_def.scheduled_date),
    format('HOD reviewed your reason for missed practical %s %s (%s–%s).%s',
      v_def.branch, v_def.class_name,
      left(v_def.start_time::text, 5), left(v_def.end_time::text, 5),
      CASE WHEN v_clean_note IS NOT NULL THEN format(' Note: %s', v_clean_note) ELSE '' END
    ),
    'practical_compliance_defaulter', p_defaulter_id, '/faculty'
  );
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.review_defaulter_reason(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_defaulter_reason(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Atomic HOD Branch <-> Group Assignment Switch RPC (fixes HodsList orphan risk)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_switch_hod_assignment(
  p_hod_id uuid,
  p_target_kind text,
  p_branch_id uuid DEFAULT NULL,
  p_group_code text DEFAULT NULL,
  p_replace_existing boolean DEFAULT false,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kind text := upper(trim(coalesce(p_target_kind, '')));
  v_res jsonb;
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can switch HOD assignments.' USING ERRCODE = '42501';
  END IF;
  IF p_hod_id IS NULL THEN
    RAISE EXCEPTION 'HOD ID is required.' USING ERRCODE = '22023';
  END IF;

  IF v_kind = 'BRANCH' THEN
    IF p_branch_id IS NULL THEN
      RAISE EXCEPTION 'Target branch ID is required.' USING ERRCODE = '22023';
    END IF;
    PERFORM public.admin_assign_hod_branch(p_hod_id, p_branch_id, p_replace_existing, p_notes);
    RETURN jsonb_build_object('mode', 'BRANCH', 'branch_id', p_branch_id);
  ELSIF v_kind = 'GROUP' THEN
    IF NULLIF(trim(coalesce(p_group_code, '')), '') IS NULL THEN
      RAISE EXCEPTION 'Target group code is required.' USING ERRCODE = '22023';
    END IF;
    v_res := public.admin_assign_hod_group(p_hod_id, upper(trim(p_group_code)), true, p_notes);
    RETURN jsonb_build_object('mode', 'GROUP', 'group_code', upper(trim(p_group_code)), 'details', v_res);
  ELSIF v_kind = 'UNASSIGN' THEN
    PERFORM public.admin_assign_hod_branch(p_hod_id, NULL, false, p_notes);
    RETURN jsonb_build_object('mode', 'UNASSIGNED');
  ELSE
    RAISE EXCEPTION 'Invalid target kind %. Allowed: BRANCH, GROUP, UNASSIGN.', v_kind USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_switch_hod_assignment(uuid, text, uuid, text, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_switch_hod_assignment(uuid, text, uuid, text, boolean, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 8. Dedicated Staff Branch Audit Log Table (no FK to hods.id) + class_subjects RLS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.staff_branch_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id uuid NOT NULL,
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  action text NOT NULL,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);
CREATE INDEX IF NOT EXISTS idx_staff_branch_audit_fac_created
  ON public.staff_branch_audit_logs (faculty_id, created_at DESC);
ALTER TABLE public.staff_branch_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.staff_branch_audit_logs;
CREATE POLICY "active_account_only_restrictive" ON public.staff_branch_audit_logs
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "staff_branch_audit_admin_select" ON public.staff_branch_audit_logs;
CREATE POLICY "staff_branch_audit_admin_select" ON public.staff_branch_audit_logs
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "staff_branch_audit_hod_select" ON public.staff_branch_audit_logs;
CREATE POLICY "staff_branch_audit_hod_select" ON public.staff_branch_audit_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_hod())
    AND branch_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = staff_branch_audit_logs.branch_id)
  );

-- Replace surviving 1-arg hod_matches_branch policy on public.class_subjects (014:188)
DO $$
BEGIN
  IF to_regclass('public.class_subjects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "hod_branch_class_subjects" ON public.class_subjects;
    CREATE POLICY "hod_branch_class_subjects" ON public.class_subjects
      FOR ALL TO authenticated
      USING (
        (SELECT public.is_admin())
        OR (
          (SELECT public.is_hod())
          AND NOT (SELECT public.is_hod_group_hod())
          AND public.hod_matches_branch_scope(branch, NULL, NULL)
        )
      )
      WITH CHECK (
        (SELECT public.is_admin())
        OR (
          (SELECT public.is_hod())
          AND NOT (SELECT public.is_hod_group_hod())
          AND public.hod_matches_branch_scope(branch, NULL, NULL)
        )
      );
  END IF;
END $$;

-- Explicit ACL hardening on existing SECURITY DEFINER functions
REVOKE ALL ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) TO authenticated;
DO $$
BEGIN
  IF to_regprocedure('public.admin_confirm_provisioned_user(uuid,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_confirm_provisioned_user(uuid,text,text,text) FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.admin_confirm_provisioned_user(uuid,text,text,text) TO authenticated';
  END IF;
  IF to_regprocedure('public.admin_finalize_user_account(uuid,text,text,text,text,uuid,text,text,text)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.admin_finalize_user_account(uuid,text,text,text,text,uuid,text,text,text) FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.admin_finalize_user_account(uuid,text,text,text,text,uuid,text,text,text) TO authenticated';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- VERIFICATION (read-only after approval/apply):
-- SELECT b.academic_level, b.branch_code, dgb.display_order
-- FROM public.department_group_branches dgb
-- JOIN public.department_groups dg ON dg.id = dgb.group_id
-- JOIN public.branches b ON b.id = dgb.branch_id
-- WHERE upper(dg.group_code) = 'DESH'
-- ORDER BY dgb.display_order;
-- Expected: 11 rows (5 DIPLOMA: DIP-COMP, DIP-IF, DIP-AIML, DIP-CIVIL, DIP-MECH;
--                     6 DEGREE : DEG-COMP, DEG-CSIOT, DEG-AIML, DEG-EXTC, DEG-MECH, DEG-CIVIL).
-- DIP-DESH MUST NOT appear in result!
