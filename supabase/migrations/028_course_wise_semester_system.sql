-- ============================================================================
-- E-INSTITUTE: COURSE-WISE SEMESTER SYSTEM (DIPLOMA 1-6 / DEGREE 1-8)
-- Migration: 028_course_wise_semester_system.sql
-- Purpose:
--   1. Upgrade `public.semesters` master table to support Semesters 1..8 with
--      `academic_levels` scoping:
--        * Diploma -> Semester 1..6 (FY: 1,2 | SY: 3,4 | TY: 5,6)
--        * Degree  -> Semester 1..8 (FY: 1,2 | SY: 3,4 | TY: 5,6 | Final Year: 7,8)
--   2. Update canonical semester & academic-year parsing/mapping helpers and
--      triggers across all semester-bearing academic tables + `public.subjects`.
--   3. Reject invalid Course Type + Semester/Year combinations at BOTH the
--      database constraint/trigger layer and Supabase RLS policy layer.
--   4. Upgrade HOD branch+semester RLS policies across semester-bearing tables
--      without altering or weakening existing Admin, Faculty, Student, or
--      Coordinator access policies or mutating historical Semester 1..6 rows.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Upgrade `public.semesters` Master Table (Semesters 1..8 + `academic_levels`)
-- ----------------------------------------------------------------------------
ALTER TABLE public.semesters
  ADD COLUMN IF NOT EXISTS academic_levels text[] NOT NULL DEFAULT ARRAY['DIPLOMA', 'DEGREE']::text[];

ALTER TABLE public.semesters
  DROP CONSTRAINT IF EXISTS semesters_number_range_check,
  DROP CONSTRAINT IF EXISTS semesters_academic_year_check,
  DROP CONSTRAINT IF EXISTS semesters_academic_year_mapping_check,
  DROP CONSTRAINT IF EXISTS semesters_academic_levels_check;

UPDATE public.semesters
SET
  academic_year = CASE
    WHEN semester_number IN (1, 2) THEN 'FY'
    WHEN semester_number IN (3, 4) THEN 'SY'
    WHEN semester_number IN (5, 6) THEN 'TY'
    WHEN semester_number IN (7, 8) THEN 'Final Year'
    ELSE academic_year
  END,
  academic_levels = CASE
    WHEN semester_number BETWEEN 1 AND 6 THEN ARRAY['DIPLOMA', 'DEGREE']::text[]
    WHEN semester_number IN (7, 8) THEN ARRAY['DEGREE']::text[]
    ELSE academic_levels
  END
WHERE semester_number BETWEEN 1 AND 8;

INSERT INTO public.semesters (
  semester_number,
  semester_code,
  display_name,
  academic_year,
  academic_levels,
  status,
  sort_order
)
VALUES
  (1, '1', 'Semester 1', 'FY', ARRAY['DIPLOMA', 'DEGREE']::text[], 'ACTIVE', 1),
  (2, '2', 'Semester 2', 'FY', ARRAY['DIPLOMA', 'DEGREE']::text[], 'ACTIVE', 2),
  (3, '3', 'Semester 3', 'SY', ARRAY['DIPLOMA', 'DEGREE']::text[], 'ACTIVE', 3),
  (4, '4', 'Semester 4', 'SY', ARRAY['DIPLOMA', 'DEGREE']::text[], 'ACTIVE', 4),
  (5, '5', 'Semester 5', 'TY', ARRAY['DIPLOMA', 'DEGREE']::text[], 'ACTIVE', 5),
  (6, '6', 'Semester 6', 'TY', ARRAY['DIPLOMA', 'DEGREE']::text[], 'ACTIVE', 6),
  (7, '7', 'Semester 7', 'Final Year', ARRAY['DEGREE']::text[], 'ACTIVE', 7),
  (8, '8', 'Semester 8', 'Final Year', ARRAY['DEGREE']::text[], 'ACTIVE', 8)
ON CONFLICT (semester_number) DO UPDATE
SET
  semester_code = EXCLUDED.semester_code,
  display_name = EXCLUDED.display_name,
  academic_year = EXCLUDED.academic_year,
  academic_levels = EXCLUDED.academic_levels,
  sort_order = EXCLUDED.sort_order;

ALTER TABLE public.semesters
  ADD CONSTRAINT semesters_number_range_check
    CHECK (semester_number BETWEEN 1 AND 8),
  ADD CONSTRAINT semesters_academic_year_check
    CHECK (academic_year IN ('FY', 'SY', 'TY', 'Final Year')),
  ADD CONSTRAINT semesters_academic_year_mapping_check CHECK (
    (semester_number IN (1, 2) AND academic_year = 'FY') OR
    (semester_number IN (3, 4) AND academic_year = 'SY') OR
    (semester_number IN (5, 6) AND academic_year = 'TY') OR
    (semester_number IN (7, 8) AND academic_year = 'Final Year')
  ),
  ADD CONSTRAINT semesters_academic_levels_check CHECK (
    (semester_number BETWEEN 1 AND 6 AND academic_levels = ARRAY['DIPLOMA', 'DEGREE']::text[]) OR
    (semester_number IN (7, 8) AND academic_levels = ARRAY['DEGREE']::text[])
  );

-- ----------------------------------------------------------------------------
-- 2. Upgrade Canonical Semester & Academic Year Helpers (1..8 + Final Year)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parse_semester_number(p_raw text)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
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

  v_match := regexp_match(v_cleaned, '^(?:sem(?:ester)?[\s_-]*)?0*([1-8])$');
  IF v_match IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN v_match[1]::integer;
END;
$$;

CREATE OR REPLACE FUNCTION public.normalize_academic_year(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_cleaned text;
BEGIN
  IF p_raw IS NULL THEN
    RETURN NULL;
  END IF;

  v_cleaned := trim(regexp_replace(lower(trim(p_raw)), '[\s_.-]+', ' ', 'g'));
  IF v_cleaned = '' THEN
    RETURN NULL;
  END IF;

  IF v_cleaned IN ('fy', 'first year', '1st year', '1st yr', 'first') THEN
    RETURN 'FY';
  ELSIF v_cleaned IN ('sy', 'second year', '2nd year', '2nd yr', 'second') THEN
    RETURN 'SY';
  ELSIF v_cleaned IN ('ty', 'third year', '3rd year', '3rd yr', 'third') THEN
    RETURN 'TY';
  ELSIF v_cleaned IN (
    'final year', 'final', 'final yr',
    'fourth year', '4th year', '4th yr', 'fourth',
    'be', 'b e', 'ly', 'last year'
  ) THEN
    RETURN 'Final Year';
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_expected_academic_year_for_semester(p_sem_num integer)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_sem_num IN (1, 2) THEN
    RETURN 'FY';
  ELSIF p_sem_num IN (3, 4) THEN
    RETURN 'SY';
  ELSIF p_sem_num IN (5, 6) THEN
    RETURN 'TY';
  ELSIF p_sem_num IN (7, 8) THEN
    RETURN 'Final Year';
  END IF;
  RETURN NULL;
END;
$$;

-- Validates semester number against public.semesters and Course Type (`DIPLOMA` 1..6 / `DEGREE` 1..8)
CREATE OR REPLACE FUNCTION public.is_semester_valid_for_course(
  p_sem_num integer,
  p_academic_level text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
BEGIN
  IF p_sem_num IS NULL OR p_sem_num NOT BETWEEN 1 AND 8 THEN
    RETURN false;
  END IF;

  IF v_level IS NOT NULL AND v_level NOT IN ('DIPLOMA', 'DEGREE') THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.semesters s
    WHERE s.semester_number = p_sem_num
      AND s.status = 'ACTIVE'
      AND (v_level IS NULL OR v_level = ANY(s.academic_levels))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.is_semester_valid_for_course(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_semester_valid_for_course(integer, text) TO authenticated;

-- Resolves authoritative academic_level for trigger validation without column assumptions
CREATE OR REPLACE FUNCTION public.resolve_course_level_for_semester_check(
  p_academic_level text DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_subject_id uuid DEFAULT NULL,
  p_lab_id uuid DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_explicit text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_from_branch_id text;
  v_from_subject text;
  v_from_lab text;
  v_scope jsonb;
  v_hod_level text;
  v_distinct_levels integer := 0;
  v_single_level text;
BEGIN
  IF p_branch_id IS NOT NULL THEN
    SELECT upper(trim(b.academic_level)) INTO v_from_branch_id
    FROM public.branches b
    WHERE b.id = p_branch_id
    LIMIT 1;
  END IF;

  IF v_explicit IN ('DIPLOMA', 'DEGREE') AND v_from_branch_id IN ('DIPLOMA', 'DEGREE') THEN
    IF v_explicit <> v_from_branch_id THEN
      RAISE EXCEPTION 'Mismatched Course Type (%) and selected branch (%).', v_explicit, v_from_branch_id;
    END IF;
    RETURN v_explicit;
  END IF;

  IF v_explicit IN ('DIPLOMA', 'DEGREE') THEN
    RETURN v_explicit;
  END IF;

  IF v_from_branch_id IN ('DIPLOMA', 'DEGREE') THEN
    RETURN v_from_branch_id;
  END IF;

  IF p_subject_id IS NOT NULL AND to_regclass('public.subjects') IS NOT NULL THEN
    SELECT upper(trim(s.academic_level)) INTO v_from_subject
    FROM public.subjects s
    WHERE s.id = p_subject_id
    LIMIT 1;
    IF v_from_subject IN ('DIPLOMA', 'DEGREE') THEN
      RETURN v_from_subject;
    END IF;
  END IF;

  IF p_lab_id IS NOT NULL THEN
    SELECT COALESCE(upper(trim(l.academic_level)), upper(trim(b.academic_level))) INTO v_from_lab
    FROM public.labs l
    LEFT JOIN public.branches b ON b.id = l.branch_id
    WHERE l.id = p_lab_id
    LIMIT 1;
    IF v_from_lab IN ('DIPLOMA', 'DEGREE') THEN
      RETURN v_from_lab;
    END IF;
  END IF;

  IF public.is_hod() AND NOT public.is_admin() THEN
    v_scope := public.current_hod_scope();
    v_hod_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
    IF v_hod_level IN ('DIPLOMA', 'DEGREE') THEN
      RETURN v_hod_level;
    END IF;
  END IF;

  IF NULLIF(trim(coalesce(p_branch, '')), '') IS NOT NULL THEN
    SELECT count(DISTINCT b.academic_level), max(b.academic_level)
    INTO v_distinct_levels, v_single_level
    FROM public.branches b
    WHERE lower(trim(b.branch_name)) = lower(trim(p_branch))
      AND b.status = 'ACTIVE';

    IF v_distinct_levels = 1 AND v_single_level IN ('DIPLOMA', 'DEGREE') THEN
      RETURN v_single_level;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_course_level_for_semester_check(text, uuid, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_course_level_for_semester_check(text, uuid, text, uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Course-Aware `resolve_and_validate_year_semester` & Trigger Upgrades
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.resolve_and_validate_year_semester(text, text, uuid, boolean, boolean, text, boolean);

CREATE OR REPLACE FUNCTION public.resolve_and_validate_year_semester(
  p_raw_year text,
  p_raw_semester text,
  p_semester_id uuid,
  p_sem_id_changed boolean,
  p_sem_text_changed boolean,
  p_mode text DEFAULT 'required',
  p_enforce_year boolean DEFAULT true,
  p_academic_level text DEFAULT NULL,
  p_branch_text text DEFAULT NULL
)
RETURNS TABLE (
  out_year text,
  out_semester text,
  out_semester_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sem public.semesters%rowtype;
  v_num integer;
  v_clean_sem text := NULLIF(trim(coalesce(p_raw_semester, '')), '');
  v_clean_year text := NULLIF(trim(coalesce(p_raw_year, '')), '');
  v_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_norm_year text;
BEGIN
  IF v_level IS NOT NULL AND v_level NOT IN ('DIPLOMA', 'DEGREE') THEN
    RAISE EXCEPTION 'Invalid Course Type "%". Allowed values are DIPLOMA and DEGREE.', p_academic_level;
  END IF;

  -- 1. Resolve semester row from semester_id or semester text
  IF p_semester_id IS NOT NULL AND (v_clean_sem IS NULL OR (p_sem_id_changed AND NOT p_sem_text_changed)) THEN
    SELECT * INTO v_sem
    FROM public.semesters
    WHERE id = p_semester_id
      AND status = 'ACTIVE'
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Invalid semester_id reference. Selected semester must be active.';
    END IF;
  ELSIF v_clean_sem IS NULL THEN
    IF p_mode = 'nullable' THEN
      IF p_enforce_year AND v_clean_year IS NOT NULL THEN
        v_norm_year := public.normalize_academic_year(v_clean_year);
        IF v_norm_year IS NULL THEN
          RAISE EXCEPTION 'Invalid Academic Year "%". Allowed values: FY, SY, TY, Final Year (Degree).', v_clean_year;
        END IF;
        IF v_level = 'DIPLOMA' AND v_norm_year = 'Final Year' THEN
          RAISE EXCEPTION 'Invalid Academic Year (Final Year) for Diploma. Diploma supports only FY, SY, and TY (Semesters 1 to 6).';
        END IF;
      ELSE
        v_norm_year := NULL;
      END IF;

      out_year := v_norm_year;
      out_semester := NULL;
      out_semester_id := NULL;
      RETURN NEXT;
      RETURN;
    END IF;

    RAISE EXCEPTION 'Semester is required (1 to 6 for Diploma, 1 to 8 for Degree).';
  ELSE
    v_num := public.parse_semester_number(v_clean_sem);
    IF v_num IS NULL THEN
      RAISE EXCEPTION 'Invalid semester value "%". Allowed semesters are 1 to 6 for Diploma and 1 to 8 for Degree.', v_clean_sem;
    END IF;

    SELECT * INTO v_sem
    FROM public.semesters
    WHERE semester_number = v_num
      AND status = 'ACTIVE'
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Semester % is not active in the semesters master table.', v_num;
    END IF;

    IF p_semester_id IS NOT NULL AND p_sem_id_changed AND p_semester_id <> v_sem.id THEN
      RAISE EXCEPTION 'Mismatched semester_id for %.', v_sem.display_name;
    END IF;
  END IF;

  -- 2. Enforce Course Type <-> Semester rule (Diploma: 1..6, Degree: 1..8)
  IF v_level IS NOT NULL AND NOT (v_level = ANY(v_sem.academic_levels)) THEN
    RAISE EXCEPTION 'Invalid Course Type and Semester: Diploma courses support only Semester 1 to Semester 6. % belongs to Degree.', v_sem.display_name;
  END IF;

  -- Require explicit Degree scope whenever Degree-only semesters (7 or 8) are assigned to named branches
  IF v_sem.semester_number IN (7, 8)
     AND v_level IS NULL
     AND p_enforce_year
     AND NULLIF(trim(coalesce(p_branch_text, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Course Type (DEGREE) or a Degree branch is required to assign %.', v_sem.display_name;
  END IF;

  -- 3. Resolve and enforce Academic Year <-> Semester mapping against public.semesters
  IF p_enforce_year THEN
    IF v_clean_year IS NULL THEN
      IF p_mode = 'nullable' THEN
        v_norm_year := v_sem.academic_year;
      ELSE
        RAISE EXCEPTION 'Academic Year is required (FY, SY, TY for Diploma; FY, SY, TY, Final Year for Degree).';
      END IF;
    ELSE
      v_norm_year := public.normalize_academic_year(v_clean_year);
      IF v_norm_year IS NULL THEN
        RAISE EXCEPTION 'Invalid Academic Year "%". Allowed values are FY, SY, TY, and Final Year (Degree).', v_clean_year;
      END IF;

      IF v_level = 'DIPLOMA' AND v_norm_year = 'Final Year' THEN
        RAISE EXCEPTION 'Invalid Academic Year (Final Year) for Diploma. Diploma supports only FY, SY, and TY (Semesters 1 to 6).';
      END IF;

      IF v_norm_year <> v_sem.academic_year THEN
        RAISE EXCEPTION 'Invalid Academic Year (%) and % combination. Mapping: FY -> Sem 1 & 2, SY -> Sem 3 & 4, TY -> Sem 5 & 6, Final Year (Degree) -> Sem 7 & 8.', v_norm_year, v_sem.display_name;
      END IF;
    END IF;
  ELSE
    v_norm_year := NULL;
  END IF;

  out_year := v_norm_year;
  out_semester := v_sem.semester_code;
  out_semester_id := v_sem.id;
  RETURN NEXT;
END;
$$;

-- Trigger 1: Tables with (year, semester, semester_id)
CREATE OR REPLACE FUNCTION public.sync_and_validate_year_semester()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode text := coalesce(tg_argv[0], 'required');
  v_new_j jsonb := to_jsonb(NEW);
  v_old_j jsonb;
  v_sem_text_changed boolean := true;
  v_sem_id_changed boolean := true;
  v_year_changed boolean := true;
  v_level_changed boolean := true;
  v_branch_changed boolean := true;
  v_branch_id uuid := NULLIF(v_new_j->>'branch_id', '')::uuid;
  v_subject_id uuid := NULLIF(v_new_j->>'subject_id', '')::uuid;
  v_branch_txt text := COALESCE(NULLIF(trim(v_new_j->>'branch'), ''), NULLIF(trim(v_new_j->>'department'), ''));
  v_course_level text;
  v_num integer;
  v_res record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old_j := to_jsonb(OLD);
    v_sem_text_changed := NEW.semester IS DISTINCT FROM OLD.semester;
    v_sem_id_changed := NEW.semester_id IS DISTINCT FROM OLD.semester_id;
    v_year_changed := NEW.year IS DISTINCT FROM OLD.year;
    v_level_changed := (v_new_j->>'academic_level') IS DISTINCT FROM (v_old_j->>'academic_level');
    v_branch_changed :=
      (v_new_j->>'branch_id') IS DISTINCT FROM (v_old_j->>'branch_id')
      OR (v_new_j->>'branch') IS DISTINCT FROM (v_old_j->>'branch');

    IF NOT v_sem_text_changed AND NOT v_sem_id_changed AND NOT v_year_changed AND NOT v_level_changed AND NOT v_branch_changed THEN
      IF NEW.semester_id IS NULL AND NEW.semester IS NOT NULL THEN
        v_num := public.parse_semester_number(NEW.semester);
        IF v_num IS NOT NULL THEN
          SELECT id INTO NEW.semester_id
          FROM public.semesters
          WHERE semester_number = v_num
          LIMIT 1;
        END IF;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  v_course_level := public.resolve_course_level_for_semester_check(
    v_new_j->>'academic_level',
    v_branch_id,
    v_branch_txt,
    v_subject_id,
    NULL
  );

  SELECT * INTO v_res
  FROM public.resolve_and_validate_year_semester(
    NEW.year,
    NEW.semester,
    NEW.semester_id,
    v_sem_id_changed,
    v_sem_text_changed,
    v_mode,
    true,
    v_course_level,
    v_branch_txt
  );

  NEW.year := v_res.out_year;
  NEW.semester := v_res.out_semester;
  NEW.semester_id := v_res.out_semester_id;
  RETURN NEW;
END;
$$;

-- Trigger 2: Tables with (academic_year, semester, semester_id) e.g. class_subjects
CREATE OR REPLACE FUNCTION public.sync_and_validate_academic_year_semester()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode text := coalesce(tg_argv[0], 'required');
  v_new_j jsonb := to_jsonb(NEW);
  v_old_j jsonb;
  v_sem_text_changed boolean := true;
  v_sem_id_changed boolean := true;
  v_year_changed boolean := true;
  v_level_changed boolean := true;
  v_branch_changed boolean := true;
  v_branch_id uuid := NULLIF(v_new_j->>'branch_id', '')::uuid;
  v_subject_id uuid := NULLIF(v_new_j->>'subject_id', '')::uuid;
  v_branch_txt text := COALESCE(NULLIF(trim(v_new_j->>'branch'), ''), NULLIF(trim(v_new_j->>'department'), ''));
  v_course_level text;
  v_num integer;
  v_res record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old_j := to_jsonb(OLD);
    v_sem_text_changed := NEW.semester IS DISTINCT FROM OLD.semester;
    v_sem_id_changed := NEW.semester_id IS DISTINCT FROM OLD.semester_id;
    v_year_changed := NEW.academic_year IS DISTINCT FROM OLD.academic_year;
    v_level_changed := (v_new_j->>'academic_level') IS DISTINCT FROM (v_old_j->>'academic_level');
    v_branch_changed :=
      (v_new_j->>'branch_id') IS DISTINCT FROM (v_old_j->>'branch_id')
      OR (v_new_j->>'branch') IS DISTINCT FROM (v_old_j->>'branch');

    IF NOT v_sem_text_changed AND NOT v_sem_id_changed AND NOT v_year_changed AND NOT v_level_changed AND NOT v_branch_changed THEN
      IF NEW.semester_id IS NULL AND NEW.semester IS NOT NULL THEN
        v_num := public.parse_semester_number(NEW.semester);
        IF v_num IS NOT NULL THEN
          SELECT id INTO NEW.semester_id
          FROM public.semesters
          WHERE semester_number = v_num
          LIMIT 1;
        END IF;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  v_course_level := public.resolve_course_level_for_semester_check(
    v_new_j->>'academic_level',
    v_branch_id,
    v_branch_txt,
    v_subject_id,
    NULL
  );

  SELECT * INTO v_res
  FROM public.resolve_and_validate_year_semester(
    NEW.academic_year,
    NEW.semester,
    NEW.semester_id,
    v_sem_id_changed,
    v_sem_text_changed,
    v_mode,
    true,
    v_course_level,
    v_branch_txt
  );

  NEW.academic_year := v_res.out_year;
  NEW.semester := v_res.out_semester;
  NEW.semester_id := v_res.out_semester_id;
  RETURN NEW;
END;
$$;

-- Trigger 3: Tables without year column (semester, semester_id) e.g. lab_status_logs
CREATE OR REPLACE FUNCTION public.sync_and_validate_semester()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode text := coalesce(tg_argv[0], 'required');
  v_new_j jsonb := to_jsonb(NEW);
  v_old_j jsonb;
  v_sem_text_changed boolean := true;
  v_sem_id_changed boolean := true;
  v_lab_changed boolean := true;
  v_lab_id uuid := NULLIF(v_new_j->>'lab_id', '')::uuid;
  v_branch_id uuid := NULLIF(v_new_j->>'branch_id', '')::uuid;
  v_branch_txt text := COALESCE(NULLIF(trim(v_new_j->>'branch'), ''), NULLIF(trim(v_new_j->>'department'), ''));
  v_course_level text;
  v_num integer;
  v_res record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old_j := to_jsonb(OLD);
    v_sem_text_changed := NEW.semester IS DISTINCT FROM OLD.semester;
    v_sem_id_changed := NEW.semester_id IS DISTINCT FROM OLD.semester_id;
    v_lab_changed := (v_new_j->>'lab_id') IS DISTINCT FROM (v_old_j->>'lab_id');

    IF NOT v_sem_text_changed AND NOT v_sem_id_changed AND NOT v_lab_changed THEN
      IF NEW.semester_id IS NULL AND NEW.semester IS NOT NULL THEN
        v_num := public.parse_semester_number(NEW.semester);
        IF v_num IS NOT NULL THEN
          SELECT id INTO NEW.semester_id
          FROM public.semesters
          WHERE semester_number = v_num
          LIMIT 1;
        END IF;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  v_course_level := public.resolve_course_level_for_semester_check(
    v_new_j->>'academic_level',
    v_branch_id,
    v_branch_txt,
    NULL,
    v_lab_id
  );

  SELECT * INTO v_res
  FROM public.resolve_and_validate_year_semester(
    NULL,
    NEW.semester,
    NEW.semester_id,
    v_sem_id_changed,
    v_sem_text_changed,
    v_mode,
    false,
    v_course_level,
    v_branch_txt
  );

  NEW.semester := v_res.out_semester;
  NEW.semester_id := v_res.out_semester_id;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Upgrade `public.subjects` Master Table Constraints & Trigger (1..6 Diploma / 1..8 Degree)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.subjects') IS NOT NULL THEN
    ALTER TABLE public.subjects
      DROP CONSTRAINT IF EXISTS subjects_semester_check,
      DROP CONSTRAINT IF EXISTS subjects_academic_year_check,
      DROP CONSTRAINT IF EXISTS subjects_year_semester_mapping_check,
      DROP CONSTRAINT IF EXISTS subjects_course_semester_check;

    ALTER TABLE public.subjects
      ADD CONSTRAINT subjects_semester_check
        CHECK (semester IS NULL OR semester IN ('1', '2', '3', '4', '5', '6', '7', '8')),
      ADD CONSTRAINT subjects_academic_year_check
        CHECK (academic_year IS NULL OR academic_year IN ('FY', 'SY', 'TY', 'Final Year')),
      ADD CONSTRAINT subjects_year_semester_mapping_check CHECK (
        semester IS NULL OR academic_year IS NULL OR
        (semester IN ('1', '2') AND academic_year = 'FY') OR
        (semester IN ('3', '4') AND academic_year = 'SY') OR
        (semester IN ('5', '6') AND academic_year = 'TY') OR
        (semester IN ('7', '8') AND academic_year = 'Final Year')
      ),
      ADD CONSTRAINT subjects_course_semester_check CHECK (
        academic_level IS NULL OR semester IS NULL OR
        academic_level = 'DEGREE' OR
        (academic_level = 'DIPLOMA' AND semester IN ('1', '2', '3', '4', '5', '6'))
      );
  END IF;
END $$;

DO $blk$
BEGIN
  IF to_regclass('public.subjects') IS NOT NULL THEN
    EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.sync_subject_master_before_write()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public
    AS $body$
    DECLARE
      v_scope jsonb;
      v_hod_id uuid;
      v_hod_branch_id uuid;
      v_hod_level text;
      v_hod_dept text;
      v_hod_status text;
      v_branch public.branches%rowtype;
      v_sem_num integer;
      v_sem_row public.semesters%rowtype;
      v_is_admin boolean := public.is_admin();
      v_is_hod boolean := public.is_hod();
    BEGIN
      NEW.subject_name := trim(coalesce(NEW.subject_name, ''));
      NEW.subject_code := NULLIF(trim(coalesce(NEW.subject_code, '')), '');

      IF NEW.subject_name = '' THEN
        RAISE EXCEPTION 'Subject Name is required.';
      END IF;

      IF NEW.subject_code IS NULL THEN
        RAISE EXCEPTION 'Subject Code is required.';
      END IF;

      -- Resolve Semester 1..8 and derive FY / SY / TY / Final Year automatically
      v_sem_num := public.parse_semester_number(NEW.semester);
      IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND 8 THEN
        RAISE EXCEPTION 'Semester must be between Semester 1 and Semester 8.';
      END IF;

      NEW.semester := v_sem_num::text;
      NEW.academic_year := public.get_expected_academic_year_for_semester(v_sem_num);

      SELECT * INTO v_sem_row
      FROM public.semesters
      WHERE semester_number = v_sem_num
        AND status = 'ACTIVE'
      LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Semester % is not active in the semesters master table.', v_sem_num;
      END IF;
      NEW.semester_id := v_sem_row.id;

      -- Enforce Course Type + Branch ownership from authenticated HOD profile when caller is HOD (not Admin)
      IF v_is_hod AND NOT v_is_admin THEN
        v_scope := public.current_hod_scope();
        v_hod_id := NULLIF(v_scope->>'hod_id', '')::uuid;
        v_hod_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
        v_hod_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
        v_hod_dept := NULLIF(trim(coalesce(v_scope->>'department', '')), '');
        v_hod_status := upper(trim(coalesce(v_scope->>'account_status', 'ACTIVE')));

        IF v_hod_status = 'DISABLED' THEN
          RAISE EXCEPTION 'Your HOD account is disabled.';
        END IF;

        IF v_hod_branch_id IS NULL OR v_hod_level IS NULL OR v_hod_dept IS NULL THEN
          RAISE EXCEPTION 'Your HOD account does not have an assigned Course Type and Branch. Contact Administrator.';
        END IF;

        IF NEW.branch_id IS NOT NULL AND NEW.branch_id <> v_hod_branch_id THEN
          RAISE EXCEPTION 'Unauthorized: You can only manage subjects for your assigned branch (% - %).', v_hod_level, v_hod_dept;
        END IF;

        IF NULLIF(trim(coalesce(NEW.academic_level, '')), '') IS NOT NULL
           AND upper(trim(NEW.academic_level)) <> v_hod_level THEN
          RAISE EXCEPTION 'Unauthorized: You cannot switch Course Type away from your assigned wing (%).', v_hod_level;
        END IF;

        IF NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL
           AND lower(trim(NEW.branch)) <> lower(trim(v_hod_dept)) THEN
          RAISE EXCEPTION 'Unauthorized: You can only manage subjects for your assigned branch (%).', v_hod_dept;
        END IF;

        IF TG_OP = 'UPDATE' AND (
          OLD.branch_id IS DISTINCT FROM v_hod_branch_id
          OR upper(trim(coalesce(OLD.academic_level, ''))) IS DISTINCT FROM v_hod_level
        ) THEN
          RAISE EXCEPTION 'Unauthorized: Cannot modify a subject belonging to another Course Type or Branch.';
        END IF;

        NEW.branch_id := v_hod_branch_id;
        NEW.academic_level := v_hod_level;
        NEW.branch := v_hod_dept;
        NEW.department := v_hod_dept;

        IF TG_OP = 'INSERT' THEN
          NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
          NEW.created_by_hod_id := v_hod_id;
        ELSE
          NEW.created_by := OLD.created_by;
          NEW.created_by_hod_id := COALESCE(OLD.created_by_hod_id, v_hod_id);
        END IF;
      ELSE
        -- Admin (or privileged SQL migration): resolve & validate branch cleanly against public.branches
        IF NEW.branch_id IS NOT NULL THEN
          SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Selected branch_id does not exist in branches master.';
          END IF;
          NEW.academic_level := v_branch.academic_level;
          NEW.branch := v_branch.branch_name;
          NEW.department := v_branch.branch_name;
        ELSIF NULLIF(trim(coalesce(NEW.academic_level, '')), '') IS NOT NULL
          AND NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL THEN
          SELECT * INTO v_branch
          FROM public.branches
          WHERE academic_level = upper(trim(NEW.academic_level))
            AND lower(trim(branch_name)) = lower(trim(NEW.branch))
          LIMIT 1;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Branch "%" under "%" does not exist in branches master.', NEW.branch, NEW.academic_level;
          END IF;
          NEW.branch_id := v_branch.id;
          NEW.academic_level := v_branch.academic_level;
          NEW.branch := v_branch.branch_name;
          NEW.department := v_branch.branch_name;
        ELSE
          RAISE EXCEPTION 'Course Type and Branch are required for a Subject record.';
        END IF;

        IF TG_OP = 'INSERT' AND NEW.created_by IS NULL THEN
          NEW.created_by := auth.uid();
        END IF;
      END IF;

      -- Enforce Course Type <-> Semester constraint (Diploma: 1..6, Degree: 1..8)
      IF NOT public.is_semester_valid_for_course(v_sem_num, NEW.academic_level) THEN
        RAISE EXCEPTION 'Diploma courses support only Semester 1 to Semester 6. Semester % (%) is allowed only for Degree courses.', v_sem_num, NEW.academic_year;
      END IF;

      NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
      IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN
        RAISE EXCEPTION 'Subject status must be ACTIVE or INACTIVE.';
      END IF;

      NEW.subject_type := upper(trim(coalesce(NEW.subject_type, 'BOTH')));
      IF NEW.subject_type NOT IN ('THEORY', 'PRACTICAL', 'BOTH') THEN
        NEW.subject_type := 'BOTH';
      END IF;

      NEW.updated_at := timezone('utc'::text, now());
      RETURN NEW;
    END;
    $body$;
    $fn$;
  END IF;
END $blk$;

-- ----------------------------------------------------------------------------
-- 5. Course-Wise Semester CHECK Constraints Across Core Tables
--    (Added safely so Diploma + Sem 7/8 or Year = Final Year is rejected directly)
-- ----------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.announcements
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE'));

CREATE INDEX IF NOT EXISTS idx_announcements_branch_scope
  ON public.announcements (branch_id, academic_level);

UPDATE public.announcements a
SET academic_level = COALESCE(a.academic_level, b.academic_level),
    branch_id = COALESCE(a.branch_id, b.id)
FROM public.branches b
WHERE a.branch_id IS NULL
  AND a.branch IS NOT NULL
  AND lower(trim(b.branch_name)) = lower(trim(a.branch))
  AND (
    SELECT count(DISTINCT b2.academic_level)
    FROM public.branches b2
    WHERE lower(trim(b2.branch_name)) = lower(trim(a.branch))
  ) = 1;

DO $$
DECLARE
  v_tbl text;
  v_year_col text;
  v_cname text;
  v_ycname text;
  rec record;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('students', 'year'),
      ('class_allocations', 'year'),
      ('subject_allocations', 'year'),
      ('timetables', 'year'),
      ('theory_attendance_sessions', 'year'),
      ('practicals', 'year'),
      ('assignments', 'year'),
      ('notes', 'year'),
      ('announcements', 'year')
    ) AS t(tbl_name, year_col)
  LOOP
    v_tbl := rec.tbl_name;
    v_year_col := rec.year_col;
    IF to_regclass(format('public.%I', v_tbl)) IS NULL THEN
      CONTINUE;
    END IF;

    v_cname := format('%s_course_semester_check', v_tbl);
    v_ycname := format('%s_course_year_check', v_tbl);

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = v_cname
        AND conrelid = format('public.%I', v_tbl)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (
          academic_level IS NULL OR semester IS NULL OR
          academic_level = ''DEGREE'' OR
          (academic_level = ''DIPLOMA'' AND COALESCE(public.parse_semester_number(semester), 0) BETWEEN 1 AND 6)
        ) NOT VALID',
        v_tbl, v_cname
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = v_ycname
        AND conrelid = format('public.%I', v_tbl)::regclass
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (
          academic_level IS NULL OR %I IS NULL OR
          academic_level = ''DEGREE'' OR
          (academic_level = ''DIPLOMA'' AND COALESCE(public.normalize_academic_year(%I), %I) <> ''Final Year'')
        ) NOT VALID',
        v_tbl, v_ycname, v_year_col, v_year_col, v_year_col
      );
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 6. Strict Course + Branch + Semester HOD RLS Policies
--    Diploma HOD -> assigned branch & Semesters 1..6 only
--    Degree HOD  -> assigned branch & Semesters 1..8 only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hod_matches_branch_semester_scope(
  p_branch text,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_semester text DEFAULT NULL,
  p_allow_null_semester boolean DEFAULT false,
  p_strict_format boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope jsonb;
  v_hod_level text;
  v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_sem_num integer;
BEGIN
  IF public.is_admin() THEN
    RETURN true;
  END IF;

  IF NOT public.is_hod() THEN
    RETURN false;
  END IF;

  IF NOT public.hod_matches_branch_scope(p_branch, p_branch_id, p_academic_level) THEN
    RETURN false;
  END IF;

  v_scope := public.current_hod_scope();
  v_hod_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');

  IF v_clean_sem IS NULL THEN
    RETURN p_allow_null_semester;
  END IF;

  v_sem_num := public.parse_semester_number(v_clean_sem);

  IF v_sem_num IS NULL THEN
    -- Preserve pre-migration legacy unparsed labels on SELECT only; reject on WITH CHECK writes
    RETURN NOT p_strict_format;
  END IF;

  IF v_hod_level IS NOT NULL THEN
    RETURN public.is_semester_valid_for_course(v_sem_num, v_hod_level);
  END IF;

  RETURN public.is_semester_valid_for_course(v_sem_num, p_academic_level);
END;
$$;

REVOKE ALL ON FUNCTION public.hod_matches_branch_semester_scope(text, uuid, text, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hod_matches_branch_semester_scope(text, uuid, text, text, boolean, boolean) TO authenticated;

-- Apply updated HOD Course + Branch + Semester RLS policies cleanly across semester-bearing tables
DROP POLICY IF EXISTS "students_hod_branch" ON public.students;
CREATE POLICY "students_hod_branch" ON public.students
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_class_allocations" ON public.class_allocations;
CREATE POLICY "hod_branch_class_allocations" ON public.class_allocations
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_subject_allocations" ON public.subject_allocations;
CREATE POLICY "hod_branch_subject_allocations" ON public.subject_allocations
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_timetables" ON public.timetables;
CREATE POLICY "hod_branch_timetables" ON public.timetables
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.is_admin() OR public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_practicals" ON public.practicals;
CREATE POLICY "hod_branch_practicals" ON public.practicals
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.is_admin() OR public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "theory_sessions_hod_branch" ON public.theory_attendance_sessions;
CREATE POLICY "theory_sessions_hod_branch" ON public.theory_attendance_sessions
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_assignments" ON public.assignments;
CREATE POLICY "hod_branch_assignments" ON public.assignments
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_notes" ON public.notes;
CREATE POLICY "hod_branch_notes" ON public.notes
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
  WITH CHECK (public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_announcements" ON public.announcements;
DROP POLICY IF EXISTS "announcements_hod_branch" ON public.announcements;
CREATE POLICY "hod_branch_announcements" ON public.announcements
  FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND (
        branch IS NULL
        OR public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, true, false)
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_hod()
      AND (
        branch IS NULL
        OR public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, true, true)
      )
    )
  );

DO $$
BEGIN
  IF to_regclass('public.subjects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "hod_branch_subjects" ON public.subjects;
    CREATE POLICY "hod_branch_subjects" ON public.subjects
      FOR ALL TO authenticated
      USING (public.is_hod() AND public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, false))
      WITH CHECK (public.is_hod() AND public.hod_matches_branch_semester_scope(branch, branch_id, academic_level, semester, false, true));
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
