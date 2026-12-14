-- supabase/migrations/011_hod_branch_isolation.sql
-- Enforce strict HOD branch/department-level isolation via RLS.
-- Admin retains full institute-wide access; Faculty, Student, Lab Assistant,
-- Activity Coordinator, and Time Table Coordinator policies remain intact.

create or replace function public.hod_matches_branch(p_branch text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select public.is_hod()
    and nullif(trim(public.current_hod_department()), '') is not null
    and nullif(trim(p_branch), '') is not null
    and lower(trim(p_branch)) = lower(trim(public.current_hod_department()));
$$;

-- 1. Students (branch-isolated for HOD, institute-wide for Admin)
drop policy if exists "hod_all_students" on public.students;
create policy "admin_all_students" on public.students
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_students" on public.students
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

-- 2. Faculty (department-isolated for HOD, institute-wide for Admin)
drop policy if exists "admin_or_hod_all_faculty" on public.faculty;
create policy "admin_all_faculty" on public.faculty
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_faculty" on public.faculty
  for all using (public.hod_matches_branch(department)) with check (public.hod_matches_branch(department));

-- 3. Class Allocations (branch-isolated for HOD, institute-wide for Admin)
drop policy if exists "hod_all_class_allocations" on public.class_allocations;
create policy "admin_all_class_allocations" on public.class_allocations
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_class_allocations" on public.class_allocations
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

-- 4. Subject Allocations (branch-isolated for HOD, institute-wide for Admin)
drop policy if exists "hod_all_subject_allocations" on public.subject_allocations;
create policy "admin_all_subject_allocations" on public.subject_allocations
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_subject_allocations" on public.subject_allocations
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

-- 5. Timetables (branch-isolated for HOD, institute-wide for Admin)
drop policy if exists "hod_all_timetables" on public.timetables;
create policy "admin_all_timetables" on public.timetables
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_timetables" on public.timetables
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

-- 6. Seating Allocations (isolated by linked faculty.department for HOD)
drop policy if exists "hod_all_seating_allocations" on public.seating_allocations;
create policy "admin_all_seating_allocations" on public.seating_allocations
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_seating_allocations" on public.seating_allocations
  for all using (
    exists (
      select 1 from public.faculty f
      where f.id = seating_allocations.faculty_id
        and public.hod_matches_branch(f.department)
    )
  )
  with check (
    exists (
      select 1 from public.faculty f
      where f.id = seating_allocations.faculty_id
        and public.hod_matches_branch(f.department)
    )
  );

-- 7. Faculty Defaulters (isolated by linked faculty.department for HOD)
drop policy if exists "hod_all_faculty_defaulters" on public.faculty_defaulters;
create policy "admin_all_faculty_defaulters" on public.faculty_defaulters
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_faculty_defaulters" on public.faculty_defaulters
  for all using (
    exists (
      select 1 from public.faculty f
      where f.id = faculty_defaulters.faculty_id
        and public.hod_matches_branch(f.department)
    )
  )
  with check (
    exists (
      select 1 from public.faculty f
      where f.id = faculty_defaulters.faculty_id
        and public.hod_matches_branch(f.department)
    )
  );

-- 8. Activities (branch-isolated for HOD via target_branch, institute-wide for Admin)
drop policy if exists "hod_all_activities" on public.activities;
create policy "admin_all_activities" on public.activities
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_activities" on public.activities
  for all using (public.hod_matches_branch(target_branch)) with check (public.hod_matches_branch(target_branch));

-- 9. Faculty-module academic records accessed by HOD (branch-isolated for HOD, institute-wide for Admin)
drop policy if exists "hod_admin_all_theory_sessions" on public.theory_attendance_sessions;
create policy "admin_all_theory_sessions" on public.theory_attendance_sessions
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_theory_sessions" on public.theory_attendance_sessions
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "hod_admin_all_theory_records" on public.theory_attendance_records;
create policy "admin_all_theory_records" on public.theory_attendance_records
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_theory_records" on public.theory_attendance_records
  for all using (
    exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id
        and public.hod_matches_branch(s.branch)
    )
  )
  with check (
    exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id
        and public.hod_matches_branch(s.branch)
    )
  );

drop policy if exists "hod_admin_all_practicals" on public.practicals;
create policy "admin_all_practicals" on public.practicals
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_practicals" on public.practicals
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "hod_admin_all_practical_submissions" on public.practical_submissions;
create policy "admin_all_practical_submissions" on public.practical_submissions
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_practical_submissions" on public.practical_submissions
  for all using (
    exists (
      select 1 from public.practicals p
      where p.id = practical_submissions.practical_id
        and public.hod_matches_branch(p.branch)
    )
  )
  with check (
    exists (
      select 1 from public.practicals p
      where p.id = practical_submissions.practical_id
        and public.hod_matches_branch(p.branch)
    )
  );

drop policy if exists "hod_admin_all_practical_attendance" on public.practical_attendance;
create policy "admin_all_practical_attendance" on public.practical_attendance
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_practical_attendance" on public.practical_attendance
  for all using (
    exists (
      select 1 from public.practicals p
      where p.id = practical_attendance.practical_id
        and public.hod_matches_branch(p.branch)
    )
  )
  with check (
    exists (
      select 1 from public.practicals p
      where p.id = practical_attendance.practical_id
        and public.hod_matches_branch(p.branch)
    )
  );

drop policy if exists "hod_admin_all_assignments" on public.assignments;
create policy "admin_all_assignments" on public.assignments
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_assignments" on public.assignments
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "hod_admin_all_assignment_submissions" on public.assignment_submissions;
create policy "admin_all_assignment_submissions" on public.assignment_submissions
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_assignment_submissions" on public.assignment_submissions
  for all using (
    exists (
      select 1 from public.assignments a
      where a.id = assignment_submissions.assignment_id
        and public.hod_matches_branch(a.branch)
    )
  )
  with check (
    exists (
      select 1 from public.assignments a
      where a.id = assignment_submissions.assignment_id
        and public.hod_matches_branch(a.branch)
    )
  );

drop policy if exists "hod_admin_all_notes" on public.notes;
create policy "admin_all_notes" on public.notes
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_notes" on public.notes
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "hod_admin_all_announcements" on public.announcements;
create policy "admin_all_announcements" on public.announcements
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_announcements" on public.announcements
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "hod_admin_all_course_files" on public.course_files;
create policy "admin_all_course_files" on public.course_files
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_course_files" on public.course_files
  for all using (
    exists (
      select 1 from public.faculty f
      where f.id = course_files.faculty_id
        and public.hod_matches_branch(f.department)
    )
  )
  with check (
    exists (
      select 1 from public.faculty f
      where f.id = course_files.faculty_id
        and public.hod_matches_branch(f.department)
    )
  );

drop policy if exists "hod_admin_all_defaulter_activities" on public.defaulter_activities;
create policy "admin_all_defaulter_activities" on public.defaulter_activities
  for all using (public.is_admin()) with check (public.is_admin());
create policy "hod_branch_defaulter_activities" on public.defaulter_activities
  for all using (
    exists (
      select 1 from public.students s
      where s.id = defaulter_activities.student_id
        and public.hod_matches_branch(s.branch)
    )
  )
  with check (
    exists (
      select 1 from public.students s
      where s.id = defaulter_activities.student_id
        and public.hod_matches_branch(s.branch)
    )
  );
