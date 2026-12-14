-- ============================================================================
-- E-INSTITUTE: HOD STAFF & LAB ASSISTANT RLS PERMISSIONS & TRIGGER
-- Migration: 019_hod_staff_and_lab_assistant_permissions.sql
-- Date: 2026-11-29
-- ============================================================================

-- 1. Profiles Table: Allow HOD to manage FACULTY and LAB_ASSISTANT profiles
DROP POLICY IF EXISTS "hod_select_lab_assistants" ON public.profiles;
DROP POLICY IF EXISTS "hod_manage_staff_profiles" ON public.profiles;

CREATE POLICY "hod_manage_staff_profiles" ON public.profiles
  FOR ALL USING (
    public.is_admin() OR (
      public.is_hod() AND upper(trim(role)) IN ('FACULTY', 'LAB_ASSISTANT')
    )
  )
  WITH CHECK (
    public.is_admin() OR (
      public.is_hod() AND upper(trim(role)) IN ('FACULTY', 'LAB_ASSISTANT')
    )
  );

-- 2. Faculty Table: Ensure HOD can manage faculty/staff in their department
DROP POLICY IF EXISTS "hod_branch_faculty" ON public.faculty;

CREATE POLICY "hod_branch_faculty" ON public.faculty
  FOR ALL USING (
    public.is_admin() OR (
      public.is_hod() AND (department IS NULL OR public.hod_matches_branch(department))
    )
  )
  WITH CHECK (
    public.is_admin() OR (
      public.is_hod() AND (department IS NULL OR public.hod_matches_branch(department))
    )
  );

-- 3. Automatic Profile & Faculty sync trigger on auth.users creation
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_role text;
  v_name text;
  v_dept text;
BEGIN
  v_role := coalesce(new.raw_user_meta_data->>'role', 'STUDENT');
  v_name := coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1));
  v_dept := new.raw_user_meta_data->>'department';

  -- Upsert into public.profiles
  INSERT INTO public.profiles (id, email, role)
  VALUES (new.id, new.email, v_role)
  ON CONFLICT (id) DO UPDATE SET
    email = excluded.email,
    role = coalesce(public.profiles.role, excluded.role);

  -- If the user is FACULTY or LAB_ASSISTANT, auto-sync to public.faculty
  IF upper(trim(v_role)) IN ('FACULTY', 'LAB_ASSISTANT') THEN
    INSERT INTO public.faculty (id, name, email, department)
    VALUES (new.id, v_name, new.email, v_dept)
    ON CONFLICT (id) DO UPDATE SET
      name = excluded.name,
      department = coalesce(excluded.department, public.faculty.department);
  END IF;

  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
