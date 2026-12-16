-- ============================================================================
-- E-INSTITUTE: PHASE D — IMPORT QUEUES, NAT-SAFE RATE LIMITS & DEADLOCK FIXES
-- Migration: 039_concurrency_queues_deadlock_and_nat_rl.sql
-- Date: 2026-12-16
-- Classification: REQUIRED for 500+ concurrent users / NAT campus rollout
-- Prerequisite: 038_summary_rpcs_and_keyset_pagination.sql
-- Safe to re-run: Yes (fully idempotent)
-- Description:
--   1. Creates durable `public.import_jobs` & `public.import_job_rows` queue and
--      idempotency tracking tables with branch-scoped RLS & InitPlan guards.
--   2. Upgrades `public.student_auth_rl_bump()` with sliding-window IP auto-decay
--      so shared campus NAT IPs do not cause mass lockouts while per-account
--      brute-force protection remains strict.
--   3. Enforces canonical lock ordering (`profiles -> hods -> hod_branch_assignments`
--      & `profiles -> faculty -> faculty_branches`) plus `FOR UPDATE` row locking
--      in `admin_set_hod_status`, `admin_assign_hod_branch`,
--      `hod_remove_faculty_from_my_branch`, and `review_attendance_correction`.
--   4. Eliminates `information_schema.columns` catalog probes in
--      `provision_finalize_staff_atomic()` for lock-free high-concurrency writes.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Durable Bulk Import Jobs & Row-Level Idempotency Queue
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text NOT NULL,
  course_type text NOT NULL CHECK (course_type IN ('DIPLOMA', 'DEGREE')),
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  imported_count integer NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  status text NOT NULL DEFAULT 'RUNNING'
    CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')),
  result_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  completed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS unique_import_jobs_actor_idem_idx
  ON public.import_jobs (coalesce(actor_id, '00000000-0000-0000-0000-000000000000'::uuid), idempotency_key);

CREATE INDEX IF NOT EXISTS idx_import_jobs_actor_created
  ON public.import_jobs (actor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.import_job_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.import_jobs(id) ON DELETE CASCADE,
  row_index integer NOT NULL,
  roll_no text,
  student_name text,
  student_id uuid REFERENCES public.students(id) ON DELETE SET NULL,
  student_code text,
  status text NOT NULL CHECK (status IN ('IMPORTED', 'SKIPPED', 'FAILED')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (job_id, row_index)
);

CREATE INDEX IF NOT EXISTS idx_import_job_rows_job_status
  ON public.import_job_rows (job_id, status);

ALTER TABLE public.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_job_rows ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.import_jobs FROM PUBLIC, anon;
GRANT SELECT ON public.import_jobs TO authenticated;
GRANT ALL ON public.import_jobs TO service_role;

REVOKE ALL ON public.import_job_rows FROM PUBLIC, anon;
GRANT SELECT ON public.import_job_rows TO authenticated;
GRANT ALL ON public.import_job_rows TO service_role;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.import_jobs;
CREATE POLICY "active_account_only_restrictive" ON public.import_jobs
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "import_jobs_admin_or_owner_select" ON public.import_jobs;
CREATE POLICY "import_jobs_admin_or_owner_select" ON public.import_jobs
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()) OR actor_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.import_job_rows;
CREATE POLICY "active_account_only_restrictive" ON public.import_job_rows
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "import_job_rows_admin_or_owner_select" ON public.import_job_rows;
CREATE POLICY "import_job_rows_admin_or_owner_select" ON public.import_job_rows
  FOR SELECT TO authenticated
  USING (
    (SELECT public.is_admin())
    OR EXISTS (
      SELECT 1 FROM public.import_jobs j
      WHERE j.id = import_job_rows.job_id
        AND j.actor_id = (SELECT auth.uid())
    )
  );

-- ----------------------------------------------------------------------------
-- 2. NAT-Safe Sliding-Window Student Auth Rate Limiting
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

DROP FUNCTION IF EXISTS public.student_auth_rl_bump(text, integer);

CREATE OR REPLACE FUNCTION public.student_auth_rl_bump(
  p_bucket text,
  p_threshold integer DEFAULT 5,
  p_window_seconds integer DEFAULT 300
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
  v_is_ip_bucket boolean := (
    p_bucket LIKE 'login_ip:%'
    OR p_bucket LIKE 'recovery_ip:%'
    OR p_bucket LIKE 'recovery_complete_ip:%'
    OR p_bucket LIKE 'reset_ip:%'
  );
  v_decay_interval interval := CASE
    WHEN v_is_ip_bucket THEN make_interval(secs => GREATEST(60, coalesce(p_window_seconds, 300)))
    ELSE interval '15 minutes'
  END;
BEGIN
  SELECT * INTO v_rec
  FROM public.student_auth_rate_limits
  WHERE bucket_key = p_bucket
  FOR UPDATE;

  IF NOT FOUND THEN
    v_fails := 1;
    v_strikes := 0;
  ELSE
    IF v_rec.last_attempt_at < (v_now - v_decay_interval) THEN
      v_fails := 1;
      v_strikes := 0;
    ELSE
      v_fails := v_rec.failed_count + 1;
      v_strikes := v_rec.strike_count;
    END IF;
  END IF;

  IF v_fails >= GREATEST(1, coalesce(p_threshold, 5)) THEN
    v_strikes := v_strikes + 1;
    IF v_is_ip_bucket THEN
      v_lock_sec := LEAST(120, 30 * power(2, LEAST(2, v_strikes - 1))::integer);
    ELSE
      v_lock_sec := LEAST(600, 60 * power(2, LEAST(3, v_strikes - 1))::integer);
    END IF;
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

REVOKE ALL ON FUNCTION public.student_auth_rl_bump(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.student_auth_rl_bump(text, integer, integer) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Canonical Lock Ordering: HOD Status & Branch Reassignment
--    Strict Order: public.profiles -> public.hods -> public.hod_branch_assignments
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_hod_status(
  p_hod_id uuid,
  p_status text,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_hod public.hods%rowtype;
  v_status text := upper(trim(coalesce(p_status, '')));
  v_conflict public.hods%rowtype;
  v_actor_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can change HOD account status.';
  END IF;

  IF v_status NOT IN ('ACTIVE', 'DISABLED') THEN
    RAISE EXCEPTION 'Invalid status. Expected ACTIVE or DISABLED.';
  END IF;

  -- Step A (Canonical Order #1): lock matching profiles row BEFORE locking hods
  PERFORM 1
  FROM public.profiles p
  WHERE p.id IN (SELECT h.user_id FROM public.hods h WHERE h.id = p_hod_id AND h.user_id IS NOT NULL)
     OR lower(trim(p.email)) IN (SELECT lower(trim(h.email)) FROM public.hods h WHERE h.id = p_hod_id)
  ORDER BY p.id
  FOR UPDATE;

  -- Step B (Canonical Order #2): lock target hods row
  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'HOD record not found.';
  END IF;

  IF v_hod.user_id = v_uid THEN
    RAISE EXCEPTION 'You cannot disable your own active session.';
  END IF;

  IF v_status = 'ACTIVE' AND v_hod.branch_id IS NOT NULL THEN
    SELECT * INTO v_conflict
    FROM public.hods
    WHERE branch_id = v_hod.branch_id
      AND account_status = 'ACTIVE'
      AND id <> v_hod.id
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      RAISE EXCEPTION 'Cannot re-enable HOD on this branch because % is currently assigned as active HOD. Reassign branch first.', v_conflict.name;
    END IF;
  END IF;

  -- Update in exact same canonical order: profiles -> hods -> hod_branch_assignments
  UPDATE public.profiles
  SET account_status = v_status,
      disabled_at = CASE WHEN v_status = 'DISABLED' THEN timezone('utc'::text, now()) ELSE NULL END,
      disabled_by = CASE WHEN v_status = 'DISABLED' THEN v_uid ELSE NULL END
  WHERE id = v_hod.user_id
     OR lower(trim(email)) = lower(trim(v_hod.email));

  UPDATE public.hods
  SET account_status = v_status,
      status_updated_at = timezone('utc'::text, now()),
      status_updated_by = v_uid
  WHERE id = p_hod_id;

  IF v_status = 'DISABLED' THEN
    UPDATE public.hod_branch_assignments
    SET is_current = false,
        unassigned_at = timezone('utc'::text, now()),
        unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_reason), ''), 'HOD account disabled by Admin')
    WHERE hod_id = p_hod_id AND is_current = true;
  ELSIF v_hod.branch_id IS NOT NULL THEN
    INSERT INTO public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    VALUES (p_hod_id, v_hod.branch_id, true, v_uid, coalesce(nullif(trim(p_reason), ''), 'HOD account re-enabled by Admin'))
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (
    p_hod_id,
    CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVATED' ELSE 'DISABLED' END,
    v_hod.branch_id,
    v_uid,
    v_actor_email,
    jsonb_build_object('reason', nullif(trim(p_reason), ''), 'previous_status', v_hod.account_status)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_assign_hod_branch(
  p_hod_id uuid,
  p_new_branch_id uuid,
  p_replace_existing boolean DEFAULT false,
  p_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_hod public.hods%rowtype;
  v_branch public.branches%rowtype;
  v_conflict public.hods%rowtype;
  v_actor_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can assign HOD branches.';
  END IF;

  -- Deterministic sorted UUID lock order across target HOD & branch incumbent prevents A<->B deadlock
  PERFORM 1
  FROM public.hods
  WHERE id = p_hod_id
     OR (p_new_branch_id IS NOT NULL AND branch_id = p_new_branch_id AND account_status = 'ACTIVE')
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'HOD record not found.';
  END IF;

  IF p_new_branch_id IS NULL THEN
    UPDATE public.hods
    SET branch_id = NULL, department = NULL,
        status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid
    WHERE id = p_hod_id;

    UPDATE public.hod_branch_assignments
    SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_notes), ''), 'Unassigned by Admin')
    WHERE hod_id = p_hod_id AND is_current = true;

    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'BRANCH_UNASSIGNED', v_hod.branch_id, v_uid, v_actor_email,
      jsonb_build_object('notes', nullif(trim(p_notes), '')));
    RETURN;
  END IF;

  SELECT * INTO v_branch FROM public.branches WHERE id = p_new_branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected branch not found.';
  END IF;

  IF v_branch.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Cannot assign HOD to an inactive branch. Activate branch first.';
  END IF;

  IF v_hod.account_status = 'ACTIVE' THEN
    SELECT * INTO v_conflict
    FROM public.hods
    WHERE branch_id = p_new_branch_id
      AND account_status = 'ACTIVE'
      AND id <> p_hod_id
    LIMIT 1;

    IF FOUND THEN
      IF NOT p_replace_existing THEN
        RAISE EXCEPTION 'Branch % (%) already has active HOD: %.', v_branch.branch_name, v_branch.academic_level, v_conflict.name;
      END IF;

      UPDATE public.hods
      SET branch_id = NULL, department = NULL,
          status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid
      WHERE id = v_conflict.id;

      UPDATE public.hod_branch_assignments
      SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
          notes = 'Replaced by ' || v_hod.name
      WHERE hod_id = v_conflict.id AND is_current = true;

      INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
      VALUES (v_conflict.id, 'BRANCH_REASSIGNED', p_new_branch_id, v_uid, v_actor_email,
        jsonb_build_object('replaced_by_hod_id', p_hod_id, 'replaced_by_name', v_hod.name));
    END IF;
  END IF;

  UPDATE public.hods
  SET branch_id = v_branch.id,
      department = v_branch.branch_name,
      academic_level = v_branch.academic_level,
      status_updated_at = timezone('utc'::text, now()),
      status_updated_by = v_uid
  WHERE id = p_hod_id;

  UPDATE public.hod_branch_assignments
  SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid
  WHERE hod_id = p_hod_id AND is_current = true;

  IF v_hod.account_status = 'ACTIVE' THEN
    INSERT INTO public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    VALUES (p_hod_id, v_branch.id, true, v_uid, nullif(trim(p_notes), ''));
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (
    p_hod_id,
    CASE WHEN v_hod.branch_id IS NULL THEN 'BRANCH_ASSIGNED' ELSE 'BRANCH_REASSIGNED' END,
    v_branch.id,
    v_uid,
    v_actor_email,
    jsonb_build_object('previous_branch_id', v_hod.branch_id, 'new_branch_name', v_branch.branch_name, 'level', v_branch.academic_level, 'notes', nullif(trim(p_notes), ''))
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Canonical Lock Ordering: Staff Provisioning & Faculty Branch Removal
--    Strict Order: public.profiles -> public.faculty -> public.faculty_branches
-- ----------------------------------------------------------------------------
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
  v_uid uuid := (SELECT auth.uid());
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
  v_caller_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod_dept text;
  v_hod_branch_id uuid;
  v_hod_level text;
  v_branch public.branches%rowtype;
  v_auth_user record;
BEGIN
  IF NOT v_is_service THEN
    v_is_admin := (SELECT public.is_admin());
    v_is_hod := (SELECT public.is_hod());
    IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) OR (NOT v_is_admin AND NOT v_is_hod) THEN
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

  PERFORM pg_advisory_xact_lock(hashtext('staff_provision:' || v_email));

  IF NOT v_is_service AND NOT v_is_admin THEN
    SELECT
      h.branch_id,
      coalesce(b.academic_level, h.academic_level),
      coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    INTO v_hod_branch_id, v_hod_level, v_hod_dept
    FROM public.hods h
    LEFT JOIN public.branches b ON b.id = h.branch_id
    LEFT JOIN public.profiles p ON p.id = v_uid
    WHERE coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      AND (
        h.user_id = v_uid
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
    IF v_branch_id IS NOT NULL THEN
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

  -- Direct writes without information_schema catalog probes (Order: profiles -> faculty)
  INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
  VALUES (p_user_id, v_email, v_role, v_prof_status, coalesce(p_must_change_password, false))
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    role = EXCLUDED.role,
    account_status = EXCLUDED.account_status,
    must_change_password = EXCLUDED.must_change_password;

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

CREATE OR REPLACE FUNCTION public.hod_remove_faculty_from_my_branch(p_faculty_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_remaining_primary public.faculty_branches%rowtype;
  v_other_active_count int := 0;
  v_target_branch_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) OR (NOT (SELECT public.is_hod()) AND NOT (SELECT public.is_admin())) THEN
    RAISE EXCEPTION 'Unauthorized: active HOD or Administrator role required.';
  END IF;

  -- Canonical Lock Order: profiles -> faculty -> faculty_branches
  PERFORM 1 FROM public.profiles WHERE id = p_faculty_id FOR UPDATE;

  IF NOT EXISTS (
    SELECT 1 FROM public.faculty f
    WHERE f.id = p_faculty_id
      AND (
        public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
        OR public.faculty_assigned_to_hod_branch(f.id)
      )
  ) THEN
    RAISE EXCEPTION 'Access denied: Faculty does not belong to your assigned branch.';
  END IF;

  PERFORM 1 FROM public.faculty WHERE id = p_faculty_id FOR UPDATE;
  PERFORM 1 FROM public.faculty_branches WHERE faculty_id = p_faculty_id ORDER BY id FOR UPDATE;

  SELECT fb.branch_id INTO v_target_branch_id
  FROM public.faculty_branches fb
  WHERE fb.faculty_id = p_faculty_id
    AND fb.status = 'ACTIVE'
    AND public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level)
  LIMIT 1;

  IF v_target_branch_id IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.subject_allocations sa
      WHERE sa.faculty_id = p_faculty_id AND COALESCE(sa.status, 'ACTIVE') = 'ACTIVE' AND sa.branch_id = v_target_branch_id
    ) OR EXISTS (
      SELECT 1 FROM public.class_allocations ca
      WHERE ca.faculty_id = p_faculty_id AND ca.branch_id = v_target_branch_id
    )
  ) THEN
    RAISE EXCEPTION 'Cannot remove Faculty from this branch while active subject or class allocations exist in your branch.' USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_other_active_count
  FROM public.faculty_branches fb
  WHERE fb.faculty_id = p_faculty_id
    AND fb.status = 'ACTIVE'
    AND NOT public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level);

  IF v_other_active_count > 0 THEN
    UPDATE public.faculty_branches fb
    SET status = 'INACTIVE', is_primary = false
    WHERE fb.faculty_id = p_faculty_id
      AND public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level);

    SELECT * INTO v_remaining_primary
    FROM public.faculty_branches fb
    WHERE fb.faculty_id = p_faculty_id AND fb.status = 'ACTIVE'
    ORDER BY fb.is_primary DESC, fb.created_at ASC
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.faculty_branches SET is_primary = true WHERE id = v_remaining_primary.id;
      UPDATE public.faculty
      SET branch_id = v_remaining_primary.branch_id,
          department = v_remaining_primary.department,
          academic_level = v_remaining_primary.academic_level
      WHERE id = p_faculty_id;
    END IF;

    RETURN jsonb_build_object('mode', 'unassigned_branch', 'remaining_branches', v_other_active_count);
  END IF;

  -- Delete in reverse child->parent FK order AFTER locking profiles -> faculty -> faculty_branches above
  DELETE FROM public.faculty WHERE id = p_faculty_id;
  DELETE FROM public.profiles WHERE id = p_faculty_id;
  RETURN jsonb_build_object('mode', 'deleted_account', 'remaining_branches', 0);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Concurrency-Safe Attendance Correction Review (FOR UPDATE + Scope)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_attendance_correction(
  p_request_id uuid,
  p_decision text,
  p_remarks text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_req record;
BEGIN
  IF NOT (SELECT public.is_hod()) THEN
    RAISE EXCEPTION 'Only authorized HODs can review attendance correction requests.';
  END IF;

  IF p_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Invalid decision. Must be APPROVED or REJECTED.';
  END IF;

  -- Row lock prevents double-approval race when concurrent HOD actions collide
  SELECT r.*, s.branch, s.branch_id, s.academic_level
  INTO v_req
  FROM public.attendance_correction_requests r
  JOIN public.theory_attendance_sessions s ON s.id = r.session_id
  WHERE r.id = p_request_id
  FOR UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Correction request not found.';
  END IF;

  IF v_req.faculty_id = (SELECT public.current_faculty_id()) THEN
    RAISE EXCEPTION 'Faculty cannot approve or reject their own correction request.';
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'This correction request has already been reviewed.';
  END IF;

  IF NOT public.hod_matches_branch_scope(v_req.branch, v_req.branch_id, v_req.academic_level) THEN
    RAISE EXCEPTION 'You are not authorized to review requests for branch %.', v_req.branch;
  END IF;

  IF p_decision = 'REJECTED' AND nullif(trim(p_remarks), '') IS NULL THEN
    RAISE EXCEPTION 'Rejection remarks are required when rejecting a request.';
  END IF;

  IF p_decision = 'APPROVED' THEN
    UPDATE public.theory_attendance_records
    SET status = v_req.requested_status
    WHERE id = v_req.record_id;
  END IF;

  UPDATE public.attendance_correction_requests
  SET status = p_decision,
      rejection_remarks = CASE WHEN p_decision = 'REJECTED' THEN trim(p_remarks) ELSE NULL END,
      reviewed_by = v_uid,
      reviewed_at = timezone('utc'::text, now())
  WHERE id = p_request_id;
END;
$$;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- VERIFICATION QUERIES
-- ============================================================================
-- SELECT to_regclass('public.import_jobs'), to_regclass('public.import_job_rows');
-- SELECT pg_get_functiondef('public.student_auth_rl_bump(text, integer, integer)'::regprocedure);
-- ============================================================================
-- ROLLBACK SQL
-- ============================================================================
-- DROP TABLE IF EXISTS public.import_job_rows;
-- DROP TABLE IF EXISTS public.import_jobs;
-- DROP FUNCTION IF EXISTS public.student_auth_rl_bump(text, integer, integer);
-- Re-run 020, 029, 032, 033, 013 prior function sections if restoring old bodies.
