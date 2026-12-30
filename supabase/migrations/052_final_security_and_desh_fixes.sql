-- ============================================================================
-- E-INSTITUTE: FINAL SECURITY, DESH 11-BRANCH & LOGIC REMEDIATION
-- Migration: 052_final_security_and_desh_fixes.sql
-- Date: 2026-12-30
-- Status: PREPARED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites: 047, 048, 049, 050, and 051 migrations applied.
--
-- Fixes Closed:
--   1. get_hod_dashboard_metrics (048:1218-1227): wraps GROUP BY before jsonb_agg (fixes 42803/21000).
--   2. admin_assign_hod_branch (048:181): clears academic_level on displaced HOD.
--   3. admin_set_hod_status (048:337): verifies department_groups.status='ACTIVE' before restore.
--   4. admin_switch_hod_assignment (049:933): clears branch_id atomically inside same tx for GROUP switch.
--   5. Drops surviving event_attendance/event_feedback unrestricted FOR ALL policies (016:793,807).
--   6. Fixes hod_branch_announcements (048:1716): blocks NULL-branch leak across branches.
--   7. Tightens course_files (051): requires scope cols on new writes + validates subject_id match.
--   8. Adds DESH FY (Sem 1-2) allocation guard inside hod_reset_staff_password_rpc (048:795).
--   9. Fixes hod_can_manage_staff_profile (031:203): removes fail-open NOT EXISTS for orphan LA profiles.
--  10. Hardens student_reissue_credential_fallback (048:1294) & student_complete_recovery_fallback (029:1155).
--  11. Auto-resolves year/semester inside notify_branch_hods_and_ttc for legacy 12-arg callers.
--  12. Fixes level-only activities visibility in 050 policies (student_select_activities / hod_select_institute_activities).
--  13. Adds minimal SECURITY DEFINER get_timetable_busy_slots RPC for post-050 conflict checks.
--  14. Fixes 049:1020-1025 wrong to_regprocedure arg counts & adds explicit REVOKE/GRANT on 048 helpers.
--
-- Non-Destructive Guarantees:
--   - Does NOT rewrite migrations 047, 048, 049, 050, or 051.
--   - Does NOT touch storage.objects (live pg_policies evidence required first).
--   - Zero student/faculty/branch row deletions.
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.department_groups') IS NULL
     OR to_regclass('public.course_files') IS NULL
     OR to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL
     OR to_regprocedure('public.current_hod_branches()') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 047, 048, 049, 050, and 051 before 052.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Fix get_hod_dashboard_metrics (048:1218-1227 nested aggregate 42803/21000)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_hod_dashboard_metrics(
  p_branch_id uuid DEFAULT NULL, p_academic_level text DEFAULT NULL,
  p_year text DEFAULT NULL, p_semester text DEFAULT NULL, p_class text DEFAULT NULL,
  p_date_from date DEFAULT NULL, p_date_to date DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_is_admin boolean := (SELECT public.is_admin());
  v_is_hod boolean := CASE WHEN v_is_admin THEN false ELSE (SELECT public.is_hod()) END;
  v_scope jsonb;
  v_is_group boolean := false;
  v_fy_only boolean := false;
  v_max_sem integer := NULL;
  v_allowed_ids uuid[] := NULL;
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
    IF v_scope IS NULL OR coalesce(v_scope->>'account_status', 'DISABLED') IN ('DISABLED', 'INACTIVE', 'SUSPENDED') THEN
      RAISE EXCEPTION 'Your HOD account is disabled or unassigned.';
    END IF;
    v_is_group := coalesce((v_scope->>'is_group_hod')::boolean, false);
    v_fy_only := coalesce((v_scope->>'first_year_only')::boolean, false);
    v_max_sem := NULLIF(v_scope->>'max_semester', '')::integer;

    IF v_is_group THEN
      SELECT array_agg(cb.branch_id) INTO v_allowed_ids
      FROM public.current_hod_branches() cb
      WHERE p_branch_id IS NULL OR cb.branch_id = p_branch_id;
      IF p_branch_id IS NOT NULL AND (v_allowed_ids IS NULL OR array_length(v_allowed_ids, 1) IS NULL) THEN
        RAISE EXCEPTION 'Unauthorized: selected branch is outside your assigned group.' USING ERRCODE = '42501';
      END IF;
    ELSE
      v_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
      v_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
      v_branch_name := NULLIF(trim(coalesce(v_scope->>'department', '')), '');
    END IF;
  ELSIF v_branch_id IS NOT NULL THEN
    SELECT b.academic_level, b.branch_name INTO v_level, v_branch_name FROM public.branches b WHERE b.id = v_branch_id;
  END IF;

  IF v_clean_sem IS NOT NULL THEN v_sem_num := public.parse_semester_number(v_clean_sem); END IF;

  WITH hod_scoped_sess AS (
    SELECT s.id AS session_id, s.lecture_date,
           coalesce(nullif(trim(s.subject_name), ''), 'Unspecified') AS subject_name
    FROM public.theory_attendance_sessions s
    WHERE (
      CASE WHEN v_is_group THEN
        s.branch_id = ANY(coalesce(v_allowed_ids, ARRAY[]::uuid[]))
        AND (NOT v_fy_only OR (public.parse_is_first_year(s.year) AND public.parse_semester_number(s.semester) BETWEEN 1 AND coalesce(v_max_sem, 2)))
      ELSE
        (v_branch_id IS NOT NULL AND s.branch_id = v_branch_id)
        OR (s.branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(s.branch)) = lower(trim(v_branch_name)))
            AND (v_level IS NULL OR s.academic_level IS NULL OR upper(trim(s.academic_level)) = v_level))
        OR (v_branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(s.branch)) = lower(trim(v_branch_name))))
      END
    )
      AND (v_clean_year IS NULL OR lower(trim(s.year)) = lower(v_clean_year))
      AND (v_clean_sem IS NULL OR lower(trim(s.semester)) = lower(v_clean_sem) OR (v_sem_num IS NOT NULL AND public.parse_semester_number(s.semester) = v_sem_num))
      AND (v_clean_class IS NULL OR lower(trim(s.class_name)) = v_clean_class)
      AND (p_date_from IS NULL OR s.lecture_date >= p_date_from)
      AND (p_date_to IS NULL OR s.lecture_date <= p_date_to)
  ),
  scoped_stu AS (
    SELECT st.id FROM public.students st
    WHERE (
      CASE WHEN v_is_group THEN
        st.branch_id = ANY(coalesce(v_allowed_ids, ARRAY[]::uuid[]))
        AND (NOT v_fy_only OR (public.parse_is_first_year(st.year) AND public.parse_semester_number(st.semester) BETWEEN 1 AND coalesce(v_max_sem, 2)))
      ELSE
        (v_branch_id IS NOT NULL AND st.branch_id = v_branch_id)
        OR (st.branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(st.branch)) = lower(trim(v_branch_name)))
            AND (v_level IS NULL OR st.academic_level IS NULL OR upper(trim(st.academic_level)) = v_level))
        OR (v_branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(st.branch)) = lower(trim(v_branch_name))))
      END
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
    (SELECT coalesce(jsonb_agg(row_t ORDER BY (row_t->>'date') ASC), '[]'::jsonb)
     FROM (
       SELECT jsonb_build_object(
         'date', lecture_date::text,
         'sessions_count', count(DISTINCT session_id),
         'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
         'total_count', count(*)
       ) AS row_t
       FROM raw_rec GROUP BY lecture_date ORDER BY lecture_date DESC LIMIT 12
     ) td),
    (SELECT coalesce(jsonb_agg(row_s), '[]'::jsonb)
     FROM (
       SELECT jsonb_build_object(
         'subject_name', subject_name,
         'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
         'total_count', count(*)
       ) AS row_s
       FROM raw_rec GROUP BY lower(trim(subject_name)), subject_name
     ) sd),
    (SELECT coalesce(jsonb_agg(row_st), '[]'::jsonb)
     FROM (
       SELECT jsonb_build_object(
         'student_id', student_id,
         'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
         'total_count', count(*)
       ) AS row_st
       FROM raw_rec GROUP BY student_id
     ) st_d),
    (SELECT coalesce(jsonb_agg(row_ss), '[]'::jsonb)
     FROM (
       SELECT jsonb_build_object(
         'student_id', student_id,
         'subject_name', subject_name,
         'latest_date', max(lecture_date)::text,
         'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
         'total_count', count(*)
       ) AS row_ss
       FROM raw_rec GROUP BY student_id, lower(trim(subject_name)), subject_name
     ) ss_d)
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
-- 2. Fix admin_assign_hod_branch (clear academic_level on displaced HOD)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_assign_hod_branch(
  p_hod_id uuid,
  p_new_branch_id uuid,
  p_replace_existing boolean DEFAULT false,
  p_notes text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_hod public.hods%rowtype;
  v_branch public.branches%rowtype;
  v_conflict public.hods%rowtype;
  v_actor_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_closed_groups integer := 0;
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can assign HOD branches.';
  END IF;

  PERFORM 1 FROM public.hods
  WHERE id = p_hod_id
     OR (p_new_branch_id IS NOT NULL AND branch_id = p_new_branch_id AND account_status = 'ACTIVE')
  ORDER BY id FOR UPDATE;

  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'HOD record not found.'; END IF;

  UPDATE public.hod_department_groups
  SET is_active = false,
      suspended_with_hod = false,
      unassigned_by = v_uid,
      unassigned_at = timezone('utc'::text, now()),
      notes = coalesce(nullif(trim(p_notes), ''), 'Cleared on branch assignment change')
  WHERE hod_id = p_hod_id AND is_active = true;
  GET DIAGNOSTICS v_closed_groups = ROW_COUNT;

  IF v_closed_groups > 0 THEN
    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'GROUP_UNASSIGNED', NULL, v_uid, v_actor_email,
      jsonb_build_object('closed_count', v_closed_groups, 'reason', 'admin_assign_hod_branch'));
  END IF;

  IF p_new_branch_id IS NULL THEN
    UPDATE public.hods
    SET branch_id = NULL, department = NULL, academic_level = NULL,
        status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid
    WHERE id = p_hod_id;

    UPDATE public.hod_branch_assignments
    SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_notes), ''), 'Unassigned by Admin')
    WHERE hod_id = p_hod_id AND is_current = true;

    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'BRANCH_UNASSIGNED', v_hod.branch_id, v_uid, v_actor_email,
      jsonb_build_object('notes', nullif(trim(p_notes), '')));
    RETURN;
  END IF;

  SELECT * INTO v_branch FROM public.branches WHERE id = p_new_branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Selected branch not found.'; END IF;
  IF v_branch.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Cannot assign HOD to an inactive branch. Activate branch first.';
  END IF;

  IF v_hod.account_status = 'ACTIVE' THEN
    SELECT * INTO v_conflict FROM public.hods
    WHERE branch_id = p_new_branch_id AND account_status = 'ACTIVE' AND id <> p_hod_id LIMIT 1;
    IF FOUND THEN
      IF NOT p_replace_existing THEN
        RAISE EXCEPTION 'Branch % (%) already has active HOD: %.', v_branch.branch_name, v_branch.academic_level, v_conflict.name;
      END IF;
      UPDATE public.hods
      SET branch_id = NULL, department = NULL, academic_level = NULL,
          status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid
      WHERE id = v_conflict.id;
      UPDATE public.hod_branch_assignments
      SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
          notes = 'Replaced by ' || v_hod.name
      WHERE hod_id = v_conflict.id AND is_current = true;
      INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
      VALUES (v_conflict.id, 'BRANCH_REASSIGNED', p_new_branch_id, v_uid, v_actor_email,
        jsonb_build_object('replaced_by_hod_id', p_hod_id, 'replaced_by_name', v_hod.name));
    END IF;
  END IF;

  UPDATE public.hods
  SET branch_id = v_branch.id, department = v_branch.branch_name,
      academic_level = v_branch.academic_level,
      status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid
  WHERE id = p_hod_id;

  UPDATE public.hod_branch_assignments
  SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid
  WHERE hod_id = p_hod_id AND is_current = true;

  IF v_hod.account_status = 'ACTIVE' THEN
    INSERT INTO public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    VALUES (p_hod_id, v_branch.id, true, v_uid, nullif(trim(p_notes), ''));
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (p_hod_id, CASE WHEN v_hod.branch_id IS NULL THEN 'BRANCH_ASSIGNED' ELSE 'BRANCH_REASSIGNED' END,
    v_branch.id, v_uid, v_actor_email,
    jsonb_build_object('previous_branch_id', v_hod.branch_id, 'new_branch_name', v_branch.branch_name, 'level', v_branch.academic_level, 'notes', nullif(trim(p_notes), '')));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_assign_hod_branch(uuid, uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_hod_branch(uuid, uuid, boolean, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Fix admin_set_hod_status (require ACTIVE department_group on restore)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_hod_status(
  p_hod_id uuid, p_status text, p_reason text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_hod public.hods%rowtype;
  v_status text := upper(trim(coalesce(p_status, '')));
  v_conflict public.hods%rowtype;
  v_actor_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can change HOD account status.';
  END IF;
  IF v_status NOT IN ('ACTIVE', 'DISABLED') THEN
    RAISE EXCEPTION 'Invalid status. Expected ACTIVE or DISABLED.';
  END IF;

  PERFORM 1 FROM public.profiles p
  WHERE p.id IN (SELECT h.user_id FROM public.hods h WHERE h.id = p_hod_id AND h.user_id IS NOT NULL)
     OR lower(trim(p.email)) IN (SELECT lower(trim(h.email)) FROM public.hods h WHERE h.id = p_hod_id)
  ORDER BY p.id FOR UPDATE;

  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'HOD record not found.'; END IF;
  IF v_hod.user_id = v_uid THEN RAISE EXCEPTION 'You cannot disable your own active session.'; END IF;

  IF v_status = 'ACTIVE' AND v_hod.branch_id IS NOT NULL THEN
    SELECT * INTO v_conflict FROM public.hods
    WHERE branch_id = v_hod.branch_id AND account_status = 'ACTIVE' AND id <> v_hod.id LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      RAISE EXCEPTION 'Cannot re-enable HOD on this branch because % is currently assigned as active HOD. Reassign branch first.', v_conflict.name;
    END IF;
  END IF;

  UPDATE public.profiles
  SET account_status = v_status,
      disabled_at = CASE WHEN v_status = 'DISABLED' THEN timezone('utc'::text, now()) ELSE NULL END,
      disabled_by = CASE WHEN v_status = 'DISABLED' THEN v_uid ELSE NULL END
  WHERE id = v_hod.user_id OR lower(trim(email)) = lower(trim(v_hod.email));

  UPDATE public.hods
  SET account_status = v_status,
      status_updated_at = timezone('utc'::text, now()),
      status_updated_by = v_uid
  WHERE id = p_hod_id;

  IF v_status = 'DISABLED' THEN
    UPDATE public.hod_branch_assignments
    SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_reason), ''), 'HOD account disabled by Admin')
    WHERE hod_id = p_hod_id AND is_current = true;
    UPDATE public.hod_department_groups
    SET is_active = false, suspended_with_hod = true,
        unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_reason), ''), 'Suspended with disabled HOD account')
    WHERE hod_id = p_hod_id AND is_active = true;
  ELSIF v_hod.branch_id IS NOT NULL THEN
    INSERT INTO public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    VALUES (p_hod_id, v_hod.branch_id, true, v_uid, coalesce(nullif(trim(p_reason), ''), 'HOD account re-enabled by Admin'))
    ON CONFLICT DO NOTHING;
  ELSE
    UPDATE public.hod_department_groups hdg
    SET is_active = true, suspended_with_hod = false,
        unassigned_at = NULL, unassigned_by = NULL,
        notes = coalesce(nullif(trim(p_reason), ''), 'Restored with re-enabled HOD account')
    FROM public.department_groups dg
    WHERE hdg.group_id = dg.id
      AND dg.status = 'ACTIVE'
      AND hdg.hod_id = p_hod_id
      AND hdg.is_active = false
      AND hdg.suspended_with_hod = true;
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (p_hod_id, CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVATED' ELSE 'DISABLED' END,
    v_hod.branch_id, v_uid, v_actor_email,
    jsonb_build_object('reason', nullif(trim(p_reason), ''), 'previous_status', v_hod.account_status));
END;
$$;
REVOKE ALL ON FUNCTION public.admin_set_hod_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_hod_status(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Fix admin_switch_hod_assignment (atomic BRANCH <-> GROUP swap)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_switch_hod_assignment(
  p_hod_id uuid,
  p_target_kind text,
  p_branch_id uuid DEFAULT NULL,
  p_group_code text DEFAULT NULL,
  p_replace_existing boolean DEFAULT false,
  p_notes text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_kind text := upper(trim(coalesce(p_target_kind, '')));
  v_group_code text := upper(trim(coalesce(p_group_code, '')));
  v_hod public.hods%rowtype;
  v_group public.department_groups%rowtype;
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
    -- admin_assign_hod_branch atomically closes any active hod_department_groups row
    PERFORM public.admin_assign_hod_branch(p_hod_id, p_branch_id, p_replace_existing, p_notes);
    RETURN jsonb_build_object('mode', 'BRANCH', 'branch_id', p_branch_id);
  ELSIF v_kind = 'GROUP' THEN
    IF v_group_code = '' THEN
      RAISE EXCEPTION 'Target group code is required.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_group FROM public.department_groups WHERE upper(trim(group_code)) = v_group_code;
    IF NOT FOUND OR v_group.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Active department group "%" not found.', v_group_code USING ERRCODE = '22023';
    END IF;
    IF v_group_code = 'DESH' AND EXISTS (
      SELECT 1 FROM public.department_group_branches dgb
      JOIN public.branches b ON b.id = dgb.branch_id
      WHERE dgb.group_id = v_group.id AND upper(trim(b.branch_code)) = 'DIP-DESH'
    ) THEN
      RAISE EXCEPTION 'Security violation: DIP-DESH must not be mapped inside DESH Group.' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'HOD record not found.' USING ERRCODE = '22023';
    END IF;
    -- Clear individual branch assignment atomically BEFORE assigning group
    IF v_hod.branch_id IS NOT NULL THEN
      PERFORM public.admin_assign_hod_branch(p_hod_id, NULL, false, coalesce(nullif(trim(p_notes), ''), 'Converted to ' || v_group_code || ' Group HOD'));
    END IF;
    v_res := public.admin_assign_hod_group(p_hod_id, v_group_code, true, p_notes);
    RETURN jsonb_build_object('mode', 'GROUP', 'group_code', v_group_code, 'details', v_res);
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
-- 5. Drop surviving unrestricted event_attendance / event_feedback FOR ALL (016:793,807)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "hod_admin_all_event_attendance" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_write_scoped" ON public.event_attendance;
CREATE POLICY "event_attendance_write_scoped" ON public.event_attendance
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
  )
  WITH CHECK (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
  );

DROP POLICY IF EXISTS "hod_admin_all_event_feedback" ON public.event_feedback;
DROP POLICY IF EXISTS "event_feedback_write_scoped" ON public.event_feedback;
CREATE POLICY "event_feedback_write_scoped" ON public.event_feedback
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
  )
  WITH CHECK (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
  );

-- ----------------------------------------------------------------------------
-- 6. Fix hod_branch_announcements (048:1716 NULL-branch cross-branch leak)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "hod_branch_announcements" ON public.announcements;
CREATE POLICY "hod_branch_announcements" ON public.announcements
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_hod()) AND (
      (branch IS NULL AND branch_id IS NULL AND academic_level IS NULL AND NOT (SELECT public.is_hod_group_hod()))
      OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true)
    )
  )
  WITH CHECK (
    (SELECT public.is_hod())
    AND public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true)
  );

-- ----------------------------------------------------------------------------
-- 7. Tighten course_files policies (051: require scope cols & subject_id match)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "faculty_own_course_files" ON public.course_files;
CREATE POLICY "faculty_own_course_files" ON public.course_files
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_faculty())
    AND faculty_id = (SELECT public.current_faculty_id())
  )
  WITH CHECK (
    (SELECT public.is_faculty())
    AND faculty_id = (SELECT public.current_faculty_id())
    AND branch_id IS NOT NULL
    AND academic_level IS NOT NULL
    AND NULLIF(trim(coalesce(semester, '')), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.branches b
      WHERE b.id = course_files.branch_id
        AND b.academic_level = course_files.academic_level
    )
    AND (
      course_files.subject_id IS NULL
      OR EXISTS (
        SELECT 1 FROM public.subjects sb
        WHERE sb.id = course_files.subject_id
          AND (sb.branch_id IS NULL OR sb.branch_id = course_files.branch_id)
          AND (sb.academic_level IS NULL OR upper(trim(sb.academic_level)) = upper(trim(course_files.academic_level)))
      )
    )
    AND (
      EXISTS (
        SELECT 1 FROM public.subject_allocations sa
        WHERE sa.faculty_id = (SELECT public.current_faculty_id())
          AND sa.branch_id = course_files.branch_id
          AND COALESCE(upper(trim(sa.status)), 'ACTIVE') = 'ACTIVE'
      )
      OR EXISTS (
        SELECT 1 FROM public.faculty_branches fb
        WHERE fb.faculty_id = (SELECT public.current_faculty_id())
          AND fb.branch_id = course_files.branch_id
          AND COALESCE(upper(trim(fb.status)), 'ACTIVE') = 'ACTIVE'
      )
      OR EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = (SELECT public.current_faculty_id())
          AND f.branch_id = course_files.branch_id
      )
    )
  );

DROP POLICY IF EXISTS "hod_branch_course_files" ON public.course_files;
CREATE POLICY "hod_branch_course_files" ON public.course_files
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_hod()) AND (
      (
        course_files.branch_id IS NOT NULL
        AND public.hod_matches_branch_year_semester_scope(
          NULL, course_files.branch_id, course_files.academic_level, NULL, course_files.semester, false, true
        )
      )
      OR (
        course_files.branch_id IS NULL
        AND NOT (SELECT public.is_hod_group_hod())
        AND EXISTS (
          SELECT 1 FROM public.faculty f
          WHERE f.id = course_files.faculty_id
            AND (
              public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
              OR public.faculty_assigned_to_hod_branch(f.id)
            )
        )
      )
    )
  )
  WITH CHECK (
    (SELECT public.is_hod())
    AND course_files.branch_id IS NOT NULL
    AND course_files.academic_level IS NOT NULL
    AND NULLIF(trim(coalesce(course_files.semester, '')), '') IS NOT NULL
    AND public.hod_matches_branch_year_semester_scope(
      NULL, course_files.branch_id, course_files.academic_level, NULL, course_files.semester, false, true
    )
  );

-- ----------------------------------------------------------------------------
-- 8. Fix hod_can_manage_staff_profile (031:203 remove fail-open NOT EXISTS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hod_can_manage_staff_profile(
  p_profile_id uuid, p_profile_email text, p_role text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  IF (SELECT public.is_admin()) THEN RETURN true; END IF;
  IF NOT (SELECT public.is_account_active()) OR NOT (SELECT public.is_hod()) THEN RETURN false; END IF;
  IF upper(trim(coalesce(p_role, ''))) NOT IN ('FACULTY', 'LAB_ASSISTANT') THEN RETURN false; END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.faculty fx
    WHERE (
      fx.id = p_profile_id
      OR (NULLIF(trim(coalesce(p_profile_email, '')), '') IS NOT NULL AND lower(trim(fx.email)) = lower(trim(p_profile_email)))
    )
      AND (
        public.hod_matches_branch_scope(fx.department, fx.branch_id, fx.academic_level)
        OR public.faculty_assigned_to_hod_branch(fx.id)
      )
  )
  OR (
    upper(trim(coalesce(p_role, ''))) = 'LAB_ASSISTANT'
    AND EXISTS (
      SELECT 1 FROM public.lab_assistant_allocations laa
      JOIN public.labs l ON l.id = laa.lab_id
      WHERE laa.lab_assistant_id = p_profile_id
        AND public.hod_matches_branch_scope(l.department, l.branch_id, l.academic_level)
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hod_can_manage_staff_profile(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_can_manage_staff_profile(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Add DESH FY Sem 1-2 allocation guard inside hod_reset_staff_password_rpc
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hod_reset_staff_password_rpc(
  p_staff_id uuid, p_new_password text, p_force_change boolean DEFAULT true
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, extensions AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_prof public.profiles%rowtype;
  v_caller_role text;
  v_caller_email text;
  v_is_admin boolean := public.is_admin();
  v_is_group boolean := public.is_hod_group_hod();
  v_hod_branch_id uuid := NULL;
  v_hod_level text := NULL;
  v_hod_dept text := NULL;
  v_hod_br public.branches%rowtype;
  v_rl_wait integer;
  v_fac public.faculty%rowtype;
  v_target_prof public.profiles%rowtype;
  v_conflict_prof public.profiles%rowtype;
  v_auth_user record;
  v_lookup_email text;
  v_target_email text;
  v_prof_role text := '';
  v_meta_role text := '';
  v_target_role text;
  v_target_uid uuid;
  v_audit_branch_id uuid := NULL;
  v_audit_dept text := NULL;
  v_enc_pw text;
BEGIN
  IF v_caller_id IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Unauthorized or inactive account session.';
  END IF;
  SELECT * INTO v_caller_prof FROM public.profiles WHERE id = v_caller_id;
  v_caller_role := upper(trim(coalesce(v_caller_prof.role, '')));
  v_caller_email := lower(trim(coalesce(v_caller_prof.email, auth.jwt()->>'email', '')));
  IF NOT v_is_admin AND v_caller_role <> 'HOD' THEN
    RAISE EXCEPTION 'Forbidden: only active HODs or Administrators can reset faculty passwords.';
  END IF;
  IF NOT v_is_admin AND NOT public.is_hod() THEN
    RAISE EXCEPTION 'Forbidden: active HOD account is required.';
  END IF;
  IF p_staff_id IS NULL THEN RAISE EXCEPTION 'Valid faculty identifier is required.'; END IF;

  v_rl_wait := public.password_reset_rl_check_and_bump('reset_actor:' || v_caller_id::text, 10, 300, 300);
  IF v_rl_wait > 0 THEN
    RAISE EXCEPTION 'Too many password reset requests. Please try again in % seconds.', v_rl_wait;
  END IF;

  IF NOT v_is_admin AND NOT v_is_group THEN
    SELECT h.branch_id, coalesce(b.academic_level, h.academic_level),
           coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    INTO v_hod_branch_id, v_hod_level, v_hod_dept
    FROM public.hods h LEFT JOIN public.branches b ON b.id = h.branch_id
    WHERE coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      AND (h.user_id = v_caller_id OR (v_caller_email <> '' AND lower(trim(h.email)) = v_caller_email))
    LIMIT 1;
    IF v_hod_branch_id IS NULL AND v_hod_dept IS NOT NULL THEN
      SELECT * INTO v_hod_br FROM public.branches b
      WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
        AND (v_hod_level IS NULL OR b.academic_level = upper(trim(v_hod_level)))
      ORDER BY b.created_at ASC LIMIT 1;
      IF FOUND THEN
        v_hod_branch_id := v_hod_br.id; v_hod_level := v_hod_br.academic_level; v_hod_dept := v_hod_br.branch_name;
      END IF;
    END IF;
    IF v_hod_branch_id IS NULL AND v_hod_dept IS NULL THEN
      RAISE EXCEPTION 'Your HOD profile does not have an assigned branch.';
    END IF;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_staff_id;
  IF v_fac.id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      IF NOT (public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
              OR public.faculty_assigned_to_hod_branch(v_fac.id)) THEN
        RAISE EXCEPTION 'Access denied: you can reset passwords only for faculty in your assigned branch.';
      END IF;
      -- DESH Group HOD FY Sem 1-2 strict guard: block if ANY active Sem 3-8 allocation exists in group branches
      IF v_is_group AND public.hod_is_first_year_only() AND EXISTS (
        SELECT 1 FROM public.subject_allocations sa
        JOIN public.current_hod_branches() cb ON cb.branch_id = sa.branch_id
        WHERE sa.faculty_id = v_fac.id
          AND COALESCE(upper(trim(sa.status)), 'ACTIVE') = 'ACTIVE'
          AND coalesce(public.parse_semester_number(sa.semester), 0) > 2
      ) THEN
        RAISE EXCEPTION 'DESH Group HOD password reset blocked: faculty holds active Semester 3-8 allocations.' USING ERRCODE = '42501';
      END IF;
    END IF;
    SELECT * INTO v_target_prof FROM public.profiles WHERE id = v_fac.id;
    IF v_target_prof.id IS NULL AND nullif(trim(coalesce(v_fac.email, '')), '') IS NOT NULL THEN
      SELECT * INTO v_target_prof FROM public.profiles WHERE lower(trim(email)) = lower(trim(v_fac.email)) LIMIT 1;
    END IF;
  ELSE
    SELECT * INTO v_target_prof FROM public.profiles WHERE id = p_staff_id;
    IF v_target_prof.id IS NULL OR upper(trim(coalesce(v_target_prof.role, ''))) <> 'LAB_ASSISTANT' THEN
      RAISE EXCEPTION 'Target faculty record was not found.';
    END IF;
    IF NOT v_is_admin AND NOT public.hod_can_manage_staff_profile(v_target_prof.id, v_target_prof.email, v_target_prof.role) THEN
      RAISE EXCEPTION 'Access denied: you can reset passwords only for staff in your assigned branch.';
    END IF;
  END IF;

  IF coalesce(v_target_prof.id, v_fac.id) IS NOT NULL THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE id = coalesce(v_target_prof.id, v_fac.id);
  END IF;
  IF v_auth_user.id IS NULL AND v_fac.id IS NOT NULL AND v_target_prof.id IS DISTINCT FROM v_fac.id THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE id = v_fac.id;
  END IF;
  v_lookup_email := lower(trim(coalesce(nullif(v_target_prof.email, ''), nullif(v_fac.email, ''), '')));
  IF v_auth_user.id IS NULL AND v_lookup_email <> '' THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE lower(trim(email)) = v_lookup_email LIMIT 1;
  END IF;
  IF v_auth_user.id IS NULL THEN
    RAISE EXCEPTION 'Authentication account for target staff member was not found.';
  END IF;

  v_prof_role := upper(trim(coalesce(v_target_prof.role, '')));
  v_meta_role := upper(trim(coalesce(v_auth_user.raw_user_meta_data->>'role', '')));
  IF (v_prof_role <> '' AND v_prof_role NOT IN ('FACULTY', 'LAB_ASSISTANT'))
     OR (v_meta_role <> '' AND v_meta_role NOT IN ('FACULTY', 'LAB_ASSISTANT')) THEN
    RAISE EXCEPTION 'Permission denied: cannot reset password for account role % via staff management.', coalesce(nullif(v_prof_role, ''), v_meta_role);
  END IF;
  v_target_role := coalesce(nullif(v_prof_role, ''), nullif(v_meta_role, ''), 'FACULTY');
  v_target_uid := v_auth_user.id;
  IF v_target_uid = v_caller_id THEN RAISE EXCEPTION 'Use Set Personal Password to change your own account password.'; END IF;

  v_target_email := lower(trim(coalesce(nullif(v_auth_user.auth_email, ''), nullif(v_target_prof.email, ''), nullif(v_fac.email, ''))));
  PERFORM public.password_reset_validate_strength(p_new_password, v_target_email);
  v_enc_pw := extensions.crypt(p_new_password, extensions.gen_salt('bf'));

  UPDATE auth.users
  SET encrypted_password = v_enc_pw,
      email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) ||
        jsonb_build_object('role', v_target_role, 'must_change_password', coalesce(p_force_change, true)),
      updated_at = timezone('utc'::text, now())
  WHERE id = v_target_uid;

  BEGIN DELETE FROM auth.sessions WHERE user_id = v_target_uid; EXCEPTION WHEN OTHERS THEN NULL; END;

  SELECT * INTO v_conflict_prof FROM public.profiles WHERE lower(trim(email)) = v_target_email AND id <> v_target_uid LIMIT 1;
  IF v_conflict_prof.id IS NULL THEN
    INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
    VALUES (v_target_uid, v_target_email, v_target_role, 'ACTIVE', coalesce(p_force_change, true))
    ON CONFLICT (id) DO UPDATE SET
      role = coalesce(nullif(trim(public.profiles.role), ''), EXCLUDED.role),
      account_status = CASE WHEN upper(trim(coalesce(public.profiles.account_status, ''))) = '' THEN 'ACTIVE' ELSE public.profiles.account_status END,
      must_change_password = coalesce(p_force_change, true);
  ELSE
    UPDATE public.profiles SET must_change_password = coalesce(p_force_change, true) WHERE id IN (v_target_uid, v_conflict_prof.id);
  END IF;

  IF v_is_group AND v_fac.id IS NOT NULL THEN
    SELECT fb.branch_id, fb.department INTO v_audit_branch_id, v_audit_dept
    FROM public.faculty_branches fb
    JOIN public.current_hod_branches() cb ON cb.branch_id = fb.branch_id
    WHERE fb.faculty_id = v_fac.id AND fb.status = 'ACTIVE'
    ORDER BY fb.is_primary DESC, fb.created_at ASC LIMIT 1;
  END IF;
  v_audit_branch_id := coalesce(v_audit_branch_id, v_hod_branch_id, v_fac.branch_id);
  v_audit_dept := coalesce(nullif(trim(v_audit_dept), ''), nullif(trim(v_hod_dept), ''), nullif(trim(v_fac.department), ''));

  INSERT INTO public.password_reset_audit_logs (
    actor_id, actor_email, actor_role, target_user_id, target_email, target_role,
    branch_id, department, reset_via, must_change_password, status
  ) VALUES (
    v_caller_id, nullif(v_caller_email, ''), CASE WHEN v_is_admin THEN 'ADMIN' ELSE 'HOD' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_target_uid) THEN v_target_uid ELSE NULL END,
    v_target_email, v_target_role, v_audit_branch_id, v_audit_dept, 'rpc_fallback', coalesce(p_force_change, true), 'SUCCESS'
  );

  RETURN jsonb_build_object('ok', true, 'userId', v_target_uid, 'email', v_target_email, 'role', v_target_role, 'mustChangePassword', coalesce(p_force_change, true));
END;
$$;
REVOKE ALL ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) TO authenticated;

-- ----------------------------------------------------------------------------
-- 10. Harden student_reissue_credential_fallback & student_complete_recovery_fallback
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_reissue_credential_fallback(p_student_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, auth AS $$
DECLARE
  v_stu public.students%rowtype;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
  v_temp_pw text; v_enc_pw text; v_salt_hex text; v_rec_hash text;
  v_user_id uuid; v_code text; v_auth_email text; v_next_ver integer; v_level text;
BEGIN
  IF NOT public.is_account_active() OR (NOT v_is_admin AND NOT v_is_hod) THEN
    RAISE EXCEPTION 'Only active Administrators or HODs can issue student credentials.';
  END IF;
  SELECT * INTO v_stu FROM public.students WHERE id = p_student_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Student record not found.'; END IF;
  IF upper(trim(coalesce(v_stu.status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE', 'SUSPENDED') THEN
    RAISE EXCEPTION 'Cannot issue credentials for an inactive or disabled student account.';
  END IF;
  IF NOT v_is_admin AND NOT public.hod_matches_branch_year_semester_scope(
    v_stu.branch, v_stu.branch_id, v_stu.academic_level, v_stu.year, v_stu.semester, false, false
  ) THEN
    RAISE EXCEPTION 'Unauthorized: student belongs to another Course Type, Branch, or Academic Year.';
  END IF;

  v_level := NULLIF(upper(trim(coalesce(v_stu.academic_level, ''))), '');
  IF v_stu.branch_id IS NOT NULL THEN
    SELECT academic_level INTO v_level FROM public.branches WHERE id = v_stu.branch_id;
  END IF;
  IF v_level IS NULL OR v_level NOT IN ('DIPLOMA', 'DEGREE') THEN
    RAISE EXCEPTION 'Student academic level must be DIPLOMA or DEGREE before issuing credentials.';
  END IF;

  v_temp_pw := public.generate_strong_temp_password();
  v_enc_pw := extensions.crypt(v_temp_pw, extensions.gen_salt('bf'));
  v_salt_hex := encode(extensions.gen_random_bytes(16), 'hex');
  v_rec_hash := extensions.crypt(v_temp_pw, extensions.gen_salt('bf', 10));
  v_code := coalesce(nullif(upper(trim(v_stu.student_code)), ''), public.generate_next_student_code(v_level));
  v_auth_email := coalesce(nullif(lower(trim(v_stu.auth_email)), ''), lower(v_code) || '@student.amrit.edu.in');
  v_next_ver := coalesce(v_stu.recovery_version, 0) + 1;

  IF v_stu.user_id IS NULL THEN
    v_user_id := gen_random_uuid();
    INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
    VALUES ('00000000-0000-0000-0000-000000000000', v_user_id, 'authenticated', 'authenticated', v_auth_email, v_enc_pw, timezone('utc'::text, now()), '{"provider":"email","providers":["email"],"trusted_role":"STUDENT"}'::jsonb, jsonb_build_object('role', 'STUDENT', 'name', v_stu.name, 'student_code', v_code, 'must_change_password', true), '', '', '', '', timezone('utc'::text, now()), timezone('utc'::text, now()));
    INSERT INTO auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
    VALUES (v_user_id, v_user_id, jsonb_build_object('sub', v_user_id, 'email', v_auth_email), 'email', v_user_id::text, timezone('utc'::text, now()), timezone('utc'::text, now()), timezone('utc'::text, now()))
    ON CONFLICT (provider, provider_id) DO NOTHING;
  ELSE
    v_user_id := v_stu.user_id;
    UPDATE auth.users SET encrypted_password = v_enc_pw, email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'STUDENT', 'student_code', v_code, 'must_change_password', true),
      updated_at = timezone('utc'::text, now()) WHERE id = v_user_id;
    BEGIN DELETE FROM auth.sessions WHERE user_id = v_user_id; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;

  INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
  VALUES (v_user_id, v_auth_email, 'STUDENT', 'ACTIVE', true)
  ON CONFLICT (id) DO UPDATE SET role = 'STUDENT', account_status = 'ACTIVE', must_change_password = true;

  UPDATE public.students SET student_code = v_code, user_id = v_user_id, auth_email = v_auth_email,
    credential_issued_at = timezone('utc'::text, now()), credential_issued_by = auth.uid(), recovery_version = v_next_ver
  WHERE id = v_stu.id;

  INSERT INTO public.student_auth_recovery (student_id, user_id, recovery_salt, recovery_hash, recovery_algo, recovery_version, issued_by)
  VALUES (v_stu.id, v_user_id, v_salt_hex, v_rec_hash, 'bcrypt_bf10', v_next_ver, auth.uid())
  ON CONFLICT (student_id) DO UPDATE SET user_id = EXCLUDED.user_id, recovery_salt = EXCLUDED.recovery_salt,
    recovery_hash = EXCLUDED.recovery_hash, recovery_algo = EXCLUDED.recovery_algo, recovery_version = EXCLUDED.recovery_version,
    reset_token_hash = NULL, reset_token_expires_at = NULL, issued_by = EXCLUDED.issued_by, updated_at = timezone('utc'::text, now());

  RETURN jsonb_build_object('student_id', v_stu.id, 'student_code', v_code, 'roll_no', v_stu.roll_no, 'name', v_stu.name,
    'branch', v_stu.branch, 'class_name', v_stu.class_name, 'year', v_stu.year, 'semester', v_stu.semester,
    'recovery_version', v_next_ver, 'temporary_password', v_temp_pw);
END;
$$;
REVOKE ALL ON FUNCTION public.student_reissue_credential_fallback(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_reissue_credential_fallback(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.student_complete_recovery_fallback(
  p_student_code text, p_recovery_token text, p_new_password text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, auth AS $$
DECLARE
  v_code text := upper(trim(coalesce(p_student_code, '')));
  v_token_hash text;
  v_rec record;
  v_caller_role text;
  v_enc_pw text;
BEGIN
  IF v_code = '' OR coalesce(p_recovery_token, '') !~ '^[0-9A-Fa-f]{48}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recovery verification expired or invalid.');
  END IF;
  IF length(coalesce(p_new_password, '')) < 8 OR length(p_new_password) > 128
     OR p_new_password <> trim(p_new_password)
     OR p_new_password !~ '[A-Z]' OR p_new_password !~ '[a-z]'
     OR p_new_password !~ '[0-9]' OR p_new_password !~ '[^A-Za-z0-9\s]'
     OR lower(p_new_password) LIKE '%' || lower(v_code) || '%' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'New password does not meet institutional strength rules or contains your Student ID.');
  END IF;

  v_token_hash := encode(extensions.digest(convert_to(p_recovery_token, 'UTF8'), 'sha256'), 'hex');
  SELECT s.id AS student_id, s.user_id, s.auth_email, s.status AS student_status,
         p.role AS profile_role, p.account_status AS profile_status,
         r.recovery_hash, r.reset_token_hash, r.reset_token_expires_at
  INTO v_rec
  FROM public.students s
  JOIN public.student_auth_recovery r ON r.student_id = s.id
  LEFT JOIN public.profiles p ON p.id = s.user_id
  WHERE upper(trim(s.student_code)) = v_code
  FOR UPDATE;

  IF NOT FOUND
     OR v_rec.recovery_hash = '__CONSUMED__'
     OR upper(trim(coalesce(v_rec.student_status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE', 'SUSPENDED')
     OR upper(trim(coalesce(v_rec.profile_status, 'ACTIVE'))) IN ('DISABLED', 'INACTIVE', 'SUSPENDED')
     OR upper(trim(coalesce(v_rec.profile_role, 'STUDENT'))) <> 'STUDENT'
     OR v_rec.reset_token_hash IS NULL
     OR v_rec.reset_token_expires_at IS NULL
     OR v_rec.reset_token_expires_at < timezone('utc'::text, now())
     OR NOT public.constant_time_equal(v_token_hash, v_rec.reset_token_hash) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recovery session expired or account is inactive.');
  END IF;

  IF auth.uid() IS NOT NULL THEN
    SELECT upper(trim(role)) INTO v_caller_role FROM public.profiles WHERE id = auth.uid();
    IF v_caller_role = 'STUDENT' AND v_rec.user_id <> auth.uid() THEN
      RETURN jsonb_build_object('ok', false, 'error', 'You can only update your own account.');
    END IF;
  END IF;

  IF public.verify_pbkdf2_sha256(p_new_password, v_rec.recovery_hash) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose a new personal password different from your temporary recovery password.');
  END IF;

  v_enc_pw := extensions.crypt(p_new_password, extensions.gen_salt('bf'));
  UPDATE auth.users
  SET encrypted_password = v_enc_pw,
      email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || '{"must_change_password":false}'::jsonb,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_rec.user_id;

  BEGIN DELETE FROM auth.sessions WHERE user_id = v_rec.user_id; EXCEPTION WHEN OTHERS THEN NULL; END;

  UPDATE public.profiles SET must_change_password = false WHERE id = v_rec.user_id;
  -- Consume single-use recovery credential so initial temp password cannot be reused
  UPDATE public.student_auth_recovery
  SET recovery_hash = '__CONSUMED__', reset_token_hash = NULL, reset_token_expires_at = NULL,
      updated_at = timezone('utc'::text, now())
  WHERE student_id = v_rec.student_id;

  RETURN jsonb_build_object('ok', true, 'auth_email', v_rec.auth_email);
END;
$$;
REVOKE ALL ON FUNCTION public.student_complete_recovery_fallback(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_complete_recovery_fallback(text, text, text) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 11. Auto-resolve year/semester inside notify_branch_hods_and_ttc for 12-arg callers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.notify_branch_hods_and_ttc(
  p_branch_id uuid, p_academic_level text, p_branch_name text, p_include_ttc boolean,
  p_exclude_user_id uuid, p_category text, p_title text, p_body text,
  p_entity_type text, p_entity_id uuid,
  p_hod_url text DEFAULT '/hod/adjustments', p_ttc_url text DEFAULT '/timetable-coordinator/adjustments',
  p_year text DEFAULT NULL, p_semester text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rec record;
  v_year text := p_year;
  v_semester text := p_semester;
  v_sem_num integer;
  v_is_fy boolean;
  v_is_non_fy boolean;
BEGIN
  IF NULLIF(trim(coalesce(v_year, '')), '') IS NULL AND NULLIF(trim(coalesce(v_semester, '')), '') IS NULL AND p_entity_id IS NOT NULL THEN
    BEGIN
      IF p_entity_type = 'faculty_adjustment' THEN
        SELECT t.year, t.semester INTO v_year, v_semester
        FROM public.faculty_adjustments fa JOIN public.timetables t ON t.id = fa.timetable_id WHERE fa.id = p_entity_id;
      ELSIF p_entity_type = 'practical_compliance_defaulter' THEN
        SELECT t.year, t.semester INTO v_year, v_semester
        FROM public.practical_compliance_defaulters d JOIN public.timetables t ON t.id = d.timetable_id WHERE d.id = p_entity_id;
      ELSIF p_entity_type = 'practical_lecture_completion' THEN
        SELECT t.year, t.semester INTO v_year, v_semester
        FROM public.practical_lecture_completions c JOIN public.timetables t ON t.id = c.timetable_id WHERE c.id = p_entity_id;
      ELSIF p_entity_type = 'timetable' THEN
        SELECT t.year, t.semester INTO v_year, v_semester FROM public.timetables t WHERE t.id = p_entity_id;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  v_sem_num := public.parse_semester_number(v_semester);
  v_is_fy := (
    (NULLIF(trim(coalesce(v_year, '')), '') IS NOT NULL AND public.parse_is_first_year(v_year))
    OR (v_sem_num IS NOT NULL AND v_sem_num BETWEEN 1 AND 2)
  );
  v_is_non_fy := (
    (NULLIF(trim(coalesce(v_year, '')), '') IS NOT NULL AND NOT public.parse_is_first_year(v_year))
    OR (v_sem_num IS NOT NULL AND v_sem_num > 2)
  );

  FOR v_rec IN
    SELECT DISTINCT uid, url
    FROM (
      SELECT COALESCE(h.user_id, p.id) AS uid, p_hod_url AS url
      FROM public.hods h
      LEFT JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(h.email))
      WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
        AND COALESCE(h.user_id, p.id) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.hod_department_groups hdg WHERE hdg.hod_id = h.id AND hdg.is_active = true)
        AND (
          (p_branch_id IS NOT NULL AND h.branch_id = p_branch_id)
          OR (
            h.branch_id IS NULL
            AND lower(trim(coalesce(h.department, ''))) = lower(trim(coalesce(p_branch_name, '')))
            AND upper(trim(coalesce(h.academic_level, ''))) = upper(trim(coalesce(p_academic_level, '')))
          )
        )
      UNION ALL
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
        AND (NOT dg.first_year_only OR (v_is_fy AND NOT v_is_non_fy))
      UNION ALL
      SELECT p2.id AS uid, p_ttc_url AS url
      FROM public.profiles p2
      WHERE p_include_ttc AND upper(trim(p2.role)) = 'TIME_TABLE_COORDINATOR'
    ) targets
    WHERE uid IS NOT NULL AND (p_exclude_user_id IS NULL OR uid <> p_exclude_user_id)
  LOOP
    PERFORM public.enqueue_notification(
      v_rec.uid, p_category, p_title, p_body, p_entity_type, p_entity_id, v_rec.url
    );
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_branch_hods_and_ttc(uuid, text, text, boolean, uuid, text, text, text, text, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 12. Fix level-only activities visibility (050:246,254)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "hod_select_institute_activities" ON public.activities;
CREATE POLICY "hod_select_institute_activities" ON public.activities FOR SELECT TO authenticated
  USING (
    (SELECT public.is_hod())
    AND branch_id IS NULL
    AND NULLIF(trim(coalesce(target_branch, '')), '') IS NULL
    AND (
      academic_level IS NULL
      OR EXISTS (
        SELECT 1 FROM public.current_hod_branches() cb
        WHERE upper(trim(cb.academic_level)) = upper(trim(activities.academic_level))
      )
    )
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
          (activities.branch_id IS NULL AND NULLIF(trim(coalesce(activities.target_branch, '')), '') IS NULL
            AND (activities.academic_level IS NULL OR (st.academic_level IS NOT NULL AND upper(trim(activities.academic_level)) = upper(trim(st.academic_level)))))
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

-- ----------------------------------------------------------------------------
-- 13. Minimal SECURITY DEFINER busy-slot RPC for post-050 timetable conflict checks
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_timetable_busy_slots(
  p_day_of_week text DEFAULT NULL,
  p_exclude_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid, faculty_id uuid, classroom_id uuid,
  day_of_week text, start_time time, end_time time
)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
BEGIN
  IF NOT (SELECT public.is_account_active())
     OR NOT ((SELECT public.is_admin()) OR (SELECT public.is_hod()) OR (SELECT public.is_timetable_coordinator())) THEN
    RAISE EXCEPTION 'Unauthorized.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT t.id, t.faculty_id, t.classroom_id, t.day_of_week, t.start_time, t.end_time
    FROM public.timetables t
    WHERE (NULLIF(trim(coalesce(p_day_of_week, '')), '') IS NULL OR lower(trim(t.day_of_week)) = lower(trim(p_day_of_week)))
      AND (p_exclude_id IS NULL OR t.id <> p_exclude_id);
END;
$$;
REVOKE ALL ON FUNCTION public.get_timetable_busy_slots(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_timetable_busy_slots(text, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 14. Fix 049:1020-1025 wrong signatures & harden 048 helper ACLs
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_sig text;
  v_sigs text[] := ARRAY[
    'public.admin_confirm_provisioned_user(uuid,text)',
    'public.admin_finalize_user_account(uuid,text,text,boolean)',
    'public.review_attendance_correction(uuid,text,text)',
    'public.admin_get_branch_dependencies(uuid)',
    'public.get_student_credential_statuses(uuid[])',
    'public.student_import_batch_fallback(text,jsonb)',
    'public.current_hod_department()',
    'public.hod_matches_branch(text)',
    'public.is_hod_group_hod()',
    'public.hod_is_first_year_only()'
  ];
BEGIN
  FOREACH v_sig IN ARRAY v_sigs LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', v_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
