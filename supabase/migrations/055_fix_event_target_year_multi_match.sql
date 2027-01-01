-- ============================================================================
-- E-INSTITUTE: FIX MULTI-YEAR EVENT TARGETING (e.g. 'SY,TY') & YEAR ALIASES
-- Migration: 055_fix_event_target_year_multi_match.sql
-- Date: 2026-12-31
-- Status: PREPARED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites: Migration 054 (`activities.target_year`, `student_eligible_for_event`,
--                `count_eligible_students_for_event`, `get_event_student_report`,
--                `hod_can_access_event_scope`) applied.
--
-- Fixes:
--   - Adds immutable helpers:
--       * `public.normalize_event_year_token(text)`
--       * `public.event_target_year_matches(text, text)`
--       * `public.event_target_year_all_first_year(text)`
--   - Replaces exact scalar equality `lower(trim(a.target_year)) = lower(trim(st.year))`
--     in `student_eligible_for_event`, `count_eligible_students_for_event`, and
--     both CTEs of `get_event_student_report`.
--   - Updates `hod_can_access_event_scope` so DESH Group HOD requires EVERY
--     comma-separated token in `target_year` to satisfy `parse_is_first_year()`
--     (so 'FY,SY' fails closed).
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.activities') IS NULL
     OR to_regprocedure('public.student_eligible_for_event(uuid)') IS NULL
     OR to_regprocedure('public.count_eligible_students_for_event(uuid)') IS NULL
     OR to_regprocedure('public.hod_can_access_event_scope(text,uuid,text,text,text,boolean)') IS NULL
     OR to_regprocedure('public.parse_is_first_year(text)') IS NULL
     OR to_regprocedure('public.parse_semester_number(text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migration 054 before migration 055.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Year Token Normalization & Multi-Value Matching Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_event_year_token(p_raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN NULLIF(trim(coalesce(p_raw, '')), '') IS NULL THEN NULL
    WHEN lower(regexp_replace(trim(p_raw), '[.\s-]+', '', 'g')) IN (
      'fy','1','1st','1styr','1styear','first','firstyear','year1','fe','fydiploma','fydegree'
    ) THEN 'FY'
    WHEN lower(regexp_replace(trim(p_raw), '[.\s-]+', '', 'g')) IN (
      'sy','2','2nd','2ndyr','2ndyear','second','secondyear','year2','se','sydiploma','sydegree'
    ) THEN 'SY'
    WHEN lower(regexp_replace(trim(p_raw), '[.\s-]+', '', 'g')) IN (
      'ty','3','3rd','3rdyr','3rdyear','third','thirdyear','year3','te','tydiploma','tydegree'
    ) THEN 'TY'
    WHEN lower(regexp_replace(trim(p_raw), '[.\s-]+', '', 'g')) IN (
      'finalyear','final','finalyr','be','4','4th','4thyr','4thyear','fourth','fourthyear','year4','by'
    ) THEN 'Final Year'
    ELSE lower(trim(p_raw))
  END;
$$;

CREATE OR REPLACE FUNCTION public.event_target_year_matches(
  p_target_year text,
  p_student_year text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_clean_target text := NULLIF(trim(coalesce(p_target_year, '')), '');
  v_student_norm text := public.normalize_event_year_token(p_student_year);
  v_has_token boolean := false;
  v_tok text;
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
      IF public.normalize_event_year_token(v_tok) = v_student_norm THEN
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

CREATE OR REPLACE FUNCTION public.event_target_year_all_first_year(p_target_year text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_clean_target text := NULLIF(trim(coalesce(p_target_year, '')), '');
  v_has_token boolean := false;
  v_tok text;
BEGIN
  IF v_clean_target IS NULL THEN
    RETURN true;
  END IF;

  FOR v_tok IN SELECT trim(t) FROM regexp_split_to_table(v_clean_target, ',') AS t LOOP
    IF v_tok <> '' THEN
      v_has_token := true;
      IF NOT public.parse_is_first_year(v_tok) THEN
        RETURN false;
      END IF;
    END IF;
  END LOOP;

  RETURN v_has_token;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Update hod_can_access_event_scope (every token in target_year checked for DESH)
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
    RETURN true;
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
-- 3. Update student_eligible_for_event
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
      AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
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
      AND (
        NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL
        OR (
          public.parse_semester_number(a.target_semester) IS NOT NULL
          AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)
        )
      )
      AND (
        NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL
        OR lower(trim(a.target_class)) = lower(trim(st.class_name))
      )
  );
$$;

-- ----------------------------------------------------------------------------
-- 4. Update count_eligible_students_for_event
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.count_eligible_students_for_event(p_activity_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT count(*)::integer
  FROM public.activities a
  JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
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
    AND (
      NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL
      OR (
        public.parse_semester_number(a.target_semester) IS NOT NULL
        AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)
      )
    )
    AND (
      NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL
      OR lower(trim(a.target_class)) = lower(trim(st.class_name))
    );
$$;

-- ----------------------------------------------------------------------------
-- 5. Update get_event_student_report (both CTEs)
-- ----------------------------------------------------------------------------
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
    JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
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
      AND (NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL OR (public.parse_semester_number(a.target_semester) IS NOT NULL AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)))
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
    JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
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
      AND (NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL OR (public.parse_semester_number(a.target_semester) IS NOT NULL AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)))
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

REVOKE ALL ON FUNCTION public.normalize_event_year_token(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.event_target_year_matches(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.event_target_year_all_first_year(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_event_year_token(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.event_target_year_matches(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.event_target_year_all_first_year(text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only — Executable Verbatim 054 Restore)
-- NOTE: If migration 056 is applied, roll back 056 FIRST before rolling back 055.
-- ============================================================================
-- BEGIN;
--
-- -- 1. Restore exact 054 definition of hod_can_access_event_scope (054:292-406)
-- CREATE OR REPLACE FUNCTION public.hod_can_access_event_scope(
--   p_branch text,
--   p_branch_id uuid,
--   p_academic_level text,
--   p_year text,
--   p_semester text,
--   p_for_write boolean DEFAULT false
-- )
-- RETURNS boolean
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = public
-- AS $$
-- DECLARE
--   v_norm_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
--   v_norm_branch text := NULLIF(lower(trim(coalesce(p_branch, ''))), '');
--   v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
--   v_clean_year text := NULLIF(trim(coalesce(p_year, '')), '');
--   v_sem_num integer;
--   v_match_count integer := 0;
--   v_cb record;
-- BEGIN
--   IF (SELECT public.is_admin()) THEN
--     RETURN true;
--   END IF;
--   IF NOT (SELECT public.is_hod()) THEN
--     RETURN false;
--   END IF;
--
--   -- Campus-wide / level-wide events: read-only for HOD (never writable by HOD)
--   IF p_branch_id IS NULL AND v_norm_branch IS NULL THEN
--     IF p_for_write THEN
--       RETURN false;
--     END IF;
--     IF v_norm_level IS NULL THEN
--       RETURN true;
--     END IF;
--     RETURN EXISTS (
--       SELECT 1 FROM public.current_hod_branches() cb
--       WHERE upper(trim(cb.academic_level)) = v_norm_level
--     );
--   END IF;
--
--   -- Fail closed on write if branch_id or academic_level missing
--   IF p_for_write AND (p_branch_id IS NULL OR v_norm_level IS NULL) THEN
--     RETURN false;
--   END IF;
--
--   -- Exact branch resolution inside caller's assigned branches (normal prio 0 beats group prio 1)
--   IF p_branch_id IS NOT NULL THEN
--     SELECT count(*) INTO v_match_count
--     FROM public.current_hod_branches() cb
--     WHERE cb.branch_id = p_branch_id
--       AND (v_norm_level IS NULL OR upper(trim(cb.academic_level)) = v_norm_level);
--
--     IF v_match_count <> 1 THEN
--       RETURN false;
--     END IF;
--
--     SELECT * INTO v_cb
--     FROM public.current_hod_branches() cb
--     WHERE cb.branch_id = p_branch_id
--       AND (v_norm_level IS NULL OR upper(trim(cb.academic_level)) = v_norm_level)
--     LIMIT 1;
--   ELSE
--     -- Legacy NULL branch_id read fallback: require explicit academic_level and unambiguous 1-row match
--     IF v_norm_level IS NULL THEN
--       RETURN false;
--     END IF;
--
--     SELECT count(*) INTO v_match_count
--     FROM public.current_hod_branches() cb
--     WHERE upper(trim(cb.academic_level)) = v_norm_level
--       AND lower(trim(cb.branch_name)) = v_norm_branch;
--
--     IF v_match_count <> 1 THEN
--       RETURN false;
--     END IF;
--
--     SELECT * INTO v_cb
--     FROM public.current_hod_branches() cb
--     WHERE upper(trim(cb.academic_level)) = v_norm_level
--       AND lower(trim(cb.branch_name)) = v_norm_branch
--     LIMIT 1;
--   END IF;
--
--   -- Per-branch DESH Group / First-Year-Only enforcement (safe even when HOD holds BOTH normal & group roles!)
--   IF v_cb.is_group_assignment OR v_cb.first_year_only OR v_cb.max_semester IS NOT NULL THEN
--     IF v_clean_sem IS NULL THEN
--       RETURN false; -- Never permit NULL semester on a DESH Group branch
--     END IF;
--     v_sem_num := public.parse_semester_number(v_clean_sem);
--     IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND coalesce(v_cb.max_semester, 2) THEN
--       RETURN false;
--     END IF;
--     IF v_clean_year IS NOT NULL AND NOT public.parse_is_first_year(v_clean_year) THEN
--       RETURN false;
--     END IF;
--     RETURN true;
--   END IF;
--
--   -- Normal Branch HOD: full semester/year scope within matched branch
--   IF v_clean_sem IS NOT NULL THEN
--     v_sem_num := public.parse_semester_number(v_clean_sem);
--     IF v_sem_num IS NULL THEN
--       RETURN NOT p_for_write;
--     END IF;
--     RETURN public.is_semester_valid_for_course(v_sem_num, v_cb.academic_level);
--   END IF;
--
--   RETURN true;
-- END;
-- $$;
--
-- -- 2. Restore exact 054 definition of student_eligible_for_event (054:428-489)
-- CREATE OR REPLACE FUNCTION public.student_eligible_for_event(p_activity_id uuid)
-- RETURNS boolean
-- LANGUAGE sql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = public
-- AS $$
--   SELECT (SELECT public.is_student()) AND EXISTS (
--     SELECT 1
--     FROM public.activities a
--     JOIN public.students st ON st.id = (SELECT public.current_student_id())
--     WHERE a.id = p_activity_id
--       AND a.event_status IN ('Published','Completed')
--       AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
--       AND (
--         -- Campus-wide or level-wide event
--         (
--           a.branch_id IS NULL
--           AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
--           AND (
--             a.academic_level IS NULL
--             OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
--           )
--         )
--         -- Exact branch_id match with level verification
--         OR (
--           a.branch_id IS NOT NULL
--           AND st.branch_id IS NOT NULL
--           AND a.branch_id = st.branch_id
--           AND (
--             a.academic_level IS NULL
--             OR st.academic_level IS NULL
--             OR upper(trim(a.academic_level)) = upper(trim(st.academic_level))
--           )
--         )
--         -- Strict legacy text fallback (requires matching non-NULL academic_level)
--         OR (
--           (a.branch_id IS NULL OR st.branch_id IS NULL)
--           AND a.academic_level IS NOT NULL
--           AND st.academic_level IS NOT NULL
--           AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
--           AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
--           AND lower(trim(a.target_branch)) = lower(trim(st.branch))
--         )
--       )
--       AND (
--         NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL
--         OR lower(trim(a.target_year)) = lower(trim(st.year))
--       )
--       AND (
--         NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL
--         OR (
--           public.parse_semester_number(a.target_semester) IS NOT NULL
--           AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)
--         )
--       )
--       AND (
--         NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL
--         OR lower(trim(a.target_class)) = lower(trim(st.class_name))
--       )
--   );
-- $$;
--
-- -- 3. Restore exact 054 definition of count_eligible_students_for_event (054:492-546)
-- CREATE OR REPLACE FUNCTION public.count_eligible_students_for_event(p_activity_id uuid)
-- RETURNS integer
-- LANGUAGE sql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = public
-- AS $$
--   SELECT count(*)::integer
--   FROM public.activities a
--   JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
--   WHERE a.id = p_activity_id
--     AND (
--       (
--         a.branch_id IS NULL
--         AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
--         AND (
--           a.academic_level IS NULL
--           OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
--         )
--       )
--       OR (
--         a.branch_id IS NOT NULL
--         AND st.branch_id IS NOT NULL
--         AND a.branch_id = st.branch_id
--         AND (
--           a.academic_level IS NULL
--           OR st.academic_level IS NULL
--           OR upper(trim(a.academic_level)) = upper(trim(st.academic_level))
--         )
--       )
--       OR (
--         (a.branch_id IS NULL OR st.branch_id IS NULL)
--         AND a.academic_level IS NOT NULL
--         AND st.academic_level IS NOT NULL
--         AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
--         AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
--         AND lower(trim(a.target_branch)) = lower(trim(st.branch))
--       )
--     )
--     AND (
--       NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL
--       OR lower(trim(a.target_year)) = lower(trim(st.year))
--     )
--     AND (
--       NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL
--       OR (
--         public.parse_semester_number(a.target_semester) IS NOT NULL
--         AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)
--       )
--     )
--     AND (
--       NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL
--       OR lower(trim(a.target_class)) = lower(trim(st.class_name))
--     );
-- $$;
--
-- -- 4. Restore exact 054 definition of get_event_student_report (054:2185-2385)
-- CREATE OR REPLACE FUNCTION public.get_event_student_report(
--   p_activity_id uuid,
--   p_branch_id uuid DEFAULT NULL,
--   p_year text DEFAULT NULL,
--   p_semester text DEFAULT NULL,
--   p_class_name text DEFAULT NULL,
--   p_feedback_status text DEFAULT NULL,
--   p_attendance_status text DEFAULT NULL,
--   p_limit integer DEFAULT 50,
--   p_offset integer DEFAULT 0
-- )
-- RETURNS jsonb
-- LANGUAGE plpgsql
-- STABLE
-- SECURITY DEFINER
-- SET search_path = public
-- AS $$
-- DECLARE
--   v_limit integer := GREATEST(1, LEAST(coalesce(p_limit, 50), 200));
--   v_offset integer := GREATEST(0, coalesce(p_offset, 0));
--   v_total integer := 0;
--   v_rows jsonb := '[]'::jsonb;
-- BEGIN
--   IF NOT (SELECT public.is_account_active()) THEN
--     RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
--   END IF;
--   IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, false) THEN
--     RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
--   END IF;
--
--   WITH eligible_students AS (
--     SELECT st.id, st.roll_no, st.name, st.branch_id, st.branch, st.academic_level, st.year, st.semester, st.class_name
--     FROM public.activities a
--     JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
--     WHERE a.id = p_activity_id
--       AND (
--         (
--           a.branch_id IS NULL AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
--           AND (a.academic_level IS NULL OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))))
--         )
--         OR (
--           a.branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND a.branch_id = st.branch_id
--           AND (a.academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
--         )
--         OR (
--           (a.branch_id IS NULL OR st.branch_id IS NULL)
--           AND a.academic_level IS NOT NULL AND st.academic_level IS NOT NULL
--           AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
--           AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
--           AND lower(trim(a.target_branch)) = lower(trim(st.branch))
--         )
--       )
--       AND (NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL OR lower(trim(a.target_year)) = lower(trim(st.year)))
--       AND (NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL OR (public.parse_semester_number(a.target_semester) IS NOT NULL AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)))
--       AND (NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))
--       AND (
--         (SELECT public.is_admin())
--         OR public.hod_can_access_event_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false)
--       )
--       AND (p_branch_id IS NULL OR st.branch_id = p_branch_id)
--       AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR lower(trim(st.year)) = lower(trim(p_year)))
--       AND (NULLIF(trim(coalesce(p_semester, '')), '') IS NULL OR public.parse_semester_number(st.semester) = public.parse_semester_number(p_semester))
--       AND (NULLIF(trim(coalesce(p_class_name, '')), '') IS NULL OR lower(trim(st.class_name)) = lower(trim(p_class_name)))
--   ),
--   latest_fb AS (
--     SELECT DISTINCT ON (r.student_id)
--       r.student_id, r.id AS response_id, r.submitted_at, r.attendance_sync_status
--     FROM public.event_feedback_responses r
--     WHERE r.activity_id = p_activity_id
--     ORDER BY r.student_id, r.submission_seq DESC
--   ),
--   combined AS (
--     SELECT
--       es.id AS student_id,
--       es.roll_no,
--       es.name,
--       es.branch,
--       es.branch_id,
--       es.academic_level,
--       es.year,
--       es.semester,
--       es.class_name,
--       CASE
--         WHEN lf.response_id IS NOT NULL THEN 'SUBMITTED'
--         WHEN leg.id IS NOT NULL THEN 'SUBMITTED_LEGACY'
--         ELSE 'PENDING'
--       END AS feedback_status,
--       coalesce(lf.submitted_at, leg.submitted_at) AS feedback_submitted_at,
--       lf.response_id,
--       lf.attendance_sync_status,
--       CASE
--         WHEN ea.id IS NULL THEN 'NOT_RECORDED'
--         WHEN ea.verification_status = 'VERIFIED' THEN 'VERIFIED'
--         ELSE 'RECORDED_UNVERIFIED'
--       END AS attendance_status,
--       ea.verification_method,
--       ea.recorded_at AS attendance_recorded_at,
--       ea.verified_at AS attendance_verified_at
--     FROM eligible_students es
--     LEFT JOIN latest_fb lf ON lf.student_id = es.id
--     LEFT JOIN public.event_feedback leg ON leg.activity_id = p_activity_id AND leg.student_id = es.id
--     LEFT JOIN public.event_attendance ea ON ea.activity_id = p_activity_id AND ea.student_id = es.id
--   ),
--   filtered AS (
--     SELECT * FROM combined c
--     WHERE (NULLIF(upper(trim(coalesce(p_feedback_status, ''))), '') IS NULL OR c.feedback_status = upper(trim(p_feedback_status)))
--       AND (NULLIF(upper(trim(coalesce(p_attendance_status, ''))), '') IS NULL OR c.attendance_status = upper(trim(p_attendance_status)))
--   )
--   SELECT count(*)::integer INTO v_total FROM filtered;
--
--   WITH eligible_students AS (
--     SELECT st.id, st.roll_no, st.name, st.branch_id, st.branch, st.academic_level, st.year, st.semester, st.class_name
--     FROM public.activities a
--     JOIN public.students st ON COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
--     WHERE a.id = p_activity_id
--       AND (
--         (
--           a.branch_id IS NULL AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
--           AND (a.academic_level IS NULL OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))))
--         )
--         OR (
--           a.branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND a.branch_id = st.branch_id
--           AND (a.academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
--         )
--         OR (
--           (a.branch_id IS NULL OR st.branch_id IS NULL)
--           AND a.academic_level IS NOT NULL AND st.academic_level IS NOT NULL
--           AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
--           AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
--           AND lower(trim(a.target_branch)) = lower(trim(st.branch))
--         )
--       )
--       AND (NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL OR lower(trim(a.target_year)) = lower(trim(st.year)))
--       AND (NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL OR (public.parse_semester_number(a.target_semester) IS NOT NULL AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)))
--       AND (NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))
--       AND (
--         (SELECT public.is_admin())
--         OR public.hod_can_access_event_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false)
--       )
--       AND (p_branch_id IS NULL OR st.branch_id = p_branch_id)
--       AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR lower(trim(st.year)) = lower(trim(p_year)))
--       AND (NULLIF(trim(coalesce(p_semester, '')), '') IS NULL OR public.parse_semester_number(st.semester) = public.parse_semester_number(p_semester))
--       AND (NULLIF(trim(coalesce(p_class_name, '')), '') IS NULL OR lower(trim(st.class_name)) = lower(trim(p_class_name)))
--   ),
--   latest_fb AS (
--     SELECT DISTINCT ON (r.student_id)
--       r.student_id, r.id AS response_id, r.submitted_at, r.attendance_sync_status
--     FROM public.event_feedback_responses r
--     WHERE r.activity_id = p_activity_id
--     ORDER BY r.student_id, r.submission_seq DESC
--   ),
--   combined AS (
--     SELECT
--       es.id AS student_id,
--       es.roll_no,
--       es.name,
--       es.branch,
--       es.branch_id,
--       es.academic_level,
--       es.year,
--       es.semester,
--       es.class_name,
--       CASE
--         WHEN lf.response_id IS NOT NULL THEN 'SUBMITTED'
--         WHEN leg.id IS NOT NULL THEN 'SUBMITTED_LEGACY'
--         ELSE 'PENDING'
--       END AS feedback_status,
--       coalesce(lf.submitted_at, leg.submitted_at) AS feedback_submitted_at,
--       lf.response_id,
--       lf.attendance_sync_status,
--       CASE
--         WHEN ea.id IS NULL THEN 'NOT_RECORDED'
--         WHEN ea.verification_status = 'VERIFIED' THEN 'VERIFIED'
--         ELSE 'RECORDED_UNVERIFIED'
--       END AS attendance_status,
--       ea.verification_method,
--       ea.recorded_at AS attendance_recorded_at,
--       ea.verified_at AS attendance_verified_at
--     FROM eligible_students es
--     LEFT JOIN latest_fb lf ON lf.student_id = es.id
--     LEFT JOIN public.event_feedback leg ON leg.activity_id = p_activity_id AND leg.student_id = es.id
--     LEFT JOIN public.event_attendance ea ON ea.activity_id = p_activity_id AND ea.student_id = es.id
--   ),
--   filtered AS (
--     SELECT * FROM combined c
--     WHERE (NULLIF(upper(trim(coalesce(p_feedback_status, ''))), '') IS NULL OR c.feedback_status = upper(trim(p_feedback_status)))
--       AND (NULLIF(upper(trim(coalesce(p_attendance_status, ''))), '') IS NULL OR c.attendance_status = upper(trim(p_attendance_status)))
--     ORDER BY c.roll_no ASC, c.name ASC
--     LIMIT v_limit OFFSET v_offset
--   )
--   SELECT coalesce(jsonb_agg(to_jsonb(filtered)), '[]'::jsonb) INTO v_rows FROM filtered;
--
--   RETURN jsonb_build_object(
--     'total_count', v_total,
--     'limit', v_limit,
--     'offset', v_offset,
--     'rows', v_rows
--   );
-- END;
-- $$;
--
-- -- 5. Preserve exact 054 function grants/revokes explicitly
-- REVOKE ALL ON FUNCTION public.hod_can_access_event_scope(text, uuid, text, text, text, boolean) FROM PUBLIC, anon;
-- REVOKE ALL ON FUNCTION public.student_eligible_for_event(uuid) FROM PUBLIC, anon;
-- REVOKE ALL ON FUNCTION public.count_eligible_students_for_event(uuid) FROM PUBLIC, anon, authenticated;
-- REVOKE ALL ON FUNCTION public.get_event_student_report(uuid, uuid, text, text, text, text, text, integer, integer) FROM PUBLIC, anon;
-- GRANT EXECUTE ON FUNCTION public.hod_can_access_event_scope(text, uuid, text, text, text, boolean) TO authenticated;
-- GRANT EXECUTE ON FUNCTION public.student_eligible_for_event(uuid) TO authenticated;
-- GRANT EXECUTE ON FUNCTION public.get_event_student_report(uuid, uuid, text, text, text, text, text, integer, integer) TO authenticated;
--
-- -- 6. Drop 055 helpers in strict reverse dependency order
-- DROP FUNCTION IF EXISTS public.event_target_year_all_first_year(text);
-- DROP FUNCTION IF EXISTS public.event_target_year_matches(text, text);
-- DROP FUNCTION IF EXISTS public.normalize_event_year_token(text);
--
-- NOTIFY pgrst, 'reload schema';
--
-- COMMIT;
