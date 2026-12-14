-- ============================================================================
-- E-INSTITUTE: COURSE TYPE + BRANCH STRICT ISOLATION & RLS HARDENING
-- Migration: 026_course_branch_isolation_and_rls.sql
-- Purpose:
--   1. Guarantee Diploma Computer != Degree Computer (and AIML/Civil/Mechanical)
--      across every academic table via branch_id + academic_level columns.
--   2. Backfill unambiguous existing records safely without altering shared names.
--   3. Harden public.hod_matches_branch_scope() & expose public.current_hod_scope().
--   4. Upgrade RLS policies across secondary tables to use hod_matches_branch_scope().
-- Idempotent & safe to run repeatedly in Supabase SQL Editor.
-- ============================================================================

-- 1. Extend remaining branch-bearing academic tables with branch_id & academic_level
ALTER TABLE IF EXISTS public.classrooms
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.labs
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.class_allocations
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.assignments
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.notes
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.activities
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.faculty_defaulters
  ADD COLUMN IF NOT EXISTS branch text,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.lab_assistant_allocations
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

ALTER TABLE IF EXISTS public.report_templates
  ADD COLUMN IF NOT EXISTS branch text,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS academic_level text CHECK (academic_level IN ('DIPLOMA', 'DEGREE'));

CREATE INDEX IF NOT EXISTS idx_classrooms_branch_scope ON public.classrooms (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_labs_branch_scope ON public.labs (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_class_allocs_branch_scope ON public.class_allocations (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_assignments_branch_scope ON public.assignments (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_notes_branch_scope ON public.notes (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_activities_branch_scope ON public.activities (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_fac_def_branch_scope ON public.faculty_defaulters (branch_id, academic_level);
CREATE INDEX IF NOT EXISTS idx_la_alloc_branch_scope ON public.lab_assistant_allocations (branch_id, academic_level);

-- 2. Backfill academic_level when branch_id is set, and unambiguously match single-level branches
DO $$
DECLARE
  v_pair text[];
  v_tbl text;
  v_col text;
  v_pairs text[][] := ARRAY[
    ARRAY['hods', 'department'],
    ARRAY['faculty', 'department'],
    ARRAY['students', 'branch'],
    ARRAY['classrooms', 'department'],
    ARRAY['labs', 'department'],
    ARRAY['class_allocations', 'branch'],
    ARRAY['subject_allocations', 'branch'],
    ARRAY['timetables', 'branch'],
    ARRAY['practicals', 'branch'],
    ARRAY['theory_attendance_sessions', 'branch'],
    ARRAY['assignments', 'branch'],
    ARRAY['notes', 'branch'],
    ARRAY['activities', 'target_branch']
  ];
BEGIN
  FOREACH v_pair SLICE 1 IN ARRAY v_pairs LOOP
    v_tbl := v_pair[1];
    v_col := v_pair[2];

    -- Sync branch_id -> academic_level and canonical name
    EXECUTE format(
      'UPDATE public.%I t
       SET academic_level = COALESCE(t.academic_level, b.academic_level),
           %I = COALESCE(NULLIF(trim(t.%I), ''''), b.branch_name)
       FROM public.branches b
       WHERE t.branch_id = b.id
         AND (t.academic_level IS DISTINCT FROM b.academic_level OR NULLIF(trim(t.%I), '''') IS NULL)',
      v_tbl, v_col, v_col, v_col
    );

    -- Resolve rows that explicitly carry BOTH academic_level and text name -> populate missing branch_id
    EXECUTE format(
      'UPDATE public.%I t
       SET branch_id = b.id
       FROM public.branches b
       WHERE t.branch_id IS NULL
         AND t.academic_level = b.academic_level
         AND lower(trim(t.%I)) = lower(trim(b.branch_name))',
      v_tbl, v_col
    );

    -- Resolve rows with unambiguous single-level branch names (e.g., IF, DESH, CS-IOT, EXTC) -> populate branch_id + academic_level
    EXECUTE format(
      'WITH single_branches AS (
         SELECT id, academic_level, branch_name
         FROM public.branches b1
         WHERE (
           SELECT count(*) FROM public.branches b2
           WHERE lower(trim(b2.branch_name)) = lower(trim(b1.branch_name))
         ) = 1
       )
       UPDATE public.%I t
       SET branch_id = sb.id,
           academic_level = sb.academic_level
       FROM single_branches sb
       WHERE t.branch_id IS NULL
         AND t.academic_level IS NULL
         AND lower(trim(t.%I)) = lower(trim(sb.branch_name))',
      v_tbl, v_col
    );
  END LOOP;
END $$;

-- 3. Authoritative HOD Scope Helpers
CREATE OR REPLACE FUNCTION public.current_hod_scope()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'hod_id', h.id,
        'hod_name', h.name,
        'branch_id', COALESCE(h.branch_id, b.id),
        'academic_level', COALESCE(h.academic_level, b.academic_level),
        'department', COALESCE(b.branch_name, h.department),
        'branch_code', b.branch_code,
        'account_status', COALESCE(h.account_status, 'ACTIVE')
      )
      FROM public.hods h
      LEFT JOIN public.branches b
        ON b.id = h.branch_id
        OR (
          h.branch_id IS NULL
          AND h.academic_level IS NOT NULL
          AND b.academic_level = h.academic_level
          AND lower(trim(b.branch_name)) = lower(trim(h.department))
        )
      LEFT JOIN public.profiles p ON p.id = auth.uid()
      WHERE h.user_id = auth.uid()
         OR h.id = auth.uid()
         OR (
           NULLIF(lower(trim(COALESCE(auth.jwt()->>'email', ''))), '') IS NOT NULL
           AND lower(trim(h.email)) = lower(trim(auth.jwt()->>'email'))
         )
         OR (
           p.email IS NOT NULL
           AND lower(trim(p.email)) = lower(trim(h.email))
         )
      ORDER BY (h.user_id = auth.uid()) DESC NULLS LAST, (h.id = auth.uid()) DESC
      LIMIT 1
    ),
    jsonb_build_object()
  );
$$;

REVOKE ALL ON FUNCTION public.current_hod_scope() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_hod_scope() TO authenticated;

-- Strict Course + Branch isolation matcher for all HOD RLS policies (preserves 020 default parameters)
CREATE OR REPLACE FUNCTION public.hod_matches_branch_scope(
  p_branch text,
  p_branch_id uuid DEFAULT NULL,
  p_academic_level text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_hod_dept text;
  v_hod_branch_id uuid;
  v_hod_level text;
  v_hod_status text;
  v_shared_name_count int := 0;
BEGIN
  IF public.is_admin() THEN
    RETURN true;
  END IF;

  IF NOT public.is_hod() THEN
    RETURN false;
  END IF;

  SELECT
    COALESCE(NULLIF(trim(b.branch_name), ''), NULLIF(trim(h.department), '')),
    COALESCE(h.branch_id, b.id),
    COALESCE(upper(trim(b.academic_level)), upper(trim(h.academic_level))),
    COALESCE(upper(trim(h.account_status)), 'ACTIVE')
  INTO v_hod_dept, v_hod_branch_id, v_hod_level, v_hod_status
  FROM public.hods h
  LEFT JOIN public.branches b
    ON b.id = h.branch_id
    OR (
      h.branch_id IS NULL
      AND h.academic_level IS NOT NULL
      AND b.academic_level = h.academic_level
      AND lower(trim(b.branch_name)) = lower(trim(h.department))
    )
  LEFT JOIN public.profiles p ON p.id = auth.uid()
  WHERE h.user_id = auth.uid()
     OR h.id = auth.uid()
     OR (v_email <> '' AND lower(trim(h.email)) = v_email)
     OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
  ORDER BY (h.user_id = auth.uid()) DESC NULLS LAST, (h.id = auth.uid()) DESC
  LIMIT 1;

  IF v_hod_status IS NULL OR v_hod_status = 'DISABLED' THEN
    RETURN false;
  END IF;

  IF p_branch_id IS NOT NULL AND v_hod_branch_id IS NOT NULL THEN
    RETURN p_branch_id = v_hod_branch_id;
  END IF;

  IF p_academic_level IS NOT NULL AND v_hod_level IS NOT NULL THEN
    IF upper(trim(p_academic_level)) <> v_hod_level THEN
      RETURN false;
    END IF;
    RETURN v_hod_dept IS NOT NULL
       AND NULLIF(trim(p_branch), '') IS NOT NULL
       AND lower(trim(p_branch)) = lower(trim(v_hod_dept));
  END IF;

  IF v_hod_dept IS NULL OR NULLIF(trim(p_branch), '') IS NULL THEN
    RETURN false;
  END IF;

  IF lower(trim(p_branch)) <> lower(trim(v_hod_dept)) THEN
    RETURN false;
  END IF;

  -- Prevent untagged rows with shared branch names (e.g., Computer, AIML, Civil, Mechanical)
  -- from leaking across Diploma and Degree HODs once course-scoped HODs exist.
  IF v_hod_branch_id IS NOT NULL OR v_hod_level IS NOT NULL THEN
    SELECT count(*) INTO v_shared_name_count
    FROM public.branches b
    WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept))
      AND b.status = 'ACTIVE';

    IF v_shared_name_count > 1 THEN
      RETURN false;
    END IF;
  END IF;

  RETURN true;
END;
$$;

-- 4. Replace permissive/name-only policies from 016 & 023 with strict Course+Branch policies
DROP POLICY IF EXISTS "class_allocs_write_hod_admin" ON public.class_allocations;
DROP POLICY IF EXISTS "hod_branch_class_allocations" ON public.class_allocations;
CREATE POLICY "hod_branch_class_allocations" ON public.class_allocations
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_scope(branch, branch_id, academic_level))
  WITH CHECK (public.hod_matches_branch_scope(branch, branch_id, academic_level));

DROP POLICY IF EXISTS "classrooms_write_hod_admin" ON public.classrooms;
DROP POLICY IF EXISTS "hod_branch_classrooms" ON public.classrooms;
CREATE POLICY "hod_branch_classrooms" ON public.classrooms
  FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND department IS NOT NULL
      AND public.hod_matches_branch_scope(department, branch_id, academic_level)
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_hod()
      AND department IS NOT NULL
      AND public.hod_matches_branch_scope(department, branch_id, academic_level)
    )
  );

DROP POLICY IF EXISTS "labs_write_hod_admin" ON public.labs;
DROP POLICY IF EXISTS "hod_branch_labs" ON public.labs;
CREATE POLICY "hod_branch_labs" ON public.labs
  FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND department IS NOT NULL
      AND public.hod_matches_branch_scope(department, branch_id, academic_level)
    )
  )
  WITH CHECK (
    public.is_admin()
    OR (
      public.is_hod()
      AND department IS NOT NULL
      AND public.hod_matches_branch_scope(department, branch_id, academic_level)
    )
  );

DROP POLICY IF EXISTS "activities_manage_roles" ON public.activities;
DROP POLICY IF EXISTS "hod_branch_activities" ON public.activities;
CREATE POLICY "hod_branch_activities" ON public.activities
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_scope(target_branch, branch_id, academic_level))
  WITH CHECK (public.hod_matches_branch_scope(target_branch, branch_id, academic_level));

DROP POLICY IF EXISTS "assignments_manage_roles" ON public.assignments;
DROP POLICY IF EXISTS "hod_branch_assignments" ON public.assignments;
CREATE POLICY "hod_branch_assignments" ON public.assignments
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_scope(branch, branch_id, academic_level))
  WITH CHECK (public.hod_matches_branch_scope(branch, branch_id, academic_level));

DROP POLICY IF EXISTS "notes_manage_roles" ON public.notes;
DROP POLICY IF EXISTS "hod_branch_notes" ON public.notes;
CREATE POLICY "hod_branch_notes" ON public.notes
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_scope(branch, branch_id, academic_level))
  WITH CHECK (public.hod_matches_branch_scope(branch, branch_id, academic_level));

DROP POLICY IF EXISTS "faculty_defaulters_write_hod_admin" ON public.faculty_defaulters;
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
            AND public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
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
            AND public.hod_matches_branch_scope(f.department, f.branch_id, f.academic_level)
        )
      )
    )
  );

NOTIFY pgrst, 'reload schema';
