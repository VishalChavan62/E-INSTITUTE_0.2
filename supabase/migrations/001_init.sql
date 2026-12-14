-- supabase/migrations/001_init.sql
-- Ensure the uuid-ossp extension exists for uuid generation
create extension if not exists "uuid-ossp";

-- Create profiles table to store user role and extra info
create table if not exists public.profiles (
  id uuid primary key,
  email text not null unique,
  role text not null check (role in ('ADMIN','HOD','FACULTY','LAB_ASSISTANT','STUDENT','ACTIVITY_COORDINATOR','TIME_TABLE_COORDINATOR','PARENT')),
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- HOD table
create table if not exists public.hods (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  email text not null unique,
  department text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Faculty table
create table if not exists public.faculty (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  email text not null unique,
  department text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Classroom table
create table if not exists public.classrooms (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  capacity integer,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Lab table
create table if not exists public.labs (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  location text,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Helper function to check if the authenticated user has ADMIN role in public.profiles
create or replace function public.is_admin()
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
      and role = 'ADMIN'
  );
$$;

-- Enable RLS on all tables
alter table public.profiles enable row level security;
alter table public.hods enable row level security;
alter table public.faculty enable row level security;
alter table public.classrooms enable row level security;
alter table public.labs enable row level security;

-- Drop old policies if re-running
drop policy if exists "admin_all_profiles" on public.profiles;
drop policy if exists "users_select_own_profile" on public.profiles;
drop policy if exists "admin_all_hods" on public.hods;
drop policy if exists "admin_all_faculty" on public.faculty;
drop policy if exists "admin_all_classrooms" on public.classrooms;
drop policy if exists "admin_all_labs" on public.labs;

-- Allow authenticated users to read their own profile (needed for role lookup on login)
create policy "users_select_own_profile" on public.profiles
  for select using (id = auth.uid());

-- Policies: ADMIN can select/insert/update/delete on all admin-managed tables
create policy "admin_all_profiles" on public.profiles
  for all using (public.is_admin()) with check (public.is_admin());

create policy "admin_all_hods" on public.hods
  for all using (public.is_admin()) with check (public.is_admin());

create policy "admin_all_faculty" on public.faculty
  for all using (public.is_admin()) with check (public.is_admin());

create policy "admin_all_classrooms" on public.classrooms
  for all using (public.is_admin()) with check (public.is_admin());

create policy "admin_all_labs" on public.labs
  for all using (public.is_admin()) with check (public.is_admin());
