-- ============================================================================
-- E-INSTITUTE: FIX HOD FACULTY PASSWORD RESET RESOLUTION & MULTI-BRANCH SCOPE
-- Migration: 034_fix_hod_password_reset_resolution_and_multibranch.sql
-- Date: 2026-12-15
-- Description:
--   1. Fixes "Target faculty authentication profile was not found." inside
--      `public.hod_reset_staff_password_rpc(...)` when a valid `public.faculty`
--      row and existing `auth.users` account lack a `public.profiles` row or
--      have independent UUIDs (`faculty.id <> auth.users.id`).
--   2. Resolves the single existing Auth account across `profiles` and
--      `auth.users` (never creating duplicate Auth users), heals a missing
--      `public.profiles` link cleanly while keeping `faculty.id` &
--      `faculty_branches` intact, and fails explicitly if no Auth login exists.
--   3. Extends HOD branch authorization to check `public.faculty_branches` via
--      `public.faculty_assigned_to_hod_branch(v_fac.id)` so multi-branch
--      Faculty passwords can be reset by any assigned branch's active HOD.
--   4. Supports unassigned `LAB_ASSISTANT` profile rows cleanly and logs
--      caller HOD's branch scope so multi-branch audits appear under HOD RLS.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

BEGIN;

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

  IF p_staff_id IS NULL THEN
    RAISE EXCEPTION 'Valid faculty identifier is required.';
  END IF;

  v_rl_wait := public.password_reset_rl_check_and_bump('reset_actor:' || v_caller_id::text, 10, 300, 300);
  IF v_rl_wait > 0 THEN
    RAISE EXCEPTION 'Too many password reset requests. Please try again in % seconds.', v_rl_wait;
  END IF;

  -- Resolve canonical caller HOD branch strictly from DB (never trust client payload)
  IF NOT v_is_admin THEN
    SELECT
      h.branch_id,
      coalesce(b.academic_level, h.academic_level),
      coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    INTO v_hod_branch_id, v_hod_level, v_hod_dept
    FROM public.hods h
    LEFT JOIN public.branches b ON b.id = h.branch_id
    WHERE coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      AND (
        h.user_id = v_caller_id
        OR (v_caller_email <> '' AND lower(trim(h.email)) = v_caller_email)
      )
    LIMIT 1;

    IF v_hod_branch_id IS NULL AND v_hod_dept IS NOT NULL THEN
      SELECT * INTO v_hod_br
      FROM public.branches b
      WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
        AND (v_hod_level IS NULL OR b.academic_level = upper(trim(v_hod_level)))
      ORDER BY b.created_at ASC
      LIMIT 1;
      IF FOUND THEN
        v_hod_branch_id := v_hod_br.id;
        v_hod_level := v_hod_br.academic_level;
        v_hod_dept := v_hod_br.branch_name;
      END IF;
    END IF;

    IF v_hod_branch_id IS NULL AND v_hod_dept IS NULL THEN
      RAISE EXCEPTION 'Your HOD profile does not have an assigned branch.';
    END IF;
  END IF;

  -- 1. Look up target record in public.faculty (or unassigned LAB_ASSISTANT profile)
  SELECT * INTO v_fac FROM public.faculty WHERE id = p_staff_id;

  IF v_fac.id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      IF NOT (
        public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
        OR public.faculty_assigned_to_hod_branch(v_fac.id)
      ) THEN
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
  ELSE
    -- Unassigned Lab Assistants shown in HodFacultyPage live in profiles without a faculty row yet
    SELECT * INTO v_target_prof FROM public.profiles WHERE id = p_staff_id;
    IF v_target_prof.id IS NULL OR upper(trim(coalesce(v_target_prof.role, ''))) <> 'LAB_ASSISTANT' THEN
      RAISE EXCEPTION 'Target faculty record was not found.';
    END IF;

    IF NOT v_is_admin AND NOT public.hod_can_manage_staff_profile(v_target_prof.id, v_target_prof.email, v_target_prof.role) THEN
      RAISE EXCEPTION 'Access denied: you can reset passwords only for staff in your assigned branch.';
    END IF;
  END IF;

  -- 2. Resolve canonical existing Supabase Auth user without ever creating duplicates
  IF coalesce(v_target_prof.id, v_fac.id) IS NOT NULL THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
    INTO v_auth_user
    FROM auth.users
    WHERE id = coalesce(v_target_prof.id, v_fac.id);
  END IF;

  IF v_auth_user.id IS NULL AND v_fac.id IS NOT NULL AND v_target_prof.id IS DISTINCT FROM v_fac.id THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
    INTO v_auth_user
    FROM auth.users
    WHERE id = v_fac.id;
  END IF;

  v_lookup_email := lower(trim(coalesce(
    nullif(v_target_prof.email, ''),
    nullif(v_fac.email, ''),
    ''
  )));

  IF v_auth_user.id IS NULL AND v_lookup_email <> '' THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
    INTO v_auth_user
    FROM auth.users
    WHERE lower(trim(email)) = v_lookup_email
    LIMIT 1;
  END IF;

  IF v_auth_user.id IS NULL
     AND nullif(trim(coalesce(v_fac.email, '')), '') IS NOT NULL
     AND lower(trim(v_fac.email)) IS DISTINCT FROM v_lookup_email THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
    INTO v_auth_user
    FROM auth.users
    WHERE lower(trim(email)) = lower(trim(v_fac.email))
    LIMIT 1;
  END IF;

  IF v_auth_user.id IS NULL THEN
    IF v_target_prof.id IS NULL THEN
      RAISE EXCEPTION 'No Supabase Auth login account exists for this faculty email yet. Provision or activate their login account before resetting password.';
    END IF;
    RAISE EXCEPTION 'Authentication account for target staff member was not found.';
  END IF;

  -- 3. Strict role & self-reset guard across BOTH profiles and auth metadata
  v_prof_role := upper(trim(coalesce(v_target_prof.role, '')));
  v_meta_role := upper(trim(coalesce(v_auth_user.raw_user_meta_data->>'role', '')));

  IF (v_prof_role <> '' AND v_prof_role NOT IN ('FACULTY', 'LAB_ASSISTANT'))
     OR (v_meta_role <> '' AND v_meta_role NOT IN ('FACULTY', 'LAB_ASSISTANT')) THEN
    RAISE EXCEPTION 'Permission denied: cannot reset password for account role % via staff management.',
      coalesce(nullif(v_prof_role, ''), v_meta_role);
  END IF;

  v_target_role := coalesce(nullif(v_prof_role, ''), nullif(v_meta_role, ''), 'FACULTY');
  v_target_uid := v_auth_user.id;

  IF v_target_uid = v_caller_id THEN
    RAISE EXCEPTION 'Use Set Personal Password to change your own account password.';
  END IF;

  v_target_email := lower(trim(coalesce(
    nullif(v_auth_user.auth_email, ''),
    nullif(v_target_prof.email, ''),
    nullif(v_fac.email, '')
  )));

  PERFORM public.password_reset_validate_strength(p_new_password, v_target_email);
  v_enc_pw := extensions.crypt(p_new_password, extensions.gen_salt('bf'));

  UPDATE auth.users
  SET
    encrypted_password = v_enc_pw,
    email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
    raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) ||
      jsonb_build_object(
        'role', v_target_role,
        'must_change_password', coalesce(p_force_change, true)
      ),
    updated_at = timezone('utc'::text, now())
  WHERE id = v_target_uid;

  BEGIN
    DELETE FROM auth.sessions WHERE user_id = v_target_uid;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 4. Heal or update public.profiles at v_target_uid (auth.users.id) so must_change_password works cleanly
  SELECT * INTO v_conflict_prof
  FROM public.profiles
  WHERE lower(trim(email)) = v_target_email
    AND id <> v_target_uid
  LIMIT 1;

  IF v_conflict_prof.id IS NULL THEN
    INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
    VALUES (
      v_target_uid,
      v_target_email,
      v_target_role,
      'ACTIVE',
      coalesce(p_force_change, true)
    )
    ON CONFLICT (id) DO UPDATE SET
      role = coalesce(nullif(trim(public.profiles.role), ''), EXCLUDED.role),
      account_status = CASE
        WHEN upper(trim(coalesce(public.profiles.account_status, ''))) = '' THEN 'ACTIVE'
        ELSE public.profiles.account_status
      END,
      must_change_password = coalesce(p_force_change, true);
  ELSE
    -- Existing profiles row holds the same email on a legacy UUID: update flag cleanly without breaking email uniqueness
    UPDATE public.profiles
    SET must_change_password = coalesce(p_force_change, true)
    WHERE id IN (v_target_uid, v_conflict_prof.id);
  END IF;

  v_audit_branch_id := coalesce(v_hod_branch_id, v_fac.branch_id);
  v_audit_dept := coalesce(nullif(trim(v_hod_dept), ''), nullif(trim(v_fac.department), ''));

  INSERT INTO public.password_reset_audit_logs (
    actor_id, actor_email, actor_role, target_user_id, target_email, target_role,
    branch_id, department, reset_via, must_change_password, status
  ) VALUES (
    v_caller_id,
    nullif(v_caller_email, ''),
    CASE WHEN v_is_admin THEN 'ADMIN' ELSE 'HOD' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_target_uid) THEN v_target_uid ELSE NULL END,
    v_target_email,
    v_target_role,
    v_audit_branch_id,
    v_audit_dept,
    'rpc_fallback',
    coalesce(p_force_change, true),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', true,
    'staffId', coalesce(v_fac.id, p_staff_id),
    'userId', v_target_uid,
    'email', v_target_email,
    'role', v_target_role,
    'department', v_audit_dept,
    'mustChangePassword', coalesce(p_force_change, true)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
