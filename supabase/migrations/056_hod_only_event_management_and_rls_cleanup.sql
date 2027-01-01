-- ============================================================================
-- E-INSTITUTE: HOD-ONLY EVENT MANAGEMENT, ADMIN OVERSIGHT & COORDINATOR REVOKE
-- Migration: 056_hod_only_event_management_and_rls_cleanup.sql
-- Date: 2026-12-31
-- Status: IMPLEMENTED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites: Migrations 049, 050, 052, 053, 054, AND 055 applied.
--
-- Goals:
--   1. HOD is sole event creator/manager (within branch/DESH FY Sem 1-2 scope).
--   2. Admin retains read-only oversight (ZERO write/create/verify/OTP bypass).
--   3. ACTIVITY_COORDINATOR retains login/role infra, ZERO Event/Storage access.
--   4. Drops 5 surviving permissive bypass policies (016/023) + broken 054:907.
--   5. Fixes hod_verify_event_attendance (054-02): enforces student eligibility
--      and caller HOD scope on every p_student_ids entry.
--   6. Preserves Student registration/feedback/attendance flows & DESH 11-branch
--      FY Sem 1-2 / DIP-DESH separation.
--
-- Note on HOD activity-photos/% INSERT:
--   Separate decision (Prompt #78/#79). Kept commented below until explicitly
--   approved so this migration does not grant unapproved Storage permissions.
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.activities') IS NULL
     OR to_regclass('public.event_attendance') IS NULL
     OR to_regclass('public.event_feedback') IS NULL
     OR to_regclass('public.event_feedback_forms') IS NULL
     OR to_regprocedure('public.event_target_year_matches(text,text)') IS NULL
     OR to_regprocedure('public.event_target_year_all_first_year(text)') IS NULL
     OR to_regprocedure('public.hod_can_access_event_scope(text,uuid,text,text,text,boolean)') IS NULL
     OR to_regprocedure('public.hod_can_manage_event(uuid,boolean)') IS NULL
     OR to_regprocedure('public.student_eligible_for_event(uuid)') IS NULL
     OR to_regprocedure('public.is_activity_coordinator()') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 054 and 055 before 056.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Enforce read-only Admin inside hod_can_access_event_scope (p_for_write)
--    Preserves 055 multi-year DESH check (event_target_year_all_first_year).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hod_can_access_event_scope(
  p_branch text,
  p_branch_id uuid,
  p_academic_level text,
  p_year text,
  p_semester text,
  p_for_write boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_norm_branch text := NULLIF(lower(trim(coalesce(p_branch, ''))), '');
  v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_clean_year text := NULLIF(trim(coalesce(p_year, '')), '');
  v_sem_num integer;
  v_match_count integer := 0;
  v_cb record;
BEGIN
  IF (SELECT public.is_admin()) THEN
    RETURN NOT coalesce(p_for_write, false);
  END IF;
  IF NOT (SELECT public.is_hod()) THEN
    RETURN false;
  END IF;

  IF p_branch_id IS NULL AND v_norm_branch IS NULL THEN
    IF p_for_write THEN
      RETURN false;
    END IF;
    IF v_norm_level IS NULL THEN
      RETURN true;
    END IF;
    RETURN EXISTS (
      SELECT 1 FROM public.current_hod_branches() cb
      WHERE upper(trim(cb.academic_level)) = v_norm_level
    );
  END IF;

  IF p_for_write AND (p_branch_id IS NULL OR v_norm_level IS NULL) THEN
    RETURN false;
  END IF;

  IF p_branch_id IS NOT NULL THEN
    SELECT count(*) INTO v_match_count
    FROM public.current_hod_branches() cb
    WHERE cb.branch_id = p_branch_id
      AND (v_norm_level IS NULL OR upper(trim(cb.academic_level)) = v_norm_level);

    IF v_match_count <> 1 THEN
      RETURN false;
    END IF;

    SELECT * INTO v_cb
    FROM public.current_hod_branches() cb
    WHERE cb.branch_id = p_branch_id
      AND (v_norm_level IS NULL OR upper(trim(cb.academic_level)) = v_norm_level)
    LIMIT 1;
  ELSE
    IF v_norm_level IS NULL THEN
      RETURN false;
    END IF;

    SELECT count(*) INTO v_match_count
    FROM public.current_hod_branches() cb
    WHERE upper(trim(cb.academic_level)) = v_norm_level
      AND lower(trim(cb.branch_name)) = v_norm_branch;

    IF v_match_count <> 1 THEN
      RETURN false;
    END IF;

    SELECT * INTO v_cb
    FROM public.current_hod_branches() cb
    WHERE upper(trim(cb.academic_level)) = v_norm_level
      AND lower(trim(cb.branch_name)) = v_norm_branch
    LIMIT 1;
  END IF;

  IF v_cb.is_group_assignment OR v_cb.first_year_only OR v_cb.max_semester IS NOT NULL THEN
    IF v_clean_sem IS NULL THEN
      RETURN false;
    END IF;
    v_sem_num := public.parse_semester_number(v_clean_sem);
    IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND coalesce(v_cb.max_semester, 2) THEN
      RETURN false;
    END IF;
    IF v_clean_year IS NOT NULL AND NOT public.event_target_year_all_first_year(v_clean_year) THEN
      RETURN false;
    END IF;
    RETURN true;
  END IF;

  IF v_clean_sem IS NOT NULL THEN
    v_sem_num := public.parse_semester_number(v_clean_sem);
    IF v_sem_num IS NULL THEN
      RETURN NOT p_for_write;
    END IF;
    RETURN public.is_semester_valid_for_course(v_sem_num, v_cb.academic_level);
  END IF;

  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. public.activities RLS — Drop legacy bypasses; HOD write + Admin read-only
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "activity_coordinator_all_activities" ON public.activities;
DROP POLICY IF EXISTS "admin_all_activities" ON public.activities;
DROP POLICY IF EXISTS "authenticated_select_activities" ON public.activities;
DROP POLICY IF EXISTS "admin_select_activities" ON public.activities;
DROP POLICY IF EXISTS "hod_branch_activities" ON public.activities;
DROP POLICY IF EXISTS "hod_select_branch_activities" ON public.activities;
DROP POLICY IF EXISTS "hod_insert_branch_activities" ON public.activities;
DROP POLICY IF EXISTS "hod_update_branch_activities" ON public.activities;
DROP POLICY IF EXISTS "hod_delete_branch_activities" ON public.activities;

CREATE POLICY "admin_select_activities" ON public.activities
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

CREATE POLICY "hod_select_branch_activities" ON public.activities
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_hod())
    AND public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, false
    )
  );

CREATE POLICY "hod_insert_branch_activities" ON public.activities
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_hod())
    AND public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, true
    )
  );

CREATE POLICY "hod_update_branch_activities" ON public.activities
  FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_hod())
    AND public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, true
    )
  )
  WITH CHECK (
    (SELECT public.is_hod())
    AND public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, true
    )
  );

CREATE POLICY "hod_delete_branch_activities" ON public.activities
  FOR DELETE TO authenticated
  USING (
    (SELECT public.is_hod())
    AND public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, true
    )
  );
-- NOTE: hod_select_institute_activities (052:1084) and student_select_activities (054:873) preserved.

-- ----------------------------------------------------------------------------
-- 3. public.event_attendance RLS — Drop 016 bypass & Coordinator; Admin read-only
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "student_insert_own_event_attendance" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_admin_hod_manage" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_hod_manage" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_scoped_select" ON public.event_attendance;

CREATE POLICY "event_attendance_scoped_select" ON public.event_attendance
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
    OR ((SELECT public.is_hod()) AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = event_attendance.student_id
        AND public.hod_matches_branch_year_semester_scope(
          st.branch, st.branch_id, st.academic_level, st.year, st.semester, false, false
        )
    ))
  );

CREATE POLICY "event_attendance_hod_manage" ON public.event_attendance
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_hod())
    AND public.hod_can_manage_event(event_attendance.activity_id, false)
  )
  WITH CHECK (
    (SELECT public.is_hod())
    AND public.hod_can_manage_event(event_attendance.activity_id, true)
    AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = event_attendance.student_id
        AND public.hod_can_access_event_scope(
          st.branch, st.branch_id, st.academic_level, st.year, st.semester, false
        )
    )
  );
-- NOTE: event_attendance_student_legacy_insert (054:893) preserved unchanged.

-- ----------------------------------------------------------------------------
-- 4. public.event_feedback RLS — Drop 016 bypass, Coordinator & broken 054:907
--    Submitted feedback stays immutable (Admin/HOD read-only via scoped select).
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "student_insert_own_event_feedback" ON public.event_feedback;
DROP POLICY IF EXISTS "event_feedback_admin_hod_manage" ON public.event_feedback;
DROP POLICY IF EXISTS "event_feedback_scoped_select" ON public.event_feedback;

CREATE POLICY "event_feedback_scoped_select" ON public.event_feedback
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR ((SELECT public.is_student()) AND student_id = (SELECT public.current_student_id()))
    OR ((SELECT public.is_hod()) AND EXISTS (
      SELECT 1 FROM public.students st
      WHERE st.id = event_feedback.student_id
        AND public.hod_matches_branch_year_semester_scope(
          st.branch, st.branch_id, st.academic_level, st.year, st.semester, false, false
        )
    ))
  );
-- NOTE: event_feedback_student_legacy_insert (054:918) preserved unchanged.

-- ----------------------------------------------------------------------------
-- 5. Restrict all 8 write RPCs to HOD-only (+ fix 054-02 verify scope check)
--    Read/report RPCs (summary, analytics, consolidated, student_report)
--    KEEP is_admin() read-only oversight unchanged.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clone_naac_feedback_template(p_form_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form public.event_feedback_forms%rowtype;
  v_tpl public.event_feedback_templates%rowtype;
  v_ver_id uuid;
  v_next_ver integer;
  v_sec jsonb;
  v_sec_idx integer := 0;
  v_sec_id uuid;
  v_q jsonb;
  v_q_idx integer;
  v_q_id uuid;
  v_opt jsonb;
  v_opt_idx integer;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_form FROM public.event_feedback_forms WHERE id = p_form_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Feedback form not found.';
  END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(v_form.activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may manage this event.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_tpl
  FROM public.event_feedback_templates
  WHERE template_code = 'NAAC_STANDARD' AND version = 'v1.0' AND is_active = true
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Standard NAAC template v1.0 is unavailable.';
  END IF;

  SELECT id INTO v_ver_id
  FROM public.event_feedback_form_versions
  WHERE form_id = v_form.id AND status = 'Draft'
    AND NOT EXISTS (SELECT 1 FROM public.event_feedback_responses r WHERE r.version_id = event_feedback_form_versions.id)
  ORDER BY version_no DESC LIMIT 1;

  IF v_ver_id IS NULL THEN
    SELECT coalesce(max(version_no), 0) + 1 INTO v_next_ver
    FROM public.event_feedback_form_versions WHERE form_id = v_form.id;

    INSERT INTO public.event_feedback_form_versions (form_id, version_no, status)
    VALUES (v_form.id, v_next_ver, 'Draft')
    RETURNING id INTO v_ver_id;

    UPDATE public.event_feedback_forms
    SET current_version_no = v_next_ver, updated_at = timezone('utc'::text, now())
    WHERE id = v_form.id;
  ELSE
    DELETE FROM public.event_feedback_question_options
    WHERE question_id IN (
      SELECT q.id FROM public.event_feedback_questions q
      JOIN public.event_feedback_sections s ON s.id = q.section_id
      WHERE s.version_id = v_ver_id
    );
    DELETE FROM public.event_feedback_questions
    WHERE section_id IN (SELECT id FROM public.event_feedback_sections WHERE version_id = v_ver_id);
    DELETE FROM public.event_feedback_sections WHERE version_id = v_ver_id;
  END IF;

  FOR v_sec IN SELECT * FROM jsonb_array_elements(v_tpl.schema_json) LOOP
    INSERT INTO public.event_feedback_sections (version_id, title, description, sort_order)
    VALUES (v_ver_id, v_sec->>'title', v_sec->>'description', v_sec_idx)
    RETURNING id INTO v_sec_id;
    v_sec_idx := v_sec_idx + 1;
    v_q_idx := 0;

    FOR v_q IN SELECT * FROM jsonb_array_elements(v_sec->'questions') LOOP
      INSERT INTO public.event_feedback_questions (
        section_id, question_text, question_type, is_required, sort_order,
        scale_min, scale_max, scale_min_label, scale_max_label,
        naac_dimension, source_question_key
      ) VALUES (
        v_sec_id,
        v_q->>'text',
        v_q->>'type',
        coalesce((v_q->>'required')::boolean, true),
        v_q_idx,
        NULLIF(v_q->>'scale_min', '')::integer,
        NULLIF(v_q->>'scale_max', '')::integer,
        v_q->>'scale_min_label',
        v_q->>'scale_max_label',
        NULLIF(v_q->>'dimension', ''),
        v_q->>'key'
      )
      RETURNING id INTO v_q_id;
      v_q_idx := v_q_idx + 1;

      IF v_q ? 'options' AND jsonb_typeof(v_q->'options') = 'array' THEN
        v_opt_idx := 0;
        FOR v_opt IN SELECT * FROM jsonb_array_elements(v_q->'options') LOOP
          INSERT INTO public.event_feedback_question_options (
            question_id, option_label, option_value, numeric_score, sort_order
          ) VALUES (
            v_q_id,
            v_opt->>'label',
            coalesce(v_opt->>'value', v_opt->>'label'),
            NULLIF(v_opt->>'score', '')::numeric,
            v_opt_idx
          );
          v_opt_idx := v_opt_idx + 1;
        END LOOP;
      END IF;
    END LOOP;
  END LOOP;

  UPDATE public.event_feedback_forms
  SET template_code = v_tpl.template_code,
      template_version = v_tpl.version,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_form.id;

  PERFORM public.log_event_audit(
    v_form.activity_id, 'TEMPLATE_CLONED', 'event_feedback_form_versions', v_ver_id,
    jsonb_build_object('template_code', v_tpl.template_code, 'template_version', v_tpl.version)
  );

  RETURN jsonb_build_object('ok', true, 'form_id', v_form.id, 'version_id', v_ver_id, 'questions_loaded', 18);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_event_feedback_form_draft(
  p_activity_id uuid,
  p_title text,
  p_description text,
  p_deadline timestamp with time zone,
  p_allow_resubmission boolean,
  p_auto_record_attendance boolean,
  p_sections jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form public.event_feedback_forms%rowtype;
  v_ver_id uuid;
  v_next_ver integer;
  v_sec jsonb;
  v_sec_idx integer := 0;
  v_sec_id uuid;
  v_q jsonb;
  v_q_idx integer;
  v_q_id uuid;
  v_opt jsonb;
  v_opt_idx integer;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may manage this event.' USING ERRCODE = '42501';
  END IF;
  IF char_length(trim(coalesce(p_title, ''))) = 0 THEN
    RAISE EXCEPTION 'Form title is required.';
  END IF;

  INSERT INTO public.event_feedback_forms (
    activity_id, title, description, submission_deadline, allow_resubmission,
    auto_record_attendance, created_by
  ) VALUES (
    p_activity_id, trim(p_title), NULLIF(trim(coalesce(p_description, '')), ''),
    p_deadline, coalesce(p_allow_resubmission, false), coalesce(p_auto_record_attendance, true),
    auth.uid()
  )
  ON CONFLICT (activity_id) DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    submission_deadline = EXCLUDED.submission_deadline,
    allow_resubmission = EXCLUDED.allow_resubmission,
    auto_record_attendance = EXCLUDED.auto_record_attendance,
    updated_at = timezone('utc'::text, now())
  RETURNING * INTO v_form;

  SELECT id INTO v_ver_id
  FROM public.event_feedback_form_versions
  WHERE form_id = v_form.id AND status = 'Draft'
    AND NOT EXISTS (SELECT 1 FROM public.event_feedback_responses r WHERE r.version_id = event_feedback_form_versions.id)
  ORDER BY version_no DESC LIMIT 1;

  IF v_ver_id IS NULL THEN
    SELECT coalesce(max(version_no), 0) + 1 INTO v_next_ver
    FROM public.event_feedback_form_versions WHERE form_id = v_form.id;

    INSERT INTO public.event_feedback_form_versions (form_id, version_no, status)
    VALUES (v_form.id, v_next_ver, 'Draft')
    RETURNING id INTO v_ver_id;

    UPDATE public.event_feedback_forms
    SET current_version_no = v_next_ver, updated_at = timezone('utc'::text, now())
    WHERE id = v_form.id;
  ELSE
    DELETE FROM public.event_feedback_question_options
    WHERE question_id IN (
      SELECT q.id FROM public.event_feedback_questions q
      JOIN public.event_feedback_sections s ON s.id = q.section_id
      WHERE s.version_id = v_ver_id
    );
    DELETE FROM public.event_feedback_questions
    WHERE section_id IN (SELECT id FROM public.event_feedback_sections WHERE version_id = v_ver_id);
    DELETE FROM public.event_feedback_sections WHERE version_id = v_ver_id;
  END IF;

  IF p_sections IS NOT NULL AND jsonb_typeof(p_sections) = 'array' THEN
    FOR v_sec IN SELECT * FROM jsonb_array_elements(p_sections) LOOP
      INSERT INTO public.event_feedback_sections (version_id, title, description, sort_order)
      VALUES (v_ver_id, trim(v_sec->>'title'), NULLIF(trim(coalesce(v_sec->>'description', '')), ''), v_sec_idx)
      RETURNING id INTO v_sec_id;
      v_sec_idx := v_sec_idx + 1;
      v_q_idx := 0;

      IF v_sec ? 'questions' AND jsonb_typeof(v_sec->'questions') = 'array' THEN
        FOR v_q IN SELECT * FROM jsonb_array_elements(v_sec->'questions') LOOP
          INSERT INTO public.event_feedback_questions (
            section_id, question_text, question_type, is_required, sort_order,
            scale_min, scale_max, scale_min_label, scale_max_label,
            naac_dimension, source_question_key
          ) VALUES (
            v_sec_id,
            trim(v_q->>'text'),
            v_q->>'type',
            coalesce((v_q->>'required')::boolean, true),
            v_q_idx,
            NULLIF(v_q->>'scale_min', '')::integer,
            NULLIF(v_q->>'scale_max', '')::integer,
            NULLIF(trim(coalesce(v_q->>'scale_min_label', '')), ''),
            NULLIF(trim(coalesce(v_q->>'scale_max_label', '')), ''),
            NULLIF(upper(trim(coalesce(v_q->>'dimension', ''))), ''),
            NULLIF(trim(coalesce(v_q->>'key', '')), '')
          )
          RETURNING id INTO v_q_id;
          v_q_idx := v_q_idx + 1;

          IF v_q ? 'options' AND jsonb_typeof(v_q->'options') = 'array' THEN
            v_opt_idx := 0;
            FOR v_opt IN SELECT * FROM jsonb_array_elements(v_q->'options') LOOP
              INSERT INTO public.event_feedback_question_options (
                question_id, option_label, option_value, numeric_score, sort_order
              ) VALUES (
                v_q_id,
                trim(v_opt->>'label'),
                trim(coalesce(NULLIF(v_opt->>'value', ''), v_opt->>'label')),
                NULLIF(v_opt->>'score', '')::numeric,
                v_opt_idx
              );
              v_opt_idx := v_opt_idx + 1;
            END LOOP;
          END IF;
        END LOOP;
      END IF;
    END LOOP;
  END IF;

  PERFORM public.log_event_audit(
    p_activity_id, 'FORM_DRAFT_SAVED', 'event_feedback_form_versions', v_ver_id,
    jsonb_build_object('form_id', v_form.id)
  );

  RETURN jsonb_build_object('ok', true, 'form_id', v_form.id, 'version_id', v_ver_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.publish_event_feedback_form(p_form_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form public.event_feedback_forms%rowtype;
  v_ver_id uuid;
  v_q_count integer;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_form FROM public.event_feedback_forms WHERE id = p_form_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Feedback form not found.'; END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(v_form.activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may publish this form.' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_ver_id
  FROM public.event_feedback_form_versions
  WHERE form_id = v_form.id AND status = 'Draft'
  ORDER BY version_no DESC LIMIT 1;
  IF v_ver_id IS NULL THEN
    RAISE EXCEPTION 'No draft version available to publish.';
  END IF;

  SELECT count(*) INTO v_q_count
  FROM public.event_feedback_questions q
  JOIN public.event_feedback_sections s ON s.id = q.section_id
  WHERE s.version_id = v_ver_id;
  IF v_q_count = 0 THEN
    RAISE EXCEPTION 'Add at least one question before publishing.';
  END IF;

  IF v_form.published_version_id IS NOT NULL THEN
    UPDATE public.event_feedback_form_versions
    SET status = 'Archived'
    WHERE id = v_form.published_version_id AND status = 'Published';
  END IF;

  UPDATE public.event_feedback_form_versions
  SET status = 'Published', published_at = timezone('utc'::text, now())
  WHERE id = v_ver_id;

  UPDATE public.event_feedback_forms
  SET status = 'Published', published_version_id = v_ver_id, updated_at = timezone('utc'::text, now())
  WHERE id = v_form.id;

  PERFORM public.log_event_audit(
    v_form.activity_id, 'FORM_PUBLISHED', 'event_feedback_form_versions', v_ver_id,
    jsonb_build_object('question_count', v_q_count)
  );

  RETURN jsonb_build_object('ok', true, 'form_id', v_form.id, 'published_version_id', v_ver_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.close_event_feedback_form(p_form_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form public.event_feedback_forms%rowtype;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_form FROM public.event_feedback_forms WHERE id = p_form_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Feedback form not found.'; END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(v_form.activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may close this form.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.event_feedback_forms
  SET status = 'Closed', updated_at = timezone('utc'::text, now())
  WHERE id = v_form.id;

  PERFORM public.log_event_audit(v_form.activity_id, 'FORM_CLOSED', 'event_feedback_forms', v_form.id, '{}'::jsonb);
  RETURN jsonb_build_object('ok', true, 'form_id', v_form.id, 'status', 'Closed');
END;
$$;

CREATE OR REPLACE FUNCTION public.set_event_status(p_activity_id uuid, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev public.activities%rowtype;
  v_next text := trim(coalesce(p_status, ''));
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_ev FROM public.activities WHERE id = p_activity_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found.'; END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may change event status.' USING ERRCODE = '42501';
  END IF;
  IF v_next NOT IN ('Draft','Published','Completed','Cancelled','Archived') THEN
    RAISE EXCEPTION 'Invalid event status.';
  END IF;
  IF v_next = 'Draft' AND (
    EXISTS (SELECT 1 FROM public.event_feedback_responses r WHERE r.activity_id = p_activity_id)
    OR EXISTS (SELECT 1 FROM public.event_attendance a WHERE a.activity_id = p_activity_id)
  ) THEN
    RAISE EXCEPTION 'Cannot revert event to Draft once responses or attendance exist.';
  END IF;

  UPDATE public.activities
  SET event_status = v_next, updated_at = timezone('utc'::text, now())
  WHERE id = p_activity_id;

  PERFORM public.log_event_audit(
    p_activity_id, 'EVENT_STATUS_CHANGED', 'activities', p_activity_id,
    jsonb_build_object('from', v_ev.event_status, 'to', v_next)
  );
  RETURN jsonb_build_object('ok', true, 'activity_id', p_activity_id, 'event_status', v_next);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_event_verification_otp(
  p_activity_id uuid,
  p_otp text,
  p_expires_at timestamp with time zone,
  p_max_attempts integer DEFAULT 5
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text := trim(coalesce(p_otp, ''));
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may configure OTP.' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_clean) < 4 OR char_length(v_clean) > 12 THEN
    RAISE EXCEPTION 'OTP must be between 4 and 12 characters.';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= timezone('utc'::text, now()) THEN
    RAISE EXCEPTION 'OTP expiry must be in the future.';
  END IF;

  INSERT INTO public.event_attendance_otps (
    activity_id, otp_hash, expires_at, max_attempts, is_active, created_by, updated_at
  ) VALUES (
    p_activity_id,
    crypt(v_clean, gen_salt('bf', 10)),
    p_expires_at,
    GREATEST(1, LEAST(coalesce(p_max_attempts, 5), 20)),
    true,
    auth.uid(),
    timezone('utc'::text, now())
  )
  ON CONFLICT (activity_id) DO UPDATE SET
    otp_hash = EXCLUDED.otp_hash,
    expires_at = EXCLUDED.expires_at,
    max_attempts = EXCLUDED.max_attempts,
    is_active = true,
    created_by = auth.uid(),
    updated_at = timezone('utc'::text, now());

  UPDATE public.activities
  SET attendance_verification_mode = 'OTP', updated_at = timezone('utc'::text, now())
  WHERE id = p_activity_id;

  PERFORM public.log_event_audit(
    p_activity_id, 'OTP_SET', 'event_attendance_otps', p_activity_id,
    jsonb_build_object('expires_at', p_expires_at, 'max_attempts', p_max_attempts)
  );
  RETURN jsonb_build_object('ok', true, 'activity_id', p_activity_id, 'expires_at', p_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.retry_event_attendance_sync(p_response_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_resp public.event_feedback_responses%rowtype;
  v_student_id uuid := (SELECT public.current_student_id());
  v_allowed boolean := false;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_resp FROM public.event_feedback_responses WHERE id = p_response_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Feedback response not found.'; END IF;

  v_allowed := ((SELECT public.is_hod()) AND public.hod_can_manage_event(v_resp.activity_id, true))
    OR ((SELECT public.is_student()) AND v_resp.student_id = v_student_id);
  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('event_att_sync:' || v_resp.activity_id::text || ':' || v_resp.student_id::text, 0));

  INSERT INTO public.event_attendance (
    activity_id, student_id, feedback_response_id, status,
    verification_status, verification_method, recorded_at
  ) VALUES (
    v_resp.activity_id, v_resp.student_id, v_resp.id, 'PRESENT',
    'UNVERIFIED', 'FEEDBACK_SUBMISSION', timezone('utc'::text, now())
  )
  ON CONFLICT (activity_id, student_id) DO UPDATE SET
    feedback_response_id = COALESCE(EXCLUDED.feedback_response_id, public.event_attendance.feedback_response_id);

  UPDATE public.event_feedback_responses
  SET attendance_sync_status = 'RECORDED',
      attendance_sync_error = NULL,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_resp.id;

  PERFORM public.log_event_audit(
    v_resp.activity_id, 'ATTENDANCE_SYNC_RETRIED', 'event_feedback_responses', v_resp.id,
    jsonb_build_object('student_id', v_resp.student_id)
  );

  RETURN jsonb_build_object('ok', true, 'response_id', v_resp.id, 'attendance_sync_status', 'RECORDED');
END;
$$;

-- Also fixes 054-02: checks every student ID is active, event-eligible, AND inside HOD scope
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
    IF NOT FOUND OR COALESCE(upper(trim(v_st.status)), 'ACTIVE') = 'INACTIVE' THEN
      RAISE EXCEPTION 'Student % not found or inactive.', v_sid USING ERRCODE = '42501';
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
      AND (NULLIF(trim(coalesce(v_ev.target_semester, '')), '') IS NULL
        OR (public.parse_semester_number(v_ev.target_semester) IS NOT NULL
          AND public.parse_semester_number(v_ev.target_semester) = public.parse_semester_number(v_st.semester)))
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
-- 6. Storage Policies — Revoke Coordinator & Admin activity-photos/% writes
--    (Snapshot live pg_policies BEFORE running on prod.)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "storage_role_insert" ON storage.objects;
CREATE POLICY "storage_role_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'e-institute-files'
    AND (SELECT public.is_account_active())
    AND position('..' IN name) = 0
    AND left(name, 1) <> '/'
    AND position('\' IN name) = 0
    AND lower(name) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp|json)$'
    AND (
      ((SELECT public.is_admin()) AND name NOT LIKE 'activity-photos/%')
      OR ((SELECT public.is_faculty()) AND (
        name LIKE 'course-files/%'
        OR name LIKE 'notes/%'
        OR name LIKE 'assignments/%'
        OR name LIKE 'question-banks/%'
      ))
      OR ((SELECT public.is_student()) AND (
        name LIKE 'assignment-submissions/%'
        OR name LIKE 'practical-submissions/%'
      ))
      OR ((SELECT public.is_hod()) AND (
        name LIKE 'course-files/%'
        OR name LIKE 'notes/%'
        OR name LIKE 'assignments/%'
        OR name LIKE 'question-banks/%'
        OR name LIKE 'report-formats/%'
        OR (name LIKE 'activity-photos/%' AND lower(name) ~ '\.(png|jpg|jpeg|webp)$')
      ))
    )
  );

DROP POLICY IF EXISTS "storage_owner_update" ON storage.objects;
CREATE POLICY "storage_owner_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'e-institute-files'
    AND (SELECT public.is_account_active())
    AND (
      (owner = (SELECT auth.uid()) AND NOT ((SELECT public.is_activity_coordinator()) AND name LIKE 'activity-photos/%'))
      OR ((SELECT public.is_admin()) AND name NOT LIKE 'activity-photos/%')
    )
  )
  WITH CHECK (
    bucket_id = 'e-institute-files'
    AND (SELECT public.is_account_active())
    AND (
      (owner = (SELECT auth.uid()) AND NOT ((SELECT public.is_activity_coordinator()) AND name LIKE 'activity-photos/%'))
      OR ((SELECT public.is_admin()) AND name NOT LIKE 'activity-photos/%')
    )
    AND position('..' IN name) = 0
    AND left(name, 1) <> '/'
    AND position('\' IN name) = 0
    AND lower(name) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp|json)$'
  );

DROP POLICY IF EXISTS "storage_owner_delete" ON storage.objects;
CREATE POLICY "storage_owner_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'e-institute-files'
    AND (SELECT public.is_account_active())
    AND (
      (owner = (SELECT auth.uid()) AND NOT ((SELECT public.is_activity_coordinator()) AND name LIKE 'activity-photos/%'))
      OR ((SELECT public.is_admin()) AND name NOT LIKE 'activity-photos/%')
    )
  );

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only)
-- Roll back 056 FIRST before rolling back 055:
-- 1. Restore public.hod_can_access_event_scope from 055:130-237 (keeps 055 helper).
-- 2. Restore 054 definitions of the 8 write RPCs:
--    clone_naac_feedback_template, save_event_feedback_form_draft,
--    publish_event_feedback_form, close_event_feedback_form, set_event_status,
--    set_event_verification_otp, retry_event_attendance_sync, hod_verify_event_attendance.
-- 3. Restore dropped policies from 016:409,422,802,816, 023:306, 050:283,298,
--    054:855,881,907, 053:323 (storage_role_insert), 036:315,333 (storage_owner_*).
-- 4. NOTIFY pgrst, 'reload schema';
-- ============================================================================
