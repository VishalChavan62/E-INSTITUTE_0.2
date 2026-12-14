-- supabase/migrations/012_storage_rls_hardening.sql
-- Strict role-based, branch-isolated, and student-scoped RLS on storage.objects
-- for the private 'e-institute-files' bucket.

drop policy if exists "authenticated_upload_files" on storage.objects;
drop policy if exists "authenticated_read_files" on storage.objects;
drop policy if exists "authenticated_delete_own_files" on storage.objects;
drop policy if exists "storage_admin_all" on storage.objects;
drop policy if exists "storage_role_insert" on storage.objects;
drop policy if exists "storage_role_select" on storage.objects;
drop policy if exists "storage_owner_update" on storage.objects;
drop policy if exists "storage_owner_delete" on storage.objects;

-- 1. Admin: full access to e-institute-files
create policy "storage_admin_all" on storage.objects
  for all to authenticated
  using (bucket_id = 'e-institute-files' and public.is_admin())
  with check (bucket_id = 'e-institute-files' and public.is_admin());

-- 2. Role-based INSERT (folder-scoped)
create policy "storage_role_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'e-institute-files'
    and (
      (public.is_faculty() and (name like 'course-files/%' or name like 'notes/%' or name like 'assignments/%'))
      or (public.is_student() and (name like 'assignment-submissions/%' or name like 'practical-submissions/%'))
      or (public.is_activity_coordinator() and name like 'activity-photos/%')
      or (public.is_hod() and (name like 'course-files/%' or name like 'notes/%' or name like 'assignments/%'))
    )
  );

-- 3. Role-based & Branch/Class-scoped SELECT
create policy "storage_role_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'e-institute-files'
    and (
      owner = auth.uid()
      -- Faculty: own uploaded course_files, notes, assignments, or student submissions for their own assignments/practicals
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
      -- HOD: branch-isolated read access
      or (
        public.is_hod() and (
          exists (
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
            where storage.objects.name = any(act.photo_urls) and public.hod_matches_branch(act.target_branch)
          )
        )
      )
      -- Student: only notes/assignments for their class, own submissions, and visible activity photos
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
          or exists (
            select 1 from public.assignment_submissions s
            where s.file_url = storage.objects.name and s.student_id = public.current_student_id()
          )
          or exists (
            select 1 from public.practical_submissions ps
            where ps.file_url = storage.objects.name and ps.student_id = public.current_student_id()
          )
          or exists (
            select 1 from public.activities act
            where storage.objects.name = any(act.photo_urls)
          )
        )
      )
      -- Activity Coordinator: activity photos
      or (public.is_activity_coordinator() and name like 'activity-photos/%')
    )
  );

-- 4. Owner-only UPDATE and DELETE
create policy "storage_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'e-institute-files' and owner = auth.uid())
  with check (bucket_id = 'e-institute-files' and owner = auth.uid());

create policy "storage_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'e-institute-files' and owner = auth.uid());
