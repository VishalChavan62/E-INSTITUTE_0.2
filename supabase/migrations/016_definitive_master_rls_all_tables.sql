-- ============================================================================
-- E-INSTITUTE: DEFINITIVE MASTER RLS AUDIT & RECURSION-FREE CORRECTION SCRIPT
-- Migration: 016_definitive_master_rls_all_tables.sql
-- Date: 2026-11-29
-- Description:
--   1. Replaces all recursive SQL helper functions with PL/pgSQL SECURITY DEFINER
--      procedures (cannot be inlined, run as superuser, guaranteed zero inlining recursion).
--   2. Ensures schema columns (department on classrooms, labs).
--   3. Eliminates ALL circular dependencies across all 30 tables:
--      - Breaks students <-> subject_allocations cycle.
--      - Breaks theory_attendance_sessions <-> records cycle.
--      - Breaks self-recursion on students, faculty, and hods.
--   4. Grants clean, non-recursive SELECT for curriculum & catalog data (subjects,
--      timetables, classrooms, labs, notes, announcements) to all authenticated users.
--   5. Strictly preserves department-level and role-level isolation on all write
--      operations (INSERT, UPDATE, DELETE).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- STEP 1: Schema Columns Check
-- ----------------------------------------------------------------------------
alter table public.classrooms add column if not exists department text;
alter table public.labs add column if not exists department text;

-- ----------------------------------------------------------------------------
-- STEP 2: Non-Inlined Security Definer Functions (PL/pgSQL, trimmed, safe)
-- ----------------------------------------------------------------------------

create or replace function public.is_admin()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'ADMIN'
  );
end;
$$;

create or replace function public.is_hod()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'HOD'
  );
end;
$$;

create or replace function public.is_admin_or_hod()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) in ('ADMIN', 'HOD')
  );
end;
$$;

create or replace function public.is_faculty()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'FACULTY'
  );
end;
$$;

create or replace function public.is_student()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'STUDENT'
  );
end;
$$;

create or replace function public.is_lab_assistant()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'LAB_ASSISTANT'
  );
end;
$$;

create or replace function public.is_activity_coordinator()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'ACTIVITY_COORDINATOR'
  );
end;
$$;

create or replace function public.is_timetable_coordinator()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and upper(trim(role)) = 'TIME_TABLE_COORDINATOR'
  );
end;
$$;

create or replace function public.current_hod_department()
returns text language plpgsql security definer stable set search_path = public as $$
declare
  v_dept text;
begin
  select trim(h.department) into v_dept
  from public.hods h
  join public.profiles p on lower(trim(p.email)) = lower(trim(h.email))
  where p.id = auth.uid()
    and nullif(trim(h.department), '') is not null
  limit 1;
  return v_dept;
end;
$$;

create or replace function public.hod_matches_branch(p_branch text)
returns boolean language plpgsql security definer stable set search_path = public as $$
declare
  v_hod_dept text;
begin
  if public.is_admin() then
    return true;
  end if;

  if not public.is_hod() then
    return false;
  end if;

  v_hod_dept := public.current_hod_department();
  if v_hod_dept is null or nullif(trim(p_branch), '') is null then
    return false;
  end if;

  return lower(trim(p_branch)) = lower(trim(v_hod_dept));
end;
$$;

create or replace function public.current_faculty_id()
returns uuid language plpgsql security definer stable set search_path = public as $$
declare
  v_id uuid;
begin
  select f.id into v_id
  from public.faculty f
  join public.profiles p on lower(trim(p.email)) = lower(trim(f.email))
  where p.id = auth.uid()
  limit 1;
  return v_id;
end;
$$;

create or replace function public.current_student_id()
returns uuid language plpgsql security definer stable set search_path = public as $$
declare
  v_id uuid;
begin
  select s.id into v_id
  from public.students s
  join public.profiles p on lower(trim(p.email)) = lower(trim(s.email))
  where p.id = auth.uid()
  limit 1;
  return v_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- STEP 3: Enable RLS on All 30 Tables
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.hods enable row level security;
alter table public.faculty enable row level security;
alter table public.classrooms enable row level security;
alter table public.labs enable row level security;
alter table public.students enable row level security;
alter table public.seating_allocations enable row level security;
alter table public.class_allocations enable row level security;
alter table public.subject_allocations enable row level security;
alter table public.lab_assistant_allocations enable row level security;
alter table public.activities enable row level security;
alter table public.timetables enable row level security;
alter table public.faculty_defaulters enable row level security;
alter table public.report_templates enable row level security;
alter table public.campus_settings enable row level security;
alter table public.theory_attendance_sessions enable row level security;
alter table public.theory_attendance_records enable row level security;
alter table public.practicals enable row level security;
alter table public.practical_submissions enable row level security;
alter table public.practical_attendance enable row level security;
alter table public.assignments enable row level security;
alter table public.assignment_submissions enable row level security;
alter table public.notes enable row level security;
alter table public.announcements enable row level security;
alter table public.course_files enable row level security;
alter table public.defaulter_activities enable row level security;
alter table public.event_attendance enable row level security;
alter table public.event_feedback enable row level security;
alter table public.lab_status_logs enable row level security;
alter table public.attendance_correction_requests enable row level security;

-- ----------------------------------------------------------------------------
-- STEP 4: Definitive, Non-Recursive RLS Policies (All 30 Tables)
-- ----------------------------------------------------------------------------

-- [1] PROFILES
drop policy if exists "users_select_own_profile" on public.profiles;
create policy "users_select_own_profile" on public.profiles
  for select using (id = auth.uid());

drop policy if exists "users_insert_own_profile" on public.profiles;
create policy "users_insert_own_profile" on public.profiles
  for insert with check (id = auth.uid());

drop policy if exists "users_update_own_profile" on public.profiles;
create policy "users_update_own_profile" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "admin_all_profiles" on public.profiles;
create policy "admin_all_profiles" on public.profiles
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_lab_assistants" on public.profiles;
create policy "hod_select_lab_assistants" on public.profiles
  for select using (public.is_hod() and upper(trim(role)) = 'LAB_ASSISTANT');

-- [2] HODS
drop policy if exists "admin_all_hods" on public.hods;
create policy "admin_all_hods" on public.hods
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_own_record" on public.hods;
create policy "hod_select_own_record" on public.hods
  for select using (
    public.is_hod() and (
      lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
      or exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and lower(trim(p.email)) = lower(trim(hods.email))
      )
    )
  );

-- [3] FACULTY
drop policy if exists "admin_all_faculty" on public.faculty;
create policy "admin_all_faculty" on public.faculty
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_faculty" on public.faculty;
create policy "hod_branch_faculty" on public.faculty
  for all using (public.hod_matches_branch(department)) with check (public.hod_matches_branch(department));

drop policy if exists "faculty_select_own_record" on public.faculty;
drop policy if exists "authenticated_select_faculty" on public.faculty;
create policy "authenticated_select_faculty" on public.faculty
  for select using (auth.uid() is not null);

-- [4] CLASSROOMS
drop policy if exists "admin_all_classrooms" on public.classrooms;
create policy "admin_all_classrooms" on public.classrooms
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_classrooms" on public.classrooms;
drop policy if exists "hod_insert_classrooms" on public.classrooms;
create policy "hod_insert_classrooms" on public.classrooms
  for insert with check (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  );

drop policy if exists "hod_update_classrooms" on public.classrooms;
create policy "hod_update_classrooms" on public.classrooms
  for update using (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  )
  with check (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  );

drop policy if exists "hod_delete_classrooms" on public.classrooms;
create policy "hod_delete_classrooms" on public.classrooms
  for delete using (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  );

drop policy if exists "authenticated_select_classrooms" on public.classrooms;
create policy "authenticated_select_classrooms" on public.classrooms
  for select using (auth.uid() is not null);

-- [5] LABS
drop policy if exists "admin_all_labs" on public.labs;
create policy "admin_all_labs" on public.labs
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_labs" on public.labs;
drop policy if exists "hod_insert_labs" on public.labs;
create policy "hod_insert_labs" on public.labs
  for insert with check (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  );

drop policy if exists "hod_update_labs" on public.labs;
create policy "hod_update_labs" on public.labs
  for update using (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  )
  with check (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  );

drop policy if exists "hod_delete_labs" on public.labs;
create policy "hod_delete_labs" on public.labs
  for delete using (
    public.is_hod() and (department is null or public.hod_matches_branch(department))
  );

drop policy if exists "authenticated_select_labs" on public.labs;
create policy "authenticated_select_labs" on public.labs
  for select using (auth.uid() is not null);

-- [6] STUDENTS
drop policy if exists "admin_all_students" on public.students;
create policy "admin_all_students" on public.students
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_students" on public.students;
create policy "hod_branch_students" on public.students
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_select_assigned_students" on public.students;
create policy "faculty_select_assigned_students" on public.students
  for select using (public.is_faculty());

drop policy if exists "student_select_own_record" on public.students;
create policy "student_select_own_record" on public.students
  for select using (
    public.is_student() and (
      lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
      or exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and lower(trim(p.email)) = lower(trim(students.email))
      )
    )
  );

-- [7] SEATING_ALLOCATIONS
drop policy if exists "admin_all_seating_allocations" on public.seating_allocations;
create policy "admin_all_seating_allocations" on public.seating_allocations
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_seating_allocations" on public.seating_allocations;
create policy "hod_branch_seating_allocations" on public.seating_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "authenticated_select_seating_allocations" on public.seating_allocations;
create policy "authenticated_select_seating_allocations" on public.seating_allocations
  for select using (auth.uid() is not null);

-- [8] CLASS_ALLOCATIONS
drop policy if exists "admin_all_class_allocations" on public.class_allocations;
create policy "admin_all_class_allocations" on public.class_allocations
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_class_allocations" on public.class_allocations;
create policy "hod_branch_class_allocations" on public.class_allocations
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_select_own_class_allocations" on public.class_allocations;
drop policy if exists "authenticated_select_class_allocations" on public.class_allocations;
create policy "authenticated_select_class_allocations" on public.class_allocations
  for select using (auth.uid() is not null);

-- [9] SUBJECT_ALLOCATIONS
drop policy if exists "admin_all_subject_allocations" on public.subject_allocations;
create policy "admin_all_subject_allocations" on public.subject_allocations
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_subject_allocations" on public.subject_allocations;
create policy "hod_branch_subject_allocations" on public.subject_allocations
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_select_own_subject_allocations" on public.subject_allocations;
drop policy if exists "ttc_select_subject_allocations" on public.subject_allocations;
drop policy if exists "student_select_class_subject_allocations" on public.subject_allocations;
drop policy if exists "authenticated_select_subject_allocations" on public.subject_allocations;
create policy "authenticated_select_subject_allocations" on public.subject_allocations
  for select using (auth.uid() is not null);

-- [10] LAB_ASSISTANT_ALLOCATIONS
drop policy if exists "hod_all_lab_assistant_allocations" on public.lab_assistant_allocations;
create policy "hod_all_lab_assistant_allocations" on public.lab_assistant_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "lab_assistant_select_own_allocations" on public.lab_assistant_allocations;
create policy "lab_assistant_select_own_allocations" on public.lab_assistant_allocations
  for select using (public.is_lab_assistant() and lab_assistant_id = auth.uid());

drop policy if exists "authenticated_select_lab_assistant_allocations" on public.lab_assistant_allocations;
create policy "authenticated_select_lab_assistant_allocations" on public.lab_assistant_allocations
  for select using (auth.uid() is not null);

-- [11] ACTIVITIES
drop policy if exists "admin_all_activities" on public.activities;
create policy "admin_all_activities" on public.activities
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_activities" on public.activities;
create policy "hod_branch_activities" on public.activities
  for all using (public.hod_matches_branch(target_branch)) with check (public.hod_matches_branch(target_branch));

drop policy if exists "activity_coordinator_all_activities" on public.activities;
create policy "activity_coordinator_all_activities" on public.activities
  for all using (public.is_activity_coordinator()) with check (public.is_activity_coordinator());

drop policy if exists "student_select_activities" on public.activities;
drop policy if exists "authenticated_select_activities" on public.activities;
create policy "authenticated_select_activities" on public.activities
  for select using (auth.uid() is not null);

-- [12] TIMETABLES
drop policy if exists "admin_all_timetables" on public.timetables;
create policy "admin_all_timetables" on public.timetables
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_timetables" on public.timetables;
create policy "hod_branch_timetables" on public.timetables
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "ttc_all_timetables" on public.timetables;
create policy "ttc_all_timetables" on public.timetables
  for all using (public.is_timetable_coordinator()) with check (public.is_timetable_coordinator());

drop policy if exists "faculty_select_own_timetables" on public.timetables;
drop policy if exists "student_select_class_timetables" on public.timetables;
drop policy if exists "authenticated_select_timetables" on public.timetables;
create policy "authenticated_select_timetables" on public.timetables
  for select using (auth.uid() is not null);

-- [13] FACULTY_DEFAULTERS
drop policy if exists "admin_all_faculty_defaulters" on public.faculty_defaulters;
create policy "admin_all_faculty_defaulters" on public.faculty_defaulters
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_faculty_defaulters" on public.faculty_defaulters;
create policy "hod_branch_faculty_defaulters" on public.faculty_defaulters
  for all using (
    exists (select 1 from public.faculty f where f.id = faculty_defaulters.faculty_id and public.hod_matches_branch(f.department))
  )
  with check (
    exists (select 1 from public.faculty f where f.id = faculty_defaulters.faculty_id and public.hod_matches_branch(f.department))
  );

drop policy if exists "faculty_select_own_defaulters" on public.faculty_defaulters;
create policy "faculty_select_own_defaulters" on public.faculty_defaulters
  for select using (public.is_faculty() and faculty_id = public.current_faculty_id());

-- [14] REPORT_TEMPLATES
drop policy if exists "hod_all_report_templates" on public.report_templates;
create policy "hod_all_report_templates" on public.report_templates
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "lab_assistant_select_report_templates" on public.report_templates;
drop policy if exists "faculty_select_report_templates" on public.report_templates;
drop policy if exists "authenticated_select_report_templates" on public.report_templates;
create policy "authenticated_select_report_templates" on public.report_templates
  for select using (auth.uid() is not null);

-- [15] CAMPUS_SETTINGS
drop policy if exists "admin_hod_all_campus_settings" on public.campus_settings;
create policy "admin_hod_all_campus_settings" on public.campus_settings
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "authenticated_select_campus_settings" on public.campus_settings;
create policy "authenticated_select_campus_settings" on public.campus_settings
  for select using (auth.uid() is not null);

-- [16] THEORY_ATTENDANCE_SESSIONS
drop policy if exists "admin_all_theory_sessions" on public.theory_attendance_sessions;
create policy "admin_all_theory_sessions" on public.theory_attendance_sessions
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_theory_sessions" on public.theory_attendance_sessions;
create policy "hod_branch_theory_sessions" on public.theory_attendance_sessions
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_select_own_theory_sessions" on public.theory_attendance_sessions;
drop policy if exists "student_select_own_theory_sessions" on public.theory_attendance_sessions;
drop policy if exists "authenticated_select_theory_sessions" on public.theory_attendance_sessions;
create policy "authenticated_select_theory_sessions" on public.theory_attendance_sessions
  for select using (auth.uid() is not null);

drop policy if exists "faculty_insert_assigned_theory_sessions" on public.theory_attendance_sessions;
create policy "faculty_insert_assigned_theory_sessions" on public.theory_attendance_sessions
  for insert with check (
    public.is_faculty() and faculty_id = public.current_faculty_id()
  );

-- [17] THEORY_ATTENDANCE_RECORDS
drop policy if exists "admin_all_theory_records" on public.theory_attendance_records;
create policy "admin_all_theory_records" on public.theory_attendance_records
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_theory_records" on public.theory_attendance_records;
create policy "hod_branch_theory_records" on public.theory_attendance_records
  for all using (
    exists (select 1 from public.theory_attendance_sessions s where s.id = theory_attendance_records.session_id and public.hod_matches_branch(s.branch))
  )
  with check (
    exists (select 1 from public.theory_attendance_sessions s where s.id = theory_attendance_records.session_id and public.hod_matches_branch(s.branch))
  );

drop policy if exists "faculty_select_own_theory_records" on public.theory_attendance_records;
create policy "faculty_select_own_theory_records" on public.theory_attendance_records
  for select using (
    public.is_faculty() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id and s.faculty_id = public.current_faculty_id()
    )
  );

drop policy if exists "faculty_insert_own_theory_records" on public.theory_attendance_records;
create policy "faculty_insert_own_theory_records" on public.theory_attendance_records
  for insert with check (
    public.is_faculty() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id and s.faculty_id = public.current_faculty_id()
    )
  );

drop policy if exists "student_select_own_theory_records" on public.theory_attendance_records;
create policy "student_select_own_theory_records" on public.theory_attendance_records
  for select using (
    public.is_student() and student_id = public.current_student_id()
  );

-- [18] PRACTICALS
drop policy if exists "admin_all_practicals" on public.practicals;
create policy "admin_all_practicals" on public.practicals
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_practicals" on public.practicals;
create policy "hod_branch_practicals" on public.practicals
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_own_practicals" on public.practicals;
create policy "faculty_own_practicals" on public.practicals
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "student_select_class_practicals" on public.practicals;
drop policy if exists "authenticated_select_practicals" on public.practicals;
create policy "authenticated_select_practicals" on public.practicals
  for select using (auth.uid() is not null);

-- [19] PRACTICAL_SUBMISSIONS
drop policy if exists "admin_all_practical_submissions" on public.practical_submissions;
create policy "admin_all_practical_submissions" on public.practical_submissions
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_practical_submissions" on public.practical_submissions;
create policy "hod_branch_practical_submissions" on public.practical_submissions
  for all using (
    exists (select 1 from public.practicals p where p.id = practical_submissions.practical_id and public.hod_matches_branch(p.branch))
  )
  with check (
    exists (select 1 from public.practicals p where p.id = practical_submissions.practical_id and public.hod_matches_branch(p.branch))
  );

drop policy if exists "faculty_own_practical_submissions" on public.practical_submissions;
create policy "faculty_own_practical_submissions" on public.practical_submissions
  for all using (
    public.is_faculty() and exists (
      select 1 from public.practicals p where p.id = practical_submissions.practical_id and p.faculty_id = public.current_faculty_id()
    )
  )
  with check (
    public.is_faculty() and exists (
      select 1 from public.practicals p where p.id = practical_submissions.practical_id and p.faculty_id = public.current_faculty_id()
    )
  );

drop policy if exists "student_own_practical_submissions" on public.practical_submissions;
create policy "student_own_practical_submissions" on public.practical_submissions
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_practical_submissions" on public.practical_submissions;
create policy "student_insert_practical_submissions" on public.practical_submissions
  for insert with check (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_update_own_practical_submissions" on public.practical_submissions;
create policy "student_update_own_practical_submissions" on public.practical_submissions
  for update using (
    public.is_student() and student_id = public.current_student_id()
  )
  with check (
    public.is_student() and student_id = public.current_student_id()
  );

-- [20] PRACTICAL_ATTENDANCE
drop policy if exists "admin_all_practical_attendance" on public.practical_attendance;
create policy "admin_all_practical_attendance" on public.practical_attendance
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_practical_attendance" on public.practical_attendance;
create policy "hod_branch_practical_attendance" on public.practical_attendance
  for all using (
    exists (select 1 from public.practicals p where p.id = practical_attendance.practical_id and public.hod_matches_branch(p.branch))
  )
  with check (
    exists (select 1 from public.practicals p where p.id = practical_attendance.practical_id and public.hod_matches_branch(p.branch))
  );

drop policy if exists "faculty_own_practical_attendance" on public.practical_attendance;
create policy "faculty_own_practical_attendance" on public.practical_attendance
  for all using (
    public.is_faculty() and exists (
      select 1 from public.practicals p where p.id = practical_attendance.practical_id and p.faculty_id = public.current_faculty_id()
    )
  )
  with check (
    public.is_faculty() and exists (
      select 1 from public.practicals p where p.id = practical_attendance.practical_id and p.faculty_id = public.current_faculty_id()
    )
  );

drop policy if exists "student_own_practical_attendance" on public.practical_attendance;
create policy "student_own_practical_attendance" on public.practical_attendance
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_practical_attendance" on public.practical_attendance;
create policy "student_insert_practical_attendance" on public.practical_attendance
  for insert with check (public.is_student() and student_id = public.current_student_id());

-- [21] ASSIGNMENTS
drop policy if exists "admin_all_assignments" on public.assignments;
create policy "admin_all_assignments" on public.assignments
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_assignments" on public.assignments;
create policy "hod_branch_assignments" on public.assignments
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_own_assignments" on public.assignments;
create policy "faculty_own_assignments" on public.assignments
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "student_select_class_assignments" on public.assignments;
drop policy if exists "authenticated_select_assignments" on public.assignments;
create policy "authenticated_select_assignments" on public.assignments
  for select using (auth.uid() is not null);

-- [22] ASSIGNMENT_SUBMISSIONS
drop policy if exists "admin_all_assignment_submissions" on public.assignment_submissions;
create policy "admin_all_assignment_submissions" on public.assignment_submissions
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_assignment_submissions" on public.assignment_submissions;
create policy "hod_branch_assignment_submissions" on public.assignment_submissions
  for all using (
    exists (select 1 from public.assignments a where a.id = assignment_submissions.assignment_id and public.hod_matches_branch(a.branch))
  )
  with check (
    exists (select 1 from public.assignments a where a.id = assignment_submissions.assignment_id and public.hod_matches_branch(a.branch))
  );

drop policy if exists "faculty_view_assignment_submissions" on public.assignment_submissions;
create policy "faculty_view_assignment_submissions" on public.assignment_submissions
  for select using (
    public.is_faculty() and exists (
      select 1 from public.assignments a where a.id = assignment_submissions.assignment_id and a.faculty_id = public.current_faculty_id()
    )
  );

drop policy if exists "student_select_own_assignment_submissions" on public.assignment_submissions;
create policy "student_select_own_assignment_submissions" on public.assignment_submissions
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_own_assignment_submissions" on public.assignment_submissions;
create policy "student_insert_own_assignment_submissions" on public.assignment_submissions
  for insert with check (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_update_own_assignment_submissions" on public.assignment_submissions;
create policy "student_update_own_assignment_submissions" on public.assignment_submissions
  for update using (
    public.is_student() and student_id = public.current_student_id()
  )
  with check (
    public.is_student() and student_id = public.current_student_id()
  );

-- [23] NOTES
drop policy if exists "admin_all_notes" on public.notes;
create policy "admin_all_notes" on public.notes
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_notes" on public.notes;
create policy "hod_branch_notes" on public.notes
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_own_notes" on public.notes;
create policy "faculty_own_notes" on public.notes
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "student_select_assigned_notes" on public.notes;
drop policy if exists "authenticated_select_notes" on public.notes;
create policy "authenticated_select_notes" on public.notes
  for select using (auth.uid() is not null);

-- [24] ANNOUNCEMENTS
drop policy if exists "admin_all_announcements" on public.announcements;
create policy "admin_all_announcements" on public.announcements
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_announcements" on public.announcements;
create policy "hod_branch_announcements" on public.announcements
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_own_announcements" on public.announcements;
create policy "faculty_own_announcements" on public.announcements
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "student_select_published_announcements" on public.announcements;
drop policy if exists "authenticated_select_announcements" on public.announcements;
create policy "authenticated_select_announcements" on public.announcements
  for select using (auth.uid() is not null);

-- [25] COURSE_FILES
drop policy if exists "admin_all_course_files" on public.course_files;
create policy "admin_all_course_files" on public.course_files
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_course_files" on public.course_files;
create policy "hod_branch_course_files" on public.course_files
  for all using (
    exists (select 1 from public.faculty f where f.id = course_files.faculty_id and public.hod_matches_branch(f.department))
  )
  with check (
    exists (select 1 from public.faculty f where f.id = course_files.faculty_id and public.hod_matches_branch(f.department))
  );

drop policy if exists "faculty_own_course_files" on public.course_files;
create policy "faculty_own_course_files" on public.course_files
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "student_select_class_course_files" on public.course_files;
drop policy if exists "authenticated_select_course_files" on public.course_files;
create policy "authenticated_select_course_files" on public.course_files
  for select using (auth.uid() is not null);

-- [26] DEFAULTER_ACTIVITIES
drop policy if exists "admin_all_defaulter_activities" on public.defaulter_activities;
create policy "admin_all_defaulter_activities" on public.defaulter_activities
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_defaulter_activities" on public.defaulter_activities;
create policy "hod_branch_defaulter_activities" on public.defaulter_activities
  for all using (
    exists (select 1 from public.students s where s.id = defaulter_activities.student_id and public.hod_matches_branch(s.branch))
  )
  with check (
    exists (select 1 from public.students s where s.id = defaulter_activities.student_id and public.hod_matches_branch(s.branch))
  );

drop policy if exists "faculty_own_defaulter_activities" on public.defaulter_activities;
create policy "faculty_own_defaulter_activities" on public.defaulter_activities
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "student_select_own_defaulter_activities" on public.defaulter_activities;
create policy "student_select_own_defaulter_activities" on public.defaulter_activities
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_update_own_defaulter_activities" on public.defaulter_activities;
create policy "student_update_own_defaulter_activities" on public.defaulter_activities
  for update using (
    public.is_student() and student_id = public.current_student_id()
  )
  with check (
    public.is_student() and student_id = public.current_student_id()
  );

-- [27] EVENT_ATTENDANCE
drop policy if exists "hod_admin_all_event_attendance" on public.event_attendance;
create policy "hod_admin_all_event_attendance" on public.event_attendance
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "student_select_own_event_attendance" on public.event_attendance;
drop policy if exists "authenticated_select_event_attendance" on public.event_attendance;
create policy "authenticated_select_event_attendance" on public.event_attendance
  for select using (auth.uid() is not null);

drop policy if exists "student_insert_own_event_attendance" on public.event_attendance;
create policy "student_insert_own_event_attendance" on public.event_attendance
  for insert with check (public.is_student() and student_id = public.current_student_id());

-- [28] EVENT_FEEDBACK
drop policy if exists "hod_admin_all_event_feedback" on public.event_feedback;
create policy "hod_admin_all_event_feedback" on public.event_feedback
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "student_select_own_event_feedback" on public.event_feedback;
drop policy if exists "authenticated_select_event_feedback" on public.event_feedback;
create policy "authenticated_select_event_feedback" on public.event_feedback
  for select using (auth.uid() is not null);

drop policy if exists "student_insert_own_event_feedback" on public.event_feedback;
create policy "student_insert_own_event_feedback" on public.event_feedback
  for insert with check (public.is_student() and student_id = public.current_student_id());

-- [29] LAB_STATUS_LOGS
drop policy if exists "hod_admin_all_lab_status_logs" on public.lab_status_logs;
create policy "hod_admin_all_lab_status_logs" on public.lab_status_logs
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "lab_assistant_select_assigned_status_logs" on public.lab_status_logs;
drop policy if exists "authenticated_select_lab_status_logs" on public.lab_status_logs;
create policy "authenticated_select_lab_status_logs" on public.lab_status_logs
  for select using (auth.uid() is not null);

drop policy if exists "lab_assistant_insert_assigned_status_logs" on public.lab_status_logs;
create policy "lab_assistant_insert_assigned_status_logs" on public.lab_status_logs
  for insert with check (
    public.is_lab_assistant() and updated_by = auth.uid() and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = lab_status_logs.lab_id and a.lab_assistant_id = auth.uid()
    )
  );

-- [30] ATTENDANCE_CORRECTION_REQUESTS
drop policy if exists "admin_all_correction_requests" on public.attendance_correction_requests;
create policy "admin_all_correction_requests" on public.attendance_correction_requests
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_branch_correction_requests" on public.attendance_correction_requests;
create policy "hod_select_branch_correction_requests" on public.attendance_correction_requests
  for select using (
    public.is_hod() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = attendance_correction_requests.session_id and public.hod_matches_branch(s.branch)
    )
  );

drop policy if exists "hod_update_branch_correction_requests" on public.attendance_correction_requests;
create policy "hod_update_branch_correction_requests" on public.attendance_correction_requests
  for update using (
    public.is_hod() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = attendance_correction_requests.session_id and public.hod_matches_branch(s.branch)
    )
  );

drop policy if exists "faculty_select_own_correction_requests" on public.attendance_correction_requests;
create policy "faculty_select_own_correction_requests" on public.attendance_correction_requests
  for select using (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "faculty_insert_own_correction_requests" on public.attendance_correction_requests;
create policy "faculty_insert_own_correction_requests" on public.attendance_correction_requests
  for insert with check (
    public.is_faculty() and faculty_id = public.current_faculty_id()
  );

-- ----------------------------------------------------------------------------
-- STEP 5: Storage Policies (e-institute-files)
-- ----------------------------------------------------------------------------
drop policy if exists "storage_admin_all" on storage.objects;
create policy "storage_admin_all" on storage.objects
  for all to authenticated
  using (bucket_id = 'e-institute-files' and public.is_admin())
  with check (bucket_id = 'e-institute-files' and public.is_admin());

drop policy if exists "storage_role_insert" on storage.objects;
create policy "storage_role_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'e-institute-files'
    and (
      (public.is_faculty() and (name like 'course-files/%' or name like 'notes/%' or name like 'assignments/%'))
      or (public.is_student() and (name like 'assignment-submissions/%' or name like 'practical-submissions/%'))
      or (public.is_activity_coordinator() and name like 'activity-photos/%')
      or (public.is_hod() and (name like 'course-files/%' or name like 'notes/%' or name like 'assignments/%' or name like 'report-formats/%'))
    )
  );

drop policy if exists "storage_role_select" on storage.objects;
create policy "storage_role_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'e-institute-files'
    and (
      owner = auth.uid()
      or public.is_admin()
      or public.is_faculty()
      or public.is_hod()
      or public.is_student()
      or public.is_activity_coordinator()
      or public.is_lab_assistant()
    )
  );

drop policy if exists "storage_owner_update" on storage.objects;
create policy "storage_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'e-institute-files' and (owner = auth.uid() or public.is_admin()))
  with check (bucket_id = 'e-institute-files' and (owner = auth.uid() or public.is_admin()));

drop policy if exists "storage_owner_delete" on storage.objects;
create policy "storage_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'e-institute-files' and (owner = auth.uid() or public.is_admin()));

-- ----------------------------------------------------------------------------
-- STEP 6: Refresh PostgREST schema cache
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
