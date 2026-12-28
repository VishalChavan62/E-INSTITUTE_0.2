-- ============================================================================
-- E-INSTITUTE: DESH DEPARTMENT GROUP BACKEND & RLS REMEDIATION
-- Migration: 048_desh_group_backend_remediation.sql
-- Date: 2026-12-28
-- Status: PREPARED LOCALLY ONLY — DO NOT EXECUTE WITHOUT EXPLICIT APPROVAL.
-- Prerequisite: 047_desh_department_group_hod.sql applied & verified (9 rows).
--
-- Non-Destructive Guarantees:
--   - Additive & backward-compatible; does NOT rewrite migration 047.
--   - Zero student/faculty/branch data deletes or backfills.
--   - Preserves DIP-DESH as separate active legacy branch.
--   - Preserves individual branch HOD permissions & coexistence.
--   - Does NOT touch storage.objects (live pg_policies evidence required first).
--   - Does NOT drop 14 broad auth.uid() IS NOT NULL SELECT policies (see 049 audit).
-- ============================================================================

BEGIN;

-- 0. Preflight guard: fail immediately if prerequisite 047 tables/helpers absent
DO $$
BEGIN
  IF to_regclass('public.hod_department_groups') IS NULL
     OR to_regclass('public.department_groups') IS NULL
     OR to_regclass('public.department_group_branches') IS NULL
     OR to_regprocedure('public.current_hod_branches()') IS NULL
     OR to_regprocedure('public.hod_matches_branch_year_semester_scope(text,uuid,text,text,text,boolean,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply and verify migration 047 before running 048.';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. Reversible Suspension Flag on public.hod_department_groups
-- ----------------------------------------------------------------------------
ALTER TABLE public.hod_department_groups
  ADD COLUMN IF NOT EXISTS suspended_with_hod boolean NOT NULL DEFAULT false;

-- ----------------------------------------------------------------------------
-- 2. Fail-Closed Group Helpers & FY Alias Parity
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parse_is_first_year(p_year text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(trim(coalesce(p_year, ''))) IN (
    'fy', '1', '1st', '1st yr', '1st year', 'first', 'first year', 'first-year',
    'year 1', 'year-1', 'fe', 'f.e.', 'f.y.', 'fy diploma', 'fy degree'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_hod_group_hod()
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.current_hod_branches() cb WHERE cb.is_group_assignment = true
  );
$$;

CREATE OR REPLACE FUNCTION public.hod_is_first_year_only()
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.current_hod_branches() cb WHERE cb.first_year_only = true
  );
$$;

CREATE OR REPLACE FUNCTION public.current_hod_department()
RETURNS text LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_dept text;
BEGIN
  IF NOT (SELECT public.is_hod()) THEN RETURN NULL; END IF;
  -- Prevent Group HOD ('DESH') from colliding with legacy single branch DIP-DESH
  IF (SELECT public.is_hod_group_hod()) THEN RETURN NULL; END IF;
  SELECT coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
  INTO v_dept
  FROM public.hods h
  LEFT JOIN public.branches b ON b.id = h.branch_id
  LEFT JOIN public.profiles p ON p.id = v_uid
  WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
    AND (
      h.user_id = v_uid
      OR (v_email <> '' AND lower(trim(h.email)) = v_email)
      OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
    )
  LIMIT 1;
  RETURN v_dept;
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_matches_branch(p_branch text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE v_hod_dept text;
BEGIN
  IF (SELECT public.is_admin()) THEN RETURN true; END IF;
  IF NOT (SELECT public.is_hod()) THEN RETURN false; END IF;
  -- Fail closed for Group HOD on legacy 1-arg callers
  IF (SELECT public.is_hod_group_hod()) THEN RETURN false; END IF;
  v_hod_dept := (SELECT public.current_hod_department());
  IF v_hod_dept IS NULL OR nullif(trim(p_branch), '') IS NULL THEN RETURN false; END IF;
  RETURN lower(trim(p_branch)) = lower(trim(v_hod_dept));
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Admin Branch / Group Lifecycle Consistency
-- ----------------------------------------------------------------------------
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
  v_closed_groups integer := 0;
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can assign HOD branches.';
  END IF;

  PERFORM 1 FROM public.hods
  WHERE id = p_hod_id
     OR (p_new_branch_id IS NOT NULL AND branch_id = p_new_branch_id AND account_status = 'ACTIVE')
  ORDER BY id FOR UPDATE;

  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'HOD record not found.'; END IF;

  UPDATE public.hod_department_groups
  SET is_active = false,
      suspended_with_hod = false,
      unassigned_by = v_uid,
      unassigned_at = timezone('utc'::text, now()),
      notes = coalesce(nullif(trim(p_notes), ''), 'Cleared on branch assignment change')
  WHERE hod_id = p_hod_id AND is_active = true;
  GET DIAGNOSTICS v_closed_groups = ROW_COUNT;

  IF v_closed_groups > 0 THEN
    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'GROUP_UNASSIGNED', NULL, v_uid, v_actor_email,
      jsonb_build_object('closed_count', v_closed_groups, 'reason', 'admin_assign_hod_branch'));
  END IF;

  IF p_new_branch_id IS NULL THEN
    UPDATE public.hods
    SET branch_id = NULL, department = NULL, academic_level = NULL,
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
  IF NOT FOUND THEN RAISE EXCEPTION 'Selected branch not found.'; END IF;
  IF v_branch.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Cannot assign HOD to an inactive branch. Activate branch first.';
  END IF;

  IF v_hod.account_status = 'ACTIVE' THEN
    SELECT * INTO v_conflict FROM public.hods
    WHERE branch_id = p_new_branch_id AND account_status = 'ACTIVE' AND id <> p_hod_id LIMIT 1;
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
  SET branch_id = v_branch.id, department = v_branch.branch_name,
      academic_level = v_branch.academic_level,
      status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid
  WHERE id = p_hod_id;

  UPDATE public.hod_branch_assignments
  SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid
  WHERE hod_id = p_hod_id AND is_current = true;

  IF v_hod.account_status = 'ACTIVE' THEN
    INSERT INTO public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    VALUES (p_hod_id, v_branch.id, true, v_uid, nullif(trim(p_notes), ''));
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (p_hod_id, CASE WHEN v_hod.branch_id IS NULL THEN 'BRANCH_ASSIGNED' ELSE 'BRANCH_REASSIGNED' END,
    v_branch.id, v_uid, v_actor_email,
    jsonb_build_object('previous_branch_id', v_hod.branch_id, 'new_branch_name', v_branch.branch_name, 'level', v_branch.academic_level, 'notes', nullif(trim(p_notes), '')));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_assign_hod_group(
  p_hod_id uuid, p_group_code text, p_assign boolean DEFAULT true, p_notes text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_actor_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod public.hods%rowtype;
  v_group public.department_groups%rowtype;
  v_clean_code text := upper(trim(coalesce(p_group_code, '')));
  v_rows integer := 0;
BEGIN
  IF NOT (SELECT public.is_admin()) THEN
    RAISE EXCEPTION 'Only active administrators can manage HOD department group assignments.';
  END IF;
  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'HOD record not found.'; END IF;
  SELECT * INTO v_group FROM public.department_groups WHERE upper(trim(group_code)) = v_clean_code;
  IF NOT FOUND THEN RAISE EXCEPTION 'Department group "%" not found.', v_clean_code; END IF;

  IF p_assign THEN
    IF v_group.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Cannot assign HOD to an inactive department group.'; END IF;
    IF v_hod.branch_id IS NOT NULL THEN
      RAISE EXCEPTION 'Unassign individual branch first before converting HOD into a Department Group HOD.';
    END IF;
    UPDATE public.hods SET department = v_group.group_code, academic_level = NULL,
      status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid WHERE id = p_hod_id;
    INSERT INTO public.hod_department_groups (hod_id, group_id, is_active, suspended_with_hod, assigned_by, notes)
    VALUES (p_hod_id, v_group.id, true, false, v_uid, nullif(trim(p_notes), ''))
    ON CONFLICT (hod_id, group_id) WHERE is_active = true
      DO UPDATE SET suspended_with_hod = false, notes = COALESCE(EXCLUDED.notes, public.hod_department_groups.notes);
    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'GROUP_ASSIGNED', NULL, v_uid, v_actor_email,
      jsonb_build_object('group_code', v_group.group_code, 'group_id', v_group.id));
    RETURN jsonb_build_object('ok', true, 'hod_id', p_hod_id, 'group_code', v_group.group_code, 'assigned', true);
  END IF;

  UPDATE public.hod_department_groups
  SET is_active = false, suspended_with_hod = false, unassigned_by = v_uid,
      unassigned_at = timezone('utc'::text, now()),
      notes = coalesce(nullif(trim(p_notes), ''), 'Unassigned by Admin')
  WHERE hod_id = p_hod_id AND group_id = v_group.id AND is_active = true;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  IF v_hod.branch_id IS NULL AND upper(trim(coalesce(v_hod.department, ''))) = v_group.group_code THEN
    UPDATE public.hods SET department = NULL,
      status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid WHERE id = p_hod_id;
  END IF;

  IF v_rows > 0 THEN
    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'GROUP_UNASSIGNED', NULL, v_uid, v_actor_email,
      jsonb_build_object('group_code', v_group.group_code, 'group_id', v_group.id, 'notes', nullif(trim(p_notes), '')));
  END IF;
  RETURN jsonb_build_object('ok', true, 'hod_id', p_hod_id, 'group_code', v_group.group_code, 'assigned', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_hod_status(
  p_hod_id uuid, p_status text, p_reason text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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

  PERFORM 1 FROM public.profiles p
  WHERE p.id IN (SELECT h.user_id FROM public.hods h WHERE h.id = p_hod_id AND h.user_id IS NOT NULL)
     OR lower(trim(p.email)) IN (SELECT lower(trim(h.email)) FROM public.hods h WHERE h.id = p_hod_id)
  ORDER BY p.id FOR UPDATE;

  SELECT * INTO v_hod FROM public.hods WHERE id = p_hod_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'HOD record not found.'; END IF;
  IF v_hod.user_id = v_uid THEN RAISE EXCEPTION 'You cannot disable your own active session.'; END IF;

  IF v_status = 'ACTIVE' AND v_hod.branch_id IS NOT NULL THEN
    SELECT * INTO v_conflict FROM public.hods
    WHERE branch_id = v_hod.branch_id AND account_status = 'ACTIVE' AND id <> v_hod.id LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      RAISE EXCEPTION 'Cannot re-enable HOD on this branch because % is currently assigned as active HOD. Reassign branch first.', v_conflict.name;
    END IF;
  END IF;

  UPDATE public.profiles
  SET account_status = v_status,
      disabled_at = CASE WHEN v_status = 'DISABLED' THEN timezone('utc'::text, now()) ELSE NULL END,
      disabled_by = CASE WHEN v_status = 'DISABLED' THEN v_uid ELSE NULL END
  WHERE id = v_hod.user_id OR lower(trim(email)) = lower(trim(v_hod.email));

  UPDATE public.hods
  SET account_status = v_status,
      status_updated_at = timezone('utc'::text, now()),
      status_updated_by = v_uid
  WHERE id = p_hod_id;

  IF v_status = 'DISABLED' THEN
    UPDATE public.hod_branch_assignments
    SET is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_reason), ''), 'HOD account disabled by Admin')
    WHERE hod_id = p_hod_id AND is_current = true;
    UPDATE public.hod_department_groups
    SET is_active = false, suspended_with_hod = true,
        unassigned_at = timezone('utc'::text, now()), unassigned_by = v_uid,
        notes = coalesce(nullif(trim(p_reason), ''), 'Suspended with disabled HOD account')
    WHERE hod_id = p_hod_id AND is_active = true;
  ELSIF v_hod.branch_id IS NOT NULL THEN
    INSERT INTO public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    VALUES (p_hod_id, v_hod.branch_id, true, v_uid, coalesce(nullif(trim(p_reason), ''), 'HOD account re-enabled by Admin'))
    ON CONFLICT DO NOTHING;
  ELSE
    UPDATE public.hod_department_groups
    SET is_active = true, suspended_with_hod = false,
        unassigned_at = NULL, unassigned_by = NULL,
        notes = coalesce(nullif(trim(p_reason), ''), 'Restored with re-enabled HOD account')
    WHERE hod_id = p_hod_id AND is_active = false AND suspended_with_hod = true;
  END IF;

  INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  VALUES (p_hod_id, CASE WHEN v_status = 'ACTIVE' THEN 'ACTIVATED' ELSE 'DISABLED' END,
    v_hod.branch_id, v_uid, v_actor_email,
    jsonb_build_object('reason', nullif(trim(p_reason), ''), 'previous_status', v_hod.account_status));
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Safe Branch-Specific Faculty Removal (NEVER deletes Auth/Profile/Faculty)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.hod_remove_faculty_from_my_branch(uuid);

CREATE OR REPLACE FUNCTION public.hod_remove_faculty_from_my_branch(
  p_faculty_id uuid,
  p_target_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_is_admin boolean := (SELECT public.is_admin());
  v_is_hod boolean := (SELECT public.is_hod());
  v_is_group boolean := (SELECT public.is_hod_group_hod());
  v_target_branch_id uuid := p_target_branch_id;
  v_remaining_primary public.faculty_branches%rowtype;
  v_remaining_count integer := 0;
  v_updated integer := 0;
  v_fac_exists boolean := false;
  v_active_branch_count integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT (SELECT public.is_account_active()) OR (NOT v_is_admin AND NOT v_is_hod) THEN
    RAISE EXCEPTION 'Unauthorized: active HOD or Administrator role required.' USING ERRCODE = '42501';
  END IF;

  IF p_faculty_id IS NULL THEN
    RAISE EXCEPTION 'Faculty identifier is required.' USING ERRCODE = '22023';
  END IF;

  -- Reject ambiguous NULL target branch for Admin & Group HOD (and multi-branch ambiguity)
  IF v_target_branch_id IS NULL THEN
    IF v_is_admin OR v_is_group THEN
      RAISE EXCEPTION 'Explicit target branch ID is required to remove faculty safely.' USING ERRCODE = '22023';
    END IF;
    v_target_branch_id := (SELECT public.current_hod_branch_id());
  END IF;

  IF v_target_branch_id IS NULL THEN
    RAISE EXCEPTION 'Explicit target branch ID is required; HOD branch could not be resolved.' USING ERRCODE = '22023';
  END IF;

  IF NOT v_is_admin AND NOT EXISTS (
    SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = v_target_branch_id
  ) THEN
    RAISE EXCEPTION 'Access denied: target branch is outside your assigned scope.' USING ERRCODE = '42501';
  END IF;

  -- Canonical lock order prevents deadlocks under concurrent requests: profiles -> faculty -> faculty_branches
  PERFORM 1 FROM public.profiles WHERE id = p_faculty_id FOR UPDATE;
  SELECT EXISTS (SELECT 1 FROM public.faculty WHERE id = p_faculty_id FOR UPDATE) INTO v_fac_exists;
  PERFORM 1 FROM public.faculty_branches WHERE faculty_id = p_faculty_id ORDER BY id FOR UPDATE;

  IF NOT v_fac_exists THEN
    RAISE EXCEPTION 'Faculty record not found.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.subject_allocations sa
    WHERE sa.faculty_id = p_faculty_id
      AND COALESCE(sa.status, 'ACTIVE') = 'ACTIVE'
      AND sa.branch_id = v_target_branch_id
  ) OR EXISTS (
    SELECT 1 FROM public.class_allocations ca
    WHERE ca.faculty_id = p_faculty_id
      AND ca.branch_id = v_target_branch_id
  ) THEN
    RAISE EXCEPTION 'Cannot remove Faculty from this branch while active subject or class allocations exist in this branch.'
      USING ERRCODE = '23503';
  END IF;

  SELECT count(*) INTO v_active_branch_count
  FROM public.faculty_branches
  WHERE faculty_id = p_faculty_id AND status = 'ACTIVE';

  -- Legacy faculty row without junction rows: guard against accidental multi-branch wipe
  IF v_active_branch_count = 0 THEN
    IF EXISTS (
      SELECT 1 FROM public.faculty f
      WHERE f.id = p_faculty_id AND f.branch_id = v_target_branch_id
    ) THEN
      UPDATE public.faculty SET account_status = 'INACTIVE' WHERE id = p_faculty_id;
      RETURN jsonb_build_object(
        'mode', 'unassigned_last_branch',
        'branch_id', v_target_branch_id,
        'remaining_branches', 0,
        'account_preserved', true
      );
    END IF;
    RETURN jsonb_build_object(
      'mode', 'already_removed',
      'branch_id', v_target_branch_id,
      'remaining_branches', 0,
      'account_preserved', true
    );
  END IF;

  UPDATE public.faculty_branches
  SET status = 'INACTIVE',
      is_primary = false,
      updated_at = timezone('utc'::text, now())
  WHERE faculty_id = p_faculty_id
    AND branch_id = v_target_branch_id
    AND status = 'ACTIVE';
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  SELECT count(*) INTO v_remaining_count
  FROM public.faculty_branches
  WHERE faculty_id = p_faculty_id AND status = 'ACTIVE';

  IF v_remaining_count > 0 THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.faculty_branches
      WHERE faculty_id = p_faculty_id AND status = 'ACTIVE' AND is_primary = true
    ) THEN
      SELECT * INTO v_remaining_primary
      FROM public.faculty_branches
      WHERE faculty_id = p_faculty_id AND status = 'ACTIVE'
      ORDER BY created_at ASC, id ASC
      LIMIT 1;
      UPDATE public.faculty_branches SET is_primary = true WHERE id = v_remaining_primary.id;
      UPDATE public.faculty
      SET branch_id = v_remaining_primary.branch_id,
          department = v_remaining_primary.department,
          academic_level = v_remaining_primary.academic_level
      WHERE id = p_faculty_id;
    END IF;
    RETURN jsonb_build_object(
      'mode', CASE WHEN v_updated > 0 THEN 'unassigned_branch' ELSE 'already_removed' END,
      'branch_id', v_target_branch_id,
      'remaining_branches', v_remaining_count,
      'account_preserved', true
    );
  END IF;

  -- Preserve auth.users, profiles, and faculty history even after last branch removal
  UPDATE public.faculty SET account_status = 'INACTIVE' WHERE id = p_faculty_id;
  RETURN jsonb_build_object(
    'mode', CASE WHEN v_updated > 0 THEN 'unassigned_last_branch' ELSE 'already_removed' END,
    'branch_id', v_target_branch_id,
    'remaining_branches', 0,
    'account_preserved', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hod_remove_faculty_from_my_branch(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_remove_faculty_from_my_branch(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. E1–E8 Full Group-Aware RPC & Trigger Definitions
-- ----------------------------------------------------------------------------

-- E1. review_attendance_correction (039 + year/semester FY enforcement)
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

  SELECT r.*, s.branch, s.branch_id, s.academic_level, s.year, s.semester
  INTO v_req
  FROM public.attendance_correction_requests r
  JOIN public.theory_attendance_sessions s ON s.id = r.session_id
  WHERE r.id = p_request_id
  FOR UPDATE OF r;

  IF NOT FOUND THEN RAISE EXCEPTION 'Correction request not found.'; END IF;
  IF v_req.faculty_id = (SELECT public.current_faculty_id()) THEN
    RAISE EXCEPTION 'Faculty cannot approve or reject their own correction request.';
  END IF;
  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'This correction request has already been reviewed.';
  END IF;
  IF NOT public.hod_matches_branch_year_semester_scope(
    v_req.branch, v_req.branch_id, v_req.academic_level, v_req.year, v_req.semester, false, false
  ) THEN
    RAISE EXCEPTION 'You are not authorized to review requests for this branch or academic scope.';
  END IF;
  IF p_decision = 'REJECTED' AND nullif(trim(p_remarks), '') IS NULL THEN
    RAISE EXCEPTION 'Rejection remarks are required when rejecting a request.';
  END IF;

  IF p_decision = 'APPROVED' THEN
    UPDATE public.theory_attendance_records SET status = v_req.requested_status WHERE id = v_req.record_id;
  END IF;

  UPDATE public.attendance_correction_requests
  SET status = p_decision,
      rejection_remarks = CASE WHEN p_decision = 'REJECTED' THEN trim(p_remarks) ELSE NULL END,
      reviewed_by = v_uid,
      reviewed_at = timezone('utc'::text, now())
  WHERE id = p_request_id;
END;
$$;

-- E2. hod_reassign_subject_allocation (033 + year/semester FY enforcement)
CREATE OR REPLACE FUNCTION public.hod_reassign_subject_allocation(
  p_allocation_id uuid,
  p_new_faculty_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old public.subject_allocations%rowtype;
  v_fac public.faculty%rowtype;
  v_new_id uuid;
BEGIN
  IF NOT (public.is_admin() OR public.is_hod()) THEN
    RAISE EXCEPTION 'Unauthorized: Only Administrators or authorized HODs can reassign subject allocations.';
  END IF;

  SELECT * INTO v_old FROM public.subject_allocations WHERE id = p_allocation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subject allocation record not found.'; END IF;
  IF v_old.status <> 'ACTIVE' THEN RAISE EXCEPTION 'Only an ACTIVE allocation can be reassigned.'; END IF;

  IF NOT public.is_admin() THEN
    IF NOT public.hod_matches_branch_year_semester_scope(
      v_old.branch, v_old.branch_id, v_old.academic_level, v_old.year, v_old.semester, false, false
    ) THEN
      RAISE EXCEPTION 'Unauthorized: You cannot reassign an allocation outside your assigned Course Type, Branch, or Academic Year.';
    END IF;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_new_faculty_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Selected replacement faculty member does not exist.'; END IF;

  IF NOT public.is_admin() THEN
    IF NOT (
      public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
      OR public.faculty_assigned_to_hod_branch(v_fac.id)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: Replacement faculty must be assigned to your Course Type and Branch.';
    END IF;
  END IF;

  IF NOT public.faculty_assigned_to_branch(v_fac.id, v_old.branch_id, v_old.branch, v_old.academic_level) THEN
    RAISE EXCEPTION 'Unauthorized: Replacement faculty is not assigned to the subject branch.';
  END IF;

  IF v_old.faculty_id = p_new_faculty_id THEN RETURN v_old.id; END IF;

  UPDATE public.subject_allocations
  SET status = 'INACTIVE', deactivated_at = timezone('utc'::text, now()), updated_at = timezone('utc'::text, now())
  WHERE id = v_old.id;

  INSERT INTO public.subject_allocations (
    faculty_id, subject_id, subject_name, subject_code, year, branch, branch_id,
    academic_level, semester, semester_id, class_name, status, allocated_by, reassigned_from_allocation_id
  ) VALUES (
    p_new_faculty_id, v_old.subject_id, v_old.subject_name, v_old.subject_code, v_old.year,
    v_old.branch, v_old.branch_id, v_old.academic_level, v_old.semester, v_old.semester_id,
    v_old.class_name, 'ACTIVE', auth.uid(), v_old.id
  ) RETURNING id INTO v_new_id;

  RETURN v_new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) TO authenticated;

-- E3. hod_inspect_or_assign_existing_faculty (033 + group support, removes DIP-DESH collision)
DROP FUNCTION IF EXISTS public.hod_inspect_or_assign_existing_faculty(text, boolean, text);

CREATE OR REPLACE FUNCTION public.hod_inspect_or_assign_existing_faculty(
  p_email text,
  p_assign boolean DEFAULT false,
  p_name text DEFAULT NULL,
  p_target_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_caller_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_is_admin boolean := (SELECT public.is_admin());
  v_is_group boolean := (SELECT public.is_hod_group_hod());
  v_hod_branch_id uuid;
  v_hod_level text;
  v_hod_dept text;
  v_br public.branches%rowtype;
  v_auth record;
  v_prof public.profiles%rowtype;
  v_fac public.faculty%rowtype;
  v_uid uuid;
  v_role text := '';
  v_display_name text;
  v_should_be_primary boolean := false;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR (NOT public.is_hod() AND NOT v_is_admin) THEN
    RAISE EXCEPTION 'Unauthorized: active HOD or Administrator role required.';
  END IF;
  IF v_email = '' THEN
    RETURN jsonb_build_object('status', 'not_found', 'exists', false);
  END IF;

  IF v_is_group THEN
    IF p_target_branch_id IS NULL THEN
      RAISE EXCEPTION 'Select an actual branch from your assigned group before assigning faculty.' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = p_target_branch_id) THEN
      RAISE EXCEPTION 'Access denied: target branch is outside your assigned group.' USING ERRCODE = '42501';
    END IF;
    v_hod_branch_id := p_target_branch_id;
  ELSE
    SELECT h.branch_id, coalesce(b.academic_level, h.academic_level),
           coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    INTO v_hod_branch_id, v_hod_level, v_hod_dept
    FROM public.hods h
    LEFT JOIN public.branches b ON b.id = h.branch_id
    LEFT JOIN public.profiles p ON p.id = auth.uid()
    WHERE coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      AND (h.user_id = auth.uid()
           OR (v_caller_email <> '' AND lower(trim(h.email)) = v_caller_email)
           OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email))))
    LIMIT 1;

    IF v_hod_branch_id IS NULL AND v_hod_dept IS NOT NULL AND NOT v_is_group THEN
      SELECT b.id INTO v_hod_branch_id FROM public.branches b
      WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
        AND (v_hod_level IS NULL OR b.academic_level = upper(trim(v_hod_level)))
      ORDER BY b.created_at ASC LIMIT 1;
    END IF;
  END IF;

  IF v_hod_branch_id IS NULL THEN
    RAISE EXCEPTION 'Your HOD profile does not have a valid assigned branch.';
  END IF;

  SELECT * INTO v_br FROM public.branches WHERE id = v_hod_branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Target branch not found.'; END IF;
  v_hod_dept := v_br.branch_name;
  v_hod_level := v_br.academic_level;

  SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
  INTO v_auth FROM auth.users WHERE lower(trim(email)) = v_email LIMIT 1;

  SELECT * INTO v_prof FROM public.profiles
  WHERE (v_auth.id IS NOT NULL AND id = v_auth.id) OR lower(trim(email)) = v_email
  ORDER BY (v_auth.id IS NOT NULL AND id = v_auth.id) DESC LIMIT 1;

  SELECT * INTO v_fac FROM public.faculty
  WHERE (v_auth.id IS NOT NULL AND id = v_auth.id) OR lower(trim(email)) = v_email
  ORDER BY (v_auth.id IS NOT NULL AND id = v_auth.id) DESC LIMIT 1;

  v_uid := coalesce(v_fac.id, v_prof.id, v_auth.id);
  IF v_uid IS NULL THEN RETURN jsonb_build_object('status', 'not_found', 'exists', false); END IF;

  v_role := upper(trim(coalesce(
    v_prof.role, v_auth.raw_user_meta_data->>'role',
    CASE WHEN v_fac.id IS NOT NULL THEN 'FACULTY' ELSE '' END
  )));
  IF v_role <> 'FACULTY' THEN
    RETURN jsonb_build_object(
      'status', 'role_conflict', 'exists', true, 'is_faculty', false, 'role', nullif(v_role, ''),
      'message', format('Cannot reuse "%s": this email already belongs to an existing %s account.', v_email, coalesce(nullif(v_role, ''), 'portal'))
    );
  END IF;

  v_display_name := coalesce(nullif(trim(v_fac.name), ''), nullif(trim(p_name), ''),
    nullif(trim(v_auth.raw_user_meta_data->>'name'), ''), split_part(v_email, '@', 1));

  IF EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = v_uid AND fb.status = 'ACTIVE' AND fb.branch_id = v_hod_branch_id
  ) OR (
    v_fac.id IS NOT NULL AND v_fac.branch_id = v_hod_branch_id
  ) THEN
    RETURN jsonb_build_object(
      'status', 'already_in_branch', 'exists', true, 'is_faculty', true,
      'faculty_id', v_uid, 'name', v_display_name, 'branch_name', v_hod_dept, 'academic_level', v_hod_level,
      'message', format('Faculty already assigned to this branch (%s · %s).', v_hod_level, v_hod_dept)
    );
  END IF;

  IF NOT coalesce(p_assign, false) THEN
    RETURN jsonb_build_object(
      'status', 'existing_available', 'exists', true, 'is_faculty', true,
      'faculty_id', v_uid, 'name', v_display_name, 'branch_name', v_hod_dept, 'academic_level', v_hod_level,
      'message', format('Existing Faculty account (%s) found. Assigning will link their existing login to %s · %s without creating a duplicate account.', v_display_name, v_hod_level, v_hod_dept)
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('faculty_branches:' || v_uid::text));

  IF v_auth.id IS NOT NULL AND v_auth.email_confirmed_at IS NULL THEN
    UPDATE auth.users SET email_confirmed_at = timezone('utc'::text, now()), updated_at = timezone('utc'::text, now())
    WHERE id = v_auth.id AND email_confirmed_at IS NULL;
  END IF;
  IF v_prof.id IS NULL THEN
    INSERT INTO public.profiles (id, email, role, account_status)
    VALUES (v_uid, v_email, 'FACULTY', 'ACTIVE') ON CONFLICT (id) DO NOTHING;
  END IF;
  IF v_fac.id IS NULL THEN
    INSERT INTO public.faculty (id, name, email, department, academic_level, branch_id, account_status)
    VALUES (v_uid, v_display_name, v_email, v_hod_dept, v_hod_level, v_hod_branch_id, 'ACTIVE') ON CONFLICT (id) DO NOTHING;
  END IF;

  v_should_be_primary := NOT EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = v_uid AND fb.status = 'ACTIVE' AND fb.is_primary = true AND fb.branch_id <> v_hod_branch_id
  );

  INSERT INTO public.faculty_branches (faculty_id, branch_id, academic_level, department, is_primary, status, assigned_by)
  VALUES (v_uid, v_hod_branch_id, v_hod_level, v_hod_dept, v_should_be_primary, 'ACTIVE', auth.uid())
  ON CONFLICT (faculty_id, branch_id) DO UPDATE SET
    academic_level = EXCLUDED.academic_level, department = EXCLUDED.department, status = 'ACTIVE', assigned_by = auth.uid();

  RETURN jsonb_build_object(
    'status', 'assigned', 'exists', true, 'is_faculty', true,
    'faculty_id', v_uid, 'name', v_display_name, 'branch_name', v_hod_dept, 'academic_level', v_hod_level,
    'message', format('Faculty "%s" assigned to %s · %s using existing login credentials.', v_display_name, v_hod_level, v_hod_dept)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hod_inspect_or_assign_existing_faculty(text, boolean, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_inspect_or_assign_existing_faculty(text, boolean, text, uuid) TO authenticated;

-- E4. hod_reset_staff_password_rpc (034 + skip DIP-DESH fallback for Group HOD)
CREATE OR REPLACE FUNCTION public.hod_reset_staff_password_rpc(
  p_staff_id uuid, p_new_password text, p_force_change boolean DEFAULT true
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, extensions AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_prof public.profiles%rowtype;
  v_caller_role text;
  v_caller_email text;
  v_is_admin boolean := public.is_admin();
  v_is_group boolean := public.is_hod_group_hod();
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
  IF p_staff_id IS NULL THEN RAISE EXCEPTION 'Valid faculty identifier is required.'; END IF;

  v_rl_wait := public.password_reset_rl_check_and_bump('reset_actor:' || v_caller_id::text, 10, 300, 300);
  IF v_rl_wait > 0 THEN
    RAISE EXCEPTION 'Too many password reset requests. Please try again in % seconds.', v_rl_wait;
  END IF;

  IF NOT v_is_admin AND NOT v_is_group THEN
    SELECT h.branch_id, coalesce(b.academic_level, h.academic_level),
           coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    INTO v_hod_branch_id, v_hod_level, v_hod_dept
    FROM public.hods h LEFT JOIN public.branches b ON b.id = h.branch_id
    WHERE coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      AND (h.user_id = v_caller_id OR (v_caller_email <> '' AND lower(trim(h.email)) = v_caller_email))
    LIMIT 1;
    IF v_hod_branch_id IS NULL AND v_hod_dept IS NOT NULL THEN
      SELECT * INTO v_hod_br FROM public.branches b
      WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
        AND (v_hod_level IS NULL OR b.academic_level = upper(trim(v_hod_level)))
      ORDER BY b.created_at ASC LIMIT 1;
      IF FOUND THEN
        v_hod_branch_id := v_hod_br.id; v_hod_level := v_hod_br.academic_level; v_hod_dept := v_hod_br.branch_name;
      END IF;
    END IF;
    IF v_hod_branch_id IS NULL AND v_hod_dept IS NULL THEN
      RAISE EXCEPTION 'Your HOD profile does not have an assigned branch.';
    END IF;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_staff_id;
  IF v_fac.id IS NOT NULL THEN
    IF NOT v_is_admin THEN
      IF NOT (public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
              OR public.faculty_assigned_to_hod_branch(v_fac.id)) THEN
        RAISE EXCEPTION 'Access denied: you can reset passwords only for faculty in your assigned branch.';
      END IF;
    END IF;
    SELECT * INTO v_target_prof FROM public.profiles WHERE id = v_fac.id;
    IF v_target_prof.id IS NULL AND nullif(trim(coalesce(v_fac.email, '')), '') IS NOT NULL THEN
      SELECT * INTO v_target_prof FROM public.profiles WHERE lower(trim(email)) = lower(trim(v_fac.email)) LIMIT 1;
    END IF;
  ELSE
    SELECT * INTO v_target_prof FROM public.profiles WHERE id = p_staff_id;
    IF v_target_prof.id IS NULL OR upper(trim(coalesce(v_target_prof.role, ''))) <> 'LAB_ASSISTANT' THEN
      RAISE EXCEPTION 'Target faculty record was not found.';
    END IF;
    IF NOT v_is_admin AND NOT public.hod_can_manage_staff_profile(v_target_prof.id, v_target_prof.email, v_target_prof.role) THEN
      RAISE EXCEPTION 'Access denied: you can reset passwords only for staff in your assigned branch.';
    END IF;
  END IF;

  IF coalesce(v_target_prof.id, v_fac.id) IS NOT NULL THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE id = coalesce(v_target_prof.id, v_fac.id);
  END IF;
  IF v_auth_user.id IS NULL AND v_fac.id IS NOT NULL AND v_target_prof.id IS DISTINCT FROM v_fac.id THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE id = v_fac.id;
  END IF;
  v_lookup_email := lower(trim(coalesce(nullif(v_target_prof.email, ''), nullif(v_fac.email, ''), '')));
  IF v_auth_user.id IS NULL AND v_lookup_email <> '' THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE lower(trim(email)) = v_lookup_email LIMIT 1;
  END IF;
  IF v_auth_user.id IS NULL AND nullif(trim(coalesce(v_fac.email, '')), '') IS NOT NULL
     AND lower(trim(v_fac.email)) IS DISTINCT FROM v_lookup_email THEN
    SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data INTO v_auth_user
    FROM auth.users WHERE lower(trim(email)) = lower(trim(v_fac.email)) LIMIT 1;
  END IF;
  IF v_auth_user.id IS NULL THEN
    IF v_target_prof.id IS NULL THEN
      RAISE EXCEPTION 'No Supabase Auth login account exists for this faculty email yet. Provision or activate their login account before resetting password.';
    END IF;
    RAISE EXCEPTION 'Authentication account for target staff member was not found.';
  END IF;

  v_prof_role := upper(trim(coalesce(v_target_prof.role, '')));
  v_meta_role := upper(trim(coalesce(v_auth_user.raw_user_meta_data->>'role', '')));
  IF (v_prof_role <> '' AND v_prof_role NOT IN ('FACULTY', 'LAB_ASSISTANT'))
     OR (v_meta_role <> '' AND v_meta_role NOT IN ('FACULTY', 'LAB_ASSISTANT')) THEN
    RAISE EXCEPTION 'Permission denied: cannot reset password for account role % via staff management.', coalesce(nullif(v_prof_role, ''), v_meta_role);
  END IF;
  v_target_role := coalesce(nullif(v_prof_role, ''), nullif(v_meta_role, ''), 'FACULTY');
  v_target_uid := v_auth_user.id;
  IF v_target_uid = v_caller_id THEN RAISE EXCEPTION 'Use Set Personal Password to change your own account password.'; END IF;

  v_target_email := lower(trim(coalesce(nullif(v_auth_user.auth_email, ''), nullif(v_target_prof.email, ''), nullif(v_fac.email, ''))));
  PERFORM public.password_reset_validate_strength(p_new_password, v_target_email);
  v_enc_pw := extensions.crypt(p_new_password, extensions.gen_salt('bf'));

  UPDATE auth.users
  SET encrypted_password = v_enc_pw,
      email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) ||
        jsonb_build_object('role', v_target_role, 'must_change_password', coalesce(p_force_change, true)),
      updated_at = timezone('utc'::text, now())
  WHERE id = v_target_uid;

  BEGIN DELETE FROM auth.sessions WHERE user_id = v_target_uid; EXCEPTION WHEN OTHERS THEN NULL; END;

  SELECT * INTO v_conflict_prof FROM public.profiles WHERE lower(trim(email)) = v_target_email AND id <> v_target_uid LIMIT 1;
  IF v_conflict_prof.id IS NULL THEN
    INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
    VALUES (v_target_uid, v_target_email, v_target_role, 'ACTIVE', coalesce(p_force_change, true))
    ON CONFLICT (id) DO UPDATE SET
      role = coalesce(nullif(trim(public.profiles.role), ''), EXCLUDED.role),
      account_status = CASE WHEN upper(trim(coalesce(public.profiles.account_status, ''))) = '' THEN 'ACTIVE' ELSE public.profiles.account_status END,
      must_change_password = coalesce(p_force_change, true);
  ELSE
    UPDATE public.profiles SET must_change_password = coalesce(p_force_change, true) WHERE id IN (v_target_uid, v_conflict_prof.id);
  END IF;

  IF v_is_group AND v_fac.id IS NOT NULL THEN
    SELECT fb.branch_id, fb.department INTO v_audit_branch_id, v_audit_dept
    FROM public.faculty_branches fb
    JOIN public.current_hod_branches() cb ON cb.branch_id = fb.branch_id
    WHERE fb.faculty_id = v_fac.id AND fb.status = 'ACTIVE'
    ORDER BY fb.is_primary DESC, fb.created_at ASC LIMIT 1;
  END IF;
  v_audit_branch_id := coalesce(v_audit_branch_id, v_hod_branch_id, v_fac.branch_id);
  v_audit_dept := coalesce(nullif(trim(v_audit_dept), ''), nullif(trim(v_hod_dept), ''), nullif(trim(v_fac.department), ''));

  INSERT INTO public.password_reset_audit_logs (
    actor_id, actor_email, actor_role, target_user_id, target_email, target_role,
    branch_id, department, reset_via, must_change_password, status
  ) VALUES (
    v_caller_id, nullif(v_caller_email, ''), CASE WHEN v_is_admin THEN 'ADMIN' ELSE 'HOD' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_target_uid) THEN v_target_uid ELSE NULL END,
    v_target_email, v_target_role, v_audit_branch_id, v_audit_dept, 'rpc_fallback', coalesce(p_force_change, true), 'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', true, 'staffId', coalesce(v_fac.id, p_staff_id), 'userId', v_target_uid,
    'email', v_target_email, 'role', v_target_role, 'department', v_audit_dept,
    'mustChangePassword', coalesce(p_force_change, true)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_reset_staff_password_rpc(uuid, text, boolean) TO authenticated;

-- E5. sync_subject_master_before_write() (041 + Group HOD 9-branch & FY support)
CREATE OR REPLACE FUNCTION public.sync_subject_master_before_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_scope jsonb;
  v_hod_id uuid;
  v_hod_branch_id uuid;
  v_hod_level text;
  v_hod_dept text;
  v_hod_status text;
  v_is_group boolean := false;
  v_fy_only boolean := false;
  v_max_sem integer := NULL;
  v_branch public.branches%rowtype;
  v_sem_num integer;
  v_sem_row public.semesters%rowtype;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
BEGIN
  NEW.subject_name := trim(coalesce(NEW.subject_name, ''));
  NEW.subject_code := NULLIF(trim(coalesce(NEW.subject_code, '')), '');
  IF NEW.subject_name = '' THEN RAISE EXCEPTION 'Subject Name is required.'; END IF;
  IF NEW.subject_code IS NULL THEN RAISE EXCEPTION 'Subject Code is required.'; END IF;

  v_sem_num := public.parse_semester_number(NEW.semester);
  IF v_sem_num IS NULL OR v_sem_num NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Semester must be between Semester 1 and Semester 8.';
  END IF;
  NEW.semester := v_sem_num::text;
  NEW.academic_year := public.get_expected_academic_year_for_semester(v_sem_num);

  SELECT * INTO v_sem_row FROM public.semesters WHERE semester_number = v_sem_num AND status = 'ACTIVE' LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Semester % is not active in the semesters master table.', v_sem_num; END IF;
  NEW.semester_id := v_sem_row.id;

  IF v_is_hod AND NOT v_is_admin THEN
    v_scope := public.current_hod_scope();
    v_hod_id := NULLIF(v_scope->>'hod_id', '')::uuid;
    v_hod_status := upper(trim(coalesce(v_scope->>'account_status', 'ACTIVE')));
    v_is_group := coalesce((v_scope->>'is_group_hod')::boolean, false);
    v_fy_only := coalesce((v_scope->>'first_year_only')::boolean, false);
    v_max_sem := NULLIF(v_scope->>'max_semester', '')::integer;

    IF v_hod_status IN ('DISABLED', 'INACTIVE') THEN
      RAISE EXCEPTION 'Your HOD account is disabled.';
    END IF;

    IF v_is_group THEN
      IF NEW.branch_id IS NULL THEN
        RAISE EXCEPTION 'Select an actual branch from your assigned group before saving this subject.';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = NEW.branch_id) THEN
        RAISE EXCEPTION 'Unauthorized: Target branch is outside your assigned group.';
      END IF;
      IF TG_OP = 'UPDATE' AND NOT EXISTS (
        SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = OLD.branch_id
      ) THEN
        RAISE EXCEPTION 'Unauthorized: Cannot modify a subject belonging to another branch.';
      END IF;
      IF v_fy_only AND (NOT public.parse_is_first_year(NEW.academic_year) OR v_sem_num > coalesce(v_max_sem, 2)) THEN
        RAISE EXCEPTION 'DESH Group HOD can manage First Year (Sem 1–%) subjects only.', coalesce(v_max_sem, 2);
      END IF;
      SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id AND status = 'ACTIVE';
      IF NOT FOUND THEN RAISE EXCEPTION 'Selected branch is inactive or missing.'; END IF;
      NEW.academic_level := v_branch.academic_level;
      NEW.branch := v_branch.branch_name;
      NEW.department := v_branch.branch_name;
    ELSE
      v_hod_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
      v_hod_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
      v_hod_dept := NULLIF(trim(coalesce(v_scope->>'department', '')), '');
      IF v_hod_branch_id IS NULL OR v_hod_level IS NULL OR v_hod_dept IS NULL THEN
        RAISE EXCEPTION 'Your HOD account does not have an assigned Course Type and Branch. Contact Administrator.';
      END IF;
      IF NEW.branch_id IS NOT NULL AND NEW.branch_id <> v_hod_branch_id THEN
        RAISE EXCEPTION 'Unauthorized: You can only manage subjects for your assigned branch (% - %).', v_hod_level, v_hod_dept;
      END IF;
      IF NULLIF(trim(coalesce(NEW.academic_level, '')), '') IS NOT NULL AND upper(trim(NEW.academic_level)) <> v_hod_level THEN
        RAISE EXCEPTION 'Unauthorized: You cannot switch Course Type away from your assigned wing (%).', v_hod_level;
      END IF;
      IF NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL AND lower(trim(NEW.branch)) <> lower(trim(v_hod_dept)) THEN
        RAISE EXCEPTION 'Unauthorized: You can only manage subjects for your assigned branch (%).', v_hod_dept;
      END IF;
      IF TG_OP = 'UPDATE' AND (OLD.branch_id IS DISTINCT FROM v_hod_branch_id OR upper(trim(coalesce(OLD.academic_level, ''))) IS DISTINCT FROM v_hod_level) THEN
        RAISE EXCEPTION 'Unauthorized: Cannot modify a subject belonging to another Course Type or Branch.';
      END IF;
      NEW.branch_id := v_hod_branch_id;
      NEW.academic_level := v_hod_level;
      NEW.branch := v_hod_dept;
      NEW.department := v_hod_dept;
    END IF;

    IF TG_OP = 'INSERT' THEN
      NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
      NEW.created_by_hod_id := v_hod_id;
    ELSE
      NEW.created_by := OLD.created_by;
      NEW.created_by_hod_id := COALESCE(OLD.created_by_hod_id, v_hod_id);
    END IF;
  ELSE
    IF NEW.branch_id IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Selected branch_id does not exist in branches master.'; END IF;
      NEW.academic_level := v_branch.academic_level; NEW.branch := v_branch.branch_name; NEW.department := v_branch.branch_name;
    ELSIF NULLIF(trim(coalesce(NEW.academic_level, '')), '') IS NOT NULL AND NULLIF(trim(coalesce(NEW.branch, '')), '') IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches
      WHERE academic_level = upper(trim(NEW.academic_level)) AND lower(trim(branch_name)) = lower(trim(NEW.branch)) LIMIT 1;
      IF NOT FOUND THEN RAISE EXCEPTION 'Branch "%" under "%" does not exist in branches master.', NEW.branch, NEW.academic_level; END IF;
      NEW.branch_id := v_branch.id; NEW.academic_level := v_branch.academic_level; NEW.branch := v_branch.branch_name; NEW.department := v_branch.branch_name;
    ELSE
      RAISE EXCEPTION 'Course Type and Branch are required for a Subject record.';
    END IF;
    IF TG_OP = 'INSERT' AND NEW.created_by IS NULL THEN NEW.created_by := auth.uid(); END IF;
  END IF;

  IF NOT public.is_semester_valid_for_course(v_sem_num, NEW.academic_level) THEN
    RAISE EXCEPTION 'Diploma courses support only Semester 1 to Semester 6. Semester % (%) is allowed only for Degree courses.', v_sem_num, NEW.academic_year;
  END IF;
  NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
  IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN RAISE EXCEPTION 'Subject status must be ACTIVE or INACTIVE.'; END IF;
  NEW.subject_type := upper(trim(coalesce(NEW.subject_type, '')));
  IF NEW.subject_type NOT IN ('THEORY', 'PRACTICAL', 'BOTH') THEN
    RAISE EXCEPTION 'Subject Type is required and must be THEORY, PRACTICAL, or BOTH.';
  END IF;
  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

-- E6. get_hod_dashboard_metrics (038 + 9-branch Group HOD + FY restriction)
CREATE OR REPLACE FUNCTION public.get_hod_dashboard_metrics(
  p_branch_id uuid DEFAULT NULL, p_academic_level text DEFAULT NULL,
  p_year text DEFAULT NULL, p_semester text DEFAULT NULL, p_class text DEFAULT NULL,
  p_date_from date DEFAULT NULL, p_date_to date DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_is_admin boolean := (SELECT public.is_admin());
  v_is_hod boolean := CASE WHEN v_is_admin THEN false ELSE (SELECT public.is_hod()) END;
  v_scope jsonb;
  v_is_group boolean := false;
  v_fy_only boolean := false;
  v_max_sem integer := NULL;
  v_allowed_ids uuid[] := NULL;
  v_branch_id uuid := p_branch_id;
  v_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_branch_name text := NULL;
  v_clean_year text := NULLIF(trim(coalesce(p_year, '')), '');
  v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_sem_num integer := NULL;
  v_clean_class text := NULLIF(lower(trim(coalesce(p_class, ''))), '');
  v_total_records bigint := 0;
  v_present_records bigint := 0;
  v_trend jsonb := '[]'::jsonb;
  v_subjects jsonb := '[]'::jsonb;
  v_students jsonb := '[]'::jsonb;
  v_student_subjects jsonb := '[]'::jsonb;
BEGIN
  IF NOT v_is_admin AND NOT v_is_hod THEN
    RAISE EXCEPTION 'Unauthorized: Active Admin or HOD required.';
  END IF;

  IF v_is_hod THEN
    v_scope := (SELECT public.current_hod_scope());
    IF v_scope IS NULL OR coalesce(v_scope->>'account_status', 'DISABLED') IN ('DISABLED', 'INACTIVE') THEN
      RAISE EXCEPTION 'Your HOD account is disabled or unassigned.';
    END IF;
    v_is_group := coalesce((v_scope->>'is_group_hod')::boolean, false);
    v_fy_only := coalesce((v_scope->>'first_year_only')::boolean, false);
    v_max_sem := NULLIF(v_scope->>'max_semester', '')::integer;

    IF v_is_group THEN
      SELECT array_agg(cb.branch_id) INTO v_allowed_ids
      FROM public.current_hod_branches() cb
      WHERE p_branch_id IS NULL OR cb.branch_id = p_branch_id;
      IF p_branch_id IS NOT NULL AND (v_allowed_ids IS NULL OR array_length(v_allowed_ids, 1) IS NULL) THEN
        RAISE EXCEPTION 'Unauthorized: selected branch is outside your assigned group.' USING ERRCODE = '42501';
      END IF;
    ELSE
      v_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
      v_level := NULLIF(upper(trim(coalesce(v_scope->>'academic_level', ''))), '');
      v_branch_name := NULLIF(trim(coalesce(v_scope->>'department', '')), '');
    END IF;
  ELSIF v_branch_id IS NOT NULL THEN
    SELECT b.academic_level, b.branch_name INTO v_level, v_branch_name FROM public.branches b WHERE b.id = v_branch_id;
  END IF;

  IF v_clean_sem IS NOT NULL THEN v_sem_num := public.parse_semester_number(v_clean_sem); END IF;

  WITH hod_scoped_sess AS (
    SELECT s.id AS session_id, s.lecture_date,
           coalesce(nullif(trim(s.subject_name), ''), 'Unspecified') AS subject_name
    FROM public.theory_attendance_sessions s
    WHERE (
      CASE WHEN v_is_group THEN
        s.branch_id = ANY(coalesce(v_allowed_ids, ARRAY[]::uuid[]))
        AND (NOT v_fy_only OR (public.parse_is_first_year(s.year) AND public.parse_semester_number(s.semester) BETWEEN 1 AND coalesce(v_max_sem, 2)))
      ELSE
        (v_branch_id IS NOT NULL AND s.branch_id = v_branch_id)
        OR (s.branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(s.branch)) = lower(trim(v_branch_name)))
            AND (v_level IS NULL OR s.academic_level IS NULL OR upper(trim(s.academic_level)) = v_level))
        OR (v_branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(s.branch)) = lower(trim(v_branch_name))))
      END
    )
      AND (v_clean_year IS NULL OR lower(trim(s.year)) = lower(v_clean_year))
      AND (v_clean_sem IS NULL OR lower(trim(s.semester)) = lower(v_clean_sem) OR (v_sem_num IS NOT NULL AND public.parse_semester_number(s.semester) = v_sem_num))
      AND (v_clean_class IS NULL OR lower(trim(s.class_name)) = v_clean_class)
      AND (p_date_from IS NULL OR s.lecture_date >= p_date_from)
      AND (p_date_to IS NULL OR s.lecture_date <= p_date_to)
  ),
  scoped_stu AS (
    SELECT st.id FROM public.students st
    WHERE (
      CASE WHEN v_is_group THEN
        st.branch_id = ANY(coalesce(v_allowed_ids, ARRAY[]::uuid[]))
        AND (NOT v_fy_only OR (public.parse_is_first_year(st.year) AND public.parse_semester_number(st.semester) BETWEEN 1 AND coalesce(v_max_sem, 2)))
      ELSE
        (v_branch_id IS NOT NULL AND st.branch_id = v_branch_id)
        OR (st.branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(st.branch)) = lower(trim(v_branch_name)))
            AND (v_level IS NULL OR st.academic_level IS NULL OR upper(trim(st.academic_level)) = v_level))
        OR (v_branch_id IS NULL AND (v_branch_name IS NULL OR lower(trim(st.branch)) = lower(trim(v_branch_name))))
      END
    )
      AND (v_clean_year IS NULL OR lower(trim(st.year)) = lower(v_clean_year))
      AND (v_clean_sem IS NULL OR lower(trim(st.semester)) = lower(v_clean_sem) OR (v_sem_num IS NOT NULL AND public.parse_semester_number(st.semester) = v_sem_num))
      AND (v_clean_class IS NULL OR lower(trim(st.class_name)) = v_clean_class)
  ),
  raw_rec AS (
    SELECT r.session_id, r.student_id, r.status, ss.lecture_date, ss.subject_name
    FROM public.theory_attendance_records r
    JOIN hod_scoped_sess ss ON ss.session_id = r.session_id
    JOIN scoped_stu st ON st.id = r.student_id
  )
  SELECT
    (SELECT count(*) FROM raw_rec),
    (SELECT count(*) FROM raw_rec WHERE status = 'PRESENT'),
    (SELECT coalesce(jsonb_agg(row_t ORDER BY (row_t->>'date') ASC), '[]'::jsonb)
     FROM (SELECT jsonb_build_object('date', lecture_date::text, 'sessions_count', count(DISTINCT session_id),
             'present_count', count(*) FILTER (WHERE status = 'PRESENT'), 'total_count', count(*)) AS row_t
           FROM raw_rec GROUP BY lecture_date ORDER BY lecture_date DESC LIMIT 12) td),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('subject_name', subject_name,
             'present_count', count(*) FILTER (WHERE status = 'PRESENT'), 'total_count', count(*))), '[]'::jsonb)
     FROM raw_rec GROUP BY lower(trim(subject_name)), subject_name),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('student_id', student_id,
             'present_count', count(*) FILTER (WHERE status = 'PRESENT'), 'total_count', count(*))), '[]'::jsonb)
     FROM raw_rec GROUP BY student_id),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('student_id', student_id, 'subject_name', subject_name,
             'latest_date', max(lecture_date)::text, 'present_count', count(*) FILTER (WHERE status = 'PRESENT'),
             'total_count', count(*))), '[]'::jsonb)
     FROM raw_rec GROUP BY student_id, lower(trim(subject_name)), subject_name)
  INTO v_total_records, v_present_records, v_trend, v_subjects, v_students, v_student_subjects;

  RETURN jsonb_build_object(
    'total_marked_records', v_total_records,
    'total_present_records', v_present_records,
    'attendance_pct', CASE WHEN v_total_records > 0 THEN round((v_present_records::numeric / v_total_records::numeric) * 100.0, 1) ELSE NULL END,
    'trend_points', coalesce(v_trend, '[]'::jsonb),
    'subject_counts', coalesce(v_subjects, '[]'::jsonb),
    'student_counts', coalesce(v_students, '[]'::jsonb),
    'student_subject_counts', coalesce(v_student_subjects, '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_hod_dashboard_metrics(uuid, text, text, text, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_hod_dashboard_metrics(uuid, text, text, text, text, date, date) TO authenticated;

-- E7. admin_get_branch_dependencies (020 + exclude active Group HODs from DIP-DESH)
CREATE OR REPLACE FUNCTION public.admin_get_branch_dependencies(p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_branch public.branches%rowtype;
  v_hods integer := 0; v_faculty integer := 0; v_students integer := 0; v_subjects integer := 0;
  v_timetables integer := 0; v_sessions integer := 0; v_practicals integer := 0; v_allocations integer := 0;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Only active administrators can inspect branch dependencies.'; END IF;
  SELECT * INTO v_branch FROM public.branches WHERE id = p_branch_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Branch not found.'; END IF;

  SELECT count(*) INTO v_hods FROM public.hods h
  WHERE (
    h.branch_id = p_branch_id
    OR (h.branch_id IS NULL
        AND lower(trim(coalesce(h.department, ''))) = lower(trim(v_branch.branch_name))
        AND (h.academic_level IS NULL OR h.academic_level = v_branch.academic_level)
        AND NOT EXISTS (SELECT 1 FROM public.hod_department_groups hdg WHERE hdg.hod_id = h.id AND hdg.is_active = true))
  );
  SELECT count(*) INTO v_faculty FROM public.faculty WHERE branch_id = p_branch_id OR (branch_id IS NULL AND lower(trim(coalesce(department, ''))) = lower(trim(v_branch.branch_name)) AND (academic_level IS NULL OR academic_level = v_branch.academic_level));
  SELECT count(*) INTO v_students FROM public.students WHERE branch_id = p_branch_id OR (branch_id IS NULL AND lower(trim(branch)) = lower(trim(v_branch.branch_name)) AND (academic_level IS NULL OR academic_level = v_branch.academic_level));
  SELECT count(*) INTO v_timetables FROM public.timetables WHERE branch_id = p_branch_id OR (branch_id IS NULL AND lower(trim(branch)) = lower(trim(v_branch.branch_name)) AND (academic_level IS NULL OR academic_level = v_branch.academic_level));
  SELECT count(*) INTO v_allocations FROM public.subject_allocations WHERE branch_id = p_branch_id OR (branch_id IS NULL AND lower(trim(branch)) = lower(trim(v_branch.branch_name)) AND (academic_level IS NULL OR academic_level = v_branch.academic_level));
  SELECT count(*) INTO v_sessions FROM public.theory_attendance_sessions WHERE branch_id = p_branch_id OR (branch_id IS NULL AND lower(trim(branch)) = lower(trim(v_branch.branch_name)) AND (academic_level IS NULL OR academic_level = v_branch.academic_level));
  SELECT count(*) INTO v_practicals FROM public.practicals WHERE branch_id = p_branch_id OR (branch_id IS NULL AND lower(trim(branch)) = lower(trim(v_branch.branch_name)) AND (academic_level IS NULL OR academic_level = v_branch.academic_level));
  IF to_regclass('public.class_subjects') IS NOT NULL THEN
    EXECUTE 'select count(*) from public.class_subjects where lower(trim(branch)) = lower(trim($1))' INTO v_subjects USING v_branch.branch_name;
  END IF;

  RETURN jsonb_build_object('hods', v_hods, 'faculty', v_faculty, 'students', v_students, 'subjects', v_subjects,
    'timetables', v_timetables, 'subject_allocations', v_allocations, 'theory_sessions', v_sessions, 'practicals', v_practicals,
    'has_dependencies', (v_hods + v_faculty + v_students + v_subjects + v_timetables + v_allocations + v_sessions + v_practicals) > 0);
END;
$$;

-- E8. get_student_credential_statuses & student_reissue_credential_fallback (029 + year check)
CREATE OR REPLACE FUNCTION public.get_student_credential_statuses(p_student_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  student_id uuid, student_code text, user_id uuid, credential_issued_at timestamp with time zone,
  recovery_version integer, must_change_password boolean, account_status text, last_login_at timestamp with time zone
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.student_code, s.user_id, s.credential_issued_at, s.recovery_version,
         COALESCE(p.must_change_password, false), COALESCE(p.account_status, s.status, 'ACTIVE'), p.last_login_at
  FROM public.students s LEFT JOIN public.profiles p ON p.id = s.user_id
  WHERE public.is_account_active()
    AND (p_student_ids IS NULL OR s.id = ANY(p_student_ids))
    AND (public.is_admin() OR (public.is_hod() AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, false)));
$$;

CREATE OR REPLACE FUNCTION public.student_reissue_credential_fallback(p_student_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, auth AS $$
DECLARE
  v_stu public.students%rowtype;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
  v_temp_pw text; v_enc_pw text; v_salt_hex text; v_rec_hash text;
  v_user_id uuid; v_code text; v_auth_email text; v_next_ver integer; v_level text;
BEGIN
  IF NOT public.is_account_active() OR (NOT v_is_admin AND NOT v_is_hod) THEN
    RAISE EXCEPTION 'Only active Administrators or HODs can issue student credentials.';
  END IF;
  SELECT * INTO v_stu FROM public.students WHERE id = p_student_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Student record not found.'; END IF;
  IF NOT v_is_admin AND NOT public.hod_matches_branch_year_semester_scope(
    v_stu.branch, v_stu.branch_id, v_stu.academic_level, v_stu.year, v_stu.semester, false, false
  ) THEN
    RAISE EXCEPTION 'Unauthorized: student belongs to another Course Type, Branch, or Academic Year.';
  END IF;

  v_level := NULLIF(upper(trim(coalesce(v_stu.academic_level, ''))), '');
  IF v_stu.branch_id IS NOT NULL THEN
    SELECT academic_level INTO v_level FROM public.branches WHERE id = v_stu.branch_id;
  END IF;
  v_level := coalesce(v_level, 'DIPLOMA');

  v_temp_pw := public.generate_strong_temp_password();
  v_enc_pw := extensions.crypt(v_temp_pw, extensions.gen_salt('bf'));
  v_salt_hex := encode(extensions.gen_random_bytes(16), 'hex');
  v_rec_hash := extensions.crypt(v_temp_pw, extensions.gen_salt('bf', 10));
  v_code := coalesce(nullif(upper(trim(v_stu.student_code)), ''), public.generate_next_student_code(v_level));
  v_auth_email := coalesce(nullif(lower(trim(v_stu.auth_email)), ''), lower(v_code) || '@student.amrit.edu.in');
  v_next_ver := coalesce(v_stu.recovery_version, 0) + 1;

  IF v_stu.user_id IS NULL THEN
    v_user_id := gen_random_uuid();
    INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
    VALUES ('00000000-0000-0000-0000-000000000000', v_user_id, 'authenticated', 'authenticated', v_auth_email, v_enc_pw, timezone('utc'::text, now()), '{"provider":"email","providers":["email"],"trusted_role":"STUDENT"}'::jsonb, jsonb_build_object('role', 'STUDENT', 'name', v_stu.name, 'student_code', v_code, 'must_change_password', true), '', '', '', '', timezone('utc'::text, now()), timezone('utc'::text, now()));
    INSERT INTO auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
    VALUES (v_user_id, v_user_id, jsonb_build_object('sub', v_user_id, 'email', v_auth_email), 'email', v_user_id::text, timezone('utc'::text, now()), timezone('utc'::text, now()), timezone('utc'::text, now()))
    ON CONFLICT (provider, provider_id) DO NOTHING;
  ELSE
    v_user_id := v_stu.user_id;
    UPDATE auth.users SET encrypted_password = v_enc_pw, email_confirmed_at = coalesce(email_confirmed_at, timezone('utc'::text, now())),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'STUDENT', 'student_code', v_code, 'must_change_password', true),
      updated_at = timezone('utc'::text, now()) WHERE id = v_user_id;
    BEGIN DELETE FROM auth.sessions WHERE user_id = v_user_id; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;

  INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
  VALUES (v_user_id, v_auth_email, 'STUDENT', 'ACTIVE', true)
  ON CONFLICT (id) DO UPDATE SET role = 'STUDENT', account_status = 'ACTIVE', must_change_password = true;

  UPDATE public.students SET student_code = v_code, user_id = v_user_id, auth_email = v_auth_email,
    credential_issued_at = timezone('utc'::text, now()), credential_issued_by = auth.uid(), recovery_version = v_next_ver
  WHERE id = v_stu.id;

  INSERT INTO public.student_auth_recovery (student_id, user_id, recovery_salt, recovery_hash, recovery_algo, recovery_version, issued_by)
  VALUES (v_stu.id, v_user_id, v_salt_hex, v_rec_hash, 'bcrypt_bf10', v_next_ver, auth.uid())
  ON CONFLICT (student_id) DO UPDATE SET user_id = EXCLUDED.user_id, recovery_salt = EXCLUDED.recovery_salt,
    recovery_hash = EXCLUDED.recovery_hash, recovery_algo = EXCLUDED.recovery_algo, recovery_version = EXCLUDED.recovery_version,
    reset_token_hash = NULL, reset_token_expires_at = NULL, issued_by = EXCLUDED.issued_by, updated_at = timezone('utc'::text, now());

  RETURN jsonb_build_object('student_id', v_stu.id, 'student_code', v_code, 'roll_no', v_stu.roll_no, 'name', v_stu.name,
    'branch', v_stu.branch, 'class_name', v_stu.class_name, 'year', v_stu.year, 'semester', v_stu.semester,
    'recovery_version', v_next_ver, 'temporary_password', v_temp_pw);
END;
$$;

-- Hardened student_import_batch_fallback (UUID check, aliases, trusted_role, legacy dup check, safe error msg)
CREATE OR REPLACE FUNCTION public.student_import_batch_fallback(p_course_type text, p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions, auth AS $$
DECLARE
  v_level text := upper(trim(coalesce(p_course_type, '')));
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
  v_scope jsonb;
  v_is_group_hod boolean := false;
  v_fy_only boolean := false;
  v_max_sem integer := NULL;
  v_hod_level text;
  v_hod_branch_id uuid;
  v_allowed_branch_ids uuid[] := NULL;
  v_row jsonb;
  v_roll text; v_name text; v_email text; v_branch_raw text; v_branch_norm text; v_row_branch_id_raw text; v_row_branch_id uuid;
  v_class text; v_sem_raw text; v_sem_num integer;
  v_sem_row public.semesters%rowtype;
  v_branch_row public.branches%rowtype;
  v_existing_id uuid; v_stu_id uuid; v_user_id uuid;
  v_student_code text; v_auth_email text; v_temp_pw text;
  v_enc_pw text; v_salt_hex text; v_rec_hash text;
  v_issued jsonb := '[]'::jsonb; v_results jsonb := '[]'::jsonb;
  v_imported integer := 0; v_skipped integer := 0; v_failed integer := 0;
  v_level_count integer := 0;
BEGIN
  IF NOT public.is_account_active() OR (NOT v_is_admin AND NOT v_is_hod) THEN
    RAISE EXCEPTION 'Only active Administrators or HODs can import student accounts.';
  END IF;
  IF v_level NOT IN ('DIPLOMA', 'DEGREE') THEN RAISE EXCEPTION 'Course Type must be DIPLOMA or DEGREE.'; END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN RAISE EXCEPTION 'Rows array payload is required.'; END IF;
  IF jsonb_array_length(p_rows) > 100 THEN RAISE EXCEPTION 'Batch size exceeds 100 rows limit.'; END IF;

  IF NOT v_is_admin THEN
    v_scope := public.current_hod_scope();
    v_is_group_hod := coalesce((v_scope->>'is_group_hod')::boolean, false);
    v_fy_only := coalesce((v_scope->>'first_year_only')::boolean, false);
    v_max_sem := NULLIF(v_scope->>'max_semester', '')::integer;
    IF v_is_group_hod THEN
      SELECT array_agg(cb.branch_id) INTO v_allowed_branch_ids
      FROM public.current_hod_branches() cb WHERE cb.academic_level = v_level;
      IF v_allowed_branch_ids IS NULL OR array_length(v_allowed_branch_ids, 1) IS NULL THEN
        RAISE EXCEPTION 'Your HOD group has no active % branches assigned.', v_level;
      END IF;
    ELSE
      v_hod_level := upper(trim(coalesce(v_scope->>'academic_level', '')));
      v_hod_branch_id := NULLIF(v_scope->>'branch_id', '')::uuid;
      IF v_hod_level = '' OR v_hod_branch_id IS NULL THEN
        RAISE EXCEPTION 'Your HOD account is missing Course Type or Branch assignment.';
      END IF;
      IF v_hod_level <> v_level THEN
        RAISE EXCEPTION 'HOD restricted to % courses. Cannot import % workbook.', v_hod_level, v_level;
      END IF;
    END IF;
  END IF;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    BEGIN
      v_roll := trim(coalesce(v_row->>'roll_no', ''));
      v_name := trim(coalesce(v_row->>'name', ''));
      v_email := NULLIF(lower(trim(coalesce(v_row->>'email', ''))), '');
      v_branch_raw := trim(coalesce(v_row->>'branch_name', v_row->>'branch', ''));
      v_branch_norm := CASE lower(v_branch_raw)
        WHEN 'comp' THEN 'computer' WHEN 'co' THEN 'computer' WHEN 'cse' THEN 'computer'
        WHEN 'civil' THEN 'civil' WHEN 'ce' THEN 'civil'
        WHEN 'mech' THEN 'mechanical' WHEN 'me' THEN 'mechanical'
        WHEN 'if' THEN 'if' WHEN 'aiml' THEN 'aiml' WHEN 'ai&ml' THEN 'aiml'
        WHEN 'cs-iot' THEN 'cs-iot' WHEN 'csiot' THEN 'cs-iot' WHEN 'extc' THEN 'extc' WHEN 'desh' THEN 'desh'
        ELSE lower(v_branch_raw)
      END;
      v_row_branch_id_raw := NULLIF(trim(coalesce(v_row->>'branch_id', '')), '');
      v_row_branch_id := NULL;
      v_class := trim(coalesce(v_row->>'class_name', ''));
      v_sem_raw := trim(coalesce(v_row->>'semester', ''));

      IF v_roll = '' OR v_name = '' OR (v_branch_raw = '' AND v_row_branch_id_raw IS NULL) OR v_class = '' OR v_sem_raw = '' THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', 'Missing required fields.'));
        CONTINUE;
      END IF;

      IF v_row_branch_id_raw IS NOT NULL THEN
        IF v_row_branch_id_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          v_failed := v_failed + 1;
          v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', 'Invalid branch_id UUID format.'));
          CONTINUE;
        END IF;
        v_row_branch_id := v_row_branch_id_raw::uuid;
        -- Strict: never fall back to branch_name when explicit branch_id is invalid or wrong-wing
        SELECT * INTO v_branch_row FROM public.branches b
        WHERE b.id = v_row_branch_id AND b.academic_level = v_level AND b.status = 'ACTIVE' LIMIT 1;
      ELSE
        SELECT * INTO v_branch_row FROM public.branches b
        WHERE b.academic_level = v_level AND b.status = 'ACTIVE'
          AND (lower(trim(b.branch_name)) = v_branch_norm OR upper(trim(b.branch_code)) = upper(trim(v_branch_raw)))
        LIMIT 1;
      END IF;

      IF NOT FOUND THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_raw, 'status', 'FAILED', 'reason', format('Branch "%s" does not belong to %s or is inactive.', coalesce(v_row_branch_id_raw, v_branch_raw), v_level)));
        CONTINUE;
      END IF;

      IF NOT v_is_admin THEN
        IF v_is_group_hod AND NOT (v_branch_row.id = ANY(v_allowed_branch_ids)) THEN
          v_failed := v_failed + 1;
          v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'status', 'FAILED', 'reason', format('Unauthorized branch "%s" for DESH group HOD.', v_branch_row.branch_name)));
          CONTINUE;
        ELSIF NOT v_is_group_hod AND v_branch_row.id <> v_hod_branch_id THEN
          v_failed := v_failed + 1;
          v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'status', 'FAILED', 'reason', format('Unauthorized branch "%s" for your HOD scope.', v_branch_row.branch_name)));
          CONTINUE;
        END IF;
      END IF;

      v_sem_num := public.parse_semester_number(v_sem_raw);
      IF v_sem_num IS NULL OR NOT public.is_semester_valid_for_course(v_sem_num, v_level) THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'status', 'FAILED', 'reason', format('Invalid semester "%s" for %s.', v_sem_raw, v_level)));
        CONTINUE;
      END IF;
      IF NOT v_is_admin AND v_fy_only AND v_sem_num > coalesce(v_max_sem, 2) THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'status', 'FAILED', 'reason', format('DESH Group HOD can import First Year (Sem 1-%s) students only.', coalesce(v_max_sem, 2))));
        CONTINUE;
      END IF;

      SELECT * INTO v_sem_row FROM public.semesters WHERE semester_number = v_sem_num AND status = 'ACTIVE' LIMIT 1;
      IF NOT FOUND THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', format('Semester %s inactive.', v_sem_num)));
        CONTINUE;
      END IF;

      SELECT count(DISTINCT academic_level) INTO v_level_count FROM public.branches WHERE lower(trim(branch_name)) = lower(trim(v_branch_row.branch_name));

      SELECT s.id INTO v_existing_id FROM public.students s
      WHERE upper(trim(s.roll_no)) = upper(v_roll)
        AND s.semester = v_sem_row.semester_code
        AND (
          s.branch_id = v_branch_row.id
          OR (
            s.branch_id IS NULL
            AND lower(trim(s.branch)) = lower(trim(v_branch_row.branch_name))
            AND (upper(trim(coalesce(s.academic_level, ''))) = v_level OR (s.academic_level IS NULL AND v_level_count = 1))
          )
        )
      LIMIT 1;

      IF v_existing_id IS NOT NULL THEN
        v_skipped := v_skipped + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_row.branch_name, 'class_name', v_class, 'semester', v_sem_row.semester_code, 'status', 'SKIPPED', 'reason', 'Student already exists in this Course, Branch & Semester.'));
        CONTINUE;
      END IF;

      v_student_code := public.generate_next_student_code(v_level);
      v_auth_email := lower(v_student_code) || '@student.amrit.edu.in';
      v_temp_pw := public.generate_strong_temp_password();
      v_enc_pw := extensions.crypt(v_temp_pw, extensions.gen_salt('bf'));
      v_salt_hex := encode(extensions.gen_random_bytes(16), 'hex');
      v_rec_hash := extensions.crypt(v_temp_pw, extensions.gen_salt('bf', 10));
      v_user_id := gen_random_uuid();

      INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
      VALUES ('00000000-0000-0000-0000-000000000000', v_user_id, 'authenticated', 'authenticated', v_auth_email, v_enc_pw, timezone('utc'::text, now()), '{"provider":"email","providers":["email"],"trusted_role":"STUDENT"}'::jsonb, jsonb_build_object('role', 'STUDENT', 'name', v_name, 'student_code', v_student_code, 'must_change_password', true), '', '', '', '', timezone('utc'::text, now()), timezone('utc'::text, now()));

      INSERT INTO auth.identities (id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at)
      VALUES (v_user_id, v_user_id, jsonb_build_object('sub', v_user_id, 'email', v_auth_email), 'email', v_user_id::text, timezone('utc'::text, now()), timezone('utc'::text, now()), timezone('utc'::text, now()))
      ON CONFLICT (provider, provider_id) DO NOTHING;

      INSERT INTO public.profiles (id, email, role, account_status, must_change_password)
      VALUES (v_user_id, v_auth_email, 'STUDENT', 'ACTIVE', true)
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, role = 'STUDENT', account_status = 'ACTIVE', must_change_password = true;

      INSERT INTO public.students (roll_no, name, email, year, branch, branch_id, academic_level, semester, semester_id, class_name, student_code, user_id, auth_email, credential_issued_at, credential_issued_by, recovery_version, status)
      VALUES (v_roll, v_name, v_email, v_sem_row.academic_year, v_branch_row.branch_name, v_branch_row.id, v_level, v_sem_row.semester_code, v_sem_row.id, v_class, v_student_code, v_user_id, v_auth_email, timezone('utc'::text, now()), auth.uid(), 1, 'ACTIVE')
      RETURNING id INTO v_stu_id;

      INSERT INTO public.student_auth_recovery (student_id, user_id, recovery_salt, recovery_hash, recovery_algo, recovery_version, issued_by)
      VALUES (v_stu_id, v_user_id, v_salt_hex, v_rec_hash, 'bcrypt_bf10', 1, auth.uid());

      v_imported := v_imported + 1;
      v_issued := v_issued || jsonb_build_array(jsonb_build_object('student_id', v_stu_id, 'student_code', v_student_code, 'roll_no', v_roll, 'name', v_name, 'email', v_email, 'academic_level', v_level, 'branch', v_branch_row.branch_name, 'class_name', v_class, 'year', v_sem_row.academic_year, 'semester', v_sem_row.semester_code, 'temporary_password', v_temp_pw));
      v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'student_code', v_student_code, 'branch', v_branch_row.branch_name, 'class_name', v_class, 'semester', v_sem_row.semester_code, 'status', 'IMPORTED'));
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', 'Student import row failed validation or persistence.'));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object('total', jsonb_array_length(p_rows), 'imported', v_imported, 'skipped', v_skipped, 'failed', v_failed),
    'issuedCredentials', v_issued, 'results', v_results
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. RLS Policy Upgrades (NO storage.objects; NO broad SELECT drops yet)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.faculty_defaulters;
CREATE POLICY "active_account_only_restrictive" ON public.faculty_defaulters
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "theory_records_hod_branch" ON public.theory_attendance_records;
CREATE POLICY "theory_records_hod_branch" ON public.theory_attendance_records
  FOR ALL TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.theory_attendance_sessions s
    WHERE s.id = theory_attendance_records.session_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, false)
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.theory_attendance_sessions s
    WHERE s.id = theory_attendance_records.session_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, true)
  ));

DROP POLICY IF EXISTS "hod_branch_practical_attendance" ON public.practical_attendance;
CREATE POLICY "hod_branch_practical_attendance" ON public.practical_attendance
  FOR ALL TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.practicals p
    WHERE p.id = practical_attendance.practical_id
      AND public.hod_matches_branch_year_semester_scope(p.branch, p.branch_id, p.academic_level, p.year, p.semester, false, false)
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.practicals p
    WHERE p.id = practical_attendance.practical_id
      AND public.hod_matches_branch_year_semester_scope(p.branch, p.branch_id, p.academic_level, p.year, p.semester, false, true)
  ));

DROP POLICY IF EXISTS "hod_branch_practical_submissions" ON public.practical_submissions;
CREATE POLICY "hod_branch_practical_submissions" ON public.practical_submissions
  FOR ALL TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.practicals p
    WHERE p.id = practical_submissions.practical_id
      AND public.hod_matches_branch_year_semester_scope(p.branch, p.branch_id, p.academic_level, p.year, p.semester, false, false)
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.practicals p
    WHERE p.id = practical_submissions.practical_id
      AND public.hod_matches_branch_year_semester_scope(p.branch, p.branch_id, p.academic_level, p.year, p.semester, false, true)
  ));

DROP POLICY IF EXISTS "hod_select_branch_correction_requests" ON public.attendance_correction_requests;
CREATE POLICY "hod_select_branch_correction_requests" ON public.attendance_correction_requests
  FOR SELECT TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.theory_attendance_sessions s
    WHERE s.id = attendance_correction_requests.session_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, false)
  ));

DROP POLICY IF EXISTS "hod_update_branch_correction_requests" ON public.attendance_correction_requests;
CREATE POLICY "hod_update_branch_correction_requests" ON public.attendance_correction_requests
  FOR UPDATE TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.theory_attendance_sessions s
    WHERE s.id = attendance_correction_requests.session_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, false)
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.theory_attendance_sessions s
    WHERE s.id = attendance_correction_requests.session_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, false)
  ));

DROP POLICY IF EXISTS "hod_branch_assignment_submissions" ON public.assignment_submissions;
CREATE POLICY "hod_branch_assignment_submissions" ON public.assignment_submissions
  FOR ALL TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.id = assignment_submissions.assignment_id
      AND public.hod_matches_branch_year_semester_scope(a.branch, a.branch_id, a.academic_level, a.year, a.semester, false, false)
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.id = assignment_submissions.assignment_id
      AND public.hod_matches_branch_year_semester_scope(a.branch, a.branch_id, a.academic_level, a.year, a.semester, false, true)
  ));

DROP POLICY IF EXISTS "hod_branch_course_files" ON public.course_files;
CREATE POLICY "hod_branch_course_files" ON public.course_files
  FOR ALL TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.faculty f
    WHERE f.id = course_files.faculty_id
      AND (public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
           OR public.faculty_assigned_to_hod_branch(f.id))
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.faculty f
    WHERE f.id = course_files.faculty_id
      AND (public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
           OR public.faculty_assigned_to_hod_branch(f.id))
  ));

DROP POLICY IF EXISTS "hod_branch_defaulter_activities" ON public.defaulter_activities;
CREATE POLICY "hod_branch_defaulter_activities" ON public.defaulter_activities
  FOR ALL TO authenticated
  USING (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = defaulter_activities.student_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, false)
  ))
  WITH CHECK (public.is_hod() AND EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = defaulter_activities.student_id
      AND public.hod_matches_branch_year_semester_scope(s.branch, s.branch_id, s.academic_level, s.year, s.semester, false, true)
  ));

DROP POLICY IF EXISTS "hod_branch_timetables" ON public.timetables;
CREATE POLICY "hod_branch_timetables" ON public.timetables
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.is_admin() OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "theory_sessions_hod_branch" ON public.theory_attendance_sessions;
CREATE POLICY "theory_sessions_hod_branch" ON public.theory_attendance_sessions
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_practicals" ON public.practicals;
CREATE POLICY "hod_branch_practicals" ON public.practicals
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.is_admin() OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_assignments" ON public.assignments;
CREATE POLICY "hod_branch_assignments" ON public.assignments
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_notes" ON public.notes;
CREATE POLICY "hod_branch_notes" ON public.notes
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_subjects" ON public.subjects;
CREATE POLICY "hod_branch_subjects" ON public.subjects
  FOR ALL TO authenticated
  USING (public.is_hod() AND public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, academic_year, semester, false, false))
  WITH CHECK (public.is_hod() AND public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, academic_year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_announcements" ON public.announcements;
CREATE POLICY "hod_branch_announcements" ON public.announcements
  FOR ALL TO authenticated
  USING (public.is_admin() OR (public.is_hod() AND ((branch IS NULL AND NOT public.is_hod_group_hod()) OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, true, false))))
  WITH CHECK (public.is_admin() OR (public.is_hod() AND ((branch IS NULL AND NOT public.is_hod_group_hod()) OR public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, true, true))));

DROP POLICY IF EXISTS "faculty_adjustments_select_scoped" ON public.faculty_adjustments;
CREATE POLICY "faculty_adjustments_select_scoped" ON public.faculty_adjustments
  FOR SELECT TO authenticated
  USING (
    public.is_admin() OR public.is_timetable_coordinator()
    OR (public.is_hod() AND EXISTS (
      SELECT 1 FROM public.timetables t
      WHERE t.id = faculty_adjustments.timetable_id
        AND public.hod_matches_branch_year_semester_scope(
          t.branch, COALESCE(faculty_adjustments.branch_id, t.branch_id),
          COALESCE(faculty_adjustments.academic_level, t.academic_level), t.year, t.semester, false, false)
    ))
    OR (public.is_faculty() AND (original_faculty_id = public.current_faculty_id() OR replacement_faculty_id = public.current_faculty_id()))
  );

DROP POLICY IF EXISTS "prac_completions_select_scoped" ON public.practical_lecture_completions;
CREATE POLICY "prac_completions_select_scoped" ON public.practical_lecture_completions
  FOR SELECT TO authenticated
  USING (
    public.is_admin() OR public.is_timetable_coordinator()
    OR (public.is_hod() AND EXISTS (
      SELECT 1 FROM public.timetables t
      WHERE t.id = practical_lecture_completions.timetable_id
        AND public.hod_matches_branch_year_semester_scope(
          t.branch, COALESCE(practical_lecture_completions.branch_id, t.branch_id),
          COALESCE(practical_lecture_completions.academic_level, t.academic_level), t.year, t.semester, false, false)
    ))
    OR (public.is_faculty() AND (conducted_by_faculty_id = public.current_faculty_id() OR original_faculty_id = public.current_faculty_id()))
  );

DROP POLICY IF EXISTS "prac_defaulters_select_scoped" ON public.practical_compliance_defaulters;
CREATE POLICY "prac_defaulters_select_scoped" ON public.practical_compliance_defaulters
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (public.is_hod() AND EXISTS (
      SELECT 1 FROM public.timetables t
      WHERE t.id = practical_compliance_defaulters.timetable_id
        AND public.hod_matches_branch_year_semester_scope(
          t.branch, COALESCE(practical_compliance_defaulters.branch_id, t.branch_id),
          COALESCE(practical_compliance_defaulters.academic_level, t.academic_level), t.year, t.semester, false, false)
    ))
    OR (public.is_faculty() AND responsible_faculty_id = public.current_faculty_id())
  );

NOTIFY pgrst, 'reload schema';

COMMIT;

-- VERIFICATION (read-only after approval/apply):
-- SELECT count(*) FROM public.department_group_branches dgb
-- JOIN public.department_groups dg ON dg.id = dgb.group_id WHERE upper(dg.group_code) = 'DESH'; -- Expected: 9
-- SELECT proargnames FROM pg_proc WHERE proname = 'hod_remove_faculty_from_my_branch';
-- SELECT proname FROM pg_proc WHERE proname IN ('get_hod_dashboard_metrics', 'sync_subject_master_before_write', 'hod_inspect_or_assign_existing_faculty', 'hod_reset_staff_password_rpc', 'review_attendance_correction', 'hod_reassign_subject_allocation', 'admin_get_branch_dependencies', 'student_reissue_credential_fallback');
--
-- ROLLBACK NOTES:
-- Restore snapshotted pg_get_functiondef / pg_policies before dropping suspended_with_hod
-- (only drop suspended_with_hod if SELECT count(*) FROM public.hod_department_groups WHERE suspended_with_hod = true equals 0).
