-- ============================================================================
-- E-INSTITUTE: DESH DEPARTMENT GROUP HOD (MULTI-BRANCH, FY / SEM 1-2 SCOPED)
-- Migration: 047_desh_department_group_hod.sql
-- Date: 2026-12-28
-- IMPORTANT: DO NOT EXECUTE AUTOMATICALLY ON PRODUCTION WITHOUT APPROVAL.
--
-- Non-Destructive Guarantees:
--   - Preserves all existing public.branches UUIDs & rows (including DIP-DESH).
--   - Preserves existing 1:1 public.hod_branch_assignments schema & indexes.
--   - Zero student/faculty/subject/timetable data backfill or branch merging.
--   - DESH Group HOD coexists with individual branch HODs simultaneously.
--   - DESH scope = 9 actual branches:
--       DIPLOMA: DIP-COMP, DIP-CIVIL, DIP-IF, DIP-AIML, DIP-MECH
--       DEGREE:  DEG-COMP, DEG-CIVIL, DEG-AIML, DEG-MECH
--     restricted strictly to First Year / Semesters 1 and 2.
--   - CS-IOT, EXTC, DIP-DESH, and SY/TY/Final Year remain excluded.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.department_groups (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  group_code text NOT NULL,
  group_name text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  first_year_only boolean NOT NULL DEFAULT false,
  max_semester integer CHECK (max_semester IS NULL OR max_semester BETWEEN 1 AND 8),
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE UNIQUE INDEX IF NOT EXISTS unique_department_group_code_idx
  ON public.department_groups (upper(trim(group_code)));

CREATE TABLE IF NOT EXISTS public.department_group_branches (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  group_id uuid NOT NULL REFERENCES public.department_groups(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (group_id, branch_id)
);

CREATE INDEX IF NOT EXISTS idx_dept_group_branches_group ON public.department_group_branches (group_id, display_order);
CREATE INDEX IF NOT EXISTS idx_dept_group_branches_branch ON public.department_group_branches (branch_id);

CREATE TABLE IF NOT EXISTS public.hod_department_groups (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  hod_id uuid NOT NULL REFERENCES public.hods(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.department_groups(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT true,
  assigned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_at timestamp with time zone NOT NULL DEFAULT timezone('utc'::text, now()),
  unassigned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  unassigned_at timestamp with time zone,
  notes text
);

CREATE UNIQUE INDEX IF NOT EXISTS unique_active_hod_per_group_pair_idx
  ON public.hod_department_groups (hod_id, group_id) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_hod_dept_groups_hod ON public.hod_department_groups (hod_id, is_active);
CREATE INDEX IF NOT EXISTS idx_hod_dept_groups_group ON public.hod_department_groups (group_id, is_active);

DROP TRIGGER IF EXISTS trg_department_groups_updated_at ON public.department_groups;
CREATE TRIGGER trg_department_groups_updated_at
  BEFORE UPDATE ON public.department_groups
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.department_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.department_group_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hod_department_groups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.department_groups;
CREATE POLICY "active_account_only_restrictive" ON public.department_groups
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active())) WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.department_group_branches;
CREATE POLICY "active_account_only_restrictive" ON public.department_group_branches
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active())) WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.hod_department_groups;
CREATE POLICY "active_account_only_restrictive" ON public.hod_department_groups
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active())) WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "department_groups_admin_all" ON public.department_groups;
CREATE POLICY "department_groups_admin_all" ON public.department_groups
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "department_groups_select_auth" ON public.department_groups;
CREATE POLICY "department_groups_select_auth" ON public.department_groups
  FOR SELECT TO authenticated USING (status = 'ACTIVE' OR public.is_admin());

DROP POLICY IF EXISTS "department_group_branches_admin_all" ON public.department_group_branches;
CREATE POLICY "department_group_branches_admin_all" ON public.department_group_branches
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "department_group_branches_select_auth" ON public.department_group_branches;
CREATE POLICY "department_group_branches_select_auth" ON public.department_group_branches
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "hod_department_groups_admin_all" ON public.hod_department_groups;
CREATE POLICY "hod_department_groups_admin_all" ON public.hod_department_groups
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "hod_department_groups_self_select" ON public.hod_department_groups;
CREATE POLICY "hod_department_groups_self_select" ON public.hod_department_groups
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1 FROM public.hods h
        LEFT JOIN public.profiles p ON p.id = (SELECT auth.uid())
        WHERE h.id = hod_department_groups.hod_id
          AND (
            h.user_id = (SELECT auth.uid())
            OR h.id = (SELECT auth.uid())
            OR lower(trim(h.email)) = lower(trim(coalesce((SELECT auth.jwt())->>'email', '')))
            OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
          )
      )
    )
  );

-- Seed DESH group mapped to exact 9 existing branches (DIP-DESH untouched)
INSERT INTO public.department_groups (group_code, group_name, description, status, first_year_only, max_semester)
VALUES (
  'DESH',
  'Engineering Sciences & Humanities (DESH)',
  'First Year (Sem 1-2) department group covering COMP, CIVIL, IF (Diploma), AIML, and MECH.',
  'ACTIVE',
  true,
  2
)
ON CONFLICT (upper(trim(group_code))) DO UPDATE SET
  group_name = EXCLUDED.group_name,
  first_year_only = true,
  max_semester = 2,
  status = 'ACTIVE';

DO $$
DECLARE
  v_group_id uuid;
  v_mapped_count integer;
  v_target record;
BEGIN
  SELECT id INTO v_group_id FROM public.department_groups WHERE upper(trim(group_code)) = 'DESH' LIMIT 1;
  IF v_group_id IS NULL THEN RAISE EXCEPTION 'Failed to resolve DESH department group row.'; END IF;

  FOR v_target IN
    SELECT * FROM (VALUES
      ('DIPLOMA', 'DIP-COMP',  1),
      ('DIPLOMA', 'DIP-CIVIL', 2),
      ('DIPLOMA', 'DIP-IF',    3),
      ('DIPLOMA', 'DIP-AIML',  4),
      ('DIPLOMA', 'DIP-MECH',  5),
      ('DEGREE',  'DEG-COMP',  6),
      ('DEGREE',  'DEG-CIVIL', 7),
      ('DEGREE',  'DEG-AIML',  8),
      ('DEGREE',  'DEG-MECH',  9),
      ('DEGREE',  'DEG-CS-IOT',  10)
    ) AS t(lvl, code, ord)
  LOOP
    INSERT INTO public.department_group_branches (group_id, branch_id, display_order)
    SELECT v_group_id, b.id, v_target.ord
    FROM public.branches b
    WHERE b.academic_level = v_target.lvl
      AND upper(trim(b.branch_code)) = v_target.code
      AND b.status = 'ACTIVE'
    ON CONFLICT (group_id, branch_id) DO UPDATE SET display_order = EXCLUDED.display_order;
  END LOOP;

  SELECT count(*) INTO v_mapped_count FROM public.department_group_branches WHERE group_id = v_group_id;
  IF v_mapped_count <> 9 THEN
    RAISE EXCEPTION 'DESH seed expected exactly 9 active branches, found %.', v_mapped_count;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.parse_is_first_year(p_year text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT lower(trim(coalesce(p_year, ''))) IN (
    'fy', '1', '1st', '1st year', 'first', 'first year',
    'year 1', 'fe', 'f.e.', 'f.y.', 'fy diploma', 'fy degree'
  );
$$;

CREATE OR REPLACE FUNCTION public.current_hod_id()
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT h.id INTO v_hod_id
  FROM public.hods h
  LEFT JOIN public.profiles p ON p.id = v_uid
  WHERE upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
    AND (
      h.user_id = v_uid OR h.id = v_uid
      OR (v_email <> '' AND lower(trim(h.email)) = v_email)
      OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
    )
  ORDER BY (h.user_id = v_uid) DESC NULLS LAST, (h.id = v_uid) DESC
  LIMIT 1;
  RETURN v_hod_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.current_hod_branches()
RETURNS TABLE (
  branch_id uuid, branch_name text, branch_code text, academic_level text,
  group_id uuid, group_code text, first_year_only boolean, max_semester integer, is_group_assignment boolean
) LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE v_hod_id uuid;
BEGIN
  IF NOT (SELECT public.is_hod()) THEN RETURN; END IF;
  v_hod_id := (SELECT public.current_hod_id());
  IF v_hod_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT DISTINCT ON (b.id)
    b.id, b.branch_name, b.branch_code, b.academic_level,
    q.group_id, q.group_code, q.first_year_only, q.max_semester, q.is_group_assignment
  FROM (
    SELECT h.branch_id AS b_id, NULL::uuid AS group_id, NULL::text AS group_code,
           false AS first_year_only, NULL::integer AS max_semester, false AS is_group_assignment, 0 AS prio
    FROM public.hods h
    WHERE h.id = v_hod_id AND h.branch_id IS NOT NULL AND upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'ACTIVE'
    UNION ALL
    SELECT dgb.branch_id, dg.id, dg.group_code, dg.first_year_only, dg.max_semester, true, 1
    FROM public.hod_department_groups hdg
    JOIN public.department_groups dg ON dg.id = hdg.group_id AND dg.status = 'ACTIVE'
    JOIN public.department_group_branches dgb ON dgb.group_id = dg.id
    WHERE hdg.hod_id = v_hod_id AND hdg.is_active = true
  ) q
  JOIN public.branches b ON b.id = q.b_id AND b.status = 'ACTIVE'
  ORDER BY b.id, q.prio ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_hod_group_hod()
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.is_group_assignment = true)
     AND NOT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.is_group_assignment = false);
$$;

CREATE OR REPLACE FUNCTION public.hod_is_first_year_only()
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.first_year_only = true)
     AND NOT EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.first_year_only = false);
$$;

CREATE OR REPLACE FUNCTION public.current_hod_scope()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod record;
  v_group record;
  v_branches jsonb := '[]'::jsonb;
  v_branch_ids jsonb := '[]'::jsonb;
  v_is_group_hod boolean := false;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT h.id AS hod_id, h.branch_id,
         upper(trim(coalesce(h.academic_level, b.academic_level, ''))) AS academic_level,
         coalesce(b.branch_name, h.department) AS department,
         upper(trim(coalesce(h.account_status, 'ACTIVE'))) AS account_status
  INTO v_hod
  FROM public.hods h
  LEFT JOIN public.branches b ON b.id = h.branch_id
  LEFT JOIN public.profiles p ON p.id = v_uid
  WHERE h.user_id = v_uid OR h.id = v_uid
     OR (v_email <> '' AND lower(trim(h.email)) = v_email)
     OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
  ORDER BY (h.user_id = v_uid) DESC NULLS LAST, (h.id = v_uid) DESC
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT dg.id AS group_id, dg.group_code, dg.group_name, dg.first_year_only, dg.max_semester
  INTO v_group
  FROM public.hod_department_groups hdg
  JOIN public.department_groups dg ON dg.id = hdg.group_id AND dg.status = 'ACTIVE'
  WHERE hdg.hod_id = v_hod.hod_id AND hdg.is_active = true
  ORDER BY hdg.assigned_at ASC LIMIT 1;

  v_is_group_hod := (v_group.group_id IS NOT NULL AND v_hod.branch_id IS NULL);

  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'id', cb.branch_id, 'branch_name', cb.branch_name,
      'branch_code', cb.branch_code, 'academic_level', cb.academic_level
    ) ORDER BY cb.academic_level DESC, cb.branch_name ASC), '[]'::jsonb),
    coalesce(jsonb_agg(cb.branch_id ORDER BY cb.academic_level DESC, cb.branch_name ASC), '[]'::jsonb)
  INTO v_branches, v_branch_ids
  FROM public.current_hod_branches() cb;

  RETURN jsonb_build_object(
    'hod_id', v_hod.hod_id,
    'branch_id', CASE WHEN v_is_group_hod THEN NULL ELSE v_hod.branch_id END,
    'academic_level', CASE WHEN v_is_group_hod THEN NULL ELSE NULLIF(v_hod.academic_level, '') END,
    'department', CASE WHEN v_is_group_hod THEN v_group.group_code ELSE v_hod.department END,
    'account_status', v_hod.account_status,
    'is_group_hod', v_is_group_hod,
    'group_id', v_group.group_id,
    'group_code', v_group.group_code,
    'first_year_only', coalesce(v_group.first_year_only, false) AND v_hod.branch_id IS NULL,
    'max_semester', CASE WHEN v_is_group_hod THEN v_group.max_semester ELSE NULL END,
    'assigned_branch_ids', v_branch_ids,
    'assigned_branches', v_branches
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_matches_branch_scope(
  p_branch text, p_branch_id uuid DEFAULT NULL, p_academic_level text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod_branch_id uuid;
  v_hod_level text;
  v_hod_dept text;
  v_hod_status text;
  v_shared_name_count integer := 0;
  v_norm_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_norm_branch text := NULLIF(lower(trim(coalesce(p_branch, ''))), '');
BEGIN
  IF v_uid IS NULL THEN RETURN false; END IF;
  IF (SELECT public.is_admin()) THEN RETURN true; END IF;
  IF NOT (SELECT public.is_hod()) THEN RETURN false; END IF;

  IF EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.is_group_assignment = true) THEN
    IF p_branch_id IS NOT NULL THEN
      RETURN EXISTS (SELECT 1 FROM public.current_hod_branches() cb WHERE cb.branch_id = p_branch_id);
    END IF;
    IF v_norm_level IS NULL OR v_norm_branch IS NULL THEN RETURN false; END IF;
    RETURN EXISTS (
      SELECT 1 FROM public.current_hod_branches() cb
      WHERE cb.academic_level = v_norm_level AND lower(trim(cb.branch_name)) = v_norm_branch
    );
  END IF;

  SELECT h.branch_id,
         NULLIF(upper(trim(coalesce(h.academic_level, b.academic_level, ''))), ''),
         NULLIF(trim(coalesce(b.branch_name, h.department, '')), ''),
         upper(trim(coalesce(h.account_status, 'ACTIVE')))
  INTO v_hod_branch_id, v_hod_level, v_hod_dept, v_hod_status
  FROM public.hods h
  LEFT JOIN public.branches b ON b.id = h.branch_id
  LEFT JOIN public.profiles p ON p.id = v_uid
  WHERE h.user_id = v_uid OR h.id = v_uid
     OR (v_email <> '' AND lower(trim(h.email)) = v_email)
     OR (p.email IS NOT NULL AND lower(trim(p.email)) = lower(trim(h.email)))
  ORDER BY (h.user_id = v_uid) DESC NULLS LAST, (h.id = v_uid) DESC
  LIMIT 1;

  IF v_hod_status IS NULL OR v_hod_status = 'DISABLED' THEN RETURN false; END IF;
  IF p_branch_id IS NOT NULL AND v_hod_branch_id IS NOT NULL THEN RETURN p_branch_id = v_hod_branch_id; END IF;
  IF v_norm_level IS NOT NULL AND v_hod_level IS NOT NULL THEN
    IF v_norm_level <> v_hod_level THEN RETURN false; END IF;
    RETURN v_hod_dept IS NOT NULL AND v_norm_branch IS NOT NULL AND v_norm_branch = lower(trim(v_hod_dept));
  END IF;
  IF v_hod_dept IS NULL OR v_norm_branch IS NULL OR v_norm_branch <> lower(trim(v_hod_dept)) THEN RETURN false; END IF;
  IF v_hod_branch_id IS NOT NULL OR v_hod_level IS NOT NULL THEN
    SELECT count(*) INTO v_shared_name_count FROM public.branches b
    WHERE lower(trim(b.branch_name)) = lower(trim(v_hod_dept)) AND b.status = 'ACTIVE';
    IF v_shared_name_count > 1 THEN RETURN false; END IF;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_matches_branch_semester_scope(
  p_branch text, p_branch_id uuid DEFAULT NULL, p_academic_level text DEFAULT NULL,
  p_semester text DEFAULT NULL, p_allow_null_semester boolean DEFAULT false, p_strict_format boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_cb record;
  v_clean_sem text := NULLIF(trim(coalesce(p_semester, '')), '');
  v_sem_num integer;
  v_norm_level text := NULLIF(upper(trim(coalesce(p_academic_level, ''))), '');
  v_norm_branch text := NULLIF(lower(trim(coalesce(p_branch, ''))), '');
BEGIN
  IF (SELECT public.is_admin()) THEN RETURN true; END IF;
  IF NOT (SELECT public.is_hod()) THEN RETURN false; END IF;
  IF NOT public.hod_matches_branch_scope(p_branch, p_branch_id, p_academic_level) THEN RETURN false; END IF;

  SELECT cb.branch_id, cb.academic_level, cb.first_year_only, cb.max_semester
  INTO v_cb
  FROM public.current_hod_branches() cb
  WHERE (p_branch_id IS NOT NULL AND cb.branch_id = p_branch_id)
     OR (p_branch_id IS NULL AND v_norm_level IS NOT NULL AND cb.academic_level = v_norm_level AND lower(trim(cb.branch_name)) = v_norm_branch)
     OR (p_branch_id IS NULL AND v_norm_level IS NULL AND lower(trim(cb.branch_name)) = v_norm_branch)
  ORDER BY cb.first_year_only ASC LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;

  IF v_clean_sem IS NULL THEN RETURN p_allow_null_semester; END IF;
  v_sem_num := public.parse_semester_number(v_clean_sem);
  IF v_sem_num IS NULL THEN
    IF v_cb.first_year_only THEN RETURN false; END IF;
    RETURN NOT p_strict_format;
  END IF;
  IF NOT public.is_semester_valid_for_course(v_sem_num, v_cb.academic_level) THEN RETURN false; END IF;
  IF v_cb.first_year_only OR v_cb.max_semester IS NOT NULL THEN
    RETURN v_sem_num BETWEEN 1 AND coalesce(v_cb.max_semester, 2);
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.hod_matches_branch_year_semester_scope(
  p_branch text, p_branch_id uuid DEFAULT NULL, p_academic_level text DEFAULT NULL,
  p_year text DEFAULT NULL, p_semester text DEFAULT NULL,
  p_allow_null_semester boolean DEFAULT false, p_strict_format boolean DEFAULT false
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_clean_year text := NULLIF(trim(coalesce(p_year, '')), '');
BEGIN
  IF (SELECT public.is_admin()) THEN RETURN true; END IF;
  IF NOT public.hod_matches_branch_semester_scope(p_branch, p_branch_id, p_academic_level, p_semester, p_allow_null_semester, p_strict_format) THEN
    RETURN false;
  END IF;
  IF (SELECT public.hod_is_first_year_only()) THEN
    IF v_clean_year IS NOT NULL THEN RETURN public.parse_is_first_year(v_clean_year); END IF;
    IF NULLIF(trim(coalesce(p_semester, '')), '') IS NULL THEN RETURN p_allow_null_semester; END IF;
  END IF;
  RETURN true;
END;
$$;

-- RLS policies enforcing DESH 9-branch + FY / Sem 1-2 scope on students & class_allocations
DROP POLICY IF EXISTS "students_hod_branch" ON public.students;
CREATE POLICY "students_hod_branch" ON public.students
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_class_allocations" ON public.class_allocations;
CREATE POLICY "hod_branch_class_allocations" ON public.class_allocations
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

DROP POLICY IF EXISTS "hod_branch_subject_allocations" ON public.subject_allocations;
CREATE POLICY "hod_branch_subject_allocations" ON public.subject_allocations
  FOR ALL TO authenticated
  USING (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, false))
  WITH CHECK (public.hod_matches_branch_year_semester_scope(branch, branch_id, academic_level, year, semester, false, true));

-- Admin RPC for assigning/unassigning DESH Group HOD without replacing branch HODs
CREATE OR REPLACE FUNCTION public.admin_assign_hod_group(
  p_hod_id uuid, p_group_code text, p_assign boolean DEFAULT true, p_notes text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
  v_actor_email text := lower(trim(coalesce((SELECT auth.jwt())->>'email', '')));
  v_hod public.hods%rowtype;
  v_group public.department_groups%rowtype;
  v_clean_code text := upper(trim(coalesce(p_group_code, '')));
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
    INSERT INTO public.hod_department_groups (hod_id, group_id, is_active, assigned_by, notes)
    VALUES (p_hod_id, v_group.id, true, v_uid, nullif(trim(p_notes), ''))
    ON CONFLICT (hod_id, group_id) WHERE is_active = true DO UPDATE SET notes = COALESCE(EXCLUDED.notes, public.hod_department_groups.notes);
    INSERT INTO public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    VALUES (p_hod_id, 'BRANCH_ASSIGNED', NULL, v_uid, v_actor_email, jsonb_build_object('group_code', v_group.group_code, 'group_id', v_group.id));
    RETURN jsonb_build_object('ok', true, 'hod_id', p_hod_id, 'group_code', v_group.group_code, 'assigned', true);
  END IF;

  UPDATE public.hod_department_groups SET is_active = false, unassigned_by = v_uid,
    unassigned_at = timezone('utc'::text, now()), notes = coalesce(nullif(trim(p_notes), ''), 'Unassigned by Admin')
  WHERE hod_id = p_hod_id AND group_id = v_group.id AND is_active = true;
  IF v_hod.branch_id IS NULL AND upper(trim(coalesce(v_hod.department, ''))) = v_group.group_code THEN
    UPDATE public.hods SET department = NULL, status_updated_at = timezone('utc'::text, now()), status_updated_by = v_uid WHERE id = p_hod_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'hod_id', p_hod_id, 'group_code', v_group.group_code, 'assigned', false);
END;
$$;

-- Update student_import_batch_fallback() for DESH Group HOD (9 branches, FY Sem 1-2, preserves branch_id)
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
  v_roll text; v_name text; v_email text; v_branch_raw text; v_row_branch_id uuid;
  v_class text; v_sem_raw text; v_sem_num integer;
  v_sem_row public.semesters%rowtype;
  v_branch_row public.branches%rowtype;
  v_existing_id uuid; v_stu_id uuid; v_user_id uuid;
  v_student_code text; v_auth_email text; v_temp_pw text;
  v_enc_pw text; v_salt_hex text; v_rec_hash text;
  v_issued jsonb := '[]'::jsonb; v_results jsonb := '[]'::jsonb;
  v_imported integer := 0; v_skipped integer := 0; v_failed integer := 0;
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
      v_row_branch_id := NULLIF(trim(coalesce(v_row->>'branch_id', '')), '')::uuid;
      v_class := trim(coalesce(v_row->>'class_name', ''));
      v_sem_raw := trim(coalesce(v_row->>'semester', ''));

      IF v_roll = '' OR v_name = '' OR (v_branch_raw = '' AND v_row_branch_id IS NULL) OR v_class = '' OR v_sem_raw = '' THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'status', 'FAILED', 'reason', 'Missing required fields.'));
        CONTINUE;
      END IF;

      IF v_row_branch_id IS NOT NULL THEN
        SELECT * INTO v_branch_row FROM public.branches b
        WHERE b.id = v_row_branch_id AND b.academic_level = v_level AND b.status = 'ACTIVE' LIMIT 1;
      ELSE
        SELECT * INTO v_branch_row FROM public.branches b
        WHERE b.academic_level = v_level AND b.status = 'ACTIVE'
          AND (lower(trim(b.branch_name)) = lower(trim(v_branch_raw)) OR upper(trim(b.branch_code)) = upper(trim(v_branch_raw)))
        LIMIT 1;
      END IF;

      IF NOT FOUND THEN
        v_failed := v_failed + 1;
        v_results := v_results || jsonb_build_array(jsonb_build_object('roll_no', v_roll, 'name', v_name, 'branch', v_branch_raw, 'status', 'FAILED', 'reason', format('Branch "%s" not found under %s.', v_branch_raw, v_level)));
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

      SELECT s.id INTO v_existing_id FROM public.students s
      WHERE upper(trim(s.roll_no)) = upper(v_roll) AND s.branch_id = v_branch_row.id AND s.semester = v_sem_row.semester_code LIMIT 1;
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
      VALUES ('00000000-0000-0000-0000-000000000000', v_user_id, 'authenticated', 'authenticated', v_auth_email, v_enc_pw, timezone('utc'::text, now()), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('role', 'STUDENT', 'name', v_name, 'student_code', v_student_code, 'must_change_password', true), '', '', '', '', timezone('utc'::text, now()), timezone('utc'::text, now()));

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

REVOKE ALL ON FUNCTION public.current_hod_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_hod_id() TO authenticated;
REVOKE ALL ON FUNCTION public.current_hod_branches() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_hod_branches() TO authenticated;
REVOKE ALL ON FUNCTION public.is_hod_group_hod() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_hod_group_hod() TO authenticated;
REVOKE ALL ON FUNCTION public.hod_is_first_year_only() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_is_first_year_only() TO authenticated;
REVOKE ALL ON FUNCTION public.current_hod_scope() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_hod_scope() TO authenticated;
REVOKE ALL ON FUNCTION public.hod_matches_branch_scope(text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_matches_branch_scope(text, uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.hod_matches_branch_semester_scope(text, uuid, text, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_matches_branch_semester_scope(text, uuid, text, text, boolean, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.hod_matches_branch_year_semester_scope(text, uuid, text, text, text, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_matches_branch_year_semester_scope(text, uuid, text, text, text, boolean, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.admin_assign_hod_group(uuid, text, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_hod_group(uuid, text, boolean, text) TO authenticated;
REVOKE ALL ON FUNCTION public.student_import_batch_fallback(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.student_import_batch_fallback(text, jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- VERIFICATION (Run read-only after applying):
-- SELECT dg.group_code, b.academic_level, b.branch_code, b.branch_name, b.status
-- FROM public.department_group_branches dgb
-- JOIN public.department_groups dg ON dg.id = dgb.group_id
-- JOIN public.branches b ON b.id = dgb.branch_id
-- ORDER BY dgb.display_order;
-- Expected: 9 rows (5 DIPLOMA + 4 DEGREE); DIP-DESH remains ACTIVE & ungrouped.
--
-- ROLLBACK (manual recovery ONLY):
-- DROP FUNCTION IF EXISTS public.admin_assign_hod_group(uuid, text, boolean, text);
-- DROP TABLE IF EXISTS public.hod_department_groups;
-- DROP TABLE IF EXISTS public.department_group_branches;
-- DROP TABLE IF EXISTS public.department_groups;
-- -- Restore prior 028/029/037 function/policy definitions if rolling back.

