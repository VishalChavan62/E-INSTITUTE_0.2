-- ============================================================================
-- E-INSTITUTE: FLOW & CONNECTION FIXES (ADDITIVE LOCAL MIGRATION)
-- Migration: 058_flow_and_connection_fixes.sql
-- Date: 2027-01-01
-- Status: LOCAL ONLY — DO NOT EXECUTE ON PRODUCTION WITHOUT APPROVAL.
-- Prerequisites: Migrations 048, 052, 055, 056, 057 applied.
--
-- Fixes:
--   1. Aligns hod_can_access_event_scope() with 057 event_target_semester_matches()
--      so comma-separated target_semester values (e.g. '1,2') validate every token
--      instead of rejecting/ignoring multi-semester strings.
--   2. Returns academic_level & email from student_reissue_credential_fallback()
--      matching IssuedStudentCredential and CSV export columns.
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.parse_semester_number(text)') IS NULL
     OR to_regprocedure('public.is_semester_valid_for_course(integer,text)') IS NULL
     OR to_regprocedure('public.event_target_year_all_first_year(text)') IS NULL
     OR to_regprocedure('public.student_reissue_credential_fallback(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 052-057 before migration 058.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Validate every CSV token in target_semester inside hod_can_access_event_scope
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
  v_tok text;
  v_has_sem_token boolean := false;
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
    FOR v_tok IN SELECT trim(t) FROM regexp_split_to_table(v_clean_sem, ',') AS t LOOP
      IF v_tok <> '' THEN
        v_has_sem_token := true;
        v_sem_num := public.parse_semester_number(v_tok);
        IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND coalesce(v_cb.max_semester, 2) THEN
          RETURN false;
        END IF;
      END IF;
    END LOOP;
    IF NOT v_has_sem_token THEN
      RETURN false;
    END IF;
    IF v_clean_year IS NOT NULL AND NOT public.event_target_year_all_first_year(v_clean_year) THEN
      RETURN false;
    END IF;
    RETURN true;
  END IF;

  IF v_clean_sem IS NOT NULL THEN
    FOR v_tok IN SELECT trim(t) FROM regexp_split_to_table(v_clean_sem, ',') AS t LOOP
      IF v_tok <> '' THEN
        v_has_sem_token := true;
        v_sem_num := public.parse_semester_number(v_tok);
        IF v_sem_num IS NULL THEN
          IF p_for_write THEN
            RETURN false;
          END IF;
          RETURN true;
        END IF;
        IF NOT public.is_semester_valid_for_course(v_sem_num, v_cb.academic_level) THEN
          RETURN false;
        END IF;
      END IF;
    END LOOP;
    IF NOT v_has_sem_token THEN
      RETURN NOT p_for_write;
    END IF;
    RETURN true;
  END IF;

  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Return academic_level & email from student_reissue_credential_fallback
--    (preserves exact 052 authorization & recovery logic)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_def text;
  v_new_def text;
BEGIN
  SELECT pg_get_functiondef('public.student_reissue_credential_fallback(uuid)'::regprocedure)
  INTO v_def;

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'student_reissue_credential_fallback(uuid) not found.';
  END IF;

  IF position('''academic_level''' IN v_def) = 0 THEN
    v_new_def := replace(
      v_def,
      '''recovery_version'', v_next_ver, ''temporary_password'', v_temp_pw',
      '''academic_level'', v_stu.academic_level, ''email'', v_stu.email, ''recovery_version'', v_next_ver, ''temporary_password'', v_temp_pw'
    );
    IF v_new_def = v_def THEN
      RAISE EXCEPTION 'Unexpected student_reissue_credential_fallback return shape; review manually before applying 058.';
    END IF;
    EXECUTE v_new_def;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.hod_can_access_event_scope(text, uuid, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_can_access_event_scope(text, uuid, text, text, text, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.student_reissue_credential_fallback(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_reissue_credential_fallback(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only)
-- 1. Restore public.hod_can_access_event_scope from 056_hod_only_event_management_and_rls_cleanup.sql.
-- 2. Restore public.student_reissue_credential_fallback from 052_final_security_and_desh_fixes.sql.
-- 3. NOTIFY pgrst, 'reload schema';
-- ============================================================================
