-- ============================================================================
-- E-INSTITUTE: EVENT MANAGEMENT, DYNAMIC FEEDBACK BUILDER, NAAC TEMPLATE v1.0,
--              PROTECTED OTP VERIFICATION & EVENT ATTENDANCE INTEGRATION
-- Migration: 054_event_management_feedback_naac.sql
-- Date: 2026-12-30
-- Status: REVIEW ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisites: Migrations 002, 004, 006, 020, 023, 026, 028, 029, 036,
--                047, 048, 049, 050, 051, 052 + pgcrypto extension.
--                (Migration 053 Question Bank is independent / optional.)
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 0. Strict Preflight Checks
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.activities') IS NULL
     OR to_regclass('public.event_attendance') IS NULL
     OR to_regclass('public.event_feedback') IS NULL
     OR to_regclass('public.students') IS NULL
     OR to_regclass('public.branches') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.department_groups') IS NULL
     OR to_regclass('public.department_group_branches') IS NULL
     OR to_regclass('public.hod_department_groups') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: core tables from migrations 002-049 not found before 054.';
  END IF;

  IF to_regprocedure('public.is_account_active()') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL
     OR to_regprocedure('public.is_hod()') IS NULL
     OR to_regprocedure('public.is_student()') IS NULL
     OR to_regprocedure('public.is_activity_coordinator()') IS NULL
     OR to_regprocedure('public.current_student_id()') IS NULL
     OR to_regprocedure('public.current_hod_branches()') IS NULL
     OR to_regprocedure('public.parse_semester_number(text)') IS NULL
     OR to_regprocedure('public.parse_is_first_year(text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: required helper functions from migrations 028-052 not found before 054.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgcrypto') THEN
    RAISE EXCEPTION 'Prerequisite missing: pgcrypto extension is required before 054.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Additive Columns on public.activities (Legacy rows default to Published)
-- ----------------------------------------------------------------------------
ALTER TABLE public.activities
  ADD COLUMN IF NOT EXISTS event_category text NOT NULL DEFAULT 'Other'
    CHECK (event_category IN (
      'Expert Lecture','Guest Lecture','Workshop','Seminar',
      'Webinar','Technical Event','Training Program','Industrial Visit','Other'
    )),
  ADD COLUMN IF NOT EXISTS speaker_designation text,
  ADD COLUMN IF NOT EXISTS speaker_organization text,
  ADD COLUMN IF NOT EXISTS end_time time,
  ADD COLUMN IF NOT EXISTS venue text,
  ADD COLUMN IF NOT EXISTS event_mode text NOT NULL DEFAULT 'Offline'
    CHECK (event_mode IN ('Offline','Online','Hybrid')),
  ADD COLUMN IF NOT EXISTS target_year text,
  ADD COLUMN IF NOT EXISTS target_semester text,
  ADD COLUMN IF NOT EXISTS event_status text NOT NULL DEFAULT 'Published'
    CHECK (event_status IN ('Draft','Published','Completed','Cancelled','Archived')),
  ADD COLUMN IF NOT EXISTS academic_year text,
  ADD COLUMN IF NOT EXISTS attendance_verification_mode text NOT NULL DEFAULT 'FEEDBACK_ONLY'
    CHECK (attendance_verification_mode IN ('FEEDBACK_ONLY','HOD_MANUAL','OTP')),
  ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now());

CREATE INDEX IF NOT EXISTS idx_activities_scope_status_date
  ON public.activities (event_status, branch_id, academic_level, activity_date DESC);

CREATE INDEX IF NOT EXISTS idx_activities_target_year_sem
  ON public.activities (target_year, target_semester)
  WHERE event_status IN ('Published','Completed');

-- ----------------------------------------------------------------------------
-- 2. Protected OTP Tables (NO client SELECT/INSERT/UPDATE/DELETE grants)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_attendance_otps (
  activity_id uuid PRIMARY KEY REFERENCES public.activities(id) ON DELETE RESTRICT,
  otp_hash text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  rate_limit_per_minute integer NOT NULL DEFAULT 3 CHECK (rate_limit_per_minute BETWEEN 1 AND 10),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.event_otp_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL REFERENCES public.activities(id) ON DELETE RESTRICT,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  succeeded boolean NOT NULL DEFAULT false,
  failure_reason text,
  attempted_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_eoa_activity_student_time
  ON public.event_otp_attempts (activity_id, student_id, attempted_at DESC);

ALTER TABLE public.event_attendance_otps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_otp_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.event_attendance_otps FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.event_otp_attempts FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Immutable Standard NAAC-Oriented Template Store
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_feedback_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_code text NOT NULL,
  version text NOT NULL,
  title text NOT NULL,
  description text,
  disclaimer text NOT NULL,
  schema_json jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (template_code, version)
);
ALTER TABLE public.event_feedback_templates ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 4. Normalized Dynamic Feedback Forms, Versions, Sections, Questions, Options
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_feedback_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL UNIQUE REFERENCES public.activities(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  description text CHECK (description IS NULL OR char_length(description) <= 2000),
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Published','Closed')),
  submission_deadline timestamp with time zone,
  allow_resubmission boolean NOT NULL DEFAULT false,
  auto_record_attendance boolean NOT NULL DEFAULT true,
  template_code text,
  template_version text,
  current_version_no integer NOT NULL DEFAULT 1 CHECK (current_version_no >= 1),
  published_version_id uuid,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.event_feedback_form_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id uuid NOT NULL REFERENCES public.event_feedback_forms(id) ON DELETE RESTRICT,
  version_no integer NOT NULL CHECK (version_no >= 1),
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Published','Archived')),
  published_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (form_id, version_no)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_eff_published_version'
      AND conrelid = 'public.event_feedback_forms'::regclass
  ) THEN
    ALTER TABLE public.event_feedback_forms
      ADD CONSTRAINT fk_eff_published_version
      FOREIGN KEY (published_version_id)
      REFERENCES public.event_feedback_form_versions(id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.event_feedback_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES public.event_feedback_form_versions(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  description text CHECK (description IS NULL OR char_length(description) <= 1000),
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  UNIQUE (version_id, sort_order)
);

CREATE TABLE IF NOT EXISTS public.event_feedback_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL REFERENCES public.event_feedback_sections(id) ON DELETE RESTRICT,
  question_text text NOT NULL CHECK (char_length(trim(question_text)) BETWEEN 1 AND 500),
  question_type text NOT NULL CHECK (question_type IN (
    'short_answer','long_answer','multiple_choice','checkboxes','dropdown','rating','linear_scale'
  )),
  is_required boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  scale_min integer CHECK (scale_min IS NULL OR scale_min >= 0),
  scale_max integer CHECK (scale_max IS NULL OR (scale_max >= 1 AND scale_max <= 10)),
  scale_min_label text,
  scale_max_label text,
  naac_dimension text CHECK (naac_dimension IS NULL OR naac_dimension IN (
    'SPEAKER','CONTENT','ORGANIZATION','OVERALL','RECOMMENDATION','COMMENT'
  )),
  source_question_key text,
  CHECK (scale_min IS NULL OR scale_max IS NULL OR scale_max > scale_min),
  UNIQUE (section_id, sort_order)
);

CREATE TABLE IF NOT EXISTS public.event_feedback_question_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES public.event_feedback_questions(id) ON DELETE RESTRICT,
  option_label text NOT NULL CHECK (char_length(trim(option_label)) BETWEEN 1 AND 200),
  option_value text NOT NULL CHECK (char_length(trim(option_value)) BETWEEN 1 AND 200),
  numeric_score numeric(4,2),
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  UNIQUE (question_id, sort_order)
);

-- ----------------------------------------------------------------------------
-- 5. Responses & Answers (RESTRICT protects historical institutional evidence)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_feedback_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL REFERENCES public.activities(id) ON DELETE RESTRICT,
  form_id uuid NOT NULL REFERENCES public.event_feedback_forms(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES public.event_feedback_form_versions(id) ON DELETE RESTRICT,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  submission_seq integer NOT NULL DEFAULT 1 CHECK (submission_seq >= 1),
  attendance_sync_status text NOT NULL DEFAULT 'PENDING'
    CHECK (attendance_sync_status IN ('PENDING','RECORDED','FAILED','SKIPPED')),
  attendance_sync_error text,
  submitted_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (form_id, student_id, submission_seq)
);

CREATE INDEX IF NOT EXISTS idx_efr_activity_student_seq
  ON public.event_feedback_responses (activity_id, student_id, submission_seq DESC);
CREATE INDEX IF NOT EXISTS idx_efr_form_version
  ON public.event_feedback_responses (form_id, version_id);

CREATE TABLE IF NOT EXISTS public.event_feedback_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id uuid NOT NULL REFERENCES public.event_feedback_responses(id) ON DELETE RESTRICT,
  question_id uuid NOT NULL REFERENCES public.event_feedback_questions(id) ON DELETE RESTRICT,
  answer_text text CHECK (answer_text IS NULL OR char_length(answer_text) <= 4000),
  answer_numeric numeric(6,2),
  selected_option_ids uuid[],
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (response_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_efa_question_numeric
  ON public.event_feedback_answers (question_id)
  WHERE answer_numeric IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_efa_response
  ON public.event_feedback_answers (response_id);

-- ----------------------------------------------------------------------------
-- 6. Additive Columns on public.event_attendance (Recorded vs Verified)
-- ----------------------------------------------------------------------------
ALTER TABLE public.event_attendance
  ADD COLUMN IF NOT EXISTS feedback_response_id uuid REFERENCES public.event_feedback_responses(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS verification_status text NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (verification_status IN ('UNVERIFIED','VERIFIED')),
  ADD COLUMN IF NOT EXISTS verification_method text NOT NULL DEFAULT 'SELF_LEGACY'
    CHECK (verification_method IN ('SELF_LEGACY','FEEDBACK_SUBMISSION','HOD_MANUAL','EVENT_OTP')),
  ADD COLUMN IF NOT EXISTS verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verified_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now());

-- ----------------------------------------------------------------------------
-- 7. Append-Only Audit Trail Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid REFERENCES public.activities(id) ON DELETE RESTRICT,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_event_audit_logs_activity_time
  ON public.event_audit_logs (activity_id, created_at DESC);

ALTER TABLE public.event_audit_logs ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 8. Authorization Helpers (Per-Branch Overlap Safe + Fail-Closed)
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

  -- Campus-wide / level-wide events: read-only for HOD (never writable by HOD)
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

  -- Fail closed on write if branch_id or academic_level missing
  IF p_for_write AND (p_branch_id IS NULL OR v_norm_level IS NULL) THEN
    RETURN false;
  END IF;

  -- Exact branch resolution inside caller's assigned branches (normal prio 0 beats group prio 1)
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
    -- Legacy NULL branch_id read fallback: require explicit academic_level and unambiguous 1-row match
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

  -- Per-branch DESH Group / First-Year-Only enforcement (safe even when HOD holds BOTH normal & group roles!)
  IF v_cb.is_group_assignment OR v_cb.first_year_only OR v_cb.max_semester IS NOT NULL THEN
    IF v_clean_sem IS NULL THEN
      RETURN false; -- Never permit NULL semester on a DESH Group branch
    END IF;
    v_sem_num := public.parse_semester_number(v_clean_sem);
    IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND coalesce(v_cb.max_semester, 2) THEN
      RETURN false;
    END IF;
    IF v_clean_year IS NOT NULL AND NOT public.parse_is_first_year(v_clean_year) THEN
      RETURN false;
    END IF;
    RETURN true;
  END IF;

  -- Normal Branch HOD: full semester/year scope within matched branch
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

CREATE OR REPLACE FUNCTION public.hod_can_manage_event(
  p_activity_id uuid,
  p_for_write boolean DEFAULT false
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.activities a
    WHERE a.id = p_activity_id
      AND public.hod_can_access_event_scope(
        a.target_branch, a.branch_id, a.academic_level,
        a.target_year, a.target_semester, p_for_write
      )
  );
$$;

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
        -- Campus-wide or level-wide event
        (
          a.branch_id IS NULL
          AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NULL
          AND (
            a.academic_level IS NULL
            OR (st.academic_level IS NOT NULL AND upper(trim(a.academic_level)) = upper(trim(st.academic_level)))
          )
        )
        -- Exact branch_id match with level verification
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
        -- Strict legacy text fallback (requires matching non-NULL academic_level)
        OR (
          (a.branch_id IS NULL OR st.branch_id IS NULL)
          AND a.academic_level IS NOT NULL
          AND st.academic_level IS NOT NULL
          AND upper(trim(a.academic_level)) = upper(trim(st.academic_level))
          AND NULLIF(trim(coalesce(a.target_branch, '')), '') IS NOT NULL
          AND lower(trim(a.target_branch)) = lower(trim(st.branch))
        )
      )
      AND (
        NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL
        OR lower(trim(a.target_year)) = lower(trim(st.year))
      )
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

-- Helper: returns eligible student count for HOD/Admin reports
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
    AND (
      NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL
      OR lower(trim(a.target_year)) = lower(trim(st.year))
    )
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

-- Helper: append audit log internally
CREATE OR REPLACE FUNCTION public.log_event_audit(
  p_activity_id uuid,
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  SELECT upper(trim(role)) INTO v_role FROM public.profiles WHERE id = auth.uid();
  INSERT INTO public.event_audit_logs (
    activity_id, actor_id, actor_role, action, entity_type, entity_id, metadata
  ) VALUES (
    p_activity_id, auth.uid(), v_role, p_action, p_entity_type, p_entity_id, coalesce(p_metadata, '{}'::jsonb)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Preservation & Immutability Triggers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_published_event_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.event_status IN ('Published','Completed','Cancelled','Archived')
     AND (
       EXISTS (SELECT 1 FROM public.event_feedback_responses r WHERE r.activity_id = OLD.id)
       OR EXISTS (SELECT 1 FROM public.event_attendance a WHERE a.activity_id = OLD.id)
       OR EXISTS (SELECT 1 FROM public.event_feedback f WHERE f.activity_id = OLD.id)
       OR EXISTS (SELECT 1 FROM public.event_feedback_forms fm WHERE fm.activity_id = OLD.id)
     ) THEN
    RAISE EXCEPTION 'Historical preservation: events with feedback, forms, or attendance cannot be deleted. Archive or cancel instead.';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_published_event_delete ON public.activities;
CREATE TRIGGER trg_prevent_published_event_delete
  BEFORE DELETE ON public.activities
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_published_event_delete();

CREATE OR REPLACE FUNCTION public.prevent_immutable_version_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_version_id uuid;
  v_status text;
  v_has_responses boolean;
BEGIN
  IF TG_TABLE_NAME = 'event_feedback_form_versions' THEN
    v_version_id := COALESCE(OLD.id, NEW.id);
    -- Allow archiving a Published version status only (not deleting or reverting to Draft)
    IF TG_OP = 'UPDATE'
       AND OLD.status = 'Published'
       AND NEW.status = 'Archived'
       AND NEW.version_no = OLD.version_no
       AND NEW.form_id = OLD.form_id THEN
      RETURN NEW;
    END IF;
    -- Allow publishing a Draft version once
    IF TG_OP = 'UPDATE'
       AND OLD.status = 'Draft'
       AND NEW.status = 'Published'
       AND NEW.version_no = OLD.version_no
       AND NEW.form_id = OLD.form_id THEN
      RETURN NEW;
    END IF;
  ELSIF TG_TABLE_NAME = 'event_feedback_sections' THEN
    v_version_id := COALESCE(OLD.version_id, NEW.version_id);
  ELSIF TG_TABLE_NAME = 'event_feedback_questions' THEN
    SELECT s.version_id INTO v_version_id
    FROM public.event_feedback_sections s
    WHERE s.id = COALESCE(OLD.section_id, NEW.section_id);
  ELSIF TG_TABLE_NAME = 'event_feedback_question_options' THEN
    SELECT s.version_id INTO v_version_id
    FROM public.event_feedback_questions q
    JOIN public.event_feedback_sections s ON s.id = q.section_id
    WHERE q.id = COALESCE(OLD.question_id, NEW.question_id);
  END IF;

  IF v_version_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT v.status INTO v_status
  FROM public.event_feedback_form_versions v
  WHERE v.id = v_version_id;

  SELECT EXISTS (
    SELECT 1 FROM public.event_feedback_responses r WHERE r.version_id = v_version_id
  ) INTO v_has_responses;

  IF v_status IN ('Published','Archived') OR v_has_responses THEN
    RAISE EXCEPTION 'Feedback form version is immutable once published or answered. Create a new draft version.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_immut_versions ON public.event_feedback_form_versions;
CREATE TRIGGER trg_immut_versions
  BEFORE UPDATE OR DELETE ON public.event_feedback_form_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_version_mutation();

DROP TRIGGER IF EXISTS trg_immut_sections ON public.event_feedback_sections;
CREATE TRIGGER trg_immut_sections
  BEFORE INSERT OR UPDATE OR DELETE ON public.event_feedback_sections
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_version_mutation();

DROP TRIGGER IF EXISTS trg_immut_questions ON public.event_feedback_questions;
CREATE TRIGGER trg_immut_questions
  BEFORE INSERT OR UPDATE OR DELETE ON public.event_feedback_questions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_version_mutation();

DROP TRIGGER IF EXISTS trg_immut_options ON public.event_feedback_question_options;
CREATE TRIGGER trg_immut_options
  BEFORE INSERT OR UPDATE OR DELETE ON public.event_feedback_question_options
  FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_version_mutation();

-- Prevent tampering with event_audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'event_audit_logs is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS trg_event_audit_immutable ON public.event_audit_logs;
CREATE TRIGGER trg_event_audit_immutable
  BEFORE UPDATE OR DELETE ON public.event_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ----------------------------------------------------------------------------
-- 10. Seed Immutable Standard NAAC-Oriented Template (NAAC_STANDARD v1.0, 18 Qs)
-- ----------------------------------------------------------------------------
INSERT INTO public.event_feedback_templates (
  template_code, version, title, description, disclaimer, schema_json, is_active
) VALUES (
  'NAAC_STANDARD',
  'v1.0',
  'Standard NAAC-Oriented Academic Event Feedback',
  'Reusable feedback template for Expert Lectures, Guest Lectures, Workshops, Seminars, Webinars, Technical Events, and Training Programs.',
  'Institutionally reusable NAAC-oriented questions, not an official NAAC-prescribed questionnaire. Do not claim accreditation compliance based solely on this template.',
  jsonb_build_array(
    jsonb_build_object(
      'title', 'SECTION A: RESOURCE PERSON / SPEAKER EVALUATION',
      'description', 'Rate each statement from 5 (Strongly Agree) to 1 (Strongly Disagree).',
      'questions', jsonb_build_array(
        jsonb_build_object('key','A1','text','The speaker demonstrated good knowledge of the subject.','type','multiple_choice','required',true,'dimension','SPEAKER','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','A2','text','The speaker explained the topic clearly and effectively.','type','multiple_choice','required',true,'dimension','SPEAKER','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','A3','text','The speaker presented the content in a well-organized manner.','type','multiple_choice','required',true,'dimension','SPEAKER','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','A4','text','The speaker encouraged student participation and interaction.','type','multiple_choice','required',true,'dimension','SPEAKER','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','A5','text','The speaker addressed the questions raised by participants.','type','multiple_choice','required',true,'dimension','SPEAKER','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        ))
      )
    ),
    jsonb_build_object(
      'title', 'SECTION B: CONTENT AND LEARNING OUTCOMES',
      'description', 'Rate each statement from 5 (Strongly Agree) to 1 (Strongly Disagree).',
      'questions', jsonb_build_array(
        jsonb_build_object('key','B6','text','The content of the session was relevant to your academic curriculum.','type','multiple_choice','required',true,'dimension','CONTENT','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','B7','text','The session enhanced your subject knowledge and understanding.','type','multiple_choice','required',true,'dimension','CONTENT','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','B8','text','The information provided was useful for your academic and professional development.','type','multiple_choice','required',true,'dimension','CONTENT','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','B9','text','The session provided practical knowledge and real-world applications.','type','multiple_choice','required',true,'dimension','CONTENT','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','B10','text','The objectives of the session were achieved.','type','multiple_choice','required',true,'dimension','CONTENT','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        ))
      )
    ),
    jsonb_build_object(
      'title', 'SECTION C: EVENT ORGANIZATION',
      'description', 'Rate each statement from 5 (Strongly Agree) to 1 (Strongly Disagree).',
      'questions', jsonb_build_array(
        jsonb_build_object('key','C11','text','The event was well organized and properly coordinated.','type','multiple_choice','required',true,'dimension','ORGANIZATION','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','C12','text','The duration of the session was appropriate.','type','multiple_choice','required',true,'dimension','ORGANIZATION','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','C13','text','The venue / online platform and technical arrangements were satisfactory.','type','multiple_choice','required',true,'dimension','ORGANIZATION','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        )),
        jsonb_build_object('key','C14','text','The information and instructions provided before the event were clear.','type','multiple_choice','required',true,'dimension','ORGANIZATION','options',jsonb_build_array(
          jsonb_build_object('label','Strongly Agree','value','Strongly Agree','score',5),
          jsonb_build_object('label','Agree','value','Agree','score',4),
          jsonb_build_object('label','Neutral','value','Neutral','score',3),
          jsonb_build_object('label','Disagree','value','Disagree','score',2),
          jsonb_build_object('label','Strongly Disagree','value','Strongly Disagree','score',1)
        ))
      )
    ),
    jsonb_build_object(
      'title', 'SECTION D: OVERALL FEEDBACK',
      'description', 'Provide your overall rating and suggestions.',
      'questions', jsonb_build_array(
        jsonb_build_object('key','D15','text','Overall, how would you rate this event?','type','rating','required',true,'dimension','OVERALL','scale_min',1,'scale_max',5,'scale_min_label','Poor','scale_max_label','Excellent','options',jsonb_build_array(
          jsonb_build_object('label','Excellent','value','Excellent','score',5),
          jsonb_build_object('label','Very Good','value','Very Good','score',4),
          jsonb_build_object('label','Good','value','Good','score',3),
          jsonb_build_object('label','Fair','value','Fair','score',2),
          jsonb_build_object('label','Poor','value','Poor','score',1)
        )),
        jsonb_build_object('key','D16','text','Would you recommend similar sessions in the future?','type','multiple_choice','required',true,'dimension','RECOMMENDATION','options',jsonb_build_array(
          jsonb_build_object('label','Yes','value','Yes','score',null),
          jsonb_build_object('label','No','value','No','score',null),
          jsonb_build_object('label','Maybe','value','Maybe','score',null)
        )),
        jsonb_build_object('key','D17','text','What was the most useful aspect of this session?','type','long_answer','required',false,'dimension','COMMENT'),
        jsonb_build_object('key','D18','text','What improvements would you suggest for future events?','type','long_answer','required',false,'dimension','COMMENT')
      )
    )
  ),
  true
)
ON CONFLICT (template_code, version) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 11. Row-Level Security Policies Across Legacy & New Tables
-- ----------------------------------------------------------------------------
-- Update activities policies (per-branch overlap safe + student status/year/sem/class)
DROP POLICY IF EXISTS "hod_branch_activities" ON public.activities;
CREATE POLICY "hod_branch_activities" ON public.activities
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_admin())
    OR public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, false
    )
  )
  WITH CHECK (
    (SELECT public.is_admin())
    OR public.hod_can_access_event_scope(
      activities.target_branch, activities.branch_id, activities.academic_level,
      activities.target_year, activities.target_semester, true
    )
  );

DROP POLICY IF EXISTS "student_select_activities" ON public.activities;
CREATE POLICY "student_select_activities" ON public.activities
  FOR SELECT TO authenticated
  USING (public.student_eligible_for_event(activities.id));

-- Legacy event_attendance / event_feedback: add eligibility & block direct writes on dynamic-form events
DROP POLICY IF EXISTS "event_attendance_write_scoped" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_student_legacy_insert" ON public.event_attendance;
DROP POLICY IF EXISTS "event_attendance_admin_hod_manage" ON public.event_attendance;
CREATE POLICY "event_attendance_admin_hod_manage" ON public.event_attendance
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(event_attendance.activity_id, false))
  )
  WITH CHECK (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(event_attendance.activity_id, true))
  );
CREATE POLICY "event_attendance_student_legacy_insert" ON public.event_attendance
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_student())
    AND event_attendance.student_id = (SELECT public.current_student_id())
    AND public.student_eligible_for_event(event_attendance.activity_id)
    AND event_attendance.verification_status = 'UNVERIFIED'
    AND event_attendance.verification_method = 'SELF_LEGACY'
    AND NOT EXISTS (SELECT 1 FROM public.event_feedback_forms f WHERE f.activity_id = event_attendance.activity_id)
  );

DROP POLICY IF EXISTS "event_feedback_write_scoped" ON public.event_feedback;
DROP POLICY IF EXISTS "event_feedback_student_legacy_insert" ON public.event_feedback;
DROP POLICY IF EXISTS "event_feedback_admin_hod_manage" ON public.event_feedback;
CREATE POLICY "event_feedback_admin_hod_manage" ON public.event_feedback
  FOR ALL TO authenticated
  USING (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
    OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(event_feedback.activity_id, false))
  )
  WITH CHECK (
    (SELECT public.is_admin())
    OR (SELECT public.is_activity_coordinator())
  );
CREATE POLICY "event_feedback_student_legacy_insert" ON public.event_feedback
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_student())
    AND event_feedback.student_id = (SELECT public.current_student_id())
    AND public.student_eligible_for_event(event_feedback.activity_id)
    AND NOT EXISTS (SELECT 1 FROM public.event_feedback_forms f WHERE f.activity_id = event_feedback.activity_id)
  );

-- Enable RLS + restrictive active-account policy on all new tables
DO $$
DECLARE
  t text;
  tbls text[] := ARRAY[
    'event_feedback_templates','event_feedback_forms','event_feedback_form_versions',
    'event_feedback_sections','event_feedback_questions','event_feedback_question_options',
    'event_feedback_responses','event_feedback_answers','event_audit_logs'
  ];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.%I;', t);
    EXECUTE format(
      'CREATE POLICY "active_account_only_restrictive" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.is_account_active())) WITH CHECK ((SELECT public.is_account_active()));',
      t
    );
  END LOOP;
END $$;

-- Templates: read-only for Admin/HOD; zero client mutations
DROP POLICY IF EXISTS "templates_read_admin_hod" ON public.event_feedback_templates;
CREATE POLICY "templates_read_admin_hod" ON public.event_feedback_templates
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()) OR (SELECT public.is_hod()));

-- Forms / Versions / Sections / Questions / Options (writes via RPCs; scoped reads)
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

-- Responses & Answers: students see ONLY own rows; HOD/Admin scoped; direct writes forbidden (RPC only)
DROP POLICY IF EXISTS "efr_select_scoped" ON public.event_feedback_responses;
CREATE POLICY "efr_select_scoped" ON public.event_feedback_responses
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR ((SELECT public.is_student()) AND event_feedback_responses.student_id = (SELECT public.current_student_id()))
    OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(event_feedback_responses.activity_id, false))
  );

DROP POLICY IF EXISTS "efa_select_scoped" ON public.event_feedback_answers;
CREATE POLICY "efa_select_scoped" ON public.event_feedback_answers
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.event_feedback_responses r
      WHERE r.id = event_feedback_answers.response_id
        AND (
          (SELECT public.is_admin())
          OR ((SELECT public.is_student()) AND r.student_id = (SELECT public.current_student_id()))
          OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(r.activity_id, false))
        )
    )
  );

DROP POLICY IF EXISTS "event_audit_logs_select_scoped" ON public.event_audit_logs;
CREATE POLICY "event_audit_logs_select_scoped" ON public.event_audit_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR ((SELECT public.is_hod()) AND event_audit_logs.activity_id IS NOT NULL AND public.hod_can_manage_event(event_audit_logs.activity_id, false))
  );

-- ----------------------------------------------------------------------------
-- 12. Transactional Server-Side RPCs (14 Complete Functions)
-- ----------------------------------------------------------------------------

-- 12.1 Create or return existing form for an event (optionally seed NAAC v1.0)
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
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(v_form.activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: event is outside your authorized scope.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_tpl
  FROM public.event_feedback_templates
  WHERE template_code = 'NAAC_STANDARD' AND version = 'v1.0' AND is_active = true
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Standard NAAC template v1.0 is unavailable.';
  END IF;

  -- Create a fresh Draft version if latest version is Published/Archived/answered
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

-- 12.2 Save draft form configuration + sections/questions/options (auto-versions if published)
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
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: event is outside your authorized scope.' USING ERRCODE = '42501';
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

-- 12.3 Publish latest Draft version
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
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(v_form.activity_id, true) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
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

-- 12.4 Close feedback form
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
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(v_form.activity_id, true) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.event_feedback_forms
  SET status = 'Closed', updated_at = timezone('utc'::text, now())
  WHERE id = v_form.id;

  PERFORM public.log_event_audit(v_form.activity_id, 'FORM_CLOSED', 'event_feedback_forms', v_form.id, '{}'::jsonb);
  RETURN jsonb_build_object('ok', true, 'form_id', v_form.id, 'status', 'Closed');
END;
$$;

-- 12.5 Transition event status safely (blocks unpublishing answered events)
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
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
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

-- 12.6 Set / rotate protected event OTP (bcrypt hashed, never returns raw OTP)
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
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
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

-- 12.7 Verify event OTP (non-raising on bad OTP so attempt counter commits!)
CREATE OR REPLACE FUNCTION public.verify_event_attendance_otp(
  p_activity_id uuid,
  p_otp text,
  p_feedback_response_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_student_id uuid := (SELECT public.current_student_id());
  v_otp_row public.event_attendance_otps%rowtype;
  v_recent_attempts integer := 0;
  v_total_failures integer := 0;
  v_clean_otp text := trim(coalesce(p_otp, ''));
BEGIN
  IF NOT (SELECT public.is_account_active()) OR NOT (SELECT public.is_student()) OR v_student_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED', 'message', 'Active student authentication required.');
  END IF;
  IF NOT public.student_eligible_for_event(p_activity_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INELIGIBLE', 'message', 'You are not eligible for this event.');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('event_otp:' || p_activity_id::text || ':' || v_student_id::text, 0));

  SELECT * INTO v_otp_row
  FROM public.event_attendance_otps
  WHERE activity_id = p_activity_id AND is_active = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OTP_DISABLED', 'message', 'No active OTP configured for this event.');
  END IF;
  IF v_otp_row.expires_at <= timezone('utc'::text, now()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OTP_EXPIRED', 'message', 'Event OTP has expired.');
  END IF;

  SELECT count(*) INTO v_recent_attempts
  FROM public.event_otp_attempts
  WHERE activity_id = p_activity_id
    AND student_id = v_student_id
    AND attempted_at >= timezone('utc'::text, now()) - interval '1 minute';

  IF v_recent_attempts >= v_otp_row.rate_limit_per_minute THEN
    INSERT INTO public.event_otp_attempts (activity_id, student_id, succeeded, failure_reason)
    VALUES (p_activity_id, v_student_id, false, 'RATE_LIMITED');
    RETURN jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Too many OTP attempts. Wait one minute and retry.');
  END IF;

  SELECT count(*) INTO v_total_failures
  FROM public.event_otp_attempts
  WHERE activity_id = p_activity_id
    AND student_id = v_student_id
    AND succeeded = false
    AND attempted_at >= v_otp_row.updated_at;

  IF v_total_failures >= v_otp_row.max_attempts THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MAX_ATTEMPTS', 'message', 'Maximum OTP attempts exceeded. Contact your HOD.');
  END IF;

  IF v_clean_otp = '' OR crypt(v_clean_otp, v_otp_row.otp_hash) <> v_otp_row.otp_hash THEN
    INSERT INTO public.event_otp_attempts (activity_id, student_id, succeeded, failure_reason)
    VALUES (p_activity_id, v_student_id, false, 'INVALID_OTP');
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_OTP', 'message', 'Incorrect OTP entered.');
  END IF;

  INSERT INTO public.event_otp_attempts (activity_id, student_id, succeeded)
  VALUES (p_activity_id, v_student_id, true);

  INSERT INTO public.event_attendance (
    activity_id, student_id, feedback_response_id, status,
    verification_status, verification_method, verified_at, recorded_at
  ) VALUES (
    p_activity_id, v_student_id, p_feedback_response_id, 'PRESENT',
    'VERIFIED', 'EVENT_OTP', timezone('utc'::text, now()), timezone('utc'::text, now())
  )
  ON CONFLICT (activity_id, student_id) DO UPDATE SET
    feedback_response_id = COALESCE(EXCLUDED.feedback_response_id, public.event_attendance.feedback_response_id),
    verification_status = 'VERIFIED',
    verification_method = CASE
      WHEN public.event_attendance.verification_status = 'VERIFIED' THEN public.event_attendance.verification_method
      ELSE 'EVENT_OTP'
    END,
    verified_at = COALESCE(public.event_attendance.verified_at, timezone('utc'::text, now()));

  PERFORM public.log_event_audit(
    p_activity_id, 'ATTENDANCE_OTP_VERIFIED', 'event_attendance', NULL,
    jsonb_build_object('student_id', v_student_id)
  );

  RETURN jsonb_build_object('ok', true, 'verified', true, 'verification_status', 'VERIFIED', 'verification_method', 'EVENT_OTP');
END;
$$;

-- 12.8 Submit dynamic feedback + safe sub-transactional attendance sync
CREATE OR REPLACE FUNCTION public.submit_event_feedback_and_attendance(
  p_activity_id uuid,
  p_answers jsonb,
  p_otp text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_student_id uuid := (SELECT public.current_student_id());
  v_ev public.activities%rowtype;
  v_form public.event_feedback_forms%rowtype;
  v_seq integer;
  v_resp_id uuid;
  v_q record;
  v_ans jsonb;
  v_text text;
  v_num numeric(6,2);
  v_opt_ids uuid[];
  v_opt_id uuid;
  v_opt_score numeric(4,2);
  v_opt_label text;
  v_att_status text := 'SKIPPED';
  v_att_recorded boolean := false;
  v_att_verified boolean := false;
  v_att_err text := NULL;
  v_otp_res jsonb := NULL;
BEGIN
  IF NOT (SELECT public.is_account_active()) OR NOT (SELECT public.is_student()) OR v_student_id IS NULL THEN
    RAISE EXCEPTION 'Active student authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ev FROM public.activities WHERE id = p_activity_id;
  IF NOT FOUND OR v_ev.event_status NOT IN ('Published','Completed') THEN
    RAISE EXCEPTION 'Event is not published or unavailable.';
  END IF;

  IF NOT public.student_eligible_for_event(p_activity_id) THEN
    RAISE EXCEPTION 'You are not eligible to submit feedback for this event.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_form FROM public.event_feedback_forms WHERE activity_id = p_activity_id;
  IF NOT FOUND OR v_form.status <> 'Published' OR v_form.published_version_id IS NULL THEN
    RAISE EXCEPTION 'Feedback form is not open for submissions.';
  END IF;

  IF v_form.submission_deadline IS NOT NULL AND v_form.submission_deadline < timezone('utc'::text, now()) THEN
    RAISE EXCEPTION 'Feedback submission deadline has passed.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('event_fb:' || v_form.id::text || ':' || v_student_id::text, 0));

  SELECT coalesce(max(submission_seq), 0) + 1 INTO v_seq
  FROM public.event_feedback_responses
  WHERE form_id = v_form.id AND student_id = v_student_id;

  IF v_seq > 1 AND NOT v_form.allow_resubmission THEN
    RAISE EXCEPTION 'You have already submitted feedback for this event.';
  END IF;

  -- Create response row first so all answers bind atomically to exact published version
  INSERT INTO public.event_feedback_responses (
    activity_id, form_id, version_id, student_id, submission_seq, attendance_sync_status
  ) VALUES (
    p_activity_id, v_form.id, v_form.published_version_id, v_student_id, v_seq,
    CASE WHEN v_form.auto_record_attendance THEN 'PENDING' ELSE 'SKIPPED' END
  ) RETURNING id INTO v_resp_id;

  -- Validate every question of the published version server-side (blank stays NULL, never 0)
  FOR v_q IN
    SELECT q.*
    FROM public.event_feedback_questions q
    JOIN public.event_feedback_sections s ON s.id = q.section_id
    WHERE s.version_id = v_form.published_version_id
    ORDER BY s.sort_order, q.sort_order
  LOOP
    v_ans := p_answers -> (v_q.id::text);
    v_text := NULL;
    v_num := NULL;
    v_opt_ids := NULL;

    IF v_ans IS NOT NULL AND jsonb_typeof(v_ans) <> 'null' THEN
      IF v_q.question_type IN ('short_answer','long_answer') THEN
        v_text := NULLIF(trim(coalesce(v_ans->>'text', '')), '');
      ELSIF v_q.question_type IN ('multiple_choice','dropdown') THEN
        IF NULLIF(v_ans->>'option_id', '') IS NOT NULL THEN
          v_opt_id := (v_ans->>'option_id')::uuid;
          SELECT option_label, numeric_score INTO v_opt_label, v_opt_score
          FROM public.event_feedback_question_options
          WHERE id = v_opt_id AND question_id = v_q.id;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid answer option selected for question: %', v_q.question_text;
          END IF;
          v_opt_ids := ARRAY[v_opt_id];
          v_text := v_opt_label;
          v_num := v_opt_score;
        END IF;
      ELSIF v_q.question_type = 'checkboxes' THEN
        IF v_ans ? 'option_ids' AND jsonb_typeof(v_ans->'option_ids') = 'array' THEN
          SELECT array_agg(DISTINCT o.id), string_agg(o.option_label, ', ' ORDER BY o.sort_order)
          INTO v_opt_ids, v_text
          FROM public.event_feedback_question_options o
          WHERE o.question_id = v_q.id
            AND o.id IN (SELECT (x)::uuid FROM jsonb_array_elements_text(v_ans->'option_ids') AS x);
        END IF;
      ELSIF v_q.question_type IN ('rating','linear_scale') THEN
        IF NULLIF(v_ans->>'numeric', '') IS NOT NULL THEN
          v_num := (v_ans->>'numeric')::numeric;
          IF v_num < coalesce(v_q.scale_min, 1) OR v_num > coalesce(v_q.scale_max, 5) THEN
            RAISE EXCEPTION 'Rating out of bounds for question: %', v_q.question_text;
          END IF;
          SELECT option_label INTO v_text
          FROM public.event_feedback_question_options
          WHERE question_id = v_q.id AND numeric_score = v_num
          LIMIT 1;
        END IF;
      END IF;
    END IF;

    IF v_q.is_required AND v_text IS NULL AND v_num IS NULL AND (v_opt_ids IS NULL OR array_length(v_opt_ids, 1) = 0) THEN
      RAISE EXCEPTION 'Required question unanswered: %', v_q.question_text;
    END IF;

    IF v_text IS NOT NULL OR v_num IS NOT NULL OR (v_opt_ids IS NOT NULL AND array_length(v_opt_ids, 1) > 0) THEN
      INSERT INTO public.event_feedback_answers (
        response_id, question_id, answer_text, answer_numeric, selected_option_ids
      ) VALUES (
        v_resp_id, v_q.id, v_text, v_num, v_opt_ids
      );
    END IF;
  END LOOP;

  -- Record attendance in isolated sub-transaction so feedback always survives sync failure
  IF v_form.auto_record_attendance THEN
    BEGIN
      INSERT INTO public.event_attendance (
        activity_id, student_id, feedback_response_id, status,
        verification_status, verification_method, recorded_at
      ) VALUES (
        p_activity_id, v_student_id, v_resp_id, 'PRESENT',
        'UNVERIFIED', 'FEEDBACK_SUBMISSION', timezone('utc'::text, now())
      )
      ON CONFLICT (activity_id, student_id) DO UPDATE SET
        feedback_response_id = EXCLUDED.feedback_response_id;

      v_att_status := 'RECORDED';
      v_att_recorded := true;
    EXCEPTION WHEN OTHERS THEN
      v_att_status := 'FAILED';
      v_att_recorded := false;
      v_att_err := left(SQLERRM, 300);
    END;

    UPDATE public.event_feedback_responses
    SET attendance_sync_status = v_att_status,
        attendance_sync_error = v_att_err,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_resp_id;
  END IF;

  -- Optional OTP physical verification (non-raising so failed attempts commit!)
  IF v_ev.attendance_verification_mode = 'OTP' AND NULLIF(trim(coalesce(p_otp, '')), '') IS NOT NULL THEN
    v_otp_res := public.verify_event_attendance_otp(p_activity_id, p_otp, v_resp_id);
    v_att_verified := coalesce((v_otp_res->>'verified')::boolean, false);
    IF v_att_verified THEN
      v_att_recorded := true;
      v_att_status := 'RECORDED';
      UPDATE public.event_feedback_responses
      SET attendance_sync_status = 'RECORDED', attendance_sync_error = NULL
      WHERE id = v_resp_id;
    END IF;
  END IF;

  PERFORM public.log_event_audit(
    p_activity_id, 'FEEDBACK_SUBMITTED', 'event_feedback_responses', v_resp_id,
    jsonb_build_object('submission_seq', v_seq, 'attendance_sync_status', v_att_status, 'otp_verified', v_att_verified)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'feedback_submitted', true,
    'response_id', v_resp_id,
    'attendance_sync_status', v_att_status,
    'attendance_recorded', v_att_recorded,
    'attendance_verified', v_att_verified,
    'can_retry_attendance', (v_att_status = 'FAILED'),
    'otp_result', v_otp_res
  );
END;
$$;

-- 12.9 Idempotent attendance reconciliation / retry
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

  v_allowed := (SELECT public.is_admin())
    OR ((SELECT public.is_hod()) AND public.hod_can_manage_event(v_resp.activity_id, true))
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

-- 12.10 HOD / Admin manual physical attendance verification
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
  v_sid uuid;
  v_count integer := 0;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: event is outside your authorized scope.' USING ERRCODE = '42501';
  END IF;
  IF p_student_ids IS NULL OR array_length(p_student_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'verified_count', 0);
  END IF;

  FOREACH v_sid IN ARRAY p_student_ids LOOP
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

-- 12.11 Event summary report RPC
CREATE OR REPLACE FUNCTION public.get_event_report_summary(p_activity_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev public.activities%rowtype;
  v_eligible integer := 0;
  v_fb integer := 0;
  v_recorded integer := 0;
  v_verified integer := 0;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, false) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ev FROM public.activities WHERE id = p_activity_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Event not found.'; END IF;

  v_eligible := public.count_eligible_students_for_event(p_activity_id);

  SELECT count(DISTINCT student_id) INTO v_fb
  FROM public.event_feedback_responses WHERE activity_id = p_activity_id;

  IF v_fb = 0 THEN
    SELECT count(DISTINCT student_id) INTO v_fb
    FROM public.event_feedback WHERE activity_id = p_activity_id;
  END IF;

  SELECT count(DISTINCT student_id),
         count(DISTINCT student_id) FILTER (WHERE verification_status = 'VERIFIED')
  INTO v_recorded, v_verified
  FROM public.event_attendance WHERE activity_id = p_activity_id;

  RETURN jsonb_build_object(
    'activity_id', v_ev.id,
    'title', v_ev.title,
    'activity_date', v_ev.activity_date,
    'event_status', v_ev.event_status,
    'total_eligible', v_eligible,
    'total_feedback', v_fb,
    'total_attendance_recorded', v_recorded,
    'total_attendance_verified', v_verified,
    'pending_feedback', GREATEST(v_eligible - v_fb, 0),
    'attendance_recorded_pct', CASE WHEN v_eligible > 0 THEN round((v_recorded::numeric / v_eligible) * 100, 2) ELSE NULL END,
    'attendance_verified_pct', CASE WHEN v_eligible > 0 THEN round((v_verified::numeric / v_eligible) * 100, 2) ELSE NULL END,
    'feedback_pct', CASE WHEN v_eligible > 0 THEN round((v_fb::numeric / v_eligible) * 100, 2) ELSE NULL END
  );
END;
$$;

-- 12.12 Event NAAC-oriented analytics RPC (blanks stay NULL, never 0)
CREATE OR REPLACE FUNCTION public.get_event_naac_analytics(p_activity_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_responses integer := 0;
  v_questions jsonb := '[]'::jsonb;
  v_dimensions jsonb := '{}'::jsonb;
  v_rec_yes integer := 0;
  v_rec_total integer := 0;
  v_comments jsonb := '[]'::jsonb;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_admin()) AND NOT public.hod_can_manage_event(p_activity_id, false) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  -- Latest response per student (preserves raw history while avoiding double-counting resubmissions)
  WITH latest_resp AS (
    SELECT DISTINCT ON (r.student_id) r.id, r.version_id, r.submitted_at
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  )
  SELECT count(*) INTO v_total_responses FROM latest_resp;

  WITH latest_resp AS (
    SELECT DISTINCT ON (r.student_id) r.id, r.version_id
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  ),
  q_stats AS (
    SELECT
      q.id AS question_id,
      s.title AS section_title,
      q.question_text,
      q.question_type,
      q.naac_dimension,
      count(a.answer_numeric) AS valid_count,
      (SELECT count(*) FROM latest_resp lr WHERE lr.version_id = s.version_id) - count(a.id) AS blank_count,
      CASE WHEN count(a.answer_numeric) > 0 THEN round(avg(a.answer_numeric), 2) ELSE NULL END AS avg_rating,
      CASE WHEN count(a.answer_numeric) > 0 THEN round((avg(a.answer_numeric) / coalesce(q.scale_max, 5)) * 100, 2) ELSE NULL END AS score_pct
    FROM public.event_feedback_questions q
    JOIN public.event_feedback_sections s ON s.id = q.section_id
    LEFT JOIN latest_resp lr ON lr.version_id = s.version_id
    LEFT JOIN public.event_feedback_answers a ON a.response_id = lr.id AND a.question_id = q.id
    WHERE s.version_id IN (
      SELECT DISTINCT version_id FROM latest_resp
      UNION
      SELECT published_version_id FROM public.event_feedback_forms
      WHERE activity_id = p_activity_id AND published_version_id IS NOT NULL
    )
    GROUP BY q.id, s.title, s.sort_order, s.version_id, q.question_text, q.question_type, q.naac_dimension, q.sort_order, q.scale_max
    ORDER BY s.sort_order, q.sort_order
  )
  SELECT coalesce(jsonb_agg(to_jsonb(q_stats)), '[]'::jsonb) INTO v_questions FROM q_stats;

  WITH latest_resp AS (
    SELECT DISTINCT ON (r.student_id) r.id
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  )
  SELECT coalesce(jsonb_object_agg(dim, jsonb_build_object(
    'avg_rating', avg_rating, 'valid_count', valid_count, 'score_pct', score_pct
  )), '{}'::jsonb)
  INTO v_dimensions
  FROM (
    SELECT
      q.naac_dimension AS dim,
      count(a.answer_numeric) AS valid_count,
      round(avg(a.answer_numeric), 2) AS avg_rating,
      round((avg(a.answer_numeric) / 5.0) * 100, 2) AS score_pct
    FROM latest_resp lr
    JOIN public.event_feedback_answers a ON a.response_id = lr.id
    JOIN public.event_feedback_questions q ON q.id = a.question_id
    WHERE q.naac_dimension IN ('SPEAKER','CONTENT','ORGANIZATION','OVERALL')
      AND a.answer_numeric IS NOT NULL
    GROUP BY q.naac_dimension
  ) d;

  WITH latest_resp AS (
    SELECT DISTINCT ON (r.student_id) r.id
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  )
  SELECT
    count(*) FILTER (WHERE upper(trim(a.answer_text)) = 'YES'),
    count(*) FILTER (WHERE upper(trim(a.answer_text)) IN ('YES','NO','MAYBE'))
  INTO v_rec_yes, v_rec_total
  FROM latest_resp lr
  JOIN public.event_feedback_answers a ON a.response_id = lr.id
  JOIN public.event_feedback_questions q ON q.id = a.question_id
  WHERE q.naac_dimension = 'RECOMMENDATION';

  WITH latest_resp AS (
    SELECT DISTINCT ON (r.student_id) r.id, r.submitted_at
    FROM public.event_feedback_responses r
    WHERE r.activity_id = p_activity_id
    ORDER BY r.student_id, r.submission_seq DESC
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'question_text', q.question_text, 'comment', a.answer_text, 'submitted_at', lr.submitted_at
  ) ORDER BY lr.submitted_at DESC), '[]'::jsonb)
  INTO v_comments
  FROM latest_resp lr
  JOIN public.event_feedback_answers a ON a.response_id = lr.id
  JOIN public.event_feedback_questions q ON q.id = a.question_id
  WHERE q.naac_dimension = 'COMMENT' AND NULLIF(trim(coalesce(a.answer_text, '')), '') IS NOT NULL;

  RETURN jsonb_build_object(
    'activity_id', p_activity_id,
    'total_responses', v_total_responses,
    'disclaimer', 'Institutionally reusable NAAC-oriented questions, not an official NAAC-prescribed questionnaire.',
    'formula_note', 'Averages exclude blank/NULL answers. score_pct = ROUND((avg / max_scale) * 100, 2). recommendation_pct = ROUND((Yes / (Yes+No+Maybe)) * 100, 2).',
    'dimensions', v_dimensions,
    'recommendation', jsonb_build_object(
      'yes_count', v_rec_yes,
      'valid_count', v_rec_total,
      'recommendation_pct', CASE WHEN v_rec_total > 0 THEN round((v_rec_yes::numeric / v_rec_total) * 100, 2) ELSE NULL END
    ),
    'questions', v_questions,
    'comments', v_comments
  );
END;
$$;

-- 12.13 Consolidated academic event NAAC-oriented report (scoped to caller)
CREATE OR REPLACE FUNCTION public.get_consolidated_event_naac_report(
  p_branch_id uuid DEFAULT NULL,
  p_academic_year text DEFAULT NULL,
  p_from_date date DEFAULT NULL,
  p_to_date date DEFAULT NULL,
  p_category text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.is_admin()) AND NOT (SELECT public.is_hod()) THEN
    RAISE EXCEPTION 'Access denied.' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY row_date DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      a.activity_date AS row_date,
      jsonb_build_object(
        'activity_id', a.id,
        'title', a.title,
        'event_category', a.event_category,
        'academic_year', a.academic_year,
        'activity_date', a.activity_date,
        'speaker_name', a.speaker_name,
        'target_branch', a.target_branch,
        'event_status', a.event_status,
        'summary', public.get_event_report_summary(a.id),
        'analytics', public.get_event_naac_analytics(a.id)
      ) AS row_obj
    FROM public.activities a
    WHERE a.event_status IN ('Published','Completed','Archived')
      AND (
        (SELECT public.is_admin())
        OR public.hod_can_access_event_scope(
          a.target_branch, a.branch_id, a.academic_level, a.target_year, a.target_semester, false
        )
      )
      AND (p_branch_id IS NULL OR a.branch_id = p_branch_id)
      AND (NULLIF(trim(coalesce(p_academic_year, '')), '') IS NULL OR lower(trim(coalesce(a.academic_year, ''))) = lower(trim(p_academic_year)))
      AND (p_from_date IS NULL OR a.activity_date >= p_from_date)
      AND (p_to_date IS NULL OR a.activity_date <= p_to_date)
      AND (NULLIF(trim(coalesce(p_category, '')), '') IS NULL OR a.event_category = p_category)
  ) sub;

  RETURN jsonb_build_object(
    'generated_at', timezone('utc'::text, now()),
    'disclaimer', 'Institutionally reusable NAAC-oriented report, not an official NAAC-prescribed questionnaire.',
    'events', v_rows
  );
END;
$$;

-- 12.14 Paginated student-wise event attendance & feedback report RPC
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
      AND (NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL OR lower(trim(a.target_year)) = lower(trim(st.year)))
      AND (NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL OR (public.parse_semester_number(a.target_semester) IS NOT NULL AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)))
      AND (NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))
      AND (
        (SELECT public.is_admin())
        OR public.hod_can_access_event_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false)
      )
      AND (p_branch_id IS NULL OR st.branch_id = p_branch_id)
      AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR lower(trim(st.year)) = lower(trim(p_year)))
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
      AND (NULLIF(trim(coalesce(a.target_year, '')), '') IS NULL OR lower(trim(a.target_year)) = lower(trim(st.year)))
      AND (NULLIF(trim(coalesce(a.target_semester, '')), '') IS NULL OR (public.parse_semester_number(a.target_semester) IS NOT NULL AND public.parse_semester_number(a.target_semester) = public.parse_semester_number(st.semester)))
      AND (NULLIF(trim(coalesce(a.target_class, '')), '') IS NULL OR lower(trim(a.target_class)) = lower(trim(st.class_name)))
      AND (
        (SELECT public.is_admin())
        OR public.hod_can_access_event_scope(st.branch, st.branch_id, st.academic_level, st.year, st.semester, false)
      )
      AND (p_branch_id IS NULL OR st.branch_id = p_branch_id)
      AND (NULLIF(trim(coalesce(p_year, '')), '') IS NULL OR lower(trim(st.year)) = lower(trim(p_year)))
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

-- ----------------------------------------------------------------------------
-- 13. Explicit Grants & Revokes
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.hod_can_access_event_scope(text, uuid, text, text, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hod_can_manage_event(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.student_eligible_for_event(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.count_eligible_students_for_event(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_event_audit(uuid, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clone_naac_feedback_template(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_event_feedback_form_draft(uuid, text, text, timestamp with time zone, boolean, boolean, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.publish_event_feedback_form(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_event_feedback_form(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_event_status(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_event_verification_otp(uuid, text, timestamp with time zone, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.verify_event_attendance_otp(uuid, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_event_feedback_and_attendance(uuid, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.retry_event_attendance_sync(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.hod_verify_event_attendance(uuid, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_event_report_summary(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_event_naac_analytics(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_consolidated_event_naac_report(uuid, text, date, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_event_student_report(uuid, uuid, text, text, text, text, text, integer, integer) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.hod_can_access_event_scope(text, uuid, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hod_can_manage_event(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.student_eligible_for_event(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.clone_naac_feedback_template(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_event_feedback_form_draft(uuid, text, text, timestamp with time zone, boolean, boolean, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.publish_event_feedback_form(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_event_feedback_form(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_event_status(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_event_verification_otp(uuid, text, timestamp with time zone, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_event_attendance_otp(uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_event_feedback_and_attendance(uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.retry_event_attendance_sync(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.hod_verify_event_attendance(uuid, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_event_report_summary(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_event_naac_analytics(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_consolidated_event_naac_report(uuid, text, date, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_event_student_report(uuid, uuid, text, text, text, text, text, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only)
-- ============================================================================
-- -- Rollback (ONLY if reverting 054 before production data capture, or after backup):
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.get_event_student_report(uuid, uuid, text, text, text, text, text, integer, integer);
-- DROP FUNCTION IF EXISTS public.get_consolidated_event_naac_report(uuid, text, date, date, text);
-- DROP FUNCTION IF EXISTS public.get_event_naac_analytics(uuid);
-- DROP FUNCTION IF EXISTS public.get_event_report_summary(uuid);
-- DROP FUNCTION IF EXISTS public.hod_verify_event_attendance(uuid, uuid[]);
-- DROP FUNCTION IF EXISTS public.retry_event_attendance_sync(uuid);
-- DROP FUNCTION IF EXISTS public.submit_event_feedback_and_attendance(uuid, jsonb, text);
-- DROP FUNCTION IF EXISTS public.verify_event_attendance_otp(uuid, text, uuid);
-- DROP FUNCTION IF EXISTS public.set_event_verification_otp(uuid, text, timestamp with time zone, integer);
-- DROP FUNCTION IF EXISTS public.set_event_status(uuid, text);
-- DROP FUNCTION IF EXISTS public.close_event_feedback_form(uuid);
-- DROP FUNCTION IF EXISTS public.publish_event_feedback_form(uuid);
-- DROP FUNCTION IF EXISTS public.save_event_feedback_form_draft(uuid, text, text, timestamp with time zone, boolean, boolean, jsonb);
-- DROP FUNCTION IF EXISTS public.clone_naac_feedback_template(uuid);
-- DROP FUNCTION IF EXISTS public.log_event_audit(uuid, text, text, uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.count_eligible_students_for_event(uuid);
-- DROP FUNCTION IF EXISTS public.student_eligible_for_event(uuid);
-- DROP FUNCTION IF EXISTS public.hod_can_manage_event(uuid, boolean);
-- DROP FUNCTION IF EXISTS public.hod_can_access_event_scope(text, uuid, text, text, text, boolean);
-- 
-- DROP TRIGGER IF EXISTS trg_prevent_published_event_delete ON public.activities;
-- DROP TRIGGER IF EXISTS trg_immut_versions ON public.event_feedback_form_versions;
-- DROP TRIGGER IF EXISTS trg_immut_sections ON public.event_feedback_sections;
-- DROP TRIGGER IF EXISTS trg_immut_questions ON public.event_feedback_questions;
-- DROP TRIGGER IF EXISTS trg_immut_options ON public.event_feedback_question_options;
-- DROP TRIGGER IF EXISTS trg_event_audit_immutable ON public.event_audit_logs;
-- DROP FUNCTION IF EXISTS public.prevent_published_event_delete();
-- DROP FUNCTION IF EXISTS public.prevent_immutable_version_mutation();
-- DROP FUNCTION IF EXISTS public.prevent_audit_log_mutation();
-- 
-- ALTER TABLE public.event_attendance DROP COLUMN IF EXISTS feedback_response_id;
-- DROP TABLE IF EXISTS public.event_audit_logs;
-- DROP TABLE IF EXISTS public.event_otp_attempts;
-- DROP TABLE IF EXISTS public.event_attendance_otps;
-- DROP TABLE IF EXISTS public.event_feedback_answers;
-- DROP TABLE IF EXISTS public.event_feedback_responses;
-- DROP TABLE IF EXISTS public.event_feedback_question_options;
-- DROP TABLE IF EXISTS public.event_feedback_questions;
-- DROP TABLE IF EXISTS public.event_feedback_sections;
-- DROP TABLE IF EXISTS public.event_feedback_form_versions;
-- DROP TABLE IF EXISTS public.event_feedback_forms;
-- DROP TABLE IF EXISTS public.event_feedback_templates;
-- -- Restore prior 052 RLS policies on activities, event_attendance, event_feedback from pre-migration snapshot.
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
