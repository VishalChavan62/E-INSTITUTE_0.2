-- supabase/migrations/007_timetable_coordinator_module.sql
-- Helper function for Time Table Coordinator authorization
create or replace function public.is_timetable_coordinator()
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
      and role = 'TIME_TABLE_COORDINATOR'
  );
$$;

-- Extend existing public.timetables to track per-lecture faculty adjustments
alter table public.timetables
  alter column year set default '',
  add column if not exists original_faculty_id uuid references public.faculty(id) on delete set null,
  add column if not exists adjustment_reason text,
  add column if not exists adjusted_at timestamp with time zone;

-- Allow Time Table Coordinator to manage timetables and read faculty/classrooms/allocations
drop policy if exists "ttc_all_timetables" on public.timetables;
create policy "ttc_all_timetables" on public.timetables
  for all using (public.is_timetable_coordinator())
  with check (public.is_timetable_coordinator());

drop policy if exists "ttc_select_faculty" on public.faculty;
create policy "ttc_select_faculty" on public.faculty
  for select using (public.is_timetable_coordinator());

drop policy if exists "ttc_select_classrooms" on public.classrooms;
create policy "ttc_select_classrooms" on public.classrooms
  for select using (public.is_timetable_coordinator());

drop policy if exists "ttc_select_subject_allocations" on public.subject_allocations;
create policy "ttc_select_subject_allocations" on public.subject_allocations
  for select using (public.is_timetable_coordinator());

drop policy if exists "ttc_select_class_allocations" on public.class_allocations;
create policy "ttc_select_class_allocations" on public.class_allocations
  for select using (public.is_timetable_coordinator());

-- Allow Students to view timetables for their own class, branch, and semester
drop policy if exists "student_select_class_timetables" on public.timetables;
create policy "student_select_class_timetables" on public.timetables
  for select using (
    public.is_student() and exists (
      select 1 from public.students s
      where s.id = public.current_student_id()
        and s.branch = timetables.branch
        and s.semester = timetables.semester
        and s.class_name = timetables.class_name
    )
  );
