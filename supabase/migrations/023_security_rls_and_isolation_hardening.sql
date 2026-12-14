-- ============================================================================
-- E-INSTITUTE: SECURITY, RLS & DIPLOMA/DEGREE ISOLATION HARDENING
-- Migration: 023_security_rls_and_isolation_hardening.sql
-- Date: 2026-12-07
-- Description:
--   1. Eliminates user_metadata privilege-escalation vector in public.is_admin()
--      and clamps ADMIN self-signup attempts in public.handle_new_user().
--   2. Removes permissive self-insert/self-update policies on public.profiles
--      so non-admins cannot alter their own role or account_status.
--   3. Restores strict HOD branch/level isolation & faculty record ownership
--      overridden by broad policies in migration 017 (subject_allocations,
--      class_allocations, timetables, practicals, assignments, notes,
--      announcements, activities, classrooms, labs).
--   4. Restricts campus_settings mutations to Admin only.
--   5. Restores tight storage.objects SELECT scoping (retaining report-formats).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Harden Role Check Functions (Database-Authoritative Only)
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_account_active() then
    return false;
  end if;

  return exists (
    select 1 from public.profiles
    where (id = auth.uid() or (v_email <> '' and lower(trim(email)) = v_email))
      and upper(trim(role)) = 'ADMIN'
      and upper(trim(coalesce(account_status, 'ACTIVE'))) = 'ACTIVE'
  );
end;
$$;

create or replace function public.is_hod()
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_account_active() then
    return false;
  end if;

  return (
    exists (
      select 1 from public.profiles
      where (id = auth.uid() or (v_email <> '' and lower(trim(email)) = v_email))
        and upper(trim(role)) = 'HOD'
        and upper(trim(coalesce(account_status, 'ACTIVE'))) = 'ACTIVE'
    )
    or exists (
      select 1 from public.hods
      where (user_id = auth.uid() or (v_email <> '' and lower(trim(email)) = v_email))
        and upper(trim(coalesce(account_status, 'ACTIVE'))) = 'ACTIVE'
    )
  );
end;
$$;

create or replace function public.is_admin_or_hod()
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  return public.is_admin() or public.is_hod();
end;
$$;

-- Prevent public auth.signUp user_metadata->>'role' = 'ADMIN' escalation
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_raw_role text;
  v_role text;
  v_name text;
  v_dept text;
begin
  v_raw_role := upper(trim(coalesce(new.raw_user_meta_data->>'role', 'STUDENT')));
  if v_raw_role = 'ADMIN' then
    -- Admins must be provisioned explicitly by existing admins/SQL, never via signup metadata.
    v_role := 'STUDENT';
  elsif v_raw_role in ('HOD', 'FACULTY', 'LAB_ASSISTANT', 'STUDENT', 'ACTIVITY_COORDINATOR', 'TIME_TABLE_COORDINATOR', 'PARENT') then
    v_role := v_raw_role;
  else
    v_role := 'STUDENT';
  end if;

  v_name := coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(new.email, '@', 1));
  v_dept := nullif(trim(new.raw_user_meta_data->>'department'), '');

  insert into public.profiles (id, email, role, must_change_password)
  values (
    new.id,
    lower(trim(new.email)),
    v_role,
    coalesce((new.raw_user_meta_data->>'must_change_password')::boolean, false)
  )
  on conflict (id) do update set
    email = excluded.email,
    role = coalesce(public.profiles.role, excluded.role);

  if v_role in ('FACULTY', 'LAB_ASSISTANT') then
    insert into public.faculty (id, name, email, department)
    values (new.id, v_name, lower(trim(new.email)), v_dept)
    on conflict (id) do update set
      name = excluded.name,
      department = coalesce(excluded.department, public.faculty.department);
  end if;

  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 2. Lock Down public.profiles Self-Modification
-- ----------------------------------------------------------------------------
drop policy if exists "users_insert_own_profile" on public.profiles;
drop policy if exists "users_update_own_profile" on public.profiles;
drop policy if exists "hod_manage_staff_profiles" on public.profiles;
create policy "hod_manage_staff_profiles" on public.profiles
  for all to authenticated
  using (
    public.is_admin()
    or (public.is_account_active() and public.is_hod() and upper(trim(role)) in ('FACULTY', 'LAB_ASSISTANT'))
  )
  with check (
    public.is_admin()
    or (public.is_account_active() and public.is_hod() and upper(trim(role)) in ('FACULTY', 'LAB_ASSISTANT'))
  );

-- ----------------------------------------------------------------------------
-- 3. Restrict campus_settings Writes to Admin Only
-- ----------------------------------------------------------------------------
drop policy if exists "admin_hod_all_campus_settings" on public.campus_settings;
drop policy if exists "admin_all_campus_settings" on public.campus_settings;
create policy "admin_all_campus_settings" on public.campus_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ----------------------------------------------------------------------------
-- 4. Restore Strict HOD Branch/Level Isolation & Faculty Record Ownership
--    (Fixes overly broad write policies from migration 017)
-- ----------------------------------------------------------------------------

-- [CLASSROOMS]
drop policy if exists "classrooms_hod_branch" on public.classrooms;
drop policy if exists "hod_manage_department_classrooms" on public.classrooms;
drop policy if exists "hod_insert_classrooms" on public.classrooms;
drop policy if exists "hod_update_classrooms" on public.classrooms;
drop policy if exists "hod_delete_classrooms" on public.classrooms;
create policy "hod_branch_classrooms" on public.classrooms
  for all to authenticated
  using (
    public.is_admin()
    or (
      public.is_hod()
      and department is not null
      and public.hod_matches_branch_scope(department, branch_id, null)
    )
  )
  with check (
    public.is_admin()
    or (
      public.is_hod()
      and department is not null
      and public.hod_matches_branch_scope(department, branch_id, null)
    )
  );

-- [LABS]
drop policy if exists "labs_hod_branch" on public.labs;
drop policy if exists "hod_manage_department_labs" on public.labs;
drop policy if exists "hod_insert_labs" on public.labs;
drop policy if exists "hod_update_labs" on public.labs;
drop policy if exists "hod_delete_labs" on public.labs;
create policy "hod_branch_labs" on public.labs
  for all to authenticated
  using (
    public.is_admin()
    or (
      public.is_hod()
      and department is not null
      and public.hod_matches_branch_scope(department, branch_id, null)
    )
  )
  with check (
    public.is_admin()
    or (
      public.is_hod()
      and department is not null
      and public.hod_matches_branch_scope(department, branch_id, null)
    )
  );

-- [CLASS_ALLOCATIONS]
drop policy if exists "class_allocations_manage" on public.class_allocations;
drop policy if exists "hod_branch_class_allocations" on public.class_allocations;
create policy "hod_branch_class_allocations" on public.class_allocations
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch(branch))
  with check (public.is_admin() or public.hod_matches_branch(branch));

-- [SUBJECT_ALLOCATIONS] (Supports Diploma vs Degree isolation via 020 columns)
drop policy if exists "subject_allocations_manage" on public.subject_allocations;
drop policy if exists "hod_branch_subject_allocations" on public.subject_allocations;
create policy "hod_branch_subject_allocations" on public.subject_allocations
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch_scope(branch, branch_id, academic_level))
  with check (public.is_admin() or public.hod_matches_branch_scope(branch, branch_id, academic_level));

-- [TIMETABLES] (Supports Diploma vs Degree isolation + Timetable Coordinator)
drop policy if exists "timetables_manage" on public.timetables;
drop policy if exists "hod_branch_timetables" on public.timetables;
drop policy if exists "ttc_all_timetables" on public.timetables;
create policy "hod_branch_timetables" on public.timetables
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch_scope(branch, branch_id, academic_level))
  with check (public.is_admin() or public.hod_matches_branch_scope(branch, branch_id, academic_level));
create policy "ttc_all_timetables" on public.timetables
  for all to authenticated
  using (public.is_timetable_coordinator())
  with check (public.is_timetable_coordinator());

-- [PRACTICALS] (Strict faculty ownership + Diploma/Degree HOD isolation)
drop policy if exists "practicals_faculty_all" on public.practicals;
drop policy if exists "hod_branch_practicals" on public.practicals;
drop policy if exists "faculty_own_practicals" on public.practicals;
create policy "hod_branch_practicals" on public.practicals
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch_scope(branch, branch_id, academic_level))
  with check (public.is_admin() or public.hod_matches_branch_scope(branch, branch_id, academic_level));
create policy "faculty_own_practicals" on public.practicals
  for all to authenticated
  using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

-- [ASSIGNMENTS]
drop policy if exists "assignments_faculty_all" on public.assignments;
drop policy if exists "hod_branch_assignments" on public.assignments;
drop policy if exists "faculty_own_assignments" on public.assignments;
create policy "hod_branch_assignments" on public.assignments
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch(branch))
  with check (public.is_admin() or public.hod_matches_branch(branch));
create policy "faculty_own_assignments" on public.assignments
  for all to authenticated
  using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

-- [NOTES]
drop policy if exists "notes_faculty_all" on public.notes;
drop policy if exists "hod_branch_notes" on public.notes;
drop policy if exists "faculty_own_notes" on public.notes;
create policy "hod_branch_notes" on public.notes
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch(branch))
  with check (public.is_admin() or public.hod_matches_branch(branch));
create policy "faculty_own_notes" on public.notes
  for all to authenticated
  using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

-- [ANNOUNCEMENTS]
drop policy if exists "announcements_faculty_all" on public.announcements;
drop policy if exists "hod_branch_announcements" on public.announcements;
drop policy if exists "faculty_own_announcements" on public.announcements;
create policy "hod_branch_announcements" on public.announcements
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch(branch))
  with check (public.is_admin() or public.hod_matches_branch(branch));
create policy "faculty_own_announcements" on public.announcements
  for all to authenticated
  using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

-- [ACTIVITIES] (Activity Coordinator + Branch-scoped HOD + Admin)
drop policy if exists "activities_manage" on public.activities;
drop policy if exists "hod_branch_activities" on public.activities;
drop policy if exists "activity_coordinator_all_activities" on public.activities;
create policy "hod_branch_activities" on public.activities
  for all to authenticated
  using (public.is_admin() or public.hod_matches_branch(target_branch))
  with check (public.is_admin() or public.hod_matches_branch(target_branch));
create policy "activity_coordinator_all_activities" on public.activities
  for all to authenticated
  using (public.is_activity_coordinator())
  with check (public.is_activity_coordinator());

-- ----------------------------------------------------------------------------
-- 5. Restore Tight Storage Read Scoping (with report-formats support)
-- ----------------------------------------------------------------------------
drop policy if exists "storage_role_select" on storage.objects;
create policy "storage_role_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'e-institute-files'
    and public.is_account_active()
    and (
      owner = auth.uid()
      or public.is_admin()
      or (
        public.is_faculty() and (
          exists (select 1 from public.course_files cf where cf.file_url = storage.objects.name and cf.faculty_id = public.current_faculty_id())
          or exists (select 1 from public.notes n where n.file_url = storage.objects.name and n.faculty_id = public.current_faculty_id())
          or exists (select 1 from public.assignments a where a.file_url = storage.objects.name and a.faculty_id = public.current_faculty_id())
          or exists (
            select 1 from public.assignment_submissions s
            join public.assignments a on a.id = s.assignment_id
            where s.file_url = storage.objects.name and a.faculty_id = public.current_faculty_id()
          )
          or exists (
            select 1 from public.practical_submissions ps
            join public.practicals p on p.id = ps.practical_id
            where ps.file_url = storage.objects.name and p.faculty_id = public.current_faculty_id()
          )
        )
      )
      or (
        public.is_hod() and (
          name like 'report-formats/%'
          or exists (
            select 1 from public.course_files cf
            join public.faculty f on f.id = cf.faculty_id
            where cf.file_url = storage.objects.name and public.hod_matches_branch(f.department)
          )
          or exists (select 1 from public.notes n where n.file_url = storage.objects.name and public.hod_matches_branch(n.branch))
          or exists (select 1 from public.assignments a where a.file_url = storage.objects.name and public.hod_matches_branch(a.branch))
          or exists (
            select 1 from public.assignment_submissions s
            join public.assignments a on a.id = s.assignment_id
            where s.file_url = storage.objects.name and public.hod_matches_branch(a.branch)
          )
          or exists (
            select 1 from public.practical_submissions ps
            join public.practicals p on p.id = ps.practical_id
            where ps.file_url = storage.objects.name and public.hod_matches_branch(p.branch)
          )
          or exists (
            select 1 from public.activities act
            where storage.objects.name = any(act.photo_urls) and (act.target_branch is null or public.hod_matches_branch(act.target_branch))
          )
        )
      )
      or (
        public.is_student() and (
          exists (
            select 1 from public.notes n
            join public.students st on st.id = public.current_student_id()
            where n.file_url = storage.objects.name
              and n.year = st.year and n.branch = st.branch and n.semester = st.semester and n.class_name = st.class_name
          )
          or exists (
            select 1 from public.assignments a
            join public.students st on st.id = public.current_student_id()
            where a.file_url = storage.objects.name
              and a.year = st.year and a.branch = st.branch and a.semester = st.semester and a.class_name = st.class_name
          )
          or exists (select 1 from public.assignment_submissions s where s.file_url = storage.objects.name and s.student_id = public.current_student_id())
          or exists (select 1 from public.practical_submissions ps where ps.file_url = storage.objects.name and ps.student_id = public.current_student_id())
          or exists (select 1 from public.activities act where storage.objects.name = any(act.photo_urls))
        )
      )
      or (public.is_activity_coordinator() and name like 'activity-photos/%')
    )
  );

-- ----------------------------------------------------------------------------
-- 6. Ensure Optional 014 Tables Enforce Active-Account Restrictive RLS
-- ----------------------------------------------------------------------------
do $$
declare
  t text;
  opt_tables text[] := array['subjects', 'class_subjects'];
begin
  foreach t in array opt_tables loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('drop policy if exists "active_account_only_restrictive" on public.%I;', t);
      execute format(
        'create policy "active_account_only_restrictive" on public.%I as restrictive for all to authenticated using (public.is_account_active()) with check (public.is_account_active());',
        t
      );
    end if;
  end loop;
end $$;

-- Reload PostgREST schema cache
notify pgrst, 'reload schema';
