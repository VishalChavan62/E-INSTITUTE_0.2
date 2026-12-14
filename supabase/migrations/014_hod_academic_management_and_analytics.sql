-- ============================================================================
-- Migration 014: HOD Academic Management, Faculty Allocation & Analytics
-- Safe, additive, idempotent migration preserving all existing data & RLS.
-- ============================================================================

-- 0. Reusable updated_at trigger function
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc'::text, now());
  return new;
end;
$$;

-- ============================================================================
-- PHASE 2: CLASSROOM MANAGEMENT (public.classrooms)
-- ============================================================================
alter table public.classrooms
  add column if not exists department text,
  add column if not exists building_floor text,
  add column if not exists status text not null default 'ACTIVE',
  add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now());

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'classrooms_status_check' and conrelid = 'public.classrooms'::regclass
  ) then
    alter table public.classrooms
      add constraint classrooms_status_check check (status in ('ACTIVE', 'INACTIVE'));
  end if;
end $$;

create unique index if not exists unique_classroom_name_dept
  on public.classrooms (lower(trim(name)), coalesce(lower(trim(department)), ''));

drop trigger if exists trg_classrooms_updated_at on public.classrooms;
create trigger trg_classrooms_updated_at
  before update on public.classrooms
  for each row execute function public.set_updated_at();

-- Allow HODs to manage classrooms for their department (or unassigned department)
drop policy if exists "hod_select_classrooms" on public.classrooms;
drop policy if exists "hod_manage_department_classrooms" on public.classrooms;
create policy "hod_manage_department_classrooms" on public.classrooms
  for all
  using (public.is_hod() and (department is null or public.hod_matches_branch(department)))
  with check (public.is_hod() and (department is null or public.hod_matches_branch(department)));

-- ============================================================================
-- PHASE 3: LAB MANAGEMENT (public.labs)
-- ============================================================================
alter table public.labs
  add column if not exists lab_code text,
  add column if not exists department text,
  add column if not exists capacity integer,
  add column if not exists status text not null default 'ACTIVE',
  add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now());

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'labs_status_check' and conrelid = 'public.labs'::regclass
  ) then
    alter table public.labs
      add constraint labs_status_check check (status in ('ACTIVE', 'INACTIVE'));
  end if;
end $$;

create unique index if not exists unique_lab_code_idx
  on public.labs (lower(trim(lab_code)))
  where lab_code is not null and trim(lab_code) <> '';

drop trigger if exists trg_labs_updated_at on public.labs;
create trigger trg_labs_updated_at
  before update on public.labs
  for each row execute function public.set_updated_at();

-- Allow HODs to manage labs for their department (or unassigned department)
drop policy if exists "hod_select_labs" on public.labs;
drop policy if exists "hod_manage_department_labs" on public.labs;
create policy "hod_manage_department_labs" on public.labs
  for all
  using (public.is_hod() and (department is null or public.hod_matches_branch(department)))
  with check (public.is_hod() and (department is null or public.hod_matches_branch(department)));

-- ============================================================================
-- PHASE 4: CLASS-WISE SUBJECT MANAGEMENT (subjects & class_subjects)
-- ============================================================================
create table if not exists public.subjects (
  id uuid primary key default uuid_generate_v4(),
  subject_code text,
  subject_name text not null,
  subject_type text not null default 'THEORY' check (subject_type in ('THEORY', 'PRACTICAL', 'BOTH')),
  department text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'INACTIVE')),
  created_at timestamp with time zone default timezone('utc'::text, now()),
  updated_at timestamp with time zone default timezone('utc'::text, now())
);

create unique index if not exists unique_subject_master_idx
  on public.subjects (lower(trim(subject_name)), coalesce(lower(trim(subject_code)), ''), coalesce(lower(trim(department)), ''));

drop trigger if exists trg_subjects_updated_at on public.subjects;
create trigger trg_subjects_updated_at
  before update on public.subjects
  for each row execute function public.set_updated_at();

create table if not exists public.class_subjects (
  id uuid primary key default uuid_generate_v4(),
  subject_id uuid references public.subjects(id) on delete restrict,
  academic_year text not null,
  semester text not null,
  branch text not null,
  class_name text not null,
  subject_code text,
  subject_name text not null,
  subject_type text not null default 'THEORY' check (subject_type in ('THEORY', 'PRACTICAL', 'BOTH')),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'INACTIVE')),
  created_at timestamp with time zone default timezone('utc'::text, now()),
  updated_at timestamp with time zone default timezone('utc'::text, now())
);

create unique index if not exists unique_class_subject_mapping
  on public.class_subjects (
    lower(trim(academic_year)),
    lower(trim(semester)),
    lower(trim(branch)),
    lower(trim(class_name)),
    lower(trim(subject_name))
  );

drop trigger if exists trg_class_subjects_updated_at on public.class_subjects;
create trigger trg_class_subjects_updated_at
  before update on public.class_subjects
  for each row execute function public.set_updated_at();

-- Safe backfill from existing subject_allocations
insert into public.subjects (subject_code, subject_name, department)
select distinct sa.subject_code, sa.subject_name, sa.branch
from public.subject_allocations sa
where trim(sa.subject_name) <> ''
on conflict do nothing;

insert into public.class_subjects (subject_id, academic_year, semester, branch, class_name, subject_code, subject_name)
select distinct
  s.id,
  sa.year,
  sa.semester,
  sa.branch,
  sa.class_name,
  sa.subject_code,
  sa.subject_name
from public.subject_allocations sa
left join public.subjects s
  on lower(trim(s.subject_name)) = lower(trim(sa.subject_name))
  and coalesce(lower(trim(s.subject_code)), '') = coalesce(lower(trim(sa.subject_code)), '')
  and coalesce(lower(trim(s.department)), '') = coalesce(lower(trim(sa.branch)), '')
where trim(sa.subject_name) <> ''
on conflict do nothing;

alter table public.subjects enable row level security;
alter table public.class_subjects enable row level security;

drop policy if exists "admin_all_subjects" on public.subjects;
create policy "admin_all_subjects" on public.subjects
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_subjects" on public.subjects;
create policy "hod_branch_subjects" on public.subjects
  for all
  using (public.is_hod() and (department is null or public.hod_matches_branch(department)))
  with check (public.is_hod() and (department is null or public.hod_matches_branch(department)));

drop policy if exists "authenticated_select_subjects" on public.subjects;
create policy "authenticated_select_subjects" on public.subjects
  for select using (auth.role() = 'authenticated');

drop policy if exists "admin_all_class_subjects" on public.class_subjects;
create policy "admin_all_class_subjects" on public.class_subjects
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "hod_branch_class_subjects" on public.class_subjects;
create policy "hod_branch_class_subjects" on public.class_subjects
  for all
  using (public.hod_matches_branch(branch))
  with check (public.hod_matches_branch(branch));

drop policy if exists "faculty_select_class_subjects" on public.class_subjects;
create policy "faculty_select_class_subjects" on public.class_subjects
  for select using (public.is_faculty() or public.is_timetable_coordinator());

-- ============================================================================
-- PHASE 5: FACULTY ALLOCATION ENHANCEMENTS (public.subject_allocations)
-- ============================================================================
alter table public.subject_allocations
  add column if not exists subject_id uuid references public.subjects(id) on delete set null,
  add column if not exists class_subject_id uuid references public.class_subjects(id) on delete set null,
  add column if not exists status text not null default 'ACTIVE',
  add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now());

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'subject_allocations_status_check' and conrelid = 'public.subject_allocations'::regclass
  ) then
    alter table public.subject_allocations
      add constraint subject_allocations_status_check check (status in ('ACTIVE', 'INACTIVE'));
  end if;
end $$;

create unique index if not exists unique_active_faculty_subject_allocation
  on public.subject_allocations (
    faculty_id,
    lower(trim(year)),
    lower(trim(branch)),
    lower(trim(semester)),
    lower(trim(class_name)),
    lower(trim(subject_name))
  )
  where status = 'ACTIVE';

drop trigger if exists trg_subject_allocations_updated_at on public.subject_allocations;
create trigger trg_subject_allocations_updated_at
  before update on public.subject_allocations
  for each row execute function public.set_updated_at();

-- Backfill subject_id and class_subject_id on existing subject_allocations
update public.subject_allocations sa
set
  subject_id = coalesce(sa.subject_id, cs.subject_id),
  class_subject_id = coalesce(sa.class_subject_id, cs.id)
from public.class_subjects cs
where lower(trim(cs.academic_year)) = lower(trim(sa.year))
  and lower(trim(cs.semester)) = lower(trim(sa.semester))
  and lower(trim(cs.branch)) = lower(trim(sa.branch))
  and lower(trim(cs.class_name)) = lower(trim(sa.class_name))
  and lower(trim(cs.subject_name)) = lower(trim(sa.subject_name))
  and (sa.subject_id is null or sa.class_subject_id is null);

-- ============================================================================
-- PHASE 6 & 7: LECTURE, PRACTICAL & DEFAULTER ANALYTICS SUPPORT
-- ============================================================================
alter table public.campus_settings
  add column if not exists attendance_threshold numeric(5,2) not null default 75.00;

alter table public.theory_attendance_sessions
  add column if not exists session_status text not null default 'CONDUCTED';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'theory_sessions_status_check' and conrelid = 'public.theory_attendance_sessions'::regclass
  ) then
    alter table public.theory_attendance_sessions
      add constraint theory_sessions_status_check check (session_status in ('SCHEDULED', 'CONDUCTED', 'CANCELLED'));
  end if;
end $$;

alter table public.practicals
  add column if not exists session_status text not null default 'CONDUCTED';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'practicals_status_check' and conrelid = 'public.practicals'::regclass
  ) then
    alter table public.practicals
      add constraint practicals_status_check check (session_status in ('SCHEDULED', 'CONDUCTED', 'CANCELLED'));
  end if;
end $$;

-- Performance indexes for analytics & filters
create index if not exists idx_students_filter
  on public.students (branch, year, semester, class_name);

create index if not exists idx_faculty_department
  on public.faculty (department);

create index if not exists idx_theory_sessions_filter
  on public.theory_attendance_sessions (branch, year, semester, class_name, lecture_date);

create index if not exists idx_theory_records_session_student
  on public.theory_attendance_records (session_id, student_id);

create index if not exists idx_practicals_filter
  on public.practicals (branch, year, semester, class_name, practical_date);

-- ============================================================================
-- PHASE 8: HOD DASHBOARD ANALYTICS & DEFAULTER RPCs (SECURITY INVOKER)
-- ============================================================================
create or replace function public.get_hod_defaulter_report(
  p_year text default null,
  p_semester text default null,
  p_branch text default null,
  p_class text default null,
  p_start_date date default null,
  p_end_date date default null
)
returns table (
  student_id uuid,
  student_name text,
  roll_no text,
  branch text,
  year text,
  semester text,
  class_name text,
  subject_name text,
  total_conducted bigint,
  attended_sessions bigint,
  attendance_percentage numeric(5,2),
  is_defaulter boolean,
  week_start date
)
language sql
stable
security invoker
as $$
  with threshold_cfg as (
    select coalesce(
      (select cs.attendance_threshold from public.campus_settings cs limit 1),
      75.00
    ) as min_pct
  ),
  filtered_students as (
    select s.*
    from public.students s
    where (p_year is null or p_year = '' or s.year = p_year)
      and (p_semester is null or p_semester = '' or s.semester = p_semester)
      and (p_branch is null or p_branch = '' or s.branch = p_branch)
      and (p_class is null or p_class = '' or s.class_name = p_class)
  ),
  subject_agg as (
    select
      fs.id as student_id,
      fs.name as student_name,
      fs.roll_no,
      fs.branch,
      fs.year,
      fs.semester,
      fs.class_name,
      ts.subject_name,
      count(distinct ts.id) as total_conducted,
      count(distinct ts.id) filter (where tr.status = 'PRESENT') as attended_sessions,
      date_trunc('week', max(ts.lecture_date)::timestamp)::date as week_start
    from filtered_students fs
    join public.theory_attendance_records tr on tr.student_id = fs.id
    join public.theory_attendance_sessions ts on ts.id = tr.session_id
    where ts.session_status = 'CONDUCTED'
      and (p_start_date is null or ts.lecture_date >= p_start_date)
      and (p_end_date is null or ts.lecture_date <= p_end_date)
    group by fs.id, fs.name, fs.roll_no, fs.branch, fs.year, fs.semester, fs.class_name, ts.subject_name
  )
  select
    sa.student_id,
    sa.student_name,
    sa.roll_no,
    sa.branch,
    sa.year,
    sa.semester,
    sa.class_name,
    sa.subject_name,
    sa.total_conducted,
    sa.attended_sessions,
    case
      when sa.total_conducted = 0 then 100.00
      else round((sa.attended_sessions::numeric / sa.total_conducted::numeric) * 100.0, 2)
    end as attendance_percentage,
    case
      when sa.total_conducted = 0 then false
      else round((sa.attended_sessions::numeric / sa.total_conducted::numeric) * 100.0, 2) < tc.min_pct
    end as is_defaulter,
    sa.week_start
  from subject_agg sa
  cross join threshold_cfg tc
  where sa.total_conducted > 0
    and round((sa.attended_sessions::numeric / sa.total_conducted::numeric) * 100.0, 2) < tc.min_pct
  order by attendance_percentage asc, sa.roll_no asc;
$$;

create or replace function public.get_hod_dashboard_summary(
  p_year text default null,
  p_semester text default null,
  p_branch text default null,
  p_class text default null,
  p_start_date date default null,
  p_end_date date default null
)
returns table (
  total_classrooms bigint,
  total_labs bigint,
  total_students bigint,
  total_faculty bigint,
  total_lectures bigint,
  total_practicals bigint,
  defaulter_students_count bigint
)
language sql
stable
security invoker
as $$
  select
    (
      select count(*)
      from public.classrooms c
      where c.status = 'ACTIVE'
        and (p_branch is null or p_branch = '' or c.department is null or c.department = p_branch)
    ) as total_classrooms,
    (
      select count(*)
      from public.labs l
      where l.status = 'ACTIVE'
        and (p_branch is null or p_branch = '' or l.department is null or l.department = p_branch)
    ) as total_labs,
    (
      select count(*)
      from public.students s
      where (p_year is null or p_year = '' or s.year = p_year)
        and (p_semester is null or p_semester = '' or s.semester = p_semester)
        and (p_branch is null or p_branch = '' or s.branch = p_branch)
        and (p_class is null or p_class = '' or s.class_name = p_class)
    ) as total_students,
    (
      select count(*)
      from public.faculty f
      where (p_branch is null or p_branch = '' or f.department is null or f.department = p_branch)
    ) as total_faculty,
    (
      select count(*)
      from public.theory_attendance_sessions ts
      where ts.session_status = 'CONDUCTED'
        and (p_year is null or p_year = '' or ts.year = p_year)
        and (p_semester is null or p_semester = '' or ts.semester = p_semester)
        and (p_branch is null or p_branch = '' or ts.branch = p_branch)
        and (p_class is null or p_class = '' or ts.class_name = p_class)
        and (p_start_date is null or ts.lecture_date >= p_start_date)
        and (p_end_date is null or ts.lecture_date <= p_end_date)
    ) as total_lectures,
    (
      select count(*)
      from public.practicals pr
      where pr.session_status = 'CONDUCTED'
        and (p_year is null or p_year = '' or pr.year = p_year)
        and (p_semester is null or p_semester = '' or pr.semester = p_semester)
        and (p_branch is null or p_branch = '' or pr.branch = p_branch)
        and (p_class is null or p_class = '' or pr.class_name = p_class)
        and (p_start_date is null or pr.practical_date >= p_start_date)
        and (p_end_date is null or pr.practical_date <= p_end_date)
    ) as total_practicals,
    (
      select count(distinct d.student_id)
      from public.get_hod_defaulter_report(p_year, p_semester, p_branch, p_class, p_start_date, p_end_date) d
    ) as defaulter_students_count;
$$;
