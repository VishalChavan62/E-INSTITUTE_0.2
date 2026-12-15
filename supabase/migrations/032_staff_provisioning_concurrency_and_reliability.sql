-- ============================================================================
-- E-INSTITUTE: STAFF & LAB ASSISTANT CONCURRENT PROVISIONING RELIABILITY
-- Migration: 032_staff_provisioning_concurrency_and_reliability.sql
-- Date: 2026-12-15
-- Description:
--   1. Adds case-insensitive unique email indexes on public.profiles and
--      public.faculty (when no legacy duplicates exist) so concurrent creates
--      with differing email case never produce duplicate identities.
--   2. Adds UNIQUE index on public.lab_assistant_allocations (lab_assistant_id, lab_id)
--      (when duplicate pairs do not exist) to block double-click/concurrent duplicate links.
--   3. Adds atomic transactional RPC public.provision_finalize_staff_atomic(...)
--      using per-email transaction advisory locking (`pg_advisory_xact_lock`) so:
--        - Independent creations for different Lab Assistants execute concurrently
--          with zero global locking.
--        - Same-email racing transactions serialize cleanly and raise SQLSTATE 23505.
--        - profiles + faculty (with branch_id, academic_level, employee_id, status)
--          update atomically in a single database transaction.
-- ============================================================================

BEGIN;

-- 1. Enforce case-insensitive email uniqueness safely (non-destructive pre-check)
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM (
      SELECT lower(trim(email)) FROM public.profiles GROUP BY 1 HAVING count(*) > 1
    ) d
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_email_lower_unique
      ON public.profiles (lower(trim(email)));
  END IF;

  IF to_regclass('public.faculty') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM (
      SELECT lower(trim(email)) FROM public.faculty GROUP BY 1 HAVING count(*) > 1
    ) d
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_faculty_email_lower_unique
      ON public.faculty (lower(trim(email)));
  END IF;
END $$;

-- 2. Prevent duplicate concurrent (lab_assistant_id, lab_id) assignments
DO $$
BEGIN
  IF to_regclass('public.lab_assistant_allocations') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM (
      SELECT lab_assistant_id, lab_id
      FROM public.lab_assistant_allocations
      GROUP BY 1, 2
      HAVING count(*) > 1
    ) d
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS unique_lab_assistant_lab_pair
      ON public.lab_assistant_allocations (lab_assistant_id, lab_id);
  END IF;
END $$;

-- 3. Atomic multi-table Staff/Lab Assistant finalization RPC
CREATE OR REPLACE FUNCTION public.provision_finalize_staff_atomic(
  p_user_id uuid,
  p_name text,
  p_email text,
  p_role text,
  p_department text DEFAULT NULL,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL,
  p_employee_id text DEFAULT NULL,
  p_account_status text DEFAULT 'ACTIVE',
  p_must_change_password boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_name, ''));
  v_role text := upper(trim(coalesce(p_role, '')));
  v_dept text := nullif(trim(coalesce(p_department, '')), '');
  v_branch_id uuid := p_branch_id;
  v_level text := upper(nullif(trim(coalesce(p_academic_level, '')), ''));
  v_emp text := nullif(trim(coalesce(p_employee_id, '')), '');
  v_status text := upper(trim(coalesce(p_account_status, 'ACTIVE')));
  v_prof_status text;
  v_fac_status text;
  v_is_service boolean := (
    coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
  );
  v_is_admin boolean := false;
  v_is_hod boolean := false;
  v_caller_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_hod_dept text;
  v_hod_branch_id uuid;
  v_hod_level text;
  v_branch public.branches%rowtype;
  v_auth_user record;
  v_has_fac_ext boolean := false;
  v_has_prof_ext boolean := false;
BEGIN
  IF NOT v_is_service THEN
    v_is_admin := public.is_admin();
    v_is_hod := public.is_hod();
    IF auth.uid() IS NULL OR NOT public.is_account_active() OR (NOT v_is_admin AND NOT v_is_hod) THEN
      RAISE EXCEPTION 'Only active HODs or Administrators can provision staff accounts.';
    END IF;
  END IF;

  IF p_user_id IS NULL OR v_email = '' OR length(v_name) < 2 THEN
    RAISE EXCEPTION 'Valid user ID, name, and email are required.';
  END IF;

  IF v_role NOT IN ('FACULTY', 'LAB_ASSISTANT') THEN
    RAISE EXCEPTION 'Invalid staff role %. Expected FACULTY or LAB_ASSISTANT.', v_role;
  END IF;

  IF v_status NOT IN ('ACTIVE', 'INACTIVE', 'DISABLED') THEN
    RAISE EXCEPTION 'Invalid account status %.', v_status;
  END IF;

  v_prof_status := CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVE' ELSE 'DISABLED' END;
  v_fac_status := CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVE' ELSE 'INACTIVE' END;

  -- Per-email transaction advisory lock: concurrent distinct staff creations run unblocked
  PERFORM pg_advisory_xact_lock(hashtext('staff_provision:' || v_email));

  IF NOT v_is_service AND NOT v_is_admin THEN
    SELECT
      h.branch_id,
      coalesce(b.academic_level, h.academic_level),
      coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    INTO v_hod_branch_id, v_hod_level, v_hod_dept
    FROM public.hods h
    LEFT JOIN public.branches b ON b.id = h.branch_id
    LEFT JOIN public.profiles p ON p.id = auth.uid()
    WHERE coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      AND (
        h.user_id = auth.uid()
        OR (v_caller_email <> '' AND lower(trim(h.email)) = v_caller_email)
        OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
      )
    LIMIT 1;

    IF v_hod_dept IS NULL THEN
      RAISE EXCEPTION 'Your HOD profile does not have an assigned department.';
    END IF;
    IF v_dept IS NOT NULL AND lower(v_dept) <> lower(v_hod_dept) THEN
      RAISE EXCEPTION 'Access denied: cannot provision staff for department %.', v_dept;
    END IF;
    IF v_branch_id IS NOT NULL AND v_hod_branch_id IS NOT NULL AND v_branch_id <> v_hod_branch_id THEN
      RAISE EXCEPTION 'Access denied: cross-branch staff provisioning blocked.';
    END IF;

    v_dept := v_hod_dept;
    v_branch_id := coalesce(v_hod_branch_id, v_branch_id);
    v_level := coalesce(v_hod_level, v_level);
  ELSE
    IF v_branch_id IS NOT NULL AND to_regclass('public.branches') IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches WHERE id = v_branch_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected branch was not found.';
      END IF;
      v_dept := coalesce(v_dept, v_branch.branch_name);
      v_level := coalesce(v_level, v_branch.academic_level);
    END IF;
    IF v_dept IS NULL THEN
      RAISE EXCEPTION 'Department or branch is required.';
    END IF;
  END IF;

  SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, last_sign_in_at, created_at
  INTO v_auth_user
  FROM auth.users
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Authentication account was not found for this staff user.';
  END IF;

  IF v_auth_user.auth_email <> v_email THEN
    RAISE EXCEPTION 'Authentication email does not match staff email.';
  END IF;

  IF v_auth_user.email_confirmed_at IS NULL THEN
    IF NOT v_is_service AND (
      v_auth_user.last_sign_in_at IS NOT NULL
      OR v_auth_user.created_at < (timezone('utc'::text, now()) - interval '15 minutes')
    ) THEN
      RAISE EXCEPTION 'Cannot confirm pre-existing stale authentication account.';
    END IF;

    UPDATE auth.users
    SET email_confirmed_at = timezone('utc'::text, now()),
        updated_at = timezone('utc'::text, now())
    WHERE id = p_user_id AND email_confirmed_at IS NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE lower(trim(email)) = v_email AND id <> p_user_id) THEN
    RAISE EXCEPTION 'A user profile with email % already exists.', v_email USING ERRCODE = '23505';
  END IF;

  IF EXISTS (SELECT 1 FROM public.faculty WHERE lower(trim(email)) = v_email AND id <> p_user_id) THEN
    RAISE EXCEPTION 'A staff directory record with email % already exists.', v_email USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'account_status'
  ) INTO v_has_prof_ext;

  IF v_has_prof_ext THEN
    INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
    VALUES (p_user_id, v_email, v_role, v_prof_status, coalesce(p_must_change_password, false))
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      role = EXCLUDED.role,
      account_status = EXCLUDED.account_status,
      must_change_password = EXCLUDED.must_change_password;
  ELSE
    INSERT INTO public.profiles (id, email, role)
    VALUES (p_user_id, v_email, v_role)
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      role = EXCLUDED.role;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'faculty' AND column_name = 'branch_id'
  ) INTO v_has_fac_ext;

  IF v_has_fac_ext THEN
    INSERT INTO public.faculty (
      id, name, email, department, academic_level, branch_id, employee_id, account_status
    )
    VALUES (
      p_user_id, v_name, v_email, v_dept, v_level, v_branch_id, v_emp, v_fac_status
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      email = EXCLUDED.email,
      department = EXCLUDED.department,
      academic_level = coalesce(EXCLUDED.academic_level, public.faculty.academic_level),
      branch_id = coalesce(EXCLUDED.branch_id, public.faculty.branch_id),
      employee_id = coalesce(EXCLUDED.employee_id, public.faculty.employee_id),
      account_status = EXCLUDED.account_status;
  ELSE
    INSERT INTO public.faculty (id, name, email, department)
    VALUES (p_user_id, v_name, v_email, v_dept)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      email = EXCLUDED.email,
      department = EXCLUDED.department;
  END IF;

  RETURN jsonb_build_object(
    'user_id', p_user_id,
    'email', v_email,
    'role', v_role,
    'department', v_dept,
    'branch_id', v_branch_id,
    'academic_level', v_level,
    'confirmed', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_finalize_staff_atomic(
  uuid, text, text, text, text, uuid, text, text, text, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_finalize_staff_atomic(
  uuid, text, text, text, text, uuid, text, text, text, boolean
) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
