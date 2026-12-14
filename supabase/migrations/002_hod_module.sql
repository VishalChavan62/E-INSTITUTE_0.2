-- supabase/migrations/002_hod_module.sql
-- Helper functions for HOD authorization
create or replace function public.is_hod()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'HOD'
  );
$$;

create or replace function public.is_admin_or_hod()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role in ('ADMIN', 'HOD')
  );
$$;

-- Allow HOD to manage faculty and read classrooms, labs, and lab assistant profiles
drop policy if exists "admin_all_faculty" on public.faculty;
create policy "admin_or_hod_all_faculty" on public.faculty
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

drop policy if exists "hod_select_classrooms" on public.classrooms;
create policy "hod_select_classrooms" on public.classrooms
  for select using (public.is_hod());

drop policy if exists "hod_select_labs" on public.labs;
create policy "hod_select_labs" on public.labs
  for select using (public.is_hod());

drop policy if exists "hod_select_lab_assistants" on public.profiles;
create policy "hod_select_lab_assistants" on public.profiles
  for select using (public.is_hod() and role = 'LAB_ASSISTANT');

-- 1. Students table (imported from Excel and managed by HOD)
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

-- 2. Seating allocations for faculty
create table if not exists public.seating_allocations (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  room_location text not null,
  seat_number text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- 3. Class allocations for faculty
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

-- 4. Subject allocations for faculty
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

-- 5. Lab Assistant allocations
create table if not exists public.lab_assistant_allocations (
  id uuid primary key default uuid_generate_v4(),
  lab_assistant_id uuid not null references public.profiles(id) on delete cascade,
  lab_id uuid not null references public.labs(id) on delete cascade,
  notes text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- 6. Activities created by HOD
create table if not exists public.activities (
  id uuid primary key default uuid_generate_v4(),
  title text not null,
  description text,
  activity_date date not null,
  target_branch text,
  target_class text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- 7. Timetable entries managed by HOD
create table if not exists public.timetables (
  id uuid primary key default uuid_generate_v4(),
  day_of_week text not null check (day_of_week in ('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday')),
  start_time time not null,
  end_time time not null,
  subject_name text not null,
  faculty_id uuid references public.faculty(id) on delete set null,
  classroom_id uuid references public.classrooms(id) on delete set null,
  year text not null,
  branch text not null,
  semester text not null,
  class_name text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- 8. Faculty defaulters
create table if not exists public.faculty_defaulters (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  reason text not null,
  report_date date not null default current_date,
  period_type text not null check (period_type in ('Week','Month','Semester')),
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- 9. Report templates uploaded by HOD
create table if not exists public.report_templates (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  report_category text not null check (report_category in (
    'STUDENT_REPORT',
    'STUDENT_DEFAULTER',
    'FACULTY_LIST',
    'FACULTY_DEFAULTER',
    'CLASS_WISE',
    'SEMESTER_WISE',
    'WEEK_WISE',
    'MONTH_WISE',
    'YEAR_WISE',
    'BRANCH_WISE'
  )),
  file_name text not null,
  file_type text not null check (file_type in ('xlsx','csv','html','json')),
  template_schema jsonb not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Enable RLS on all HOD-managed tables
alter table public.students enable row level security;
alter table public.seating_allocations enable row level security;
alter table public.class_allocations enable row level security;
alter table public.subject_allocations enable row level security;
alter table public.lab_assistant_allocations enable row level security;
alter table public.activities enable row level security;
alter table public.timetables enable row level security;
alter table public.faculty_defaulters enable row level security;
alter table public.report_templates enable row level security;

-- HOD & Admin policies on HOD tables
create policy "hod_all_students" on public.students
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_seating_allocations" on public.seating_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_class_allocations" on public.class_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_subject_allocations" on public.subject_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_lab_assistant_allocations" on public.lab_assistant_allocations
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_activities" on public.activities
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_timetables" on public.timetables
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_faculty_defaulters" on public.faculty_defaulters
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

create policy "hod_all_report_templates" on public.report_templates
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
