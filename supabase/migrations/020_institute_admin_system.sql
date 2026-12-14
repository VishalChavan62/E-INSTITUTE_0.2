-- ============================================================================
-- E-INSTITUTE: INSTITUTE-WIDE ADMIN ERP, BRANCHES, HOD LIFECYCLE & SECURITY
-- Migration: 020_institute_admin_system.sql
-- Date: 2026-12-01
-- Idempotent, additive, preserves all existing academic records & RLS safety.
-- ============================================================================

create extension if not exists "uuid-ossp";

-- ----------------------------------------------------------------------------
-- 0. Ensure reusable updated_at trigger helper exists
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = timezone('utc'::text, now());
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 1. Branch Master Table (Diploma & Degree Strictly Separated)
-- ----------------------------------------------------------------------------
create table if not exists public.branches (
  id uuid primary key default uuid_generate_v4(),
  academic_level text not null check (academic_level in ('DIPLOMA', 'DEGREE')),
  branch_name text not null,
  branch_code text not null,
  description text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'INACTIVE')),
  created_at timestamp with time zone not null default timezone('utc'::text, now()),
  updated_at timestamp with time zone not null default timezone('utc'::text, now())
);

create unique index if not exists unique_branch_code_per_level
  on public.branches (academic_level, upper(trim(branch_code)));

create unique index if not exists unique_branch_name_per_level
  on public.branches (academic_level, lower(trim(branch_name)));

create index if not exists idx_branches_level_status
  on public.branches (academic_level, status);

drop trigger if exists trg_branches_updated_at on public.branches;
create trigger trg_branches_updated_at
  before update on public.branches
  for each row execute function public.set_updated_at();

alter table public.branches enable row level security;

-- Seed default Diploma & Degree branches (Diploma Computer and Degree Computer are separate rows)
insert into public.branches (academic_level, branch_name, branch_code, description, status)
values
  ('DIPLOMA', 'Computer', 'DIP-COMP', 'Diploma in Computer Engineering', 'ACTIVE'),
  ('DIPLOMA', 'IF', 'DIP-IF', 'Diploma in Information Technology', 'ACTIVE'),
  ('DIPLOMA', 'AIML', 'DIP-AIML', 'Diploma in Artificial Intelligence & Machine Learning', 'ACTIVE'),
  ('DIPLOMA', 'Civil', 'DIP-CIVIL', 'Diploma in Civil Engineering', 'ACTIVE'),
  ('DIPLOMA', 'Mechanical', 'DIP-MECH', 'Diploma in Mechanical Engineering', 'ACTIVE'),
  ('DIPLOMA', 'DESH', 'DIP-DESH', 'Diploma in Department of Engineering Sciences & Humanities', 'ACTIVE'),
  ('DEGREE', 'Computer', 'DEG-COMP', 'Degree in Computer Engineering', 'ACTIVE'),
  ('DEGREE', 'AIML', 'DEG-AIML', 'Degree in Artificial Intelligence & Machine Learning', 'ACTIVE'),
  ('DEGREE', 'CS-IOT', 'DEG-CSIOT', 'Degree in Computer Science & Engineering (IoT)', 'ACTIVE'),
  ('DEGREE', 'Mechanical', 'DEG-MECH', 'Degree in Mechanical Engineering', 'ACTIVE'),
  ('DEGREE', 'Civil', 'DEG-CIVIL', 'Degree in Civil Engineering', 'ACTIVE'),
  ('DEGREE', 'EXTC', 'DEG-EXTC', 'Degree in Electronics & Telecommunication Engineering', 'ACTIVE')
on conflict do nothing;

-- ----------------------------------------------------------------------------
-- 2. Extend profiles, hods, faculty, students & academic tables safely
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists account_status text not null default 'ACTIVE',
  add column if not exists must_change_password boolean not null default false,
  add column if not exists disabled_at timestamp with time zone,
  add column if not exists disabled_by uuid references public.profiles(id) on delete set null,
  add column if not exists last_login_at timestamp with time zone;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_account_status_check' and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_account_status_check check (account_status in ('ACTIVE', 'DISABLED'));
  end if;
end $$;

alter table public.hods
  add column if not exists user_id uuid references public.profiles(id) on delete set null,
  add column if not exists employee_id text,
  add column if not exists academic_level text,
  add column if not exists branch_id uuid references public.branches(id) on delete set null,
  add column if not exists account_status text not null default 'ACTIVE',
  add column if not exists status_updated_at timestamp with time zone,
  add column if not exists status_updated_by uuid references public.profiles(id) on delete set null,
  add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now());

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'hods_academic_level_check' and conrelid = 'public.hods'::regclass
  ) then
    alter table public.hods
      add constraint hods_academic_level_check check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'hods_account_status_check' and conrelid = 'public.hods'::regclass
  ) then
    alter table public.hods
      add constraint hods_account_status_check check (account_status in ('ACTIVE', 'DISABLED'));
  end if;
end $$;

create unique index if not exists unique_hod_employee_id_idx
  on public.hods (upper(trim(employee_id)))
  where employee_id is not null and trim(employee_id) <> '';

create unique index if not exists unique_active_hod_per_branch_idx
  on public.hods (branch_id)
  where branch_id is not null and account_status = 'ACTIVE';

drop trigger if exists trg_hods_updated_at on public.hods;
create trigger trg_hods_updated_at
  before update on public.hods
  for each row execute function public.set_updated_at();

alter table public.faculty
  add column if not exists employee_id text,
  add column if not exists designation text,
  add column if not exists account_status text not null default 'ACTIVE',
  add column if not exists academic_level text,
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'faculty_account_status_check' and conrelid = 'public.faculty'::regclass
  ) then
    alter table public.faculty
      add constraint faculty_account_status_check check (account_status in ('ACTIVE', 'INACTIVE'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'faculty_academic_level_check' and conrelid = 'public.faculty'::regclass
  ) then
    alter table public.faculty
      add constraint faculty_academic_level_check check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE'));
  end if;
end $$;

create index if not exists idx_faculty_branch_id on public.faculty (branch_id);

alter table public.students
  add column if not exists status text not null default 'ACTIVE',
  add column if not exists academic_level text,
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'students_status_check' and conrelid = 'public.students'::regclass
  ) then
    alter table public.students
      add constraint students_status_check check (status in ('ACTIVE', 'INACTIVE'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'students_academic_level_check' and conrelid = 'public.students'::regclass
  ) then
    alter table public.students
      add constraint students_academic_level_check check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE'));
  end if;
end $$;

create index if not exists idx_students_branch_id on public.students (branch_id);
create index if not exists idx_students_level on public.students (academic_level);

-- Extend timetable, session & allocation tables with optional academic_level + branch_id
alter table public.timetables
  add column if not exists academic_level text check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE')),
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

alter table public.subject_allocations
  add column if not exists academic_level text check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE')),
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

alter table public.theory_attendance_sessions
  add column if not exists academic_level text check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE')),
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

alter table public.practicals
  add column if not exists academic_level text check (academic_level is null or academic_level in ('DIPLOMA', 'DEGREE')),
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

alter table public.classrooms
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

alter table public.labs
  add column if not exists branch_id uuid references public.branches(id) on delete set null;

create index if not exists idx_timetables_branch_id on public.timetables (branch_id);
create index if not exists idx_subject_allocations_branch_id on public.subject_allocations (branch_id);
create index if not exists idx_theory_sessions_branch_id on public.theory_attendance_sessions (branch_id, lecture_date);
create index if not exists idx_practicals_branch_id on public.practicals (branch_id, practical_date);

-- Safe non-destructive backfill: map HOD user_id from existing profiles email
update public.hods h
set user_id = p.id
from public.profiles p
where h.user_id is null
  and lower(trim(p.email)) = lower(trim(h.email));

-- Safe non-destructive backfill ONLY for unambiguous branch names unique to one level (IF, DESH, CS-IOT, EXTC)
-- Shared names (Computer, AIML, Civil, Mechanical) remain unguessed unless academic_level is explicitly set.
with unique_named_branches as (
  select b.id, b.academic_level, lower(trim(b.branch_name)) as lname
  from public.branches b
  where (
    select count(*) from public.branches b2
    where lower(trim(b2.branch_name)) = lower(trim(b.branch_name))
  ) = 1
)
update public.hods h
set branch_id = u.id, academic_level = coalesce(h.academic_level, u.academic_level)
from unique_named_branches u
where h.branch_id is null
  and h.department is not null
  and lower(trim(h.department)) = u.lname
  and (h.academic_level is null or h.academic_level = u.academic_level);

update public.hods h
set branch_id = b.id
from public.branches b
where h.branch_id is null
  and h.academic_level = b.academic_level
  and lower(trim(coalesce(h.department, ''))) = lower(trim(b.branch_name));

with unique_named_branches as (
  select b.id, b.academic_level, lower(trim(b.branch_name)) as lname
  from public.branches b
  where (
    select count(*) from public.branches b2
    where lower(trim(b2.branch_name)) = lower(trim(b.branch_name))
  ) = 1
)
update public.faculty f
set branch_id = u.id, academic_level = coalesce(f.academic_level, u.academic_level)
from unique_named_branches u
where f.branch_id is null
  and f.department is not null
  and lower(trim(f.department)) = u.lname
  and (f.academic_level is null or f.academic_level = u.academic_level);

with unique_named_branches as (
  select b.id, b.academic_level, lower(trim(b.branch_name)) as lname
  from public.branches b
  where (
    select count(*) from public.branches b2
    where lower(trim(b2.branch_name)) = lower(trim(b.branch_name))
  ) = 1
)
update public.students s
set branch_id = u.id, academic_level = coalesce(s.academic_level, u.academic_level)
from unique_named_branches u
where s.branch_id is null
  and lower(trim(s.branch)) = u.lname
  and (s.academic_level is null or s.academic_level = u.academic_level);

-- ----------------------------------------------------------------------------
-- 3. HOD Assignment History & Audit Logs
-- ----------------------------------------------------------------------------
create table if not exists public.hod_branch_assignments (
  id uuid primary key default uuid_generate_v4(),
  hod_id uuid not null references public.hods(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete restrict,
  is_current boolean not null default true,
  assigned_by uuid references public.profiles(id) on delete set null,
  assigned_at timestamp with time zone not null default timezone('utc'::text, now()),
  unassigned_by uuid references public.profiles(id) on delete set null,
  unassigned_at timestamp with time zone,
  notes text
);

create unique index if not exists unique_current_assignment_per_branch
  on public.hod_branch_assignments (branch_id)
  where is_current = true;

create unique index if not exists unique_current_assignment_per_hod
  on public.hod_branch_assignments (hod_id)
  where is_current = true;

create index if not exists idx_hod_assignments_hod on public.hod_branch_assignments (hod_id, is_current);
create index if not exists idx_hod_assignments_branch on public.hod_branch_assignments (branch_id, is_current);

alter table public.hod_branch_assignments enable row level security;

create table if not exists public.hod_audit_logs (
  id uuid primary key default uuid_generate_v4(),
  hod_id uuid references public.hods(id) on delete cascade,
  action text not null,
  branch_id uuid references public.branches(id) on delete set null,
  actor_id uuid references public.profiles(id) on delete set null,
  actor_email text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamp with time zone not null default timezone('utc'::text, now())
);

create index if not exists idx_hod_audit_logs_hod_created
  on public.hod_audit_logs (hod_id, created_at desc);

alter table public.hod_audit_logs enable row level security;

-- Seed current active assignment rows for existing HODs linked to branches
insert into public.hod_branch_assignments (hod_id, branch_id, is_current, notes)
select h.id, h.branch_id, true, 'Initial backfill from hods.branch_id'
from public.hods h
where h.branch_id is not null
  and h.account_status = 'ACTIVE'
on conflict do nothing;

-- ----------------------------------------------------------------------------
-- 4. Backend Account-Status & Role Authorization Hardening (No Bypass via API)
-- ----------------------------------------------------------------------------
create or replace function public.is_account_active()
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if v_uid is null then
    return false;
  end if;

  if exists (
    select 1 from public.profiles p
    where (p.id = v_uid or (v_email <> '' and lower(trim(p.email)) = v_email))
      and upper(trim(coalesce(p.account_status, 'ACTIVE'))) = 'DISABLED'
  ) then
    return false;
  end if;

  if exists (
    select 1 from public.hods h
    where (h.user_id = v_uid or (v_email <> '' and lower(trim(h.email)) = v_email))
      and upper(trim(coalesce(h.account_status, 'ACTIVE'))) = 'DISABLED'
  ) then
    return false;
  end if;

  return true;
end;
$$;

create or replace function public.is_admin()
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public.is_account_active() then
    return false;
  end if;

  return exists (
    select 1 from public.profiles
    where (id = auth.uid() or lower(trim(email)) = lower(trim(coalesce(auth.jwt()->>'email', ''))))
      and upper(trim(role)) = 'ADMIN'
      and upper(trim(coalesce(account_status, 'ACTIVE'))) = 'ACTIVE'
  ) or (upper(trim(coalesce(auth.jwt()->'user_metadata'->>'role', ''))) = 'ADMIN');
end;
$$;

create or replace function public.is_hod()
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if not public.is_account_active() then
    return false;
  end if;

  return (
    exists (
      select 1 from public.profiles
      where (id = auth.uid() or lower(trim(email)) = lower(trim(coalesce(auth.jwt()->>'email', ''))))
        and upper(trim(role)) = 'HOD'
        and upper(trim(coalesce(account_status, 'ACTIVE'))) = 'ACTIVE'
    )
    or exists (
      select 1 from public.hods
      where (user_id = auth.uid() or lower(trim(email)) = lower(trim(coalesce(auth.jwt()->>'email', ''))))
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

create or replace function public.current_hod_department()
returns text
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_dept text;
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_hod() then
    return null;
  end if;

  select coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
  into v_dept
  from public.hods h
  left join public.branches b on b.id = h.branch_id
  left join public.profiles p on p.id = auth.uid()
  where h.account_status = 'ACTIVE'
    and (
      h.user_id = auth.uid()
      or (v_email <> '' and lower(trim(h.email)) = v_email)
      or (p.email is not null and lower(trim(p.email)) = lower(trim(h.email)))
    )
  limit 1;

  return v_dept;
end;
$$;

create or replace function public.current_hod_branch_id()
returns uuid
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_branch_id uuid;
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_hod() then
    return null;
  end if;

  select h.branch_id
  into v_branch_id
  from public.hods h
  left join public.profiles p on p.id = auth.uid()
  where h.account_status = 'ACTIVE'
    and (
      h.user_id = auth.uid()
      or (v_email <> '' and lower(trim(h.email)) = v_email)
      or (p.email is not null and lower(trim(p.email)) = lower(trim(h.email)))
    )
  limit 1;

  return v_branch_id;
end;
$$;

create or replace function public.hod_matches_branch(p_branch text)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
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

create or replace function public.hod_matches_branch_scope(
  p_branch text,
  p_branch_id uuid default null,
  p_academic_level text default null
)
returns boolean
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_hod_branch_id uuid;
  v_hod_level text;
  v_hod_dept text;
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if public.is_admin() then
    return true;
  end if;

  if not public.is_hod() then
    return false;
  end if;

  select h.branch_id, coalesce(b.academic_level, h.academic_level), coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
  into v_hod_branch_id, v_hod_level, v_hod_dept
  from public.hods h
  left join public.branches b on b.id = h.branch_id
  left join public.profiles p on p.id = auth.uid()
  where h.account_status = 'ACTIVE'
    and (
      h.user_id = auth.uid()
      or (v_email <> '' and lower(trim(h.email)) = v_email)
      or (p.email is not null and lower(trim(p.email)) = lower(trim(h.email)))
    )
  limit 1;

  if p_branch_id is not null and v_hod_branch_id is not null then
    return p_branch_id = v_hod_branch_id;
  end if;

  if p_academic_level is not null and v_hod_level is not null then
    if upper(trim(p_academic_level)) <> upper(trim(v_hod_level)) then
      return false;
    end if;
  end if;

  if v_hod_dept is null or nullif(trim(p_branch), '') is null then
    return false;
  end if;

  return lower(trim(p_branch)) = lower(trim(v_hod_dept));
end;
$$;

-- RLS policies for new tables
drop policy if exists "branches_admin_all" on public.branches;
create policy "branches_admin_all" on public.branches
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "branches_select_active" on public.branches;
create policy "branches_select_active" on public.branches
  for select to authenticated
  using (public.is_account_active());

drop policy if exists "hod_assignments_admin_all" on public.hod_branch_assignments;
create policy "hod_assignments_admin_all" on public.hod_branch_assignments
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "hod_audit_logs_admin_all" on public.hod_audit_logs;
create policy "hod_audit_logs_admin_all" on public.hod_audit_logs
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Strict Diploma/Degree level isolation when rows carry academic_level / branch_id
drop policy if exists "students_hod_branch" on public.students;
create policy "students_hod_branch" on public.students
  for all to authenticated
  using (public.hod_matches_branch_scope(branch, branch_id, academic_level))
  with check (public.hod_matches_branch_scope(branch, branch_id, academic_level));

drop policy if exists "faculty_hod_branch" on public.faculty;
drop policy if exists "hod_branch_faculty" on public.faculty;
create policy "faculty_hod_branch" on public.faculty
  for all to authenticated
  using (public.hod_matches_branch_scope(department, branch_id, academic_level))
  with check (public.hod_matches_branch_scope(department, branch_id, academic_level));

drop policy if exists "theory_sessions_hod_branch" on public.theory_attendance_sessions;
create policy "theory_sessions_hod_branch" on public.theory_attendance_sessions
  for all to authenticated
  using (public.hod_matches_branch_scope(branch, branch_id, academic_level))
  with check (public.hod_matches_branch_scope(branch, branch_id, academic_level));

-- RESTRICTIVE Policy across ALL protected tables: disabled accounts are blocked at PostgreSQL RLS layer
do $$
declare
  t text;
  protected_tables text[] := array[
    'branches',
    'hods',
    'hod_branch_assignments',
    'hod_audit_logs',
    'faculty',
    'students',
    'classrooms',
    'labs',
    'seating_allocations',
    'class_allocations',
    'subject_allocations',
    'lab_assistant_allocations',
    'activities',
    'timetables',
    'faculty_defaulters',
    'report_templates',
    'campus_settings',
    'theory_attendance_sessions',
    'theory_attendance_records',
    'practicals',
    'practical_submissions',
    'practical_attendance',
    'assignments',
    'assignment_submissions',
    'notes',
    'announcements',
    'course_files',
    'defaulter_activities',
    'event_attendance',
    'event_feedback',
    'lab_status_logs',
    'attendance_correction_requests',
    'subjects',
    'class_subjects'
  ];
begin
  foreach t in array protected_tables loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format('drop policy if exists "active_account_only_restrictive" on public.%I;', t);
      execute format(
        'create policy "active_account_only_restrictive" on public.%I as restrictive for all to authenticated using (public.is_account_active()) with check (public.is_account_active());',
        t
      );
    end if;
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 5. Keep Auth Trigger Sync Intact for All Existing + New HOD/Staff Accounts
-- ----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_name text;
  v_dept text;
begin
  v_role := upper(trim(coalesce(new.raw_user_meta_data->>'role', 'STUDENT')));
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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 6. Admin Security, Session Tracking & HOD Management RPCs
-- ----------------------------------------------------------------------------
create or replace function public.record_my_login()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return;
  end if;
  update public.profiles
  set last_login_at = timezone('utc'::text, now())
  where id = auth.uid();
end;
$$;

create or replace function public.clear_must_change_password()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  update public.profiles
  set must_change_password = false
  where id = auth.uid();
end;
$$;

-- Dependency inspection before deleting a branch (soft deactivation preferred when linked data exists)
create or replace function public.admin_get_branch_dependencies(p_branch_id uuid)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_branch public.branches%rowtype;
  v_hods integer := 0;
  v_faculty integer := 0;
  v_students integer := 0;
  v_subjects integer := 0;
  v_timetables integer := 0;
  v_sessions integer := 0;
  v_practicals integer := 0;
  v_allocations integer := 0;
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can inspect branch dependencies.';
  end if;

  select * into v_branch from public.branches where id = p_branch_id;
  if not found then
    raise exception 'Branch not found.';
  end if;

  select count(*) into v_hods from public.hods
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(coalesce(department, ''))) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  select count(*) into v_faculty from public.faculty
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(coalesce(department, ''))) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  select count(*) into v_students from public.students
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(branch)) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  select count(*) into v_timetables from public.timetables
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(branch)) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  select count(*) into v_allocations from public.subject_allocations
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(branch)) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  select count(*) into v_sessions from public.theory_attendance_sessions
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(branch)) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  select count(*) into v_practicals from public.practicals
  where branch_id = p_branch_id
     or (branch_id is null and lower(trim(branch)) = lower(trim(v_branch.branch_name))
         and (academic_level is null or academic_level = v_branch.academic_level));

  if to_regclass('public.class_subjects') is not null then
    execute 'select count(*) from public.class_subjects where lower(trim(branch)) = lower(trim($1))'
      into v_subjects using v_branch.branch_name;
  end if;

  return jsonb_build_object(
    'hods', v_hods,
    'faculty', v_faculty,
    'students', v_students,
    'subjects', v_subjects,
    'timetables', v_timetables,
    'subject_allocations', v_allocations,
    'theory_sessions', v_sessions,
    'practicals', v_practicals,
    'has_dependencies', (v_hods + v_faculty + v_students + v_subjects + v_timetables + v_allocations + v_sessions + v_practicals) > 0
  );
end;
$$;

-- Atomic HOD registration helper after Auth account exists (with duplicate active HOD protection)
create or replace function public.admin_register_hod_profile(
  p_user_id uuid,
  p_name text,
  p_email text,
  p_employee_id text default null,
  p_branch_id uuid default null,
  p_status text default 'ACTIVE',
  p_replace_existing boolean default false,
  p_must_change_password boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch public.branches%rowtype;
  v_status text := upper(trim(coalesce(p_status, 'ACTIVE')));
  v_email text := lower(trim(p_email));
  v_emp text := nullif(trim(p_employee_id), '');
  v_existing_hod public.hods%rowtype;
  v_hod_id uuid;
  v_actor_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can provision HOD accounts.';
  end if;

  if v_status not in ('ACTIVE', 'DISABLED') then
    raise exception 'Invalid account status %. Expected ACTIVE or DISABLED.', v_status;
  end if;

  if p_user_id is null then
    raise exception 'Verified authentication user ID is required.';
  end if;

  if p_branch_id is not null then
    select * into v_branch from public.branches where id = p_branch_id;
    if not found then
      raise exception 'Selected branch was not found.';
    end if;

    if v_status = 'ACTIVE' then
      select * into v_existing_hod
      from public.hods
      where branch_id = p_branch_id
        and account_status = 'ACTIVE'
        and lower(trim(email)) <> v_email
      limit 1;

      if found then
        if not p_replace_existing then
          raise exception 'Branch % (%) already has active HOD: %.', v_branch.branch_name, v_branch.academic_level, v_existing_hod.name;
        end if;

        update public.hod_branch_assignments
        set is_current = false,
            unassigned_at = timezone('utc'::text, now()),
            unassigned_by = auth.uid(),
            notes = coalesce(notes || ' | ', '') || 'Reassigned to new HOD'
        where hod_id = v_existing_hod.id and is_current = true;

        update public.hods
        set branch_id = null,
            department = null,
            status_updated_at = timezone('utc'::text, now()),
            status_updated_by = auth.uid()
        where id = v_existing_hod.id;

        insert into public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
        values (v_existing_hod.id, 'BRANCH_REASSIGNED', p_branch_id, auth.uid(), v_actor_email,
          jsonb_build_object('reason', 'Replaced by new HOD assignment', 'new_hod_email', v_email));
      end if;
    end if;
  end if;

  insert into public.profiles (id, email, role, account_status, must_change_password, disabled_at, disabled_by)
  values (
    p_user_id,
    v_email,
    'HOD',
    v_status,
    p_must_change_password,
    case when v_status = 'DISABLED' then timezone('utc'::text, now()) else null end,
    case when v_status = 'DISABLED' then auth.uid() else null end
  )
  on conflict (id) do update set
    email = excluded.email,
    role = 'HOD',
    account_status = excluded.account_status,
    must_change_password = excluded.must_change_password,
    disabled_at = excluded.disabled_at,
    disabled_by = excluded.disabled_by;

  insert into public.hods (
    user_id, name, email, employee_id,
    department, academic_level, branch_id,
    account_status, status_updated_at, status_updated_by
  )
  values (
    p_user_id,
    trim(p_name),
    v_email,
    v_emp,
    case when v_branch.id is not null then v_branch.branch_name else null end,
    case when v_branch.id is not null then v_branch.academic_level else null end,
    p_branch_id,
    v_status,
    timezone('utc'::text, now()),
    auth.uid()
  )
  on conflict (email) do update set
    user_id = excluded.user_id,
    name = excluded.name,
    employee_id = coalesce(excluded.employee_id, public.hods.employee_id),
    department = excluded.department,
    academic_level = excluded.academic_level,
    branch_id = excluded.branch_id,
    account_status = excluded.account_status,
    status_updated_at = timezone('utc'::text, now()),
    status_updated_by = auth.uid()
  returning id into v_hod_id;

  if p_branch_id is not null and v_status = 'ACTIVE' then
    update public.hod_branch_assignments
    set is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = auth.uid()
    where hod_id = v_hod_id and is_current = true;

    insert into public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    values (v_hod_id, p_branch_id, true, auth.uid(), 'Initial HOD creation & branch assignment');
  end if;

  insert into public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  values (
    v_hod_id,
    'CREATED',
    p_branch_id,
    auth.uid(),
    v_actor_email,
    jsonb_build_object('status', v_status, 'employee_id', v_emp)
  );

  return v_hod_id;
end;
$$;

-- Enable / Disable HOD atomically (preserves records, logs audit, prevents cross-impact)
create or replace function public.admin_set_hod_status(
  p_hod_id uuid,
  p_status text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hod public.hods%rowtype;
  v_status text := upper(trim(coalesce(p_status, '')));
  v_conflict public.hods%rowtype;
  v_actor_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can change HOD account status.';
  end if;

  if v_status not in ('ACTIVE', 'DISABLED') then
    raise exception 'Invalid status. Expected ACTIVE or DISABLED.';
  end if;

  select * into v_hod from public.hods where id = p_hod_id;
  if not found then
    raise exception 'HOD record not found.';
  end if;

  if v_hod.user_id = auth.uid() then
    raise exception 'You cannot disable your own active session.';
  end if;

  -- Before re-enabling an HOD who still points to a branch, ensure another active HOD did not claim that branch
  if v_status = 'ACTIVE' and v_hod.branch_id is not null then
    select * into v_conflict
    from public.hods
    where branch_id = v_hod.branch_id
      and account_status = 'ACTIVE'
      and id <> v_hod.id
    limit 1;

    if found then
      raise exception 'Cannot re-enable HOD on this branch because % is currently assigned as active HOD. Reassign branch first.', v_conflict.name;
    end if;
  end if;

  update public.hods
  set account_status = v_status,
      status_updated_at = timezone('utc'::text, now()),
      status_updated_by = auth.uid()
  where id = p_hod_id;

  update public.profiles
  set account_status = v_status,
      disabled_at = case when v_status = 'DISABLED' then timezone('utc'::text, now()) else null end,
      disabled_by = case when v_status = 'DISABLED' then auth.uid() else null end
  where id = v_hod.user_id
     or lower(trim(email)) = lower(trim(v_hod.email));

  if v_status = 'DISABLED' then
    update public.hod_branch_assignments
    set is_current = false,
        unassigned_at = timezone('utc'::text, now()),
        unassigned_by = auth.uid(),
        notes = coalesce(nullif(trim(p_reason), ''), 'HOD account disabled by Admin')
    where hod_id = p_hod_id and is_current = true;
  elsif v_hod.branch_id is not null then
    insert into public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    values (p_hod_id, v_hod.branch_id, true, auth.uid(), coalesce(nullif(trim(p_reason), ''), 'HOD account re-enabled by Admin'))
    on conflict do nothing;
  end if;

  insert into public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  values (
    p_hod_id,
    case when v_status = 'ACTIVE' then 'ACTIVATED' else 'DISABLED' end,
    v_hod.branch_id,
    auth.uid(),
    v_actor_email,
    jsonb_build_object('reason', nullif(trim(p_reason), ''), 'previous_status', v_hod.account_status)
  );
end;
$$;

-- Reassign HOD Branch safely (prevents duplicate active HOD per branch, keeps assignment history)
create or replace function public.admin_assign_hod_branch(
  p_hod_id uuid,
  p_new_branch_id uuid,
  p_replace_existing boolean default false,
  p_notes text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hod public.hods%rowtype;
  v_branch public.branches%rowtype;
  v_conflict public.hods%rowtype;
  v_actor_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can assign HOD branches.';
  end if;

  select * into v_hod from public.hods where id = p_hod_id;
  if not found then
    raise exception 'HOD record not found.';
  end if;

  if p_new_branch_id is null then
    update public.hod_branch_assignments
    set is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = auth.uid(),
        notes = coalesce(nullif(trim(p_notes), ''), 'Unassigned by Admin')
    where hod_id = p_hod_id and is_current = true;

    update public.hods
    set branch_id = null, department = null,
        status_updated_at = timezone('utc'::text, now()), status_updated_by = auth.uid()
    where id = p_hod_id;

    insert into public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
    values (p_hod_id, 'BRANCH_UNASSIGNED', v_hod.branch_id, auth.uid(), v_actor_email,
      jsonb_build_object('notes', nullif(trim(p_notes), '')));
    return;
  end if;

  select * into v_branch from public.branches where id = p_new_branch_id;
  if not found then
    raise exception 'Selected branch not found.';
  end if;

  if v_branch.status <> 'ACTIVE' then
    raise exception 'Cannot assign HOD to an inactive branch. Activate branch first.';
  end if;

  if v_hod.account_status = 'ACTIVE' then
    select * into v_conflict
    from public.hods
    where branch_id = p_new_branch_id
      and account_status = 'ACTIVE'
      and id <> p_hod_id
    limit 1;

    if found then
      if not p_replace_existing then
        raise exception 'Branch % (%) already has active HOD: %.', v_branch.branch_name, v_branch.academic_level, v_conflict.name;
      end if;

      update public.hod_branch_assignments
      set is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = auth.uid(),
          notes = 'Replaced by ' || v_hod.name
      where hod_id = v_conflict.id and is_current = true;

      update public.hods
      set branch_id = null, department = null,
          status_updated_at = timezone('utc'::text, now()), status_updated_by = auth.uid()
      where id = v_conflict.id;

      insert into public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
      values (v_conflict.id, 'BRANCH_REASSIGNED', p_new_branch_id, auth.uid(), v_actor_email,
        jsonb_build_object('replaced_by_hod_id', p_hod_id, 'replaced_by_name', v_hod.name));
    end if;
  end if;

  update public.hod_branch_assignments
  set is_current = false, unassigned_at = timezone('utc'::text, now()), unassigned_by = auth.uid()
  where hod_id = p_hod_id and is_current = true;

  update public.hods
  set branch_id = v_branch.id,
      department = v_branch.branch_name,
      academic_level = v_branch.academic_level,
      status_updated_at = timezone('utc'::text, now()),
      status_updated_by = auth.uid()
  where id = p_hod_id;

  if v_hod.account_status = 'ACTIVE' then
    insert into public.hod_branch_assignments (hod_id, branch_id, is_current, assigned_by, notes)
    values (p_hod_id, v_branch.id, true, auth.uid(), nullif(trim(p_notes), ''));
  end if;

  insert into public.hod_audit_logs (hod_id, action, branch_id, actor_id, actor_email, details)
  values (
    p_hod_id,
    case when v_hod.branch_id is null then 'BRANCH_ASSIGNED' else 'BRANCH_REASSIGNED' end,
    v_branch.id,
    auth.uid(),
    v_actor_email,
    jsonb_build_object('previous_branch_id', v_hod.branch_id, 'new_branch_name', v_branch.branch_name, 'level', v_branch.academic_level, 'notes', nullif(trim(p_notes), ''))
  );
end;
$$;

grant execute on function public.is_account_active() to authenticated;
grant execute on function public.current_hod_branch_id() to authenticated;
grant execute on function public.hod_matches_branch_scope(text, uuid, text) to authenticated;
grant execute on function public.record_my_login() to authenticated;
grant execute on function public.clear_must_change_password() to authenticated;
grant execute on function public.admin_get_branch_dependencies(uuid) to authenticated;
grant execute on function public.admin_register_hod_profile(uuid, text, text, text, uuid, text, boolean, boolean) to authenticated;
grant execute on function public.admin_set_hod_status(uuid, text, text) to authenticated;
grant execute on function public.admin_assign_hod_branch(uuid, uuid, boolean, text) to authenticated;

-- Reload PostgREST schema cache
notify pgrst, 'reload schema';
