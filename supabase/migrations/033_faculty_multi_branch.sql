-- ============================================================================
-- E-INSTITUTE: FACULTY MULTI-BRANCH ASSIGNMENT ARCHITECTURE
-- Migration: 033_faculty_multi_branch.sql
-- Date: 2026-12-15
-- Description:
--   1. Creates normalized junction table `public.faculty_branches` allowing ONE
--      Faculty auth/profile/faculty identity to be assigned to multiple Diploma
--      and/or Degree branches without duplicating login credentials.
--   2. Preserves all existing `public.faculty`, `public.profiles`, and `auth.users`
--      rows and global email uniqueness; idempotently backfills existing branch
--      assignments as `is_primary = true`.
--   3. Preserves strict HOD branch isolation & strengthens multi-branch deletion
--      protection so one HOD cannot globally delete or break a Faculty shared
--      across multiple branches.
--   4. Updates subject allocation validation triggers & RLS policies across
--      `faculty`, `students`, `subject_allocations`, `seating_allocations`, and
--      `faculty_defaulters` to honor `public.faculty_branches`.
--   5. Adds atomic RPCs `public.admin_assign_faculty_branches(...)` and
--      `public.hod_remove_faculty_from_my_branch(...)`.
-- ============================================================================

BEGIN;

-- 1. Junction Table: Faculty <-> Branches (N:M)
CREATE TABLE IF NOT EXISTS public.faculty_branches (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  academic_level text NOT NULL CHECK (academic_level IN ('DIPLOMA', 'DEGREE')),
  department text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  assigned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT unique_faculty_branch_pair UNIQUE (faculty_id, branch_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS unique_primary_branch_per_faculty
  ON public.faculty_branches (faculty_id)
  WHERE is_primary = true AND status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_faculty_branches_faculty_active
  ON public.faculty_branches (faculty_id, status);

CREATE INDEX IF NOT EXISTS idx_faculty_branches_branch_active
  ON public.faculty_branches (branch_id, academic_level, status);

DROP TRIGGER IF EXISTS trg_faculty_branches_updated_at ON public.faculty_branches;
CREATE TRIGGER trg_faculty_branches_updated_at
  BEFORE UPDATE ON public.faculty_branches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.faculty_branches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.faculty_branches;
CREATE POLICY "active_account_only_restrictive" ON public.faculty_branches
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_account_active())
  WITH CHECK (public.is_account_active());

-- 2. Non-destructive Backfill of Existing Faculty Rows (FACULTY role only)
-- Case A: faculty row already has branch_id
INSERT INTO public.faculty_branches (
  faculty_id, branch_id, academic_level, department, is_primary, status
)
SELECT
  f.id,
  b.id,
  b.academic_level,
  b.branch_name,
  true,
  'ACTIVE'
FROM public.faculty f
JOIN public.branches b ON b.id = f.branch_id
LEFT JOIN public.profiles p ON p.id = f.id
WHERE COALESCE(upper(trim(p.role)), 'FACULTY') = 'FACULTY'
ON CONFLICT (faculty_id, branch_id) DO NOTHING;

-- Case B: legacy faculty row has academic_level + matching department name without branch_id
INSERT INTO public.faculty_branches (
  faculty_id, branch_id, academic_level, department, is_primary, status
)
SELECT
  f.id,
  b.id,
  b.academic_level,
  b.branch_name,
  NOT EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = f.id AND fb.is_primary = true AND fb.status = 'ACTIVE'
  ),
  'ACTIVE'
FROM public.faculty f
JOIN public.branches b
  ON f.branch_id IS NULL
 AND f.academic_level IS NOT NULL
 AND upper(trim(f.academic_level)) = b.academic_level
 AND lower(trim(coalesce(f.department, ''))) = lower(trim(b.branch_name))
LEFT JOIN public.profiles p ON p.id = f.id
WHERE COALESCE(upper(trim(p.role)), 'FACULTY') = 'FACULTY'
ON CONFLICT (faculty_id, branch_id) DO NOTHING;

-- Case C: legacy faculty row with unambiguous unique branch name (e.g. IF, DESH, CS-IOT, EXTC)
WITH single_branches AS (
  SELECT b1.id, b1.academic_level, b1.branch_name
  FROM public.branches b1
  WHERE (
    SELECT count(*) FROM public.branches b2
    WHERE lower(trim(b2.branch_name)) = lower(trim(b1.branch_name))
  ) = 1
)
INSERT INTO public.faculty_branches (
  faculty_id, branch_id, academic_level, department, is_primary, status
)
SELECT
  f.id,
  sb.id,
  sb.academic_level,
  sb.branch_name,
  NOT EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = f.id AND fb.is_primary = true AND fb.status = 'ACTIVE'
  ),
  'ACTIVE'
FROM public.faculty f
JOIN single_branches sb
  ON f.branch_id IS NULL
 AND f.academic_level IS NULL
 AND lower(trim(coalesce(f.department, ''))) = lower(trim(sb.branch_name))
LEFT JOIN public.profiles p ON p.id = f.id
WHERE COALESCE(upper(trim(p.role)), 'FACULTY') = 'FACULTY'
ON CONFLICT (faculty_id, branch_id) DO NOTHING;

-- 3. SECURITY DEFINER Branch Membership Helpers
CREATE OR REPLACE FUNCTION public.faculty_assigned_to_hod_branch(p_faculty_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF public.is_admin() THEN
    RETURN true;
  END IF;
  IF NOT public.is_account_active() OR NOT public.is_hod() THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = p_faculty_id
      AND fb.status = 'ACTIVE'
      AND public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.faculty_assigned_to_hod_branch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.faculty_assigned_to_hod_branch(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.faculty_assigned_to_branch(
  p_faculty_id uuid,
  p_branch_id uuid DEFAULT NULL,
  p_branch_name text DEFAULT NULL,
  p_academic_level text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_fac public.faculty%rowtype;
  v_target_branch text := NULLIF(trim(coalesce(p_branch_name, '')), '');
  v_target_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
BEGIN
  IF p_faculty_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_branch_id IS NULL AND v_target_branch IS NULL THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = p_faculty_id
      AND fb.status = 'ACTIVE'
      AND (
        (p_branch_id IS NOT NULL AND fb.branch_id = p_branch_id)
        OR (
          p_branch_id IS NULL
          AND v_target_branch IS NOT NULL
          AND lower(trim(fb.department)) = lower(v_target_branch)
          AND (v_target_level IS NULL OR upper(trim(fb.academic_level)) = v_target_level)
        )
      )
  ) THEN
    RETURN true;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_faculty_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF p_branch_id IS NOT NULL AND v_fac.branch_id IS NOT NULL THEN
    RETURN v_fac.branch_id = p_branch_id;
  END IF;

  IF v_target_branch IS NOT NULL AND NULLIF(trim(coalesce(v_fac.department, '')), '') IS NOT NULL THEN
    IF lower(trim(v_fac.department)) = lower(v_target_branch) THEN
      IF v_target_level IS NULL OR NULLIF(upper(trim(coalesce(v_fac.academic_level, ''))), '') IS NULL THEN
        RETURN true;
      END IF;
      RETURN upper(trim(v_fac.academic_level)) = v_target_level;
    END IF;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.faculty_assigned_to_branch(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.faculty_assigned_to_branch(uuid, uuid, text, text) TO authenticated;

-- 4. RLS Policies for faculty_branches (Zero cross-branch leak)
DROP POLICY IF EXISTS "faculty_branches_admin_all" ON public.faculty_branches;
CREATE POLICY "faculty_branches_admin_all" ON public.faculty_branches
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "faculty_branches_faculty_select_own" ON public.faculty_branches;
CREATE POLICY "faculty_branches_faculty_select_own" ON public.faculty_branches
  FOR SELECT TO authenticated
  USING (public.is_faculty() AND faculty_id = public.current_faculty_id());

DROP POLICY IF EXISTS "faculty_branches_hod_branch" ON public.faculty_branches;
CREATE POLICY "faculty_branches_hod_branch" ON public.faculty_branches
  FOR ALL TO authenticated
  USING (public.is_hod() AND public.hod_matches_branch_scope(department, branch_id, academic_level))
  WITH CHECK (public.is_hod() AND public.hod_matches_branch_scope(department, branch_id, academic_level));

DROP POLICY IF EXISTS "faculty_branches_ttc_select" ON public.faculty_branches;
CREATE POLICY "faculty_branches_ttc_select" ON public.faculty_branches
  FOR SELECT TO authenticated
  USING (public.is_timetable_coordinator());

-- 5. Hardened Faculty, Profile, Seating & Defaulter RLS Policies
DROP POLICY IF EXISTS "faculty_hod_branch" ON public.faculty;
DROP POLICY IF EXISTS "faculty_hod_select_scoped" ON public.faculty;
DROP POLICY IF EXISTS "faculty_hod_insert_scoped" ON public.faculty;
DROP POLICY IF EXISTS "faculty_hod_update_scoped" ON public.faculty;
DROP POLICY IF EXISTS "faculty_hod_delete_scoped" ON public.faculty;

CREATE POLICY "faculty_hod_select_scoped" ON public.faculty
  FOR SELECT TO authenticated
  USING (
    public.hod_matches_branch_scope(department, branch_id, academic_level)
    OR public.faculty_assigned_to_hod_branch(id)
  );

CREATE POLICY "faculty_hod_insert_scoped" ON public.faculty
  FOR INSERT TO authenticated
  WITH CHECK (public.hod_matches_branch_scope(department, branch_id, academic_level));

CREATE POLICY "faculty_hod_update_scoped" ON public.faculty
  FOR UPDATE TO authenticated
  USING (
    public.hod_matches_branch_scope(department, branch_id, academic_level)
    AND NOT EXISTS (
      SELECT 1 FROM public.faculty_branches fb
      WHERE fb.faculty_id = faculty.id
        AND fb.status = 'ACTIVE'
        AND NOT public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level)
    )
  )
  WITH CHECK (public.hod_matches_branch_scope(department, branch_id, academic_level));

CREATE POLICY "faculty_hod_delete_scoped" ON public.faculty
  FOR DELETE TO authenticated
  USING (
    public.hod_matches_branch_scope(department, branch_id, academic_level)
    AND NOT EXISTS (
      SELECT 1 FROM public.faculty_branches fb
      WHERE fb.faculty_id = faculty.id
        AND fb.status = 'ACTIVE'
        AND NOT public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level)
    )
  );

-- Prevent an HOD from deleting/disabling a global profile when Faculty serves additional branches
CREATE OR REPLACE FUNCTION public.hod_can_manage_staff_profile(
  p_profile_id uuid,
  p_profile_email text,
  p_role text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF public.is_admin() THEN
    RETURN true;
  END IF;

  IF NOT public.is_account_active() OR NOT public.is_hod() THEN
    RETURN false;
  END IF;

  IF upper(trim(coalesce(p_role, ''))) NOT IN ('FACULTY', 'LAB_ASSISTANT') THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.faculty fx
    WHERE (
      fx.id = p_profile_id
      OR (NULLIF(trim(coalesce(p_profile_email, '')), '') IS NOT NULL AND lower(trim(fx.email)) = lower(trim(p_profile_email)))
    )
      AND (fx.department IS NOT NULL OR fx.branch_id IS NOT NULL)
      AND NOT public.hod_matches_branch_scope(fx.department, fx.branch_id, fx.academic_level)
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = p_profile_id
      AND fb.status = 'ACTIVE'
      AND NOT public.hod_matches_branch_scope(fb.department, fb.branch_id, fb.academic_level)
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.hod_can_manage_staff_profile(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hod_can_manage_staff_profile(uuid, text, text) TO authenticated;

-- Upgrade seating_allocations & faculty_defaulters HOD RLS for secondary branches
DROP POLICY IF EXISTS "seating_allocations_hod_branch" ON public.seating_allocations;
CREATE POLICY "seating_allocations_hod_branch" ON public.seating_allocations
  FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = seating_allocations.faculty_id
          AND (
            public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
            OR public.faculty_assigned_to_hod_branch(f.id)
          )
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = seating_allocations.faculty_id
          AND (
            public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
            OR public.faculty_assigned_to_hod_branch(f.id)
          )
      )
    )
  );

DROP POLICY IF EXISTS "hod_branch_faculty_defaulters" ON public.faculty_defaulters;
CREATE POLICY "hod_branch_faculty_defaulters" ON public.faculty_defaulters
  FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND (
        (branch IS NOT NULL AND public.hod_matches_branch_scope(branch, branch_id, academic_level))
        OR EXISTS (
          SELECT 1 FROM public.faculty f
          WHERE f.id = faculty_defaulters.faculty_id
            AND (
              public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
              OR public.faculty_assigned_to_hod_branch(f.id)
            )
        )
      )
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_hod()
      AND (
        (branch IS NOT NULL AND public.hod_matches_branch_scope(branch, branch_id, academic_level))
        OR EXISTS (
          SELECT 1 FROM public.faculty f
          WHERE f.id = faculty_defaulters.faculty_id
            AND (
              public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
              OR public.faculty_assigned_to_hod_branch(f.id)
            )
        )
      )
    )
  );

-- 6. Extend students_faculty_select RLS so Faculty read students across ALL assigned faculty_branches
DROP POLICY IF EXISTS "students_faculty_select" ON public.students;
CREATE POLICY "students_faculty_select" ON public.students
  FOR SELECT TO authenticated
  USING (
    public.is_faculty()
    AND (
      EXISTS (
        SELECT 1 FROM public.faculty f
        WHERE f.id = public.current_faculty_id()
          AND (
            (f.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND f.branch_id = students.branch_id)
            OR (
              (f.branch_id IS NULL OR students.branch_id IS NULL)
              AND NULLIF(trim(f.department), '') IS NOT NULL
              AND lower(trim(f.department)) = lower(trim(students.branch))
              AND (f.academic_level IS NULL OR students.academic_level IS NULL OR f.academic_level = students.academic_level)
            )
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.faculty_branches fb
        WHERE fb.faculty_id = public.current_faculty_id()
          AND fb.status = 'ACTIVE'
          AND (
            (fb.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND fb.branch_id = students.branch_id)
            OR (
              lower(trim(fb.department)) = lower(trim(students.branch))
              AND (students.academic_level IS NULL OR fb.academic_level = students.academic_level)
            )
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.subject_allocations sa
        WHERE sa.faculty_id = public.current_faculty_id()
          AND COALESCE(sa.status, 'ACTIVE') = 'ACTIVE'
          AND lower(trim(sa.class_name)) = lower(trim(students.class_name))
          AND (
            (sa.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND sa.branch_id = students.branch_id)
            OR lower(trim(sa.branch)) = lower(trim(students.branch))
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.class_allocations ca
        WHERE ca.faculty_id = public.current_faculty_id()
          AND lower(trim(ca.class_name)) = lower(trim(students.class_name))
          AND (
            (ca.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND ca.branch_id = students.branch_id)
            OR lower(trim(ca.branch)) = lower(trim(students.branch))
          )
      )
      OR EXISTS (
        SELECT 1 FROM public.timetables tt
        WHERE tt.faculty_id = public.current_faculty_id()
          AND lower(trim(tt.class_name)) = lower(trim(students.class_name))
          AND (
            (tt.branch_id IS NOT NULL AND students.branch_id IS NOT NULL AND tt.branch_id = students.branch_id)
            OR lower(trim(tt.branch)) = lower(trim(students.branch))
          )
      )
    )
  );

-- 7. Update Subject Allocation Validation & Reassignment to Support Multi-Branch Faculty
CREATE OR REPLACE FUNCTION public.validate_subject_allocation_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.subjects%rowtype;
  v_fac public.faculty%rowtype;
  v_branch public.branches%rowtype;
  v_sem_num integer;
  v_expected_year text;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
BEGIN
  NEW.status := upper(trim(coalesce(NEW.status, 'ACTIVE')));
  IF NEW.status NOT IN ('ACTIVE', 'INACTIVE') THEN
    RAISE EXCEPTION 'Allocation status must be ACTIVE or INACTIVE.';
  END IF;

  NEW.class_name := trim(coalesce(NEW.class_name, ''));
  IF NEW.class_name = '' THEN
    RAISE EXCEPTION 'Class is required for subject allocation.';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.status = 'INACTIVE' AND OLD.status = 'ACTIVE' THEN
    NEW.deactivated_at := COALESCE(NEW.deactivated_at, timezone('utc'::text, now()));
    NEW.updated_at := timezone('utc'::text, now());
    RETURN NEW;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = NEW.faculty_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected faculty member does not exist.';
  END IF;

  IF v_is_hod AND NOT v_is_admin THEN
    IF NOT (
      public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
      OR public.faculty_assigned_to_hod_branch(v_fac.id)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: Selected faculty member (%) does not belong to your assigned Course Type and Branch.', coalesce(v_fac.name, 'Unknown');
    END IF;
  END IF;

  IF NEW.subject_id IS NOT NULL THEN
    SELECT * INTO v_sub FROM public.subjects WHERE id = NEW.subject_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected subject does not exist in Subject Master.';
    END IF;

    IF NEW.status = 'ACTIVE' AND upper(trim(v_sub.status)) <> 'ACTIVE' THEN
      RAISE EXCEPTION 'Cannot allocate an INACTIVE subject (%). Activate it in Subject Management first.', v_sub.subject_name;
    END IF;

    IF v_is_hod AND NOT v_is_admin THEN
      IF NOT public.hod_matches_branch_scope(v_sub.branch, v_sub.branch_id, v_sub.academic_level) THEN
        RAISE EXCEPTION 'Unauthorized: Selected subject "%" belongs to another branch (% - %).', v_sub.subject_name, v_sub.academic_level, v_sub.branch;
      END IF;
    END IF;

    IF NEW.branch_id IS NOT NULL AND v_sub.branch_id IS NOT NULL AND NEW.branch_id <> v_sub.branch_id THEN
      RAISE EXCEPTION 'Selected subject "%" belongs to branch "%" (%), not the selected branch.', v_sub.subject_name, v_sub.branch, v_sub.academic_level;
    END IF;

    v_sem_num := public.parse_semester_number(NEW.semester);
    IF v_sem_num IS NOT NULL AND v_sem_num::text <> v_sub.semester THEN
      RAISE EXCEPTION 'Selected subject "%" belongs to Semester %, not Semester %.', v_sub.subject_name, v_sub.semester, v_sem_num;
    END IF;

    IF NULLIF(trim(coalesce(NEW.year, '')), '') IS NOT NULL THEN
      v_expected_year := COALESCE(public.normalize_academic_year(NEW.year), upper(trim(NEW.year)));
      IF v_expected_year <> v_sub.academic_year THEN
        RAISE EXCEPTION 'Selected subject "%" belongs to Academic Year %, not %.', v_sub.subject_name, v_sub.academic_year, v_expected_year;
      END IF;
    END IF;

    NEW.subject_name := v_sub.subject_name;
    NEW.subject_code := v_sub.subject_code;
    NEW.branch_id := v_sub.branch_id;
    NEW.academic_level := v_sub.academic_level;
    NEW.branch := v_sub.branch;
    NEW.semester := v_sub.semester;
    NEW.year := v_sub.academic_year;
  ELSE
    IF NEW.branch_id IS NOT NULL THEN
      SELECT * INTO v_branch FROM public.branches WHERE id = NEW.branch_id;
      IF FOUND THEN
        NEW.academic_level := COALESCE(NEW.academic_level, v_branch.academic_level);
        NEW.branch := COALESCE(NULLIF(trim(NEW.branch), ''), v_branch.branch_name);
      END IF;
    END IF;
  END IF;

  IF NOT public.faculty_assigned_to_branch(v_fac.id, NEW.branch_id, NEW.branch, NEW.academic_level) THEN
    RAISE EXCEPTION 'Cross-branch faculty allocation blocked: Faculty "%" is not assigned to "% (%)"', v_fac.name, coalesce(NEW.branch, 'Unknown'), coalesce(NEW.academic_level, '');
  END IF;

  IF TG_OP = 'INSERT' AND NEW.allocated_by IS NULL THEN
    NEW.allocated_by := auth.uid();
  END IF;

  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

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

  SELECT * INTO v_old
  FROM public.subject_allocations
  WHERE id = p_allocation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subject allocation record not found.';
  END IF;

  IF v_old.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Only an ACTIVE allocation can be reassigned.';
  END IF;

  IF NOT public.is_admin() THEN
    IF NOT public.hod_matches_branch_scope(v_old.branch, v_old.branch_id, v_old.academic_level) THEN
      RAISE EXCEPTION 'Unauthorized: You cannot reassign an allocation outside your assigned Course Type and Branch.';
    END IF;
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_new_faculty_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected replacement faculty member does not exist.';
  END IF;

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

  IF v_old.faculty_id = p_new_faculty_id THEN
    RETURN v_old.id;
  END IF;

  UPDATE public.subject_allocations
  SET
    status = 'INACTIVE',
    deactivated_at = timezone('utc'::text, now()),
    updated_at = timezone('utc'::text, now())
  WHERE id = v_old.id;

  INSERT INTO public.subject_allocations (
    faculty_id,
    subject_id,
    subject_name,
    subject_code,
    year,
    branch,
    branch_id,
    academic_level,
    semester,
    semester_id,
    class_name,
    status,
    allocated_by,
    reassigned_from_allocation_id
  )
  VALUES (
    p_new_faculty_id,
    v_old.subject_id,
    v_old.subject_name,
    v_old.subject_code,
    v_old.year,
    v_old.branch,
    v_old.branch_id,
    v_old.academic_level,
    v_old.semester,
    v_old.semester_id,
    v_old.class_name,
    'ACTIVE',
    auth.uid(),
    v_old.id
  )
  RETURNING id INTO v_new_id;

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hod_reassign_subject_allocation(uuid, uuid) TO authenticated;

-- 8. Atomic Multi-Branch Sync RPCs & Sync Trigger
CREATE OR REPLACE FUNCTION public.admin_resolve_existing_faculty_email(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_auth record;
  v_prof public.profiles%rowtype;
  v_fac public.faculty%rowtype;
  v_uid uuid;
  v_role text := '';
  v_name text;
  v_assigned_ids uuid[];
  v_br_id uuid;
  v_is_service boolean := (
    coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
  );
BEGIN
  IF NOT v_is_service THEN
    IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_admin() THEN
      RAISE EXCEPTION 'Only active Administrators can inspect institutional accounts.';
    END IF;
  END IF;

  IF v_email = '' THEN
    RETURN jsonb_build_object('exists', false);
  END IF;

  SELECT id, lower(trim(email)) AS auth_email, raw_user_meta_data
  INTO v_auth
  FROM auth.users
  WHERE lower(trim(email)) = v_email
  LIMIT 1;

  SELECT * INTO v_prof
  FROM public.profiles
  WHERE (v_auth.id IS NOT NULL AND id = v_auth.id)
     OR lower(trim(email)) = v_email
  ORDER BY (v_auth.id IS NOT NULL AND id = v_auth.id) DESC
  LIMIT 1;

  SELECT * INTO v_fac
  FROM public.faculty
  WHERE (v_auth.id IS NOT NULL AND id = v_auth.id)
     OR lower(trim(email)) = v_email
  ORDER BY (v_auth.id IS NOT NULL AND id = v_auth.id) DESC
  LIMIT 1;

  v_uid := coalesce(v_fac.id, v_prof.id, v_auth.id);
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('exists', false);
  END IF;

  v_role := upper(trim(coalesce(
    v_prof.role,
    v_auth.raw_user_meta_data->>'role',
    CASE WHEN v_fac.id IS NOT NULL THEN 'FACULTY' ELSE '' END
  )));

  SELECT coalesce(array_agg(fb.branch_id ORDER BY fb.is_primary DESC, fb.created_at ASC), ARRAY[]::uuid[])
  INTO v_assigned_ids
  FROM public.faculty_branches fb
  WHERE fb.faculty_id = v_uid AND fb.status = 'ACTIVE';

  IF (v_assigned_ids IS NULL OR array_length(v_assigned_ids, 1) IS NULL) AND v_fac.id IS NOT NULL THEN
    IF v_fac.branch_id IS NOT NULL THEN
      v_assigned_ids := ARRAY[v_fac.branch_id];
    ELSIF NULLIF(trim(coalesce(v_fac.department, '')), '') IS NOT NULL THEN
      SELECT b.id INTO v_br_id
      FROM public.branches b
      WHERE lower(trim(b.branch_name)) = lower(trim(v_fac.department))
        AND (v_fac.academic_level IS NULL OR b.academic_level = upper(trim(v_fac.academic_level)))
      ORDER BY b.created_at ASC
      LIMIT 1;
      IF v_br_id IS NOT NULL THEN
        v_assigned_ids := ARRAY[v_br_id];
      END IF;
    END IF;
  END IF;

  v_name := coalesce(
    nullif(trim(v_fac.name), ''),
    nullif(trim(v_auth.raw_user_meta_data->>'name'), '')
  );

  RETURN jsonb_build_object(
    'exists', true,
    'is_faculty', (v_role = 'FACULTY'),
    'user_id', v_uid,
    'faculty_id', coalesce(v_fac.id, v_uid),
    'email', v_email,
    'role', nullif(v_role, ''),
    'name', v_name,
    'employee_id', v_fac.employee_id,
    'branch_id', v_fac.branch_id,
    'academic_level', v_fac.academic_level,
    'department', v_fac.department,
    'assigned_branch_ids', coalesce(v_assigned_ids, ARRAY[]::uuid[])
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_resolve_existing_faculty_email(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_resolve_existing_faculty_email(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.hod_inspect_or_assign_existing_faculty(
  p_email text,
  p_assign boolean DEFAULT false,
  p_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_caller_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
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
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR (NOT public.is_hod() AND NOT public.is_admin()) THEN
    RAISE EXCEPTION 'Unauthorized: active HOD or Administrator role required.';
  END IF;

  IF v_email = '' THEN
    RETURN jsonb_build_object('status', 'not_found', 'exists', false);
  END IF;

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

  IF v_hod_branch_id IS NULL AND v_hod_dept IS NOT NULL THEN
    SELECT b.id INTO v_hod_branch_id
    FROM public.branches b
    WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
      AND (v_hod_level IS NULL OR b.academic_level = upper(trim(v_hod_level)))
    ORDER BY b.created_at ASC
    LIMIT 1;
  END IF;

  IF v_hod_branch_id IS NULL THEN
    RAISE EXCEPTION 'Your HOD profile does not have a valid assigned branch.';
  END IF;

  SELECT * INTO v_br FROM public.branches WHERE id = v_hod_branch_id;
  v_hod_dept := coalesce(v_br.branch_name, v_hod_dept);
  v_hod_level := coalesce(v_br.academic_level, upper(trim(coalesce(v_hod_level, 'DIPLOMA'))));

  SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
  INTO v_auth
  FROM auth.users
  WHERE lower(trim(email)) = v_email
  LIMIT 1;

  SELECT * INTO v_prof
  FROM public.profiles
  WHERE (v_auth.id IS NOT NULL AND id = v_auth.id)
     OR lower(trim(email)) = v_email
  ORDER BY (v_auth.id IS NOT NULL AND id = v_auth.id) DESC
  LIMIT 1;

  SELECT * INTO v_fac
  FROM public.faculty
  WHERE (v_auth.id IS NOT NULL AND id = v_auth.id)
     OR lower(trim(email)) = v_email
  ORDER BY (v_auth.id IS NOT NULL AND id = v_auth.id) DESC
  LIMIT 1;

  v_uid := coalesce(v_fac.id, v_prof.id, v_auth.id);
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found', 'exists', false);
  END IF;

  v_role := upper(trim(coalesce(
    v_prof.role,
    v_auth.raw_user_meta_data->>'role',
    CASE WHEN v_fac.id IS NOT NULL THEN 'FACULTY' ELSE '' END
  )));

  IF v_role <> 'FACULTY' THEN
    RETURN jsonb_build_object(
      'status', 'role_conflict',
      'exists', true,
      'is_faculty', false,
      'role', nullif(v_role, ''),
      'message', format('Cannot reuse "%s": this email already belongs to an existing %s account.', v_email, coalesce(nullif(v_role, ''), 'portal'))
    );
  END IF;

  v_display_name := coalesce(
    nullif(trim(v_fac.name), ''),
    nullif(trim(p_name), ''),
    nullif(trim(v_auth.raw_user_meta_data->>'name'), ''),
    split_part(v_email, '@', 1)
  );

  IF EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = v_uid
      AND fb.status = 'ACTIVE'
      AND fb.branch_id = v_hod_branch_id
  ) OR (
    v_fac.id IS NOT NULL
    AND public.hod_matches_branch_scope(v_fac.department, v_fac.branch_id, v_fac.academic_level)
  ) THEN
    RETURN jsonb_build_object(
      'status', 'already_in_branch',
      'exists', true,
      'is_faculty', true,
      'faculty_id', v_uid,
      'name', v_display_name,
      'branch_name', v_hod_dept,
      'academic_level', v_hod_level,
      'message', format('Faculty already assigned to this branch (%s · %s).', v_hod_level, v_hod_dept)
    );
  END IF;

  IF NOT coalesce(p_assign, false) THEN
    RETURN jsonb_build_object(
      'status', 'existing_available',
      'exists', true,
      'is_faculty', true,
      'faculty_id', v_uid,
      'name', v_display_name,
      'branch_name', v_hod_dept,
      'academic_level', v_hod_level,
      'message', format('Existing Faculty account (%s) found. Assigning will link their existing login to %s · %s without creating a duplicate account.', v_display_name, v_hod_level, v_hod_dept)
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('faculty_branches:' || v_uid::text));

  IF v_auth.id IS NOT NULL AND v_auth.email_confirmed_at IS NULL THEN
    UPDATE auth.users
    SET email_confirmed_at = timezone('utc'::text, now()),
        updated_at = timezone('utc'::text, now())
    WHERE id = v_auth.id AND email_confirmed_at IS NULL;
  END IF;

  IF v_prof.id IS NULL THEN
    INSERT INTO public.profiles (id, email, role, account_status)
    VALUES (v_uid, v_email, 'FACULTY', 'ACTIVE')
    ON CONFLICT (id) DO NOTHING;
  END IF;

  IF v_fac.id IS NULL THEN
    INSERT INTO public.faculty (id, name, email, department, academic_level, branch_id, account_status)
    VALUES (v_uid, v_display_name, v_email, v_hod_dept, v_hod_level, v_hod_branch_id, 'ACTIVE')
    ON CONFLICT (id) DO NOTHING;
  END IF;

  v_should_be_primary := NOT EXISTS (
    SELECT 1 FROM public.faculty_branches fb
    WHERE fb.faculty_id = v_uid
      AND fb.status = 'ACTIVE'
      AND fb.is_primary = true
      AND fb.branch_id <> v_hod_branch_id
  );

  INSERT INTO public.faculty_branches (
    faculty_id, branch_id, academic_level, department, is_primary, status, assigned_by
  )
  VALUES (
    v_uid, v_hod_branch_id, v_hod_level, v_hod_dept, v_should_be_primary, 'ACTIVE', auth.uid()
  )
  ON CONFLICT (faculty_id, branch_id) DO UPDATE SET
    academic_level = EXCLUDED.academic_level,
    department = EXCLUDED.department,
    status = 'ACTIVE',
    assigned_by = auth.uid();

  RETURN jsonb_build_object(
    'status', 'assigned',
    'exists', true,
    'is_faculty', true,
    'faculty_id', v_uid,
    'name', v_display_name,
    'branch_name', v_hod_dept,
    'academic_level', v_hod_level,
    'message', format('Faculty "%s" assigned to %s · %s using existing login credentials.', v_display_name, v_hod_level, v_hod_dept)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hod_inspect_or_assign_existing_faculty(text, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_inspect_or_assign_existing_faculty(text, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_assign_faculty_branches(
  p_faculty_id uuid,
  p_branch_ids uuid[],
  p_primary_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_fac public.faculty%rowtype;
  v_auth record;
  v_prof public.profiles%rowtype;
  v_prof_role text;
  v_target_ids uuid[];
  v_primary_id uuid;
  v_primary_branch public.branches%rowtype;
  v_bid uuid;
  v_br public.branches%rowtype;
  v_assigned_count int := 0;
  v_fallback_name text;
  v_fallback_email text;
  v_is_service boolean := (
    coalesce(auth.role(), '') = 'service_role'
    OR coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role'
  );
BEGIN
  IF NOT v_is_service THEN
    IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_admin() THEN
      RAISE EXCEPTION 'Only active Administrators can assign Faculty across branches.';
    END IF;
  END IF;

  SELECT array_agg(DISTINCT u) INTO v_target_ids
  FROM unnest(coalesce(p_branch_ids, ARRAY[]::uuid[])) AS u
  WHERE u IS NOT NULL;

  IF v_target_ids IS NULL OR array_length(v_target_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'At least one active branch must be assigned to the Faculty member.';
  END IF;

  SELECT * INTO v_fac FROM public.faculty WHERE id = p_faculty_id;
  SELECT * INTO v_prof FROM public.profiles WHERE id = p_faculty_id;
  SELECT id, lower(trim(email)) AS auth_email, email_confirmed_at, raw_user_meta_data
  INTO v_auth
  FROM auth.users
  WHERE id = p_faculty_id;

  v_prof_role := upper(trim(coalesce(
    v_prof.role,
    v_auth.raw_user_meta_data->>'role',
    CASE WHEN v_fac.id IS NOT NULL THEN 'FACULTY' ELSE '' END
  )));

  IF v_prof_role <> '' AND v_prof_role <> 'FACULTY' THEN
    RAISE EXCEPTION 'Multi-branch assignment applies only to FACULTY accounts (found role: %).', v_prof_role;
  END IF;

  IF v_fac.id IS NULL THEN
    IF v_auth.id IS NULL AND v_prof.id IS NULL THEN
      RAISE EXCEPTION 'Faculty directory record was not found.';
    END IF;

    v_primary_id := CASE
      WHEN p_primary_branch_id IS NOT NULL AND p_primary_branch_id = ANY(v_target_ids) THEN p_primary_branch_id
      ELSE v_target_ids[1]
    END;
    SELECT * INTO v_primary_branch FROM public.branches WHERE id = v_primary_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected primary branch was not found.';
    END IF;

    v_fallback_email := lower(trim(coalesce(v_prof.email, v_auth.auth_email, '')));
    v_fallback_name := coalesce(
      nullif(trim(v_auth.raw_user_meta_data->>'name'), ''),
      nullif(split_part(v_fallback_email, '@', 1), ''),
      'Faculty Member'
    );

    IF v_auth.id IS NOT NULL AND v_auth.email_confirmed_at IS NULL THEN
      UPDATE auth.users
      SET email_confirmed_at = timezone('utc'::text, now()),
          updated_at = timezone('utc'::text, now())
      WHERE id = v_auth.id AND email_confirmed_at IS NULL;
    END IF;

    IF v_prof.id IS NULL AND v_fallback_email <> '' THEN
      INSERT INTO public.profiles (id, email, role, account_status)
      VALUES (p_faculty_id, v_fallback_email, 'FACULTY', 'ACTIVE')
      ON CONFLICT (id) DO NOTHING;
    END IF;

    INSERT INTO public.faculty (
      id, name, email, department, academic_level, branch_id, account_status
    )
    VALUES (
      p_faculty_id,
      v_fallback_name,
      v_fallback_email,
      v_primary_branch.branch_name,
      v_primary_branch.academic_level,
      v_primary_branch.id,
      'ACTIVE'
    )
    ON CONFLICT (id) DO UPDATE SET
      department = COALESCE(public.faculty.department, EXCLUDED.department),
      academic_level = COALESCE(public.faculty.academic_level, EXCLUDED.academic_level),
      branch_id = COALESCE(public.faculty.branch_id, EXCLUDED.branch_id);

    SELECT * INTO v_fac FROM public.faculty WHERE id = p_faculty_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.subject_allocations sa
    WHERE sa.faculty_id = p_faculty_id
      AND COALESCE(sa.status, 'ACTIVE') = 'ACTIVE'
      AND sa.branch_id IS NOT NULL
      AND NOT (sa.branch_id = ANY(v_target_ids))
  ) OR EXISTS (
    SELECT 1 FROM public.class_allocations ca
    WHERE ca.faculty_id = p_faculty_id
      AND ca.branch_id IS NOT NULL
      AND NOT (ca.branch_id = ANY(v_target_ids))
  ) THEN
    RAISE EXCEPTION 'Cannot unassign a branch that still has active subject or class allocations for this Faculty member.' USING ERRCODE = '23503';
  END IF;

  v_primary_id := CASE
    WHEN p_primary_branch_id IS NOT NULL AND p_primary_branch_id = ANY(v_target_ids) THEN p_primary_branch_id
    WHEN v_fac.branch_id IS NOT NULL AND v_fac.branch_id = ANY(v_target_ids) THEN v_fac.branch_id
    ELSE v_target_ids[1]
  END;

  PERFORM pg_advisory_xact_lock(hashtext('faculty_branches:' || p_faculty_id::text));

  UPDATE public.faculty_branches
  SET is_primary = false
  WHERE faculty_id = p_faculty_id AND is_primary = true;

  UPDATE public.faculty_branches
  SET status = 'INACTIVE', is_primary = false
  WHERE faculty_id = p_faculty_id
    AND NOT (branch_id = ANY(v_target_ids));

  FOREACH v_bid IN ARRAY v_target_ids LOOP
    SELECT * INTO v_br FROM public.branches WHERE id = v_bid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected branch % was not found.', v_bid;
    END IF;
    IF v_br.status <> 'ACTIVE' AND NOT EXISTS (
      SELECT 1 FROM public.faculty_branches ex
      WHERE ex.faculty_id = p_faculty_id AND ex.branch_id = v_bid AND ex.status = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION 'Cannot assign Faculty to inactive branch % (%).', v_br.branch_name, v_br.academic_level;
    END IF;

    INSERT INTO public.faculty_branches (
      faculty_id, branch_id, academic_level, department, is_primary, status, assigned_by
    )
    VALUES (
      p_faculty_id, v_br.id, v_br.academic_level, v_br.branch_name, (v_br.id = v_primary_id), 'ACTIVE', auth.uid()
    )
    ON CONFLICT (faculty_id, branch_id) DO UPDATE SET
      academic_level = EXCLUDED.academic_level,
      department = EXCLUDED.department,
      is_primary = EXCLUDED.is_primary,
      status = 'ACTIVE',
      assigned_by = COALESCE(auth.uid(), public.faculty_branches.assigned_by);

    v_assigned_count := v_assigned_count + 1;
  END LOOP;

  SELECT * INTO v_primary_branch FROM public.branches WHERE id = v_primary_id;
  UPDATE public.faculty
  SET branch_id = v_primary_branch.id,
      department = v_primary_branch.branch_name,
      academic_level = v_primary_branch.academic_level
  WHERE id = p_faculty_id;

  RETURN jsonb_build_object(
    'faculty_id', p_faculty_id,
    'primary_branch_id', v_primary_id,
    'assigned_count', v_assigned_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_assign_faculty_branches(uuid, uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_faculty_branches(uuid, uuid[], uuid) TO authenticated, service_role;

-- Keep legacy/RPC staff creation automatically mirrored into faculty_branches for FACULTY role
CREATE OR REPLACE FUNCTION public.sync_faculty_primary_branch_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_br public.branches%rowtype;
BEGIN
  IF NEW.branch_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT upper(trim(coalesce(role, 'FACULTY'))) INTO v_role FROM public.profiles WHERE id = NEW.id;
  IF v_role IS NOT NULL AND v_role <> 'FACULTY' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_br FROM public.branches WHERE id = NEW.branch_id;
  IF FOUND THEN
    INSERT INTO public.faculty_branches (
      faculty_id, branch_id, academic_level, department, is_primary, status
    )
    VALUES (
      NEW.id,
      v_br.id,
      v_br.academic_level,
      v_br.branch_name,
      NOT EXISTS (
        SELECT 1 FROM public.faculty_branches fb
        WHERE fb.faculty_id = NEW.id AND fb.is_primary = true AND fb.status = 'ACTIVE' AND fb.branch_id <> v_br.id
      ),
      'ACTIVE'
    )
    ON CONFLICT (faculty_id, branch_id) DO UPDATE SET
      academic_level = EXCLUDED.academic_level,
      department = EXCLUDED.department,
      status = 'ACTIVE';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_faculty_primary_branch ON public.faculty;
CREATE TRIGGER trg_sync_faculty_primary_branch
  AFTER INSERT OR UPDATE OF branch_id ON public.faculty
  FOR EACH ROW EXECUTE FUNCTION public.sync_faculty_primary_branch_trigger();

-- Safe HOD branch removal (unassigns only HOD's branch if other active branches exist)
CREATE OR REPLACE FUNCTION public.hod_remove_faculty_from_my_branch(p_faculty_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_remaining_primary public.faculty_branches%rowtype;
  v_other_active_count int := 0;
  v_target_branch_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR (NOT public.is_hod() AND NOT public.is_admin()) THEN
    RAISE EXCEPTION 'Unauthorized: active HOD or Administrator role required.';
  END IF;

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

  DELETE FROM public.faculty WHERE id = p_faculty_id;
  DELETE FROM public.profiles WHERE id = p_faculty_id;
  RETURN jsonb_build_object('mode', 'deleted_account', 'remaining_branches', 0);
END;
$$;

REVOKE ALL ON FUNCTION public.hod_remove_faculty_from_my_branch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_remove_faculty_from_my_branch(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
