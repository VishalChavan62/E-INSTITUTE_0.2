-- ============================================================================
-- E-INSTITUTE: Complete Consolidated Database Schema, Functions, RLS & Storage
-- Consolidates migrations 001 through 011 safely and idempotently.
-- Safe to run in Supabase SQL Editor on a fresh or partially-migrated project.
-- ============================================================================

-- 1. Required Extensions
create extension if not exists "uuid-ossp";

-- 2. Tables (in foreign-key dependency order)

-- [1] profiles
create table if not exists public.profiles (
  id uuid primary key,
  email text not null unique,
  role text not null check (role in (
    'ADMIN','HOD','FACULTY','LAB_ASSISTANT','STUDENT',
    'ACTIVITY_COORDINATOR','TIME_TABLE_COORDINATOR','PARENT'
  )),
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [2] hods
create table if not exists public.hods (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  email text not null unique,
  department text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [3] faculty
create table if not exists public.faculty (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  email text not null unique,
  department text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [4] classrooms
create table if not exists public.classrooms (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  capacity integer,
  department text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [5] labs
create table if not exists public.labs (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  location text,
  department text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [6] students
create table if not exists public.students (
  id uuid primary key default uuid_generate_v4(),
  roll_no text not null,
  name text not null,
  email text,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  attendance_percentage numeric(5,2) not null default 100.00,
  is_defaulter boolean not null default false,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  unique (roll_no, branch, semester)
);

-- [7] seating_allocations
create table if not exists public.seating_allocations (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  room_location text not null,
  seat_number text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [8] class_allocations
create table if not exists public.class_allocations (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  classroom_id uuid references public.classrooms(id) on delete set null,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [9] subject_allocations
create table if not exists public.subject_allocations (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  subject_name text not null,
  subject_code text,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [10] lab_assistant_allocations
create table if not exists public.lab_assistant_allocations (
  id uuid primary key default uuid_generate_v4(),
  lab_assistant_id uuid not null references public.profiles(id) on delete cascade,
  lab_id uuid not null references public.labs(id) on delete cascade,
  notes text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [11] activities
create table if not exists public.activities (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  description text,
  activity_date date not null,
  target_branch text,
  target_class text,
  speaker_name text,
  event_time time,
  guest_details text,
  photo_urls text[] not null default '{}',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [12] timetables
create table if not exists public.timetables (
  id uuid primary key default uuid_generate_v4(),
  day_of_week text not null check (day_of_week in ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday')),
  start_time time not null,
  end_time time not null,
  subject_name text not null,
  faculty_id uuid references public.faculty(id) on delete set null,
  classroom_id uuid references public.classrooms(id) on delete set null,
  year text not null default '',
  branch text not null,
  semester text not null,
  class_name text not null,
  original_faculty_id uuid references public.faculty(id) on delete set null,
  adjustment_reason text,
  adjusted_at timestamp with time zone,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [13] faculty_defaulters
create table if not exists public.faculty_defaulters (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  reason text not null,
  report_date date not null default current_date,
  period_type text not null check (period_type in ('Week','Month','Semester')),
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [14] report_templates
create table if not exists public.report_templates (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  report_category text not null check (report_category in (
    'STUDENT_REPORT','STUDENT_DEFAULTER','FACULTY_LIST','FACULTY_DEFAULTER',
    'CLASS_WISE','SEMESTER_WISE','WEEK_WISE','MONTH_WISE','YEAR_WISE',
    'BRANCH_WISE','DAY_WISE','LAB_WISE'
  )),
  file_name text not null,
  file_type text not null check (file_type in ('xlsx','csv','html','json')),
  template_schema jsonb not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [15] campus_settings
create table if not exists public.campus_settings (
  id uuid primary key default uuid_generate_v4(),
  campus_name text not null default 'E-Institute Campus',
  latitude double precision not null,
  longitude double precision not null,
  radius_meters integer not null default 200,
  updated_at timestamp with time zone default timezone('utc'::text, now())
);

-- [16] theory_attendance_sessions
create table if not exists public.theory_attendance_sessions (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  subject_allocation_id uuid references public.subject_allocations(id) on delete set null,
  subject_name text not null,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  lecture_date date not null default current_date,
  start_time time not null,
  end_time time not null,
  faculty_lat double precision not null,
  faculty_lng double precision not null,
  created_at timestamp with time zone default timezone('utc'::text, now()),
  constraint unique_faculty_lecture_session unique (faculty_id, branch, class_name, subject_name, lecture_date, start_time, end_time)
);

-- [17] theory_attendance_records
create table if not exists public.theory_attendance_records (
  id uuid primary key default uuid_generate_v4(),
  session_id uuid not null references public.theory_attendance_sessions(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null check (status in ('PRESENT', 'ABSENT')),
  created_at timestamp with time zone default timezone('utc'::text, now()),
  unique (session_id, student_id)
);

-- [18] practicals
create table if not exists public.practicals (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  title text not null,
  description text,
  subject_name text not null,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  practical_date date not null,
  practical_time time not null,
  max_marks integer not null check (max_marks > 0),
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [19] practical_submissions
create table if not exists public.practical_submissions (
  id uuid primary key default uuid_generate_v4(),
  practical_id uuid not null references public.practicals(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  submission_text text,
  file_url text,
  marks_obtained integer,
  status text not null default 'SUBMITTED' check (status in ('SUBMITTED', 'EVALUATED')),
  submitted_at timestamp with time zone default timezone('utc'::text, now()),
  unique (practical_id, student_id)
);

-- [20] practical_attendance
create table if not exists public.practical_attendance (
  id uuid primary key default uuid_generate_v4(),
  practical_id uuid not null references public.practicals(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null default 'PRESENT' check (status in ('PRESENT', 'ABSENT')),
  student_lat double precision,
  student_lng double precision,
  recorded_at timestamp with time zone default timezone('utc'::text, now()),
  unique (practical_id, student_id)
);

-- [21] assignments
create table if not exists public.assignments (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  title text not null,
  description text,
  subject_name text not null,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  due_date date,
  file_url text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [22] assignment_submissions
create table if not exists public.assignment_submissions (
  id uuid primary key default uuid_generate_v4(),
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  file_url text,
  notes text,
  submitted_at timestamp with time zone default timezone('utc'::text, now()),
  unique (assignment_id, student_id)
);

-- [23] notes
create table if not exists public.notes (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  title text not null,
  description text,
  subject_name text not null,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  file_url text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [24] announcements
create table if not exists public.announcements (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  title text not null,
  content text not null,
  year text,
  branch text,
  semester text,
  class_name text,
  is_published boolean not null default true,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [25] course_files
create table if not exists public.course_files (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  title text not null,
  document_type text not null check (document_type in ('LAB_DOCUMENT', 'TEACHING_PLAN', 'OTHER')),
  subject_name text not null,
  file_url text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [26] defaulter_activities
create table if not exists public.defaulter_activities (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  activity_title text not null,
  description text,
  due_date date,
  status text not null default 'ASSIGNED' check (status in ('ASSIGNED', 'COMPLETED')),
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- [27] event_attendance
create table if not exists public.event_attendance (
  id uuid primary key default uuid_generate_v4(),
  activity_id uuid not null references public.activities(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null default 'PRESENT' check (status in ('PRESENT')),
  recorded_at timestamp with time zone default timezone('utc'::text, now()),
  unique (activity_id, student_id)
);

-- [28] event_feedback
create table if not exists public.event_feedback (
  id uuid primary key default uuid_generate_v4(),
  activity_id uuid not null references public.activities(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comments text not null,
  submitted_at timestamp with time zone default timezone('utc'::text, now()),
  unique (activity_id, student_id)
);

-- [29] lab_status_logs
create table if not exists public.lab_status_logs (
  id uuid primary key default uuid_generate_v4(),
  lab_id uuid not null references public.labs(id) on delete cascade,
  updated_by uuid not null references public.profiles(id) on delete cascade,
  working_systems integer not null check (working_systems >= 0),
  non_working_systems integer not null default 0 check (non_working_systems >= 0),
  internet_status text not null check (internet_status in ('ONLINE', 'OFFLINE', 'INTERMITTENT')),
  system_info text,
  system_features text,
  live_status text not null check (live_status in ('OPERATIONAL', 'MAINTENANCE', 'CLOSED')),
  semester text,
  status_date date not null default current_date,
  updated_at timestamp with time zone default timezone('utc'::text, now())
);

-- [30] attendance_correction_requests
create table if not exists public.attendance_correction_requests (
  id uuid primary key default uuid_generate_v4(),
  session_id uuid not null references public.theory_attendance_sessions(id) on delete cascade,
  record_id uuid not null references public.theory_attendance_records(id) on delete cascade,
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  original_status text not null check (original_status in ('PRESENT', 'ABSENT')),
  requested_status text not null check (requested_status in ('PRESENT', 'ABSENT')),
  reason text not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
  rejection_remarks text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamp with time zone,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

create unique index if not exists unique_pending_correction_per_record
  on public.attendance_correction_requests (record_id)
  where (status = 'PENDING');

-- ============================================================================
-- 3. Security Helper Functions (SECURITY DEFINER, non-recursive)
-- ============================================================================

create or replace function public.is_admin()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where (id = auth.uid() or lower(trim(email)) = lower(trim(auth.jwt()->>'email')))
      and upper(trim(role)) = 'ADMIN'
  ) or (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) = 'ADMIN');
end;
$$;

create or replace function public.is_hod()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where (id = auth.uid() or lower(trim(email)) = lower(trim(auth.jwt()->>'email')))
      and upper(trim(role)) = 'HOD'
  ) or exists (
    select 1 from public.hods
    where lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
  ) or (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) = 'HOD');
end;
$$;

create or replace function public.is_admin_or_hod()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where (id = auth.uid() or lower(trim(email)) = lower(trim(auth.jwt()->>'email')))
      and upper(trim(role)) in ('ADMIN', 'HOD')
  ) or exists (
    select 1 from public.hods
    where lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
  ) or (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) in ('ADMIN', 'HOD'));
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

create or replace function public.is_faculty()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (select 1 from public.profiles where id = auth.uid() and upper(trim(role)) = 'FACULTY');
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

create or replace function public.is_student()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (select 1 from public.profiles where id = auth.uid() and upper(trim(role)) = 'STUDENT');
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

create or replace function public.is_lab_assistant()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (select 1 from public.profiles where id = auth.uid() and upper(trim(role)) = 'LAB_ASSISTANT');
end;
$$;

create or replace function public.is_activity_coordinator()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (select 1 from public.profiles where id = auth.uid() and upper(trim(role)) = 'ACTIVITY_COORDINATOR');
end;
$$;

create or replace function public.is_timetable_coordinator()
returns boolean language plpgsql security definer stable set search_path = public as $$
begin
  return exists (select 1 from public.profiles where id = auth.uid() and upper(trim(role)) = 'TIME_TABLE_COORDINATOR');
end;
$$;

-- Atomic HOD Attendance Correction Review RPC
create or replace function public.review_attendance_correction(
  p_request_id uuid,
  p_decision text,
  p_remarks text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req record;
  v_hod_dept text;
begin
  if not public.is_hod() then
    raise exception 'Only authorized HODs can review attendance correction requests.';
  end if;

  if p_decision not in ('APPROVED', 'REJECTED') then
    raise exception 'Invalid decision. Must be APPROVED or REJECTED.';
  end if;

  select r.*, s.branch
  into v_req
  from public.attendance_correction_requests r
  join public.theory_attendance_sessions s on s.id = r.session_id
  where r.id = p_request_id;

  if not found then
    raise exception 'Correction request not found.';
  end if;

  if v_req.faculty_id = public.current_faculty_id() then
    raise exception 'Faculty cannot approve or reject their own correction request.';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'This correction request has already been reviewed.';
  end if;

  if not public.hod_matches_branch(v_req.branch) then
    raise exception 'You are not authorized to review requests for branch %.', v_req.branch;
  end if;

  if p_decision = 'REJECTED' and nullif(trim(p_remarks), '') is null then
    raise exception 'Rejection remarks are required when rejecting a request.';
  end if;

  if p_decision = 'APPROVED' then
    update public.theory_attendance_records
    set status = v_req.requested_status
    where id = v_req.record_id;
  end if;

  update public.attendance_correction_requests
  set status = p_decision,
      rejection_remarks = case when p_decision = 'REJECTED' then trim(p_remarks) else null end,
      reviewed_by = auth.uid(),
      reviewed_at = timezone('utc'::text, now())
  where id = p_request_id;
end;
$$;

-- ============================================================================
-- 4. Enable Row Level Security on All 30 Tables
-- ============================================================================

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

-- ============================================================================
-- 5. Row Level Security Policies (Idempotent)
-- ============================================================================

-- profiles
drop policy if exists "users_select_own_profile" on public.profiles;
create policy "users_select_own_profile" on public.profiles
  for select using (id = auth.uid());

drop policy if exists "admin_all_profiles" on public.profiles;
create policy "admin_all_profiles" on public.profiles
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_lab_assistants" on public.profiles;
create policy "hod_select_lab_assistants" on public.profiles
  for select using (public.is_hod() and role = 'LAB_ASSISTANT');

-- hods
drop policy if exists "admin_all_hods" on public.hods;
create policy "admin_all_hods" on public.hods
  for all using (public.is_admin()) with check (public.is_admin());

-- faculty
drop policy if exists "admin_all_faculty" on public.faculty;
create policy "admin_all_faculty" on public.faculty
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_faculty" on public.faculty;
create policy "hod_branch_faculty" on public.faculty
  for all using (public.hod_matches_branch(department)) with check (public.hod_matches_branch(department));

drop policy if exists "faculty_select_own_record" on public.faculty;
create policy "faculty_select_own_record" on public.faculty
  for select using (
    public.is_faculty() and (
      lower(trim(email)) = lower(trim(auth.jwt()->>'email'))
      or exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and lower(trim(p.email)) = lower(trim(faculty.email))
      )
    )
  );

drop policy if exists "ttc_select_faculty" on public.faculty;
create policy "ttc_select_faculty" on public.faculty
  for select using (public.is_timetable_coordinator());

-- classrooms
drop policy if exists "admin_all_classrooms" on public.classrooms;
create policy "admin_all_classrooms" on public.classrooms
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_classrooms" on public.classrooms;
create policy "hod_select_classrooms" on public.classrooms
  for select using (public.is_hod());

drop policy if exists "ttc_select_classrooms" on public.classrooms;
create policy "ttc_select_classrooms" on public.classrooms
  for select using (public.is_timetable_coordinator());

-- labs
drop policy if exists "admin_all_labs" on public.labs;
create policy "admin_all_labs" on public.labs
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_select_labs" on public.labs;
create policy "hod_select_labs" on public.labs
  for select using (public.is_hod());

drop policy if exists "lab_assistant_select_assigned_labs" on public.labs;
create policy "lab_assistant_select_assigned_labs" on public.labs
  for select using (
    public.is_lab_assistant() and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = labs.id and a.lab_assistant_id = auth.uid()
    )
  );

-- students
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

-- seating_allocations
drop policy if exists "admin_all_seating_allocations" on public.seating_allocations;
create policy "admin_all_seating_allocations" on public.seating_allocations
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_seating_allocations" on public.seating_allocations;
create policy "hod_branch_seating_allocations" on public.seating_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "authenticated_select_seating_allocations" on public.seating_allocations;
create policy "authenticated_select_seating_allocations" on public.seating_allocations
  for select using (auth.uid() is not null);

-- class_allocations
drop policy if exists "admin_all_class_allocations" on public.class_allocations;
drop policy if exists "hod_branch_class_allocations" on public.class_allocations;
drop policy if exists "class_allocations_manage" on public.class_allocations;
create policy "class_allocations_manage" on public.class_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "faculty_select_own_class_allocations" on public.class_allocations;
drop policy if exists "ttc_select_class_allocations" on public.class_allocations;
drop policy if exists "authenticated_select_class_allocations" on public.class_allocations;
create policy "authenticated_select_class_allocations" on public.class_allocations
  for select using (auth.uid() is not null);

-- subject_allocations
drop policy if exists "admin_all_subject_allocations" on public.subject_allocations;
drop policy if exists "hod_branch_subject_allocations" on public.subject_allocations;
drop policy if exists "subject_allocations_manage" on public.subject_allocations;
create policy "subject_allocations_manage" on public.subject_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "faculty_select_own_subject_allocations" on public.subject_allocations;
drop policy if exists "ttc_select_subject_allocations" on public.subject_allocations;
drop policy if exists "student_select_class_subject_allocations" on public.subject_allocations;
drop policy if exists "authenticated_select_subject_allocations" on public.subject_allocations;
create policy "authenticated_select_subject_allocations" on public.subject_allocations
  for select using (auth.uid() is not null);

-- lab_assistant_allocations
drop policy if exists "hod_all_lab_assistant_allocations" on public.lab_assistant_allocations;
create policy "hod_all_lab_assistant_allocations" on public.lab_assistant_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "lab_assistant_select_own_allocations" on public.lab_assistant_allocations;
create policy "lab_assistant_select_own_allocations" on public.lab_assistant_allocations
  for select using (public.is_lab_assistant() and lab_assistant_id = auth.uid());

drop policy if exists "authenticated_select_lab_assistant_allocations" on public.lab_assistant_allocations;
create policy "authenticated_select_lab_assistant_allocations" on public.lab_assistant_allocations
  for select using (auth.uid() is not null);

-- activities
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

-- timetables
drop policy if exists "admin_all_timetables" on public.timetables;
drop policy if exists "hod_branch_timetables" on public.timetables;
drop policy if exists "ttc_all_timetables" on public.timetables;
drop policy if exists "timetables_manage" on public.timetables;
create policy "timetables_manage" on public.timetables
  for all using (public.is_admin_or_hod() or public.is_timetable_coordinator())
  with check (public.is_admin_or_hod() or public.is_timetable_coordinator());

drop policy if exists "faculty_select_own_timetables" on public.timetables;
drop policy if exists "student_select_class_timetables" on public.timetables;
drop policy if exists "authenticated_select_timetables" on public.timetables;
create policy "authenticated_select_timetables" on public.timetables
  for select using (auth.uid() is not null);

-- faculty_defaulters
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

-- report_templates
drop policy if exists "hod_all_report_templates" on public.report_templates;
create policy "hod_all_report_templates" on public.report_templates
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "lab_assistant_select_report_templates" on public.report_templates;
create policy "lab_assistant_select_report_templates" on public.report_templates
  for select using (public.is_lab_assistant());

-- campus_settings
drop policy if exists "admin_hod_all_campus_settings" on public.campus_settings;
create policy "admin_hod_all_campus_settings" on public.campus_settings
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "authenticated_select_campus_settings" on public.campus_settings;
create policy "authenticated_select_campus_settings" on public.campus_settings
  for select using (auth.uid() is not null);

-- theory_attendance_sessions (Faculty SELECT & INSERT assigned only; no UPDATE/DELETE)
drop policy if exists "admin_all_theory_sessions" on public.theory_attendance_sessions;
create policy "admin_all_theory_sessions" on public.theory_attendance_sessions
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_theory_sessions" on public.theory_attendance_sessions;
create policy "hod_branch_theory_sessions" on public.theory_attendance_sessions
  for all using (public.hod_matches_branch(branch)) with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_select_own_theory_sessions" on public.theory_attendance_sessions;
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

-- theory_attendance_records (Faculty SELECT & INSERT only; no UPDATE/DELETE)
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

-- practicals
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

drop policy if exists "student_select_assigned_practicals" on public.practicals;
drop policy if exists "student_select_class_practicals" on public.practicals;
drop policy if exists "authenticated_select_practicals" on public.practicals;
create policy "authenticated_select_practicals" on public.practicals
  for select using (auth.uid() is not null);

-- practical_submissions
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

-- practical_attendance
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

-- assignments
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

drop policy if exists "student_select_assigned_assignments" on public.assignments;
drop policy if exists "student_select_class_assignments" on public.assignments;
drop policy if exists "authenticated_select_assignments" on public.assignments;
create policy "authenticated_select_assignments" on public.assignments
  for select using (auth.uid() is not null);

-- assignment_submissions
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

-- notes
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
drop policy if exists "student_select_class_notes" on public.notes;
drop policy if exists "authenticated_select_notes" on public.notes;
create policy "authenticated_select_notes" on public.notes
  for select using (auth.uid() is not null);

-- announcements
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
drop policy if exists "student_select_class_announcements" on public.announcements;
drop policy if exists "authenticated_select_announcements" on public.announcements;
create policy "authenticated_select_announcements" on public.announcements
  for select using (auth.uid() is not null);

-- course_files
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

-- defaulter_activities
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

-- event_attendance
drop policy if exists "hod_admin_all_event_attendance" on public.event_attendance;
create policy "hod_admin_all_event_attendance" on public.event_attendance
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "student_select_own_event_attendance" on public.event_attendance;
create policy "student_select_own_event_attendance" on public.event_attendance
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_own_event_attendance" on public.event_attendance;
create policy "student_insert_own_event_attendance" on public.event_attendance
  for insert with check (public.is_student() and student_id = public.current_student_id());

-- event_feedback
drop policy if exists "hod_admin_all_event_feedback" on public.event_feedback;
create policy "hod_admin_all_event_feedback" on public.event_feedback
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "student_select_own_event_feedback" on public.event_feedback;
create policy "student_select_own_event_feedback" on public.event_feedback
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_own_event_feedback" on public.event_feedback;
create policy "student_insert_own_event_feedback" on public.event_feedback
  for insert with check (public.is_student() and student_id = public.current_student_id());

-- lab_status_logs
drop policy if exists "hod_admin_all_lab_status_logs" on public.lab_status_logs;
create policy "hod_admin_all_lab_status_logs" on public.lab_status_logs
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "lab_assistant_select_assigned_status_logs" on public.lab_status_logs;
create policy "lab_assistant_select_assigned_status_logs" on public.lab_status_logs
  for select using (
    public.is_lab_assistant() and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = lab_status_logs.lab_id and a.lab_assistant_id = auth.uid()
    )
  );

drop policy if exists "lab_assistant_insert_assigned_status_logs" on public.lab_status_logs;
create policy "lab_assistant_insert_assigned_status_logs" on public.lab_status_logs
  for insert with check (
    public.is_lab_assistant() and updated_by = auth.uid() and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = lab_status_logs.lab_id and a.lab_assistant_id = auth.uid()
    )
  );

-- attendance_correction_requests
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
    public.is_faculty()
    and faculty_id = public.current_faculty_id()
    and status = 'PENDING'
    and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = attendance_correction_requests.session_id and s.faculty_id = public.current_faculty_id()
    )
  );

-- ============================================================================
-- 6. Supabase Storage Bucket & Policies (Private Bucket + Role/Branch RLS)
-- ============================================================================

insert into storage.buckets (id, name, public)
values ('e-institute-files', 'e-institute-files', false)
on conflict (id) do nothing;

drop policy if exists "authenticated_upload_files" on storage.objects;
drop policy if exists "authenticated_read_files" on storage.objects;
drop policy if exists "authenticated_delete_own_files" on storage.objects;
drop policy if exists "storage_admin_all" on storage.objects;
drop policy if exists "storage_role_insert" on storage.objects;
drop policy if exists "storage_role_select" on storage.objects;
drop policy if exists "storage_owner_update" on storage.objects;
drop policy if exists "storage_owner_delete" on storage.objects;

create policy "storage_admin_all" on storage.objects
  for all to authenticated
  using (bucket_id = 'e-institute-files' and public.is_admin())
  with check (bucket_id = 'e-institute-files' and public.is_admin());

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

create policy "storage_role_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'e-institute-files'
    and (
      owner = auth.uid()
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
      or (public.is_activity_coordinator() and name like 'activity-photos/%')
    )
  );

create policy "storage_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'e-institute-files' and owner = auth.uid())
  with check (bucket_id = 'e-institute-files' and owner = auth.uid());

create policy "storage_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'e-institute-files' and owner = auth.uid());
