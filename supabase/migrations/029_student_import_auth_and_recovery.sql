-- ============================================================================
-- E-INSTITUTE: MULTI-SHEET STUDENT IMPORT, STUDENT ID AUTH & TEMP RECOVERY
-- Migration: 029_student_import_auth_and_recovery.sql
-- Purpose:
--   1. Add `student_code` (unique Student ID), `user_id` FK -> `profiles(id)`,
--      `auth_email`, `credential_issued_at`, `credential_issued_by`, and
--      `recovery_version` to `public.students` without altering existing data.
--   2. Fix cross-wing Roll Number uniqueness (`unique (roll_no, branch, semester)`)
--      so Diploma and Degree branches (e.g. Computer) never collide while
--      preventing duplicates within `(Course Type/branch_id, Semester)`.
--   3. Create server-only `public.student_auth_recovery` & rate-limit tables
--      (RLS enabled, zero client policies, salted PBKDF2-SHA256 hashes only).
--   4. Upgrade `current_student_id()`, `student_matches_branch_semester()`, and
--      `students_student_select_own` RLS to bind `user_id = auth.uid()` while
--      preserving legacy email-linked student records.
--   5. Provide safe HOD/Admin credential status RPC and server-side Edge/SQL
--      rate-limiting, provisioning, reissue, login, and recovery helpers.
-- Idempotent & non-destructive.
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Sequence & Student Identity Columns (Safe Additive Alterations)
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.student_code_seq
  START WITH 10001
  INCREMENT BY 1
  MINVALUE 1
  NO CYCLE;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS student_code text,
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS auth_email text,
  ADD COLUMN IF NOT EXISTS credential_issued_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS credential_issued_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recovery_version integer NOT NULL DEFAULT 0;

-- Drop legacy global `(roll_no, branch, semester)` unique constraint that collides across Diploma/Degree
DO $$
DECLARE
  v_con record;
  v_cols text[];
BEGIN
  FOR v_con IN
    SELECT c.conname, c.conkey
    FROM pg_constraint c
    WHERE c.conrelid = 'public.students'::regclass
      AND c.contype = 'u'
  LOOP
    SELECT array_agg(a.attname::text ORDER BY k.ord)
    INTO v_cols
    FROM unnest(v_con.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = 'public.students'::regclass AND a.attnum = k.attnum;

    IF v_cols = ARRAY['roll_no', 'branch', 'semester'] THEN
      EXECUTE format('ALTER TABLE public.students DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END IF;
  END LOOP;
END $$;

-- Non-destructive backfill of branch_id & academic_level for unambiguous existing students
UPDATE public.students s
SET branch_id = b.id,
    academic_level = COALESCE(s.academic_level, b.academic_level)
FROM public.branches b
WHERE s.branch_id IS NULL
  AND s.academic_level IS NOT NULL
  AND upper(trim(s.academic_level)) = b.academic_level
  AND lower(trim(s.branch)) = lower(trim(b.branch_name));

WITH single_name_branches AS (
  SELECT b1.id, b1.academic_level, b1.branch_name
  FROM public.branches b1
  WHERE (
    SELECT count(*) FROM public.branches b2
    WHERE lower(trim(b2.branch_name)) = lower(trim(b1.branch_name))
  ) = 1
)
UPDATE public.students s
SET branch_id = sb.id,
    academic_level = COALESCE(s.academic_level, sb.academic_level)
FROM single_name_branches sb
WHERE s.branch_id IS NULL
  AND s.academic_level IS NULL
  AND lower(trim(s.branch)) = lower(trim(sb.branch_name));

-- Ensure clean course-scoped uniqueness (`branch_id` separates Diploma vs Degree)
CREATE UNIQUE INDEX IF NOT EXISTS unique_students_scope_branch_id_idx
  ON public.students (upper(trim(roll_no)), branch_id, semester)
  WHERE branch_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS unique_students_scope_legacy_idx
  ON public.students (upper(trim(roll_no)), lower(trim(branch)), COALESCE(academic_level, ''), semester)
  WHERE branch_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS unique_students_student_code_idx
  ON public.students (upper(trim(student_code)))
  WHERE student_code IS NOT NULL AND trim(student_code) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS unique_students_user_id_idx
  ON public.students (user_id)
  WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS unique_students_auth_email_idx
  ON public.students (lower(trim(auth_email)))
  WHERE auth_email IS NOT NULL AND trim(auth_email) <> '';

-- ----------------------------------------------------------------------------
-- 2. Private Server-Only Recovery & Rate-Limit Tables (Zero Client Access)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_auth_recovery (
  student_id uuid PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recovery_salt text NOT NULL,
  recovery_hash text NOT NULL,
  recovery_algo text NOT NULL DEFAULT 'pbkdf2_sha256_60k',
  recovery_version integer NOT NULL DEFAULT 1,
  issued_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  issued_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reset_token_hash text,
  reset_token_expires_at timestamp with time zone,
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_student_auth_recovery_user_id
  ON public.student_auth_recovery (user_id);

ALTER TABLE public.student_auth_recovery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.student_auth_recovery FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.student_auth_rate_limits (
  bucket_key text PRIMARY KEY,
  failed_count integer NOT NULL DEFAULT 0,
  strike_count integer NOT NULL DEFAULT 0,
  locked_until timestamp with time zone,
  last_attempt_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.student_auth_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.student_auth_rate_limits FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Upgrade Student Identity Helpers & Own-Record RLS (Preserve Legacy Rows)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_student_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_jwt_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT s.id INTO v_id
  FROM public.students s
  WHERE s.user_id = auth.uid()
  LIMIT 1;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT s.id INTO v_id
  FROM public.students s
  LEFT JOIN public.profiles p ON p.id = auth.uid()
  WHERE s.user_id IS NULL
    AND s.email IS NOT NULL
    AND (
      (v_jwt_email <> '' AND lower(trim(s.email)) = v_jwt_email)
      OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(s.email)))
    )
  LIMIT 1;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.student_matches_branch_semester(
  p_branch text,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_semester text DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.students st
    LEFT JOIN public.profiles p ON p.id = auth.uid()
    WHERE (
        st.user_id = auth.uid()
        OR (
          st.user_id IS NULL
          AND st.email IS NOT NULL
          AND (
            lower(trim(st.email)) = lower(trim(coalesce(auth.jwt()->>'email', '')))
            OR (p.email IS NOT NULL AND lower(trim(st.email)) = lower(trim(p.email)))
          )
        )
      )
      AND COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'INACTIVE'
      AND (
        (p_branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND st.branch_id = p_branch_id)
        OR (
          (p_branch_id IS NULL OR st.branch_id IS NULL)
          AND (p_academic_level IS NULL OR st.academic_level IS NULL OR upper(trim(st.academic_level)) = upper(trim(p_academic_level)))
          AND NULLIF(trim(p_branch), '') IS NOT NULL
          AND lower(trim(st.branch)) = lower(trim(p_branch))
        )
      )
      AND (
        p_semester IS NULL
        OR public.parse_semester_number(st.semester) = public.parse_semester_number(p_semester)
      )
  );
$$;

REVOKE ALL ON FUNCTION public.student_matches_branch_semester(text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_matches_branch_semester(text, uuid, text, text) TO authenticated;

DROP POLICY IF EXISTS "student_select_own_record" ON public.students;
DROP POLICY IF EXISTS "students_student_select_own" ON public.students;
CREATE POLICY "students_student_select_own" ON public.students
  FOR SELECT TO authenticated
  USING (
    public.is_student()
    AND (
      user_id = auth.uid()
      OR (
        user_id IS NULL
        AND email IS NOT NULL
        AND (
          lower(trim(email)) = lower(trim(coalesce(auth.jwt()->>'email', '')))
          OR EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = auth.uid() AND lower(trim(p.email)) = lower(trim(students.email))
          )
        )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Cryptographic Helpers (PBKDF2-HMAC-SHA256 + Constant-Time Compare)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.constant_time_equal(p_a text, p_b text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_ba bytea;
  v_bb bytea;
  v_len integer;
  v_diff integer := 0;
  v_i integer;
BEGIN
  IF p_a IS NULL OR p_b IS NULL THEN
    RETURN false;
  END IF;
  v_ba := convert_to(p_a, 'UTF8');
  v_bb := convert_to(p_b, 'UTF8');
  v_len := octet_length(v_ba);
  IF v_len <> octet_length(v_bb) OR v_len = 0 THEN
    RETURN false;
  END IF;
  FOR v_i IN 0..(v_len - 1) LOOP
    v_diff := v_diff | (get_byte(v_ba, v_i) # get_byte(v_bb, v_i));
  END LOOP;
  RETURN v_diff = 0;
END;
$$;

REVOKE ALL ON FUNCTION public.constant_time_equal(text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.derive_pbkdf2_sha256(
  p_secret text,
  p_salt_hex text,
  p_iterations integer DEFAULT 60000
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_key bytea;
  v_salt bytea;
  v_u bytea;
  v_acc bytea;
  v_i integer;
  v_b integer;
BEGIN
  v_key := convert_to(coalesce(p_secret, ''), 'UTF8');
  v_salt := decode(p_salt_hex, 'hex') || E'\\x00000001'::bytea;
  v_u := extensions.hmac(v_salt, v_key, 'sha256');
  v_acc := v_u;

  FOR v_i IN 2..GREATEST(1, p_iterations) LOOP
    v_u := extensions.hmac(v_u, v_key, 'sha256');
    FOR v_b IN 0..31 LOOP
      v_acc := set_byte(v_acc, v_b, get_byte(v_acc, v_b) # get_byte(v_u, v_b));
    END LOOP;
  END LOOP;

  RETURN format('pbkdf2_sha256$%s$%s$%s', p_iterations, lower(p_salt_hex), encode(v_acc, 'hex'));
END;
$$;

REVOKE ALL ON FUNCTION public.derive_pbkdf2_sha256(text, text, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.verify_pbkdf2_sha256(p_secret text, p_stored text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_parts text[];
  v_iter integer;
  v_salt_hex text;
  v_computed text;
BEGIN
  IF p_stored IS NULL OR p_stored = '' THEN
    RETURN false;
  END IF;
  IF p_stored LIKE '$2a$%' OR p_stored LIKE '$2b$%' OR p_stored LIKE '$2y$%' THEN
    RETURN extensions.crypt(p_secret, p_stored) = p_stored;
  END IF;
  v_parts := string_to_array(p_stored, '$');
  IF array_length(v_parts, 1) <> 4 OR v_parts[1] <> 'pbkdf2_sha256' THEN
    RETURN false;
  END IF;
  v_iter := v_parts[2]::integer;
  v_salt_hex := v_parts[3];
  IF v_iter < 10000 OR v_iter > 300000 OR length(v_salt_hex) < 16 THEN
    RETURN false;
  END IF;
  v_computed := public.derive_pbkdf2_sha256(p_secret, v_salt_hex, v_iter);
  RETURN public.constant_time_equal(v_computed, p_stored);
EXCEPTION
  WHEN OTHERS THEN
    RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_pbkdf2_sha256(text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.student_verify_recovery_hash_internal(p_secret text, p_stored text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT public.verify_pbkdf2_sha256(p_secret, p_stored);
$$;

REVOKE ALL ON FUNCTION public.student_verify_recovery_hash_internal(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_verify_recovery_hash_internal(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.generate_next_student_code(p_academic_level text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prefix text := CASE
    WHEN upper(trim(coalesce(p_academic_level, ''))) = 'DIPLOMA' THEN 'DIP'
    WHEN upper(trim(coalesce(p_academic_level, ''))) = 'DEGREE' THEN 'DEG'
    ELSE 'STU'
  END;
  v_yr text := to_char(timezone('utc'::text, now()), 'YY');
  v_seq bigint;
  v_candidate text;
BEGIN
  LOOP
    v_seq := nextval('public.student_code_seq');
    v_candidate := v_prefix || v_yr || lpad(v_seq::text, 5, '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.students WHERE upper(trim(student_code)) = v_candidate
    );
  END LOOP;
  RETURN v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_next_student_code(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_next_student_code(text) TO service_role;

CREATE OR REPLACE FUNCTION public.generate_strong_temp_password()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_upper text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_lower text := 'abcdefghijkmnopqrstuvwxyz';
  v_digit text := '23456789';
  v_sym   text := '@#$%&*!';
  v_all   text := 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#$%&*!';
  v_chars text[];
  v_bytes bytea := extensions.gen_random_bytes(16);
  v_i integer;
  v_j integer;
  v_tmp text;
  v_out text;
BEGIN
  v_chars := ARRAY[
    substr(v_upper, 1 + (get_byte(v_bytes, 0) % length(v_upper)), 1),
    substr(v_upper, 1 + (get_byte(v_bytes, 1) % length(v_upper)), 1),
    substr(v_lower, 1 + (get_byte(v_bytes, 2) % length(v_lower)), 1),
    substr(v_lower, 1 + (get_byte(v_bytes, 3) % length(v_lower)), 1),
    substr(v_digit, 1 + (get_byte(v_bytes, 4) % length(v_digit)), 1),
    substr(v_digit, 1 + (get_byte(v_bytes, 5) % length(v_digit)), 1),
    substr(v_sym,   1 + (get_byte(v_bytes, 6) % length(v_sym)),   1),
    substr(v_sym,   1 + (get_byte(v_bytes, 7) % length(v_sym)),   1),
    substr(v_all,   1 + (get_byte(v_bytes, 8) % length(v_all)),   1),
    substr(v_all,   1 + (get_byte(v_bytes, 9) % length(v_all)),   1)
  ];

  FOR v_i IN REVERSE 10..2 LOOP
    v_j := 1 + (get_byte(v_bytes, v_i) % v_i);
    v_tmp := v_chars[v_i];
    v_chars[v_i] := v_chars[v_j];
    v_chars[v_j] := v_tmp;
  END LOOP;

  v_out := array_to_string(v_chars, '');
  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_strong_temp_password() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. Server-Side Rate Limiting RPCs (Locked to Service Role / Internal Calls)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_auth_rl_check(p_bucket text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec public.student_auth_rate_limits%rowtype;
  v_now timestamp with time zone := timezone('utc'::text, now());
BEGIN
  SELECT * INTO v_rec
  FROM public.student_auth_rate_limits
  WHERE bucket_key = p_bucket;

  IF NOT FOUND OR v_rec.locked_until IS NULL OR v_rec.locked_until <= v_now THEN
    RETURN 0;
  END IF;

  RETURN GREATEST(1, ceil(extract(epoch FROM (v_rec.locked_until - v_now)))::integer);
END;
$$;

REVOKE ALL ON FUNCTION public.student_auth_rl_check(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_auth_rl_check(text) TO service_role;

CREATE OR REPLACE FUNCTION public.student_auth_rl_bump(
  p_bucket text,
  p_threshold integer DEFAULT 5
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamp with time zone := timezone('utc'::text, now());
  v_rec public.student_auth_rate_limits%rowtype;
  v_fails integer;
  v_strikes integer;
  v_lock_sec integer := 0;
  v_locked_until timestamp with time zone;
BEGIN
  SELECT * INTO v_rec
  FROM public.student_auth_rate_limits
  WHERE bucket_key = p_bucket
  FOR UPDATE;

  IF NOT FOUND THEN
    v_fails := 1;
    v_strikes := 0;
  ELSE
    IF v_rec.last_attempt_at < v_now - interval '15 minutes' THEN
      v_fails := 1;
      v_strikes := 0;
    ELSE
      v_fails := v_rec.failed_count + 1;
      v_strikes := v_rec.strike_count;
    END IF;
  END IF;

  IF v_fails >= p_threshold THEN
    v_strikes := v_strikes + 1;
    v_lock_sec := LEAST(600, 60 * power(2, LEAST(3, v_strikes - 1))::integer);
    v_locked_until := v_now + make_interval(secs => v_lock_sec);
    v_fails := 0;
  ELSE
    v_locked_until := NULL;
  END IF;

  INSERT INTO public.student_auth_rate_limits (bucket_key, failed_count, strike_count, locked_until, last_attempt_at)
  VALUES (p_bucket, v_fails, v_strikes, v_locked_until, v_now)
  ON CONFLICT (bucket_key) DO UPDATE SET
    failed_count = EXCLUDED.failed_count,
    strike_count = EXCLUDED.strike_count,
    locked_until = EXCLUDED.locked_until,
    last_attempt_at = EXCLUDED.last_attempt_at;

  RETURN v_lock_sec;
END;
$$;

REVOKE ALL ON FUNCTION public.student_auth_rl_bump(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_auth_rl_bump(text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.student_auth_rl_clear(p_bucket text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.student_auth_rate_limits WHERE bucket_key = p_bucket;
END;
$$;

REVOKE ALL ON FUNCTION public.student_auth_rl_clear(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_auth_rl_clear(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 6. Safe HOD / Admin Credential Status Readback RPC (Never Exposes Hashes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_student_credential_statuses(p_student_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  student_id uuid,
  student_code text,
  user_id uuid,
  credential_issued_at timestamp with time zone,
  recovery_version integer,
  must_change_password boolean,
  account_status text,
  last_login_at timestamp with time zone
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    s.id AS student_id,
    s.student_code,
    s.user_id,
    s.credential_issued_at,
    s.recovery_version,
    COALESCE(p.must_change_password, false) AS must_change_password,
    COALESCE(p.account_status, s.status, 'ACTIVE') AS account_status,
    p.last_login_at
  FROM public.students s
  LEFT JOIN public.profiles p ON p.id = s.user_id
  WHERE public.is_account_active()
    AND (p_student_ids IS NULL OR s.id = ANY(p_student_ids))
    AND (
      public.is_admin()
      OR (
        public.is_hod()
        AND public.hod_matches_branch_semester_scope(s.branch, s.branch_id, s.academic_level, s.semester, false, false)
      )
    );
$$;

REVOKE ALL ON FUNCTION public.get_student_credential_statuses(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_student_credential_statuses(uuid[]) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Internal Atomic Student Provisioning Helper + Fallback RPCs
--    (Used by SQL fallback when Edge Function is undeployed)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.student_import_batch_fallback(
  p_course_type text,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_level text := upper(trim(coalesce(p_course_type, '')));
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
  v_scope jsonb;
  v_hod_level text;
  v_hod_branch_id uuid;
  v_row jsonb;
  v_roll text;
  v_name text;
  v_email text;
  v_branch_raw text;
  v_class text;
  v_sem_raw text;
  v_sem_num integer;
  v_sem_row public.semesters%rowtype;
  v_branch_row public.branches%rowtype;
  v_existing_id uuid;
  v_stu_id uuid;
  v_user_id uuid;
  v_student_code text;
  v_auth_email text;
  v_temp_pw text;
  v_enc_pw text;
  v_salt_hex text;
  v_rec_hash text;
  v_issued jsonb := '[]'::jsonb;
  v_results jsonb := '[]'::jsonb;
  v_imported integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
BEGIN
  IF NOT public.is_account_active() OR (NOT v_is_admin AND NOT v_is_hod) THEN
    RAISE EXCEPTION 'Only active Administrators or HODs can import student accounts.';
  END IF;

  IF v_level NOT IN ('DIPLOMA', 'DEGREE') THEN
    RAISE EXCEPTION 'Course Type must be DIPLOMA or DEGREE.';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Rows array payload is required.';
  END IF;

  IF jsonb_array_length(p_rows) > 100 THEN
    RAISE EXCEPTION 'Batch size exceeds 100 rows limit.';
  END IF;

  IF NOT v_is_admin THEN
    v_scope := public.current_hod_scope();
    v_hod_level := upper(trim(coalesce(v_scope->>'academic_level', '')));
    v_hod_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
    IF v_hod_level = '' OR v_hod_branch_id IS NULL THEN
      RAISE EXCEPTION 'Your HOD account is missing Course Type or Branch assignment.';
    END IF;
    IF v_hod_level <> v_level THEN
      RAISE EXCEPTION 'HOD restricted to % courses. Cannot import % workbook.', v_hod_level, v_level;
    END IF;
  END IF;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    BEGIN
      v_roll := trim(coalesce(v_row->>'roll_no', ''));
      v_name := trim(coalesce(v_row->>'name', ''));
      v_email := NULLIF(lower(trim(coalesce(v_row->>'email', ''))), '');
      v_branch_raw := trim(coalesce(v_row->>'branch_name', v_row->>'branch', ''));
      v_class := trim(coalesce(v_row->>'class_name', ''));
      v_sem_raw := trim(coalesce(v_row->>'semester', ''));

      IF v_roll = '' OR v_name = '' OR v_branch_raw = '' OR v_class = '' OR v_sem_raw = '' THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', 'Missing required fields.'
        ));
        CONTINUE;
      END IF;

      SELECT * INTO v_branch_row
      FROM public.branches b
      WHERE b.academic_level = v_level
        AND b.status = 'ACTIVE'
        AND lower(trim(b.branch_name)) = lower(trim(v_branch_raw))
      LIMIT 1;

      IF NOT FOUND THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'branch', v_branch_raw, 'status', 'FAILED',
          'reason', format('Branch "%s" not found under %s.', v_branch_raw, v_level)
        ));
        CONTINUE;
      END IF;

      IF NOT v_is_admin AND v_branch_row.id <> v_hod_branch_id THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'status', 'FAILED',
          'reason', format('Unauthorized branch "%s" for your HOD scope.', v_branch_row.branch_name)
        ));
        CONTINUE;
      END IF;

      v_sem_num := public.parse_semester_number(v_sem_raw);
      IF v_sem_num IS NULL OR NOT public.is_semester_valid_for_course(v_sem_num, v_level) THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'status', 'FAILED',
          'reason', format('Invalid semester "%s" for %s.', v_sem_raw, v_level)
        ));
        CONTINUE;
      END IF;

      SELECT * INTO v_sem_row
      FROM public.semesters
      WHERE semester_number = v_sem_num AND status = 'ACTIVE'
      LIMIT 1;

      IF NOT FOUND THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'status', 'FAILED',
          'reason', format('Semester %s inactive in semesters master.', v_sem_num)
        ));
        CONTINUE;
      END IF;

      -- Check duplicate student in exact scoped `(roll_no, branch_id, semester)`
      SELECT s.id INTO v_existing_id
      FROM public.students s
      WHERE upper(trim(s.roll_no)) = upper(v_roll)
        AND s.branch_id = v_branch_row.id
        AND s.semester = v_sem_row.semester_code
      LIMIT 1;

      IF v_existing_id IS NOT NULL THEN
        v_skipped := v_skipped + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name,
          'class_name', v_class, 'semester', v_sem_row.semester_code,
          'status', 'SKIPPED', 'reason', 'Student already exists in this Course, Branch & Semester.'
        ));
        CONTINUE;
      END IF;

      -- Generate unique Student ID, synthetic Auth email, and temporary password
      v_student_code := public.generate_next_student_code(v_level);
      v_auth_email := lower(v_student_code) || '@student.amrit.edu.in';
      v_temp_pw := public.generate_strong_temp_password();
      v_enc_pw := extensions.crypt(v_temp_pw, extensions.gen_salt('bf'));
      v_salt_hex := encode(extensions.gen_random_bytes(16), 'hex');
      v_rec_hash := extensions.crypt(v_temp_pw, extensions.gen_salt('bf', 10));
      v_user_id := gen_random_uuid();

      INSERT INTO auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data,
        confirmation_token, recovery_token, email_change_token_new, email_change,
        created_at, updated_at
      ) VALUES (
        '00000000-0000-0000-0000-000000000000',
        v_user_id,
        'authenticated',
        'authenticated',
        v_auth_email,
        v_enc_pw,
        timezone('utc'::text, now()),
        '{"provider":"email","providers":["email"]}'::jsonb,
        jsonb_build_object(
          'role', 'STUDENT',
          'name', v_name,
          'student_code', v_student_code,
          'must_change_password', true
        ),
        '', '', '', '',
        timezone('utc'::text, now()),
        timezone('utc'::text, now())
      );

      INSERT INTO auth.identities (
        id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
      ) VALUES (
        v_user_id,
        v_user_id,
        format('{"sub":"%s","email":"%s"}', v_user_id, v_auth_email)::jsonb,
        'email',
        v_user_id::text,
        timezone('utc'::text, now()),
        timezone('utc'::text, now()),
        timezone('utc'::text, now())
      )
      ON CONFLICT (provider, provider_id) DO NOTHING;

      INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
      VALUES (v_user_id, v_auth_email, 'STUDENT', 'ACTIVE', true)
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        role = 'STUDENT',
        account_status = 'ACTIVE',
        must_change_password = true;

      INSERT INTO public.students (
        roll_no, name, email, year, branch, branch_id, academic_level,
        semester, semester_id, class_name, student_code, user_id, auth_email,
        credential_issued_at, credential_issued_by, recovery_version, status
      ) VALUES (
        v_roll, v_name, v_email, v_sem_row.academic_year, v_branch_row.branch_name, v_branch_row.id,
        v_level, v_sem_row.semester_code, v_sem_row.id, v_class, v_student_code, v_user_id,
        v_auth_email, timezone('utc'::text, now()), auth.uid(), 1, 'ACTIVE'
      )
      RETURNING id INTO v_stu_id;

      INSERT INTO public.student_auth_recovery (
        student_id, user_id, recovery_salt, recovery_hash, recovery_algo, recovery_version, issued_by
      ) VALUES (
        v_stu_id, v_user_id, v_salt_hex, v_rec_hash, 'bcrypt_bf10', 1, auth.uid()
      );

      v_imported := v_imported + 1;
      v_issued := v_issued || jsonb_build_array(jsonb_build_object(
        'student_id', v_stu_id,
        'student_code', v_student_code,
        'roll_no', v_roll,
        'name', v_name,
        'email', v_email,
        'academic_level', v_level,
        'branch', v_branch_row.branch_name,
        'class_name', v_class,
        'year', v_sem_row.academic_year,
        'semester', v_sem_row.semester_code,
        'temporary_password', v_temp_pw
      ));
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'roll_no', v_roll, 'name', v_name, 'student_code', v_student_code,
        'branch', v_branch_row.branch_name, 'class_name', v_class, 'semester', v_sem_row.semester_code,
        'status', 'IMPORTED'
      ));
    EXCEPTION
      WHEN OTHERS THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object(
          'roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', SQLERRM
        ));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'total', jsonb_array_length(p_rows),
      'imported', v_imported,
      'skipped', v_skipped,
      'failed', v_failed
    ),
    'issuedCredentials', v_issued,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.student_import_batch_fallback(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_import_batch_fallback(text, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.student_reissue_credential_fallback(p_student_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_stu public.students%rowtype;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
  v_temp_pw text;
  v_enc_pw text;
  v_salt_hex text;
  v_rec_hash text;
  v_user_id uuid;
  v_code text;
  v_auth_email text;
  v_next_ver integer;
  v_level text;
BEGIN
  IF NOT public.is_account_active() OR (NOT v_is_admin AND NOT v_is_hod) THEN
    RAISE EXCEPTION 'Only active Administrators or HODs can issue student credentials.';
  END IF;

  SELECT * INTO v_stu FROM public.students WHERE id = p_student_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student record not found.';
  END IF;

  IF NOT v_is_admin AND NOT public.hod_matches_branch_semester_scope(v_stu.branch, v_stu.branch_id, v_stu.academic_level, v_stu.semester, false, false) THEN
    RAISE EXCEPTION 'Unauthorized: student belongs to another Course Type or Branch.';
  END IF;

  v_level := coalesce(nullif(upper(trim(coalesce(v_stu.academic_level, ''))), ''), 'DIPLOMA');
  IF v_stu.branch_id IS NOT NULL THEN
    SELECT academic_level INTO v_level FROM public.branches WHERE id = v_stu.branch_id;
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
    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      created_at, updated_at
    ) VALUES (
      '00000000-0000-0000-0000-000000000000',
      v_user_id,
      'authenticated',
      'authenticated',
      v_auth_email,
      v_enc_pw,
      timezone('utc'::text, now()),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('role', 'STUDENT', 'name', v_stu.name, 'student_code', v_code, 'must_change_password', true),
      '', '', '', '',
      timezone('utc'::text, now()),
      timezone('utc'::text, now())
    );

    INSERT INTO auth.identities (
      id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
    ) VALUES (
      v_user_id,
      v_user_id,
      format('{"sub":"%s","email":"%s"}', v_user_id, v_auth_email)::jsonb,
      'email',
      v_user_id::text,
      timezone('utc'::text, now()),
      timezone('utc'::text, now()),
      timezone('utc'::text, now())
    ) ON CONFLICT (provider, provider_id) DO NOTHING;

    INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
    VALUES (v_user_id, v_auth_email, 'STUDENT', 'ACTIVE', true)
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email, role = 'STUDENT', account_status = 'ACTIVE', must_change_password = true;
  ELSE
    v_user_id := v_stu.user_id;
    UPDATE auth.users
    SET encrypted_password = v_enc_pw,
        email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
        raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('must_change_password', true, 'student_code', v_code),
        updated_at = timezone('utc'::text, now())
    WHERE id = v_user_id;

    UPDATE public.profiles
    SET must_change_password = true
    WHERE id = v_user_id;
  END IF;

  UPDATE public.students
  SET student_code = v_code,
      user_id = v_user_id,
      auth_email = v_auth_email,
      credential_issued_at = timezone('utc'::text, now()),
      credential_issued_by = auth.uid(),
      recovery_version = v_next_ver
  WHERE id = v_stu.id;

  -- Overwriting recovery hash & clearing reset token invalidates ALL previous temporary recovery credentials
  INSERT INTO public.student_auth_recovery (
    student_id, user_id, recovery_salt, recovery_hash, recovery_algo, recovery_version,
    issued_at, issued_by, reset_token_hash, reset_token_expires_at, updated_at
  ) VALUES (
    v_stu.id, v_user_id, v_salt_hex, v_rec_hash, 'bcrypt_bf10', v_next_ver,
    timezone('utc'::text, now()), auth.uid(), NULL, NULL, timezone('utc'::text, now())
  )
  ON CONFLICT (student_id) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    recovery_salt = EXCLUDED.recovery_salt,
    recovery_hash = EXCLUDED.recovery_hash,
    recovery_algo = EXCLUDED.recovery_algo,
    recovery_version = EXCLUDED.recovery_version,
    issued_at = EXCLUDED.issued_at,
    issued_by = EXCLUDED.issued_by,
    reset_token_hash = NULL,
    reset_token_expires_at = NULL,
    updated_at = EXCLUDED.updated_at;

  RETURN jsonb_build_object(
    'student_id', v_stu.id,
    'student_code', v_code,
    'roll_no', v_stu.roll_no,
    'name', v_stu.name,
    'branch', v_stu.branch,
    'class_name', v_stu.class_name,
    'year', v_stu.year,
    'semester', v_stu.semester,
    'recovery_version', v_next_ver,
    'temporary_password', v_temp_pw
  );
END;
$$;

REVOKE ALL ON FUNCTION public.student_reissue_credential_fallback(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_reissue_credential_fallback(uuid) TO authenticated;

-- Login verification fallback: validates BOTH Student ID and Password before resolving email (prevents enumeration)
CREATE OR REPLACE FUNCTION public.student_verify_login_fallback(
  p_student_code text,
  p_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_code text := upper(trim(coalesce(p_student_code, '')));
  v_rl_sec integer;
  v_row record;
  v_ok boolean := false;
BEGIN
  IF v_code = '' OR coalesce(p_password, '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid Student ID or password.');
  END IF;

  v_rl_sec := public.student_auth_rl_check('login:' || v_code);
  IF v_rl_sec > 0 THEN
    RETURN jsonb_build_object('ok', false, 'lockedSeconds', v_rl_sec, 'error', format('Too many failed attempts. Try again in %s seconds.', v_rl_sec));
  END IF;

  SELECT s.id, s.user_id, s.auth_email, s.status AS stu_status, p.account_status, p.role, u.encrypted_password
  INTO v_row
  FROM public.students s
  JOIN public.profiles p ON p.id = s.user_id
  JOIN auth.users u ON u.id = s.user_id
  WHERE upper(trim(s.student_code)) = v_code
  LIMIT 1;

  IF FOUND
     AND v_row.auth_email IS NOT NULL
     AND upper(trim(coalesce(v_row.role, ''))) = 'STUDENT'
     AND upper(trim(coalesce(v_row.stu_status, 'ACTIVE'))) = 'ACTIVE'
     AND upper(trim(coalesce(v_row.account_status, 'ACTIVE'))) = 'ACTIVE'
     AND v_row.encrypted_password IS NOT NULL THEN
    v_ok := (extensions.crypt(p_password, v_row.encrypted_password) = v_row.encrypted_password);
  END IF;

  IF NOT v_ok THEN
    v_rl_sec := public.student_auth_rl_bump('login:' || v_code, 5);
    IF v_rl_sec > 0 THEN
      RETURN jsonb_build_object('ok', false, 'lockedSeconds', v_rl_sec, 'error', format('Too many failed attempts. Locked for %s seconds.', v_rl_sec));
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid Student ID or password.');
  END IF;

  PERFORM public.student_auth_rl_clear('login:' || v_code);
  RETURN jsonb_build_object('ok', true, 'auth_email', v_row.auth_email);
END;
$$;

REVOKE ALL ON FUNCTION public.student_verify_login_fallback(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_verify_login_fallback(text, text) TO anon, authenticated;

-- Recovery Step 1 Fallback: verifies Student ID + original temp credential via salted PBKDF2 hash
CREATE OR REPLACE FUNCTION public.student_verify_recovery_fallback(
  p_student_code text,
  p_recovery_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_code text := upper(trim(coalesce(p_student_code, '')));
  v_rl_sec integer;
  v_rec record;
  v_caller_role text;
  v_match boolean := false;
  v_raw_token text;
  v_token_hash text;
BEGIN
  IF v_code = '' OR coalesce(p_recovery_password, '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid Student ID or recovery credential.');
  END IF;

  v_rl_sec := public.student_auth_rl_check('recovery:' || v_code);
  IF v_rl_sec > 0 THEN
    RETURN jsonb_build_object('ok', false, 'lockedSeconds', v_rl_sec, 'error', format('Too many recovery attempts. Try again in %s seconds.', v_rl_sec));
  END IF;

  SELECT s.id AS student_id, s.user_id, s.status AS stu_status, p.account_status, r.recovery_hash
  INTO v_rec
  FROM public.students s
  JOIN public.profiles p ON p.id = s.user_id
  JOIN public.student_auth_recovery r ON r.student_id = s.id
  WHERE upper(trim(s.student_code)) = v_code
  LIMIT 1;

  -- Prevent a signed-in student from attempting recovery on a different student account
  IF auth.uid() IS NOT NULL THEN
    SELECT upper(trim(role)) INTO v_caller_role FROM public.profiles WHERE id = auth.uid();
    IF v_caller_role = 'STUDENT' AND (NOT FOUND OR v_rec.user_id <> auth.uid()) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'You can only recover your own student account.');
    END IF;
  END IF;

  IF NOT FOUND
     OR upper(trim(coalesce(v_rec.stu_status, 'ACTIVE'))) <> 'ACTIVE'
     OR upper(trim(coalesce(v_rec.account_status, 'ACTIVE'))) <> 'ACTIVE' THEN
    -- Constant-time dummy native bcrypt check prevents Student ID timing enumeration
    PERFORM extensions.crypt(p_recovery_password, '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy');
    v_rl_sec := public.student_auth_rl_bump('recovery:' || v_code, 5);
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid Student ID or recovery credential.');
  END IF;

  v_match := public.verify_pbkdf2_sha256(p_recovery_password, v_rec.recovery_hash);
  IF NOT v_match THEN
    v_rl_sec := public.student_auth_rl_bump('recovery:' || v_code, 5);
    IF v_rl_sec > 0 THEN
      RETURN jsonb_build_object('ok', false, 'lockedSeconds', v_rl_sec, 'error', format('Too many recovery attempts. Locked for %s seconds.', v_rl_sec));
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'Invalid Student ID or recovery credential.');
  END IF;

  v_raw_token := encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := encode(extensions.digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');

  UPDATE public.student_auth_recovery
  SET reset_token_hash = v_token_hash,
      reset_token_expires_at = timezone('utc'::text, now()) + interval '10 minutes',
      updated_at = timezone('utc'::text, now())
  WHERE student_id = v_rec.student_id;

  PERFORM public.student_auth_rl_clear('recovery:' || v_code);
  RETURN jsonb_build_object('ok', true, 'recoveryToken', v_raw_token);
END;
$$;

REVOKE ALL ON FUNCTION public.student_verify_recovery_fallback(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_verify_recovery_fallback(text, text) TO anon, authenticated;

-- Recovery Step 2 Fallback: updates Supabase Auth password & sets personal password ready
CREATE OR REPLACE FUNCTION public.student_complete_recovery_fallback(
  p_student_code text,
  p_recovery_token text,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
  v_code text := upper(trim(coalesce(p_student_code, '')));
  v_token_hash text;
  v_rec record;
  v_caller_role text;
  v_enc_pw text;
BEGIN
  IF v_code = '' OR coalesce(p_recovery_token, '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recovery verification expired or invalid.');
  END IF;

  IF length(coalesce(p_new_password, '')) < 8 OR length(p_new_password) > 128 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'New password must be 8 to 128 characters.');
  END IF;
  IF p_new_password <> trim(p_new_password)
     OR p_new_password !~ '[A-Z]'
     OR p_new_password !~ '[a-z]'
     OR p_new_password !~ '[0-9]'
     OR p_new_password !~ '[^A-Za-z0-9\s]' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'New password must include uppercase, lowercase, number, special symbol, and no leading/trailing spaces.');
  END IF;

  v_token_hash := encode(extensions.digest(convert_to(p_recovery_token, 'UTF8'), 'sha256'), 'hex');

  SELECT s.id AS student_id, s.user_id, s.auth_email, r.recovery_hash, r.reset_token_hash, r.reset_token_expires_at
  INTO v_rec
  FROM public.students s
  JOIN public.student_auth_recovery r ON r.student_id = s.id
  WHERE upper(trim(s.student_code)) = v_code
  FOR UPDATE;

  IF NOT FOUND
     OR v_rec.reset_token_hash IS NULL
     OR v_rec.reset_token_expires_at IS NULL
     OR v_rec.reset_token_expires_at < timezone('utc'::text, now())
     OR NOT public.constant_time_equal(v_token_hash, v_rec.reset_token_hash) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Recovery session expired or invalid. Verify your original temporary password again.');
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

  UPDATE public.profiles
  SET must_change_password = false
  WHERE id = v_rec.user_id;

  -- Preserve original recovery_hash for future forgotten-password recoveries; clear single-use reset token
  UPDATE public.student_auth_recovery
  SET reset_token_hash = NULL,
      reset_token_expires_at = NULL,
      updated_at = timezone('utc'::text, now())
  WHERE student_id = v_rec.student_id;

  RETURN jsonb_build_object('ok', true, 'auth_email', v_rec.auth_email);
END;
$$;

REVOKE ALL ON FUNCTION public.student_complete_recovery_fallback(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_complete_recovery_fallback(text, text, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
