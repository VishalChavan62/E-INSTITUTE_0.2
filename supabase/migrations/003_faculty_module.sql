-- supabase/migrations/003_faculty_module.sql
-- Helper functions for Faculty authorization and assigned-scope lookup
create or replace function public.is_faculty()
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
      and role = 'FACULTY'
  );
$$;

create or replace function public.current_faculty_id()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select f.id
  from public.faculty f
  join public.profiles p on lower(p.email) = lower(f.email)
  where p.id = auth.uid()
  limit 1;
$$;

-- Allow Faculty to read their own faculty record, assigned allocations, timetables, and assigned students
drop policy if exists "faculty_select_own_record" on public.faculty;
create policy "faculty_select_own_record" on public.faculty
  for select using (public.is_faculty() and id = public.current_faculty_id());

drop policy if exists "faculty_select_own_class_allocations" on public.class_allocations;
create policy "faculty_select_own_class_allocations" on public.class_allocations
  for select using (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "faculty_select_own_subject_allocations" on public.subject_allocations;
create policy "faculty_select_own_subject_allocations" on public.subject_allocations
  for select using (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "faculty_select_own_timetables" on public.timetables;
create policy "faculty_select_own_timetables" on public.timetables
  for select using (public.is_faculty() and faculty_id = public.current_faculty_id());

drop policy if exists "faculty_select_assigned_students" on public.students;
create policy "faculty_select_assigned_students" on public.students
  for select using (
    public.is_faculty() and (
      exists (
        select 1 from public.subject_allocations sa
        where sa.faculty_id = public.current_faculty_id()
          and sa.year = students.year
          and sa.branch = students.branch
          and sa.semester = students.semester
          and sa.class_name = students.class_name
      )
      or exists (
        select 1 from public.class_allocations ca
        where ca.faculty_id = public.current_faculty_id()
          and ca.year = students.year
          and ca.branch = students.branch
          and ca.semester = students.semester
          and ca.class_name = students.class_name
      )
    )
  );

-- Campus geofence settings
create table if not exists public.campus_settings (
  id uuid primary key default uuid_generate_v4(),
  campus_name text not null default 'E-Institute Campus',
  latitude double precision not null,
  longitude double precision not null,
  radius_meters integer not null default 200,
  updated_at timestamp with time zone default timezone('utc'::text, now())
);

-- Theory Attendance Sessions (Lecture-wise + Faculty location)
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
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Theory Attendance Records (Duplicate prevented by unique constraint)
create table if not exists public.theory_attendance_records (
  id uuid primary key default uuid_generate_v4(),
  session_id uuid not null references public.theory_attendance_sessions(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null check (status in ('PRESENT', 'ABSENT')),
  created_at timestamp with time zone default timezone('utc'::text, now()),
  unique (session_id, student_id)
);

-- Practicals created by Faculty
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

-- Practical Submissions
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

-- Practical Attendance (Automatically recorded when student performs practical; duplicate prevented)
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

-- Assignments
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

-- Assignment Submissions
create table if not exists public.assignment_submissions (
  id uuid primary key default uuid_generate_v4(),
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  file_url text,
  notes text,
  submitted_at timestamp with time zone default timezone('utc'::text, now()),
  unique (assignment_id, student_id)
);

-- Study Notes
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

-- Announcements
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

-- Course Files (Lab Documents, Teaching Plans, Other)
create table if not exists public.course_files (
  id uuid primary key default uuid_generate_v4(),
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  title text not null,
  document_type text not null check (document_type in ('LAB_DOCUMENT', 'TEACHING_PLAN', 'OTHER')),
  subject_name text not null,
  file_url text not null,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Defaulter Activities assigned by Faculty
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

-- Enable RLS on all new tables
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

-- Campus settings policies
create policy "admin_hod_all_campus_settings" on public.campus_settings
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "authenticated_select_campus_settings" on public.campus_settings
  for select using (auth.uid() is not null);

-- Faculty-scoped RLS policies (only their own faculty_id)
create policy "faculty_own_theory_sessions" on public.theory_attendance_sessions
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_own_theory_records" on public.theory_attendance_records
  for all using (
    public.is_faculty() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id
        and s.faculty_id = public.current_faculty_id()
    )
  )
  with check (
    public.is_faculty() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id
        and s.faculty_id = public.current_faculty_id()
    )
  );

create policy "faculty_own_practicals" on public.practicals
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_own_practical_submissions" on public.practical_submissions
  for all using (
    public.is_faculty() and exists (
      select 1 from public.practicals p
      where p.id = practical_submissions.practical_id
        and p.faculty_id = public.current_faculty_id()
    )
  )
  with check (
    public.is_faculty() and exists (
      select 1 from public.practicals p
      where p.id = practical_submissions.practical_id
        and p.faculty_id = public.current_faculty_id()
    )
  );

create policy "faculty_own_practical_attendance" on public.practical_attendance
  for all using (
    public.is_faculty() and exists (
      select 1 from public.practicals p
      where p.id = practical_attendance.practical_id
        and p.faculty_id = public.current_faculty_id()
    )
  )
  with check (
    public.is_faculty() and exists (
      select 1 from public.practicals p
      where p.id = practical_attendance.practical_id
        and p.faculty_id = public.current_faculty_id()
    )
  );

create policy "faculty_own_assignments" on public.assignments
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_view_assignment_submissions" on public.assignment_submissions
  for select using (
    public.is_faculty() and exists (
      select 1 from public.assignments a
      where a.id = assignment_submissions.assignment_id
        and a.faculty_id = public.current_faculty_id()
    )
  );

create policy "faculty_own_notes" on public.notes
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_own_announcements" on public.announcements
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_own_course_files" on public.course_files
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_own_defaulter_activities" on public.defaulter_activities
  for all using (public.is_faculty() and faculty_id = public.current_faculty_id())
  with check (public.is_faculty() and faculty_id = public.current_faculty_id());

-- HOD & Admin read/manage access on faculty module tables
create policy "hod_admin_all_theory_sessions" on public.theory_attendance_sessions
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_theory_records" on public.theory_attendance_records
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_practicals" on public.practicals
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_practical_submissions" on public.practical_submissions
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_practical_attendance" on public.practical_attendance
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_assignments" on public.assignments
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_assignment_submissions" on public.assignment_submissions
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_notes" on public.notes
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_announcements" on public.announcements
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_course_files" on public.course_files
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_defaulter_activities" on public.defaulter_activities
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());

-- Supabase Storage bucket for course files, notes, assignments, submissions
insert into storage.buckets (id, name, public)
values ('e-institute-files', 'e-institute-files', false)
on conflict (id) do nothing;

drop policy if exists "authenticated_upload_files" on storage.objects;
create policy "authenticated_upload_files" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'e-institute-files');

drop policy if exists "authenticated_read_files" on storage.objects;
create policy "authenticated_read_files" on storage.objects
  for select to authenticated
  using (bucket_id = 'e-institute-files');

drop policy if exists "authenticated_delete_own_files" on storage.objects;
create policy "authenticated_delete_own_files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'e-institute-files' and owner = auth.uid());
