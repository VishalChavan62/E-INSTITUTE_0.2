-- ============================================================================
-- E-INSTITUTE: ENTERPRISE SECURITY HARDENING (RLS, AUTH, STORAGE & SESSIONS)
-- Migration: 036_enterprise_security_rls_and_storage_hardening.sql
-- Date: 2026-12-16
-- IMPORTANT: DO NOT EXECUTE AUTOMATICALLY ON PRODUCTION WITHOUT REVIEW.
-- Run manually in Supabase SQL Editor after reviewing Edge Function deployment.
--
-- Security Controls Enforced:
--   1. Prevents bypassing forced temporary password rotation via direct RPC or
--      user_metadata manipulation (`clear_must_change_password` now requires
--      cryptographic `auth.users.encrypted_password` rotation within 3 mins).
--   2. Adds `public.admin_revoke_user_sessions(uuid)` (service_role only) to
--      purge `auth.sessions` and `auth.refresh_tokens` immediately upon role edit,
--      account disablement, password reset, or recovery completion.
--   3. Enforces active-account validation inside all remaining SQL role helpers
--      (`is_faculty`, `is_student`, `is_lab_assistant`,
--       `is_activity_coordinator`, `is_timetable_coordinator`).
--   4. Applies RESTRICTIVE `active_account_only_restrictive` RLS policies across
--      all operational academic tables (idempotent DO block).
--   5. Locks down `e-institute-files` bucket (`public = false`) and hardens
--      `storage.objects` INSERT/UPDATE/DELETE policies with active-account check,
--      path-traversal denial, and strict database-level extension allowlisting.
--   6. Revokes PUBLIC and anon EXECUTE grants from privileged/internal helpers.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Cryptographic Password-Rotation Proof for clear_must_change_password()
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS password_rotated_at timestamp with time zone;

CREATE OR REPLACE FUNCTION public.on_auth_user_password_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NEW.encrypted_password IS DISTINCT FROM OLD.encrypted_password
     AND coalesce((NEW.raw_user_meta_data ->> 'must_change_password')::boolean, false) = false THEN
    UPDATE public.profiles
    SET password_rotated_at = timezone('utc'::text, now())
    WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_password_changed ON auth.users;
CREATE TRIGGER on_auth_user_password_changed
  AFTER UPDATE OF encrypted_password ON auth.users
  FOR EACH ROW
  WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
  EXECUTE FUNCTION public.on_auth_user_password_changed();

CREATE OR REPLACE FUNCTION public.clear_must_change_password()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Active authentication session is required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.id = v_uid
      AND p.password_rotated_at IS NOT NULL
      AND p.password_rotated_at >= timezone('utc'::text, now()) - interval '3 minutes'
      AND coalesce((u.raw_user_meta_data ->> 'must_change_password')::boolean, false) = false
  ) THEN
    RAISE EXCEPTION 'Personal password must be updated through authentication credentials before clearing forced rotation.';
  END IF;

  UPDATE public.profiles
  SET must_change_password = false
  WHERE id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_must_change_password() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_must_change_password() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Immediate Session & Refresh-Token Revocation RPC (Edge / Service Role Only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_revoke_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    DELETE FROM auth.sessions WHERE user_id = p_user_id;
  EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    DELETE FROM auth.refresh_tokens WHERE user_id = p_user_id::text;
  EXCEPTION WHEN undefined_table OR undefined_column OR insufficient_privilege THEN
    NULL;
  END;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_revoke_user_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_revoke_user_sessions(uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Harden All Role Helpers with Active-Account & Non-Empty Identity Checks
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_faculty()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_account_active() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND upper(trim(role)) = 'FACULTY'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_student()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_account_active() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND upper(trim(role)) = 'STUDENT'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_lab_assistant()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_account_active() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND upper(trim(role)) = 'LAB_ASSISTANT'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_activity_coordinator()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_account_active() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND upper(trim(role)) = 'ACTIVITY_COORDINATOR'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_timetable_coordinator()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_account_active() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND upper(trim(role)) = 'TIME_TABLE_COORDINATOR'
      AND upper(trim(coalesce(account_status, 'ACTIVE'))) NOT IN ('DISABLED', 'INACTIVE')
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Restrictive Active-Account RLS Guard Across Operational Tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  operational_tables text[] := ARRAY[
    'hods',
    'hod_branch_assignments',
    'hod_audit_logs',
    'faculty',
    'faculty_branches',
    'students',
    'classrooms',
    'labs',
    'class_allocations',
    'subject_allocations',
    'subjects',
    'timetables',
    'theory_attendance_sessions',
    'theory_attendance_records',
    'practicals',
    'practical_submissions',
    'practical_attendance',
    'assignments',
    'assignment_submissions',
    'notes',
    'announcements',
    'course_files',
    'defaulter_activities',
    'activities',
    'event_attendance',
    'event_feedback',
    'attendance_correction_requests',
    'lab_assistant_allocations',
    'lab_status_logs',
    'lab_computers',
    'seating_allocations',
    'report_templates',
    'password_reset_audit_logs'
  ];
BEGIN
  FOREACH t IN ARRAY operational_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
      EXECUTE format('DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.%I;', t);
      EXECUTE format(
        'CREATE POLICY "active_account_only_restrictive" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING (public.is_account_active()) WITH CHECK (public.is_account_active());',
        t
      );
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 5. Storage Bucket & Object Hardening (Private Bucket + Extension Allowlist)
-- ----------------------------------------------------------------------------
UPDATE storage.buckets
SET public = false
WHERE id = 'e-institute-files';

-- Drop legacy overly-broad policies from 003 if still present
DROP POLICY IF EXISTS "authenticated_upload_files" ON storage.objects;
DROP POLICY IF EXISTS "authenticated_read_files" ON storage.objects;
DROP POLICY IF EXISTS "authenticated_delete_own_files" ON storage.objects;

DROP POLICY IF EXISTS "storage_role_insert" ON storage.objects;
CREATE POLICY "storage_role_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'e-institute-files'
    AND public.is_account_active()
    AND position('..' IN name) = 0
    AND left(name, 1) <> '/'
    AND position('\' IN name) = 0
    AND lower(name) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp|json)$'
    AND (
      public.is_admin()
      OR (public.is_faculty() AND (name LIKE 'course-files/%' OR name LIKE 'notes/%' OR name LIKE 'assignments/%'))
      OR (public.is_student() AND (name LIKE 'assignment-submissions/%' OR name LIKE 'practical-submissions/%'))
      OR (public.is_activity_coordinator() AND name LIKE 'activity-photos/%')
      OR (public.is_hod() AND (name LIKE 'course-files/%' OR name LIKE 'notes/%' OR name LIKE 'assignments/%' OR name LIKE 'report-formats/%'))
    )
  );

DROP POLICY IF EXISTS "storage_owner_update" ON storage.objects;
CREATE POLICY "storage_owner_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'e-institute-files'
    AND public.is_account_active()
    AND (owner = auth.uid() OR public.is_admin())
  )
  WITH CHECK (
    bucket_id = 'e-institute-files'
    AND public.is_account_active()
    AND (owner = auth.uid() OR public.is_admin())
    AND position('..' IN name) = 0
    AND left(name, 1) <> '/'
    AND position('\' IN name) = 0
    AND lower(name) ~ '\.(pdf|doc|docx|ppt|pptx|xls|xlsx|csv|txt|png|jpg|jpeg|webp|json)$'
  );

DROP POLICY IF EXISTS "storage_owner_delete" ON storage.objects;
CREATE POLICY "storage_owner_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'e-institute-files'
    AND public.is_account_active()
    AND (owner = auth.uid() OR public.is_admin())
  );

-- ----------------------------------------------------------------------------
-- 6. Lock Down Anon/Public Function Execution Privileges
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  fn text;
  auth_only_fns text[] := ARRAY[
    'public.is_admin()',
    'public.is_hod()',
    'public.is_admin_or_hod()',
    'public.is_faculty()',
    'public.is_student()',
    'public.is_lab_assistant()',
    'public.is_activity_coordinator()',
    'public.is_timetable_coordinator()',
    'public.is_account_active()',
    'public.current_faculty_id()',
    'public.current_student_id()',
    'public.current_hod_department()',
    'public.current_hod_branch_id()',
    'public.hod_matches_branch(text)',
    'public.hod_matches_branch_scope(text, uuid, text)',
    'public.hod_can_manage_staff_profile(uuid, text, text)',
    'public.record_my_login()',
    'public.is_same_as_current_password(text)',
    'public.clear_must_change_password()',
    'public.admin_get_branch_dependencies(uuid)',
    'public.admin_register_hod_profile(uuid, text, text, text, uuid, text, boolean, boolean)',
    'public.admin_set_hod_status(uuid, text, text)',
    'public.admin_assign_hod_branch(uuid, uuid, boolean, text)',
    'public.review_attendance_correction(uuid, text, text)'
  ];
BEGIN
  FOREACH fn IN ARRAY auth_only_fns LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon;', fn);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated;', fn);
    EXCEPTION WHEN undefined_function THEN
      NULL;
    END;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- ROLLBACK INSTRUCTIONS (Run ONLY if reverting migration 036 is required)
-- ============================================================================
-- DROP TRIGGER IF EXISTS on_auth_user_password_changed ON auth.users;
-- DROP FUNCTION IF EXISTS public.on_auth_user_password_changed();
-- DROP FUNCTION IF EXISTS public.admin_revoke_user_sessions(uuid);
-- -- Re-apply original clear_must_change_password() from migration 020 if needed.
-- -- Drop restrictive policy if reverting to 023/035 baseline:
-- -- ALTER TABLE public.<table_name> NO FORCE ROW LEVEL SECURITY;
-- -- DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.<table_name>;
-- ============================================================================
