-- ============================================================================
-- E-INSTITUTE: EVENT & FEEDBACK FORM STUDENT VISIBILITY HARDENING
-- Migration: 059_fix_event_and_feedback_student_visibility.sql
-- Date: 2027-01-01
-- Status: LOCAL ONLY — DO NOT EXECUTE ON PRODUCTION WITHOUT APPROVAL.
-- Prerequisites: Migrations 054, 055, 056, 057 applied (works with or without 058).
--
-- Fixes:
--   1. Extends parse_semester_number(text) to handle Roman numerals (I-VIII)
--      and ordinals ('1st', '3rd Sem', 'Sem IV') in addition to '1'-'8'/'Sem 1'.
--   2. Adds normalize_event_class_token(text) + event_target_class_matches(text, text)
--      so 'Div A' / 'Class A' / 'A,B' match student class_name 'A' safely without
--      weakening cross-division isolation ('A' never matches 'B').
--   3. Updates student_eligible_for_event, count_eligible_students_for_event,
--      get_event_student_report, and hod_verify_event_attendance to use
--      event_target_class_matches().
--   4. Re-asserts explicit SELECT grants + student read RLS policies on
--      activities and all event_feedback_* tables so no missing grant/policy
--      can silently hide published events or forms from eligible students.
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.activities') IS NULL
     OR to_regclass('public.event_feedback_forms') IS NULL
     OR to_regclass('public.event_feedback_form_versions') IS NULL
     OR to_regclass('public.event_feedback_sections') IS NULL
     OR to_regclass('public.event_feedback_questions') IS NULL
     OR to_regclass('public.event_feedback_question_options') IS NULL
     OR to_regprocedure('public.event_target_year_matches(text,text)') IS NULL
     OR to_regprocedure('public.event_target_semester_matches(text,text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 054-057 before migration 059.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Extend parse_semester_number() for Roman numerals & ordinals (strict 1..8)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parse_semester_number(p_raw text)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_cleaned text;
  v_match text[];
BEGIN
  IF p_raw IS NULL THEN
    RETURN NULL;
  END IF;

  v_cleaned := lower(trim(p_raw));
  IF v_cleaned = '' THEN
    RETURN NULL;
  END IF;

  -- Strip optional leading 'sem' / 'semester' prefix and trailing 'sem' / 'semester'
  v_cleaned := regexp_replace(v_cleaned, '^(?:sem(?:ester)?[\s._-]*)', '');
  v_cleaned := regexp_replace(v_cleaned, '([\s._-]*sem(?:ester)?)$', '');
  v_cleaned := trim(v_cleaned);

  -- Numeric or ordinal ('1', '03', '3rd', '1st', '2nd', '4th')
  v_match := regexp_match(v_cleaned, '^0*([1-8])(?:st|nd|rd|th)?$');
  IF v_match IS NOT NULL THEN
    RETURN v_match[1]::integer;
  END IF;

  -- Roman numerals I..VIII
  RETURN CASE v_cleaned
    WHEN 'i' THEN 1
    WHEN 'ii' THEN 2
    WHEN 'iii' THEN 3
    WHEN 'iv' THEN 4
    WHEN 'v' THEN 5
    WHEN 'vi' THEN 6
    WHEN 'vii' THEN 7
    WHEN 'viii' THEN 8
    ELSE NULL
  END;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Class/Division Normalization & CSV Matching Helpers ('Div A' <-> 'A', 'A,B')
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_event_class_token(p_raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT NULLIF(
    trim(
      regexp_replace(
        lower(trim(coalesce(p_raw, ''))),
        '^(?:division|div|class|section|sec)[\s._-]+',
        ''
      )
    ),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.event_target_class_matches(
  p_target_class text,
  p_student_class text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_clean_target text := NULLIF(trim(coalesce(p_target_class, '')), '');
  v_student_norm text := public.normalize_event_class_token(p_student_class);
  v_has_token boolean := false;
  v_tok text;
  v_tok_norm text;
BEGIN
  IF v_clean_target IS NULL THEN
    RETURN true;
  END IF;
  IF v_student_norm IS NULL THEN
    RETURN false;
  END IF;

  FOR v_tok IN SELECT trim(t) FROM regexp_split_to_table(v_clean_target, ',') AS t LOOP
    IF v_tok <> '' THEN
      v_has_token := true;
      v_tok_norm := public.normalize_event_class_token(v_tok);
      IF v_tok_norm IS NOT NULL AND v_tok_norm = v_student_norm THEN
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

-- ----------------------------------------------------------------------------
-- 3. Update Event Eligibility & Reporting Functions to Use event_target_class_matches
-- ----------------------------------------------------------------------------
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
      AND public.event_target_class_matches(a.target_class, st.class_name)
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
    AND public.event_target_class_matches(a.target_class, st.class_name);
$$;

DO $$
DECLARE
  v_def text;
  v_new_def text;
  v_sig text;
  v_sigs text[] := ARRAY[
    'public.get_event_student_report(uuid,uuid,text,text,text,text,text,integer,integer)',
    'public.hod_verify_event_attendance(uuid,uuid[])'
  ];
BEGIN
  FOREACH v_sig IN ARRAY v_sigs LOOP
    IF to_regprocedure(v_sig) IS NOT NULL THEN
      SELECT pg_get_functiondef(v_sig::regprocedure) INTO v_def;
      v_new_def := replace(
        v_def,
        '(NULLIF(trim(coalesce(a.target_class, '''')), '''') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))',
        'public.event_target_class_matches(a.target_class, st.class_name)'
      );
      v_new_def := replace(
        v_new_def,
        '(NULLIF(trim(coalesce(v_ev.target_class, '''')), '''') IS NULL' || E'\n' || '        OR lower(trim(v_ev.target_class)) = lower(trim(v_st.class_name)))',
        'public.event_target_class_matches(v_ev.target_class, v_st.class_name)'
      );
      v_new_def := replace(
        v_new_def,
        'lower(trim(a.target_class)) = lower(trim(st.class_name))',
        'public.event_target_class_matches(a.target_class, st.class_name)'
      );
      v_new_def := replace(
        v_new_def,
        'lower(trim(v_ev.target_class)) = lower(trim(v_st.class_name))',
        'public.event_target_class_matches(v_ev.target_class, v_st.class_name)'
      );
      IF v_new_def <> v_def THEN
        EXECUTE v_new_def;
      END IF;
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Re-assert Explicit Grants + Student SELECT Policies (No Missing Access)
-- ----------------------------------------------------------------------------
GRANT SELECT ON TABLE
  public.activities,
  public.event_attendance,
  public.event_feedback,
  public.event_feedback_forms,
  public.event_feedback_form_versions,
  public.event_feedback_sections,
  public.event_feedback_questions,
  public.event_feedback_question_options,
  public.event_feedback_responses,
  public.event_feedback_answers
TO authenticated;

REVOKE ALL ON FUNCTION public.normalize_event_class_token(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_event_class_token(text) TO authenticated;
REVOKE ALL ON FUNCTION public.event_target_class_matches(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.event_target_class_matches(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.parse_semester_number(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.event_target_year_matches(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.event_target_semester_matches(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_eligible_for_event(uuid) TO authenticated;

DROP POLICY IF EXISTS "student_select_activities" ON public.activities;
CREATE POLICY "student_select_activities" ON public.activities
  FOR SELECT TO authenticated
  USING (public.student_eligible_for_event(activities.id));

DROP POLICY IF EXISTS "eff_select_scoped" ON public.event_feedback_forms;
CREATE POLICY "eff_select_scoped" ON public.event_feedback_forms
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(event_feedback_forms.activity_id, false))
    OR (
      (SELECT public.is_student())
      AND event_feedback_forms.status IN ('Published','Closed')
      AND public.student_eligible_for_event(event_feedback_forms.activity_id)
    )
  );

DROP POLICY IF EXISTS "effv_select_scoped" ON public.event_feedback_form_versions;
CREATE POLICY "effv_select_scoped" ON public.event_feedback_form_versions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.event_feedback_forms f
      WHERE f.id = event_feedback_form_versions.form_id
        AND (
          (SELECT public.is_admin())
          OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(f.activity_id, false))
          OR (
            (SELECT public.is_student())
            AND event_feedback_form_versions.id = f.published_version_id
            AND f.status IN ('Published','Closed')
            AND public.student_eligible_for_event(f.activity_id)
          )
        )
    )
  );

DROP POLICY IF EXISTS "efs_select_scoped" ON public.event_feedback_sections;
CREATE POLICY "efs_select_scoped" ON public.event_feedback_sections
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.event_feedback_form_versions v
      JOIN public.event_feedback_forms f ON f.id = v.form_id
      WHERE v.id = event_feedback_sections.version_id
        AND (
          (SELECT public.is_admin())
          OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(f.activity_id, false))
          OR ((SELECT public.is_student()) AND v.id = f.published_version_id AND f.status IN ('Published','Closed') AND public.student_eligible_for_event(f.activity_id))
        )
    )
  );

DROP POLICY IF EXISTS "efq_select_scoped" ON public.event_feedback_questions;
CREATE POLICY "efq_select_scoped" ON public.event_feedback_questions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.event_feedback_sections s
      JOIN public.event_feedback_form_versions v ON v.id = s.version_id
      JOIN public.event_feedback_forms f ON f.id = v.form_id
      WHERE s.id = event_feedback_questions.section_id
        AND (
          (SELECT public.is_admin())
          OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(f.activity_id, false))
          OR ((SELECT public.is_student()) AND v.id = f.published_version_id AND f.status IN ('Published','Closed') AND public.student_eligible_for_event(f.activity_id))
        )
    )
  );

DROP POLICY IF EXISTS "efo_select_scoped" ON public.event_feedback_question_options;
CREATE POLICY "efo_select_scoped" ON public.event_feedback_question_options
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.event_feedback_questions q
      JOIN public.event_feedback_sections s ON s.id = q.section_id
      JOIN public.event_feedback_form_versions v ON v.id = s.version_id
      JOIN public.event_feedback_forms f ON f.id = v.form_id
      WHERE q.id = event_feedback_question_options.question_id
        AND (
          (SELECT public.is_admin())
          OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(f.activity_id, false))
          OR ((SELECT public.is_student()) AND v.id = f.published_version_id AND f.status IN ('Published','Closed') AND public.student_eligible_for_event(f.activity_id))
        )
    )
  );

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only)
-- 1. Restore parse_semester_number from 028_course_wise_semester_system.sql.
-- 2. Restore student_eligible_for_event, count_eligible_students_for_event,
--    get_event_student_report, hod_verify_event_attendance from 057.
-- 3. DROP FUNCTION IF EXISTS public.event_target_class_matches(text, text);
-- 4. DROP FUNCTION IF EXISTS public.normalize_event_class_token(text);
-- 5. NOTIFY pgrst, 'reload schema';
-- ============================================================================
