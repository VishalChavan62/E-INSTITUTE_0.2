-- ============================================================================
-- E-INSTITUTE: COMPLETE PASSWORD MANAGEMENT, RATE LIMITING & AUDIT LOGGING
-- Migration: 030_password_management_and_audit.sql
-- Date: 2026-12-14
-- Description:
--   1. Creates append-only `public.password_reset_audit_logs` table (never
--      stores plaintext passwords, password hashes, or tokens) with strict RLS
--      read-only policies for Admins & branch-scoped HODs.
--   2. Creates isolated `public.password_reset_rate_limits` table and private
--      rate-limit/audit helpers (`service_role` / SECURITY DEFINER only).
--   3. Adds strong-password SQL validator + `is_same_as_current_password()`
--      check so temporary passwords cannot be reused upon replacement.
--   4. Adds secure server-side RPCs `admin_reset_hod_password_rpc` and
--      `hod_reset_staff_password_rpc` using bcrypt (`pgcrypto`) on `auth.users`,
--      enforcing role + branch isolation, setting `must_change_password = true`,
--      revoking stale sessions safely, and recording immutable audit trails.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Immutable Password Reset Audit Log Table (Zero Secrets Stored)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.password_reset_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_email text,
  actor_role text NOT NULL,
  target_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_email text,
  target_role text NOT NULL,
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  department text,
  reset_via text NOT NULL DEFAULT 'edge_function'
    CHECK (reset_via IN ('edge_function', 'rpc_fallback')),
  must_change_password boolean NOT NULL DEFAULT true,
  status text NOT NULL
    CHECK (status IN ('SUCCESS', 'DENIED', 'FAILED')),
  failure_reason text
    CHECK (length(coalesce(failure_reason, '')) <= 300),
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_pw_reset_audit_target_created
  ON public.password_reset_audit_logs (target_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pw_reset_audit_actor_created
  ON public.password_reset_audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pw_reset_audit_branch_created
  ON public.password_reset_audit_logs (branch_id, created_at DESC);

ALTER TABLE public.password_reset_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.password_reset_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.password_reset_audit_logs TO authenticated;
GRANT ALL ON public.password_reset_audit_logs TO service_role;

DROP POLICY IF EXISTS "pw_audit_admin_select" ON public.password_reset_audit_logs;
CREATE POLICY "pw_audit_admin_select" ON public.password_reset_audit_logs
  FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "pw_audit_hod_select" ON public.password_reset_audit_logs;
CREATE POLICY "pw_audit_hod_select" ON public.password_reset_audit_logs
  FOR SELECT TO authenticated
  USING (
    target_role IN ('FACULTY', 'LAB_ASSISTANT')
    AND public.hod_matches_branch_scope(
      department,
      branch_id,
      (SELECT b.academic_level FROM public.branches b WHERE b.id = branch_id LIMIT 1)
    )
  );

-- ----------------------------------------------------------------------------
-- 2. Private Rate Limit Bucket Table (Zero Client Access)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.password_reset_rate_limits (
  bucket_key text PRIMARY KEY,
  attempt_count integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  locked_until timestamptz
);

ALTER TABLE public.password_reset_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.password_reset_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.password_reset_rate_limits TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Password Policy Validator & Current-Password Non-Reuse Helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.password_reset_validate_strength(
  p_password text,
  p_email text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pw text := coalesce(p_password, '');
  v_email_local text := lower(split_part(coalesce(p_email, ''), '@', 1));
  v_common text[] := ARRAY[
    'password', 'password1', 'password123', '123456', '12345678',
    '123456789', '1234567890', 'qwerty', 'qwerty123', 'admin123',
    'admin@123', 'welcome123', 'letmein123', 'institute123', 'abc12345', 'test1234'
  ];
BEGIN
  IF length(v_pw) < 8 THEN
    RAISE EXCEPTION 'Password must be at least 8 characters long.';
  END IF;
  IF length(v_pw) > 128 THEN
    RAISE EXCEPTION 'Password must not exceed 128 characters.';
  END IF;
  IF v_pw <> btrim(v_pw) OR v_pw ~ '[\x00-\x1F\x7F]' THEN
    RAISE EXCEPTION 'Password cannot begin/end with spaces or contain control characters.';
  END IF;
  IF v_pw !~ '[A-Z]' THEN
    RAISE EXCEPTION 'Password must include at least one uppercase letter.';
  END IF;
  IF v_pw !~ '[a-z]' THEN
    RAISE EXCEPTION 'Password must include at least one lowercase letter.';
  END IF;
  IF v_pw !~ '[0-9]' THEN
    RAISE EXCEPTION 'Password must include at least one number.';
  END IF;
  IF v_pw !~ '[^A-Za-z0-9[:space:]]' THEN
    RAISE EXCEPTION 'Password must include at least one special character.';
  END IF;
  IF lower(v_pw) = ANY(v_common) THEN
    RAISE EXCEPTION 'Please choose a less predictable temporary password.';
  END IF;
  IF length(trim(v_email_local)) >= 3 AND position(trim(v_email_local) IN lower(v_pw)) > 0 THEN
    RAISE EXCEPTION 'Password must not contain the user email identifier.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.password_reset_validate_strength(text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.password_reset_rl_check_and_bump(
  p_bucket text,
  p_max_attempts integer DEFAULT 10,
  p_window_seconds integer DEFAULT 300,
  p_lock_seconds integer DEFAULT 300
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := timezone('utc'::text, now());
  v_rec public.password_reset_rate_limits%rowtype;
  v_next_count integer;
  v_next_window timestamptz;
  v_locked_until timestamptz;
  v_remaining integer;
BEGIN
  IF coalesce(trim(p_bucket), '') = '' THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_rec
  FROM public.password_reset_rate_limits
  WHERE bucket_key = p_bucket
  FOR UPDATE;

  IF FOUND AND v_rec.locked_until IS NOT NULL AND v_rec.locked_until > v_now THEN
    v_remaining := GREATEST(1, ceil(extract(epoch FROM (v_rec.locked_until - v_now)))::integer);
    RETURN v_remaining;
  END IF;

  IF NOT FOUND OR v_rec.window_started_at < (v_now - make_interval(secs => p_window_seconds)) THEN
    v_next_count := 1;
    v_next_window := v_now;
    v_locked_until := NULL;
  ELSE
    v_next_count := v_rec.attempt_count + 1;
    v_next_window := v_rec.window_started_at;
    IF v_next_count > p_max_attempts THEN
      v_locked_until := v_now + make_interval(secs => p_lock_seconds);
      v_next_count := 0;
    ELSE
      v_locked_until := NULL;
    END IF;
  END IF;

  INSERT INTO public.password_reset_rate_limits (bucket_key, attempt_count, window_started_at, locked_until)
  VALUES (p_bucket, v_next_count, v_next_window, v_locked_until)
  ON CONFLICT (bucket_key) DO UPDATE SET
    attempt_count = EXCLUDED.attempt_count,
    window_started_at = EXCLUDED.window_started_at,
    locked_until = EXCLUDED.locked_until;

  IF v_locked_until IS NOT NULL THEN
    RETURN p_lock_seconds;
  END IF;

  RETURN 0;
END;
$$;

REVOKE ALL ON FUNCTION public.password_reset_rl_check_and_bump(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.password_reset_rl_check_and_bump(text, integer, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.log_password_reset_audit(
  p_actor_id uuid,
  p_actor_email text,
  p_actor_role text,
  p_target_user_id uuid,
  p_target_email text,
  p_target_role text,
  p_branch_id uuid,
  p_department text,
  p_reset_via text,
  p_must_change boolean,
  p_status text,
  p_failure_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.password_reset_audit_logs (
    actor_id, actor_email, actor_role, target_user_id, target_email, target_role,
    branch_id, department, reset_via, must_change_password, status, failure_reason
  ) VALUES (
    p_actor_id,
    nullif(lower(trim(coalesce(p_actor_email, ''))), ''),
    upper(trim(coalesce(p_actor_role, 'UNKNOWN'))),
    p_target_user_id,
    nullif(lower(trim(coalesce(p_target_email, ''))), ''),
    upper(trim(coalesce(p_target_role, 'UNKNOWN'))),
    p_branch_id,
    nullif(trim(coalesce(p_department, '')), ''),
    CASE WHEN p_reset_via = 'rpc_fallback' THEN 'rpc_fallback' ELSE 'edge_function' END,
    coalesce(p_must_change, true),
    CASE WHEN p_status IN ('SUCCESS', 'DENIED', 'FAILED') THEN p_status ELSE 'FAILED' END,
    left(nullif(trim(coalesce(p_failure_reason, '')), ''), 300)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_password_reset_audit(uuid, text, text, uuid, text, text, uuid, text, text, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_password_reset_audit(uuid, text, text, uuid, text, text, uuid, text, text, boolean, text, text) TO service_role;

-- Checks whether caller's candidate password equals their current Auth password (prevents reusing temp password)
CREATE OR REPLACE FUNCTION public.is_same_as_current_password(p_candidate text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_hash text;
BEGIN
  IF auth.uid() IS NULL OR coalesce(p_candidate, '') = '' THEN
    RETURN false;
  END IF;

  SELECT encrypted_password INTO v_hash
  FROM auth.users
  WHERE id = auth.uid();

  IF v_hash IS NULL OR v_hash = '' THEN
    RETURN false;
  END IF;

  RETURN extensions.crypt(p_candidate, v_hash) = v_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.is_same_as_current_password(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_same_as_current_password(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Authorized Password Reset RPCs (Admin -> HOD, HOD/Admin -> Branch Staff)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_reset_hod_password_rpc(
  p_hod_id uuid,
  p_new_password text,
  p_force_change boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_rl_wait integer;
  v_hod public.hods%rowtype;
  v_target_prof public.profiles%rowtype;
  v_target_uid uuid;
  v_enc_pw text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only active administrators can reset HOD passwords.';
  END IF;

  IF p_hod_id IS NULL THEN
    RAISE EXCEPTION 'Valid HOD identifier is required.';
  END IF;

  v_rl_wait := public.password_reset_rl_check_and_bump('reset_actor:' || v_caller_id::text, 10, 300, 300);
  IF v_rl_wait > 0 THEN
    RAISE EXCEPTION 'Too many password reset requests. Please try again in % seconds.', v_rl_wait;
  END IF;

  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target HOD record was not found.';
  END IF;

  IF v_hod.user_id IS NOT NULL THEN
    SELECT * INTO v_target_prof FROM public.profiles WHERE id = v_hod.user_id;
  END IF;
  IF v_target_prof.id IS NULL AND nullif(trim(coalesce(v_hod.email, '')), '') IS NOT NULL THEN
    SELECT * INTO v_target_prof
    FROM public.profiles
    WHERE lower(trim(email)) = lower(trim(v_hod.email))
    LIMIT 1;
  END IF;

  IF v_target_prof.id IS NULL THEN
    RAISE EXCEPTION 'Target HOD authentication profile could not be resolved.';
  END IF;

  IF upper(trim(coalesce(v_target_prof.role, ''))) <> 'HOD' THEN
    RAISE EXCEPTION 'Permission denied: target user does not hold an HOD account role.';
  END IF;

  v_target_uid := v_target_prof.id;
  IF v_target_uid = v_caller_id THEN
    RAISE EXCEPTION 'Use Set Personal Password to change your own administrator password.';
  END IF;

  PERFORM 1 FROM auth.users WHERE id = v_target_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authentication account for target HOD was not found.';
  END IF;

  PERFORM public.password_reset_validate_strength(p_new_password, v_target_prof.email);
  v_enc_pw := extensions.crypt(p_new_password, extensions.gen_salt('bf'));

  UPDATE auth.users
  SET
    encrypted_password = v_enc_pw,
    email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
    raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) ||
      jsonb_build_object('must_change_password', coalesce(p_force_change, true)),
    updated_at = timezone('utc'::text, now())
  WHERE id = v_target_uid;

  BEGIN
    DELETE FROM auth.sessions WHERE user_id = v_target_uid;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  UPDATE public.profiles
  SET must_change_password = coalesce(p_force_change, true)
  WHERE id = v_target_uid;

  IF v_hod.user_id IS NULL THEN
    UPDATE public.hods SET user_id = v_target_uid WHERE id = v_hod.id;
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (
    v_hod.id,
    'PASSWORD_RESET',
    v_hod.branch_id,
    v_caller_id,
    nullif(v_caller_email, ''),
    jsonb_build_object('via', 'rpc_fallback', 'must_change_password', coalesce(p_force_change, true))
  );

  INSERT INTO public.password_reset_audit_logs (
    actor_id, actor_email, actor_role, target_user_id, target_email, target_role,
    branch_id, department, reset_via, must_change_password, status
  ) VALUES (
    v_caller_id,
    nullif(v_caller_email, ''),
    'ADMIN',
    v_target_uid,
    lower(trim(v_target_prof.email)),
    'HOD',
    v_hod.branch_id,
    v_hod.department,
    'rpc_fallback',
    coalesce(p_force_change, true),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', true,
    'hodId', v_hod.id,
    'userId', v_target_uid,
    'email', v_target_prof.email,
    'mustChangePassword', coalesce(p_force_change, true)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reset_hod_password_rpc(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_hod_password_rpc(uuid, text, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.hod_reset_staff_password_rpc(
  p_staff_id uuid,
  p_new_password text,
  p_force_change boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_prof public.profiles%rowtype;
  v_caller_role text;
  v_caller_email text;
  v_is_admin boolean := public.is_admin();
  v_rl_wait integer;
  v_fac public.faculty%rowtype;
  v_target_prof public.profiles%rowtype;
  v_target_uid uuid;
  v_target_role text;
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

  IF p_staff_id IS NULL THEN
    RAISE EXCEPTION 'Valid faculty identifier is required.';
  END IF;

  v_rl_wait := public.password_reset_rl_check_and_bump('reset_actor:' || v_caller_id::text, 10, 300, 300);
  IF v_rl_wait > 0 THEN
    RAISE EXCEPTION 'Too many password reset requests. Please try again in % seconds.', v_rl_wait;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_staff_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target faculty record was not found.';
  END IF;

  IF NOT v_is_admin THEN
    IF NOT public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level) THEN
      RAISE EXCEPTION 'Access denied: you can reset passwords only for faculty in your assigned branch.';
    END IF;
  END IF;

  SELECT * INTO v_target_prof FROM public.profiles WHERE id = v_fac.id;
  IF v_target_prof.id IS NULL AND nullif(trim(coalesce(v_fac.email, '')), '') IS NOT NULL THEN
    SELECT * INTO v_target_prof
    FROM public.profiles
    WHERE lower(trim(email)) = lower(trim(v_fac.email))
    LIMIT 1;
  END IF;

  IF v_target_prof.id IS NULL THEN
    RAISE EXCEPTION 'Target faculty authentication profile was not found.';
  END IF;

  v_target_role := upper(trim(coalesce(v_target_prof.role, '')));
  IF v_target_role NOT IN ('FACULTY', 'LAB_ASSISTANT') THEN
    RAISE EXCEPTION 'Permission denied: cannot reset password for account role % via staff management.', v_target_role;
  END IF;

  v_target_uid := v_target_prof.id;
  IF v_target_uid = v_caller_id THEN
    RAISE EXCEPTION 'Use Set Personal Password to change your own account password.';
  END IF;

  PERFORM 1 FROM auth.users WHERE id = v_target_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authentication account for target staff member was not found.';
  END IF;

  PERFORM public.password_reset_validate_strength(p_new_password, v_target_prof.email);
  v_enc_pw := extensions.crypt(p_new_password, extensions.gen_salt('bf'));

  UPDATE auth.users
  SET
    encrypted_password = v_enc_pw,
    email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
    raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) ||
      jsonb_build_object('must_change_password', coalesce(p_force_change, true)),
    updated_at = timezone('utc'::text, now())
  WHERE id = v_target_uid;

  BEGIN
    DELETE FROM auth.sessions WHERE user_id = v_target_uid;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  UPDATE public.profiles
  SET must_change_password = coalesce(p_force_change, true)
  WHERE id = v_target_uid;

  INSERT INTO public.password_reset_audit_logs (
    actor_id, actor_email, actor_role, target_user_id, target_email, target_role,
    branch_id, department, reset_via, must_change_password, status
  ) VALUES (
    v_caller_id,
    nullif(v_caller_email, ''),
    CASE WHEN v_is_admin THEN 'ADMIN' ELSE 'HOD' END,
    v_target_uid,
    lower(trim(v_target_prof.email)),
    v_target_role,
    v_fac.branch_id,
    v_fac.department,
    'rpc_fallback',
    coalesce(p_force_change, true),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', true,
    'staffId', v_fac.id,
    'userId', v_target_uid,
    'email', v_target_prof.email,
    'role', v_target_role,
    'department', v_fac.department,
    'mustChangePassword', coalesce(p_force_change, true)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) TO authenticated;
