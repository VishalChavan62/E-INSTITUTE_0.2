-- supabase/migrations/004_student_module.sql
-- Helper functions for Student authorization and scope
create or replace function public.is_student()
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
      and role = 'STUDENT'
  );
$$;

create or replace function public.current_student_id()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select s.id
  from public.students s
  join public.profiles p on lower(p.email) = lower(s.email)
  where p.id = auth.uid()
  limit 1;
$$;

-- Student RLS on existing tables
drop policy if exists "student_select_own_record" on public.students;
create policy "student_select_own_record" on public.students
  for select using (public.is_student() and id = public.current_student_id());

drop policy if exists "student_select_assigned_practicals" on public.practicals;
create policy "student_select_assigned_practicals" on public.practicals
  for select using (
    public.is_student() and exists (
      select 1 from public.students s
      where s.id = public.current_student_id()
        and s.year = practicals.year
        and s.branch = practicals.branch
        and s.semester = practicals.semester
        and s.class_name = practicals.class_name
    )
  );

drop policy if exists "student_own_practical_submissions" on public.practical_submissions;
create policy "student_own_practical_submissions" on public.practical_submissions
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_practical_submissions" on public.practical_submissions;
create policy "student_insert_practical_submissions" on public.practical_submissions
  for insert with check (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_own_practical_attendance" on public.practical_attendance;
create policy "student_own_practical_attendance" on public.practical_attendance
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_practical_attendance" on public.practical_attendance;
create policy "student_insert_practical_attendance" on public.practical_attendance
  for insert with check (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_select_assigned_assignments" on public.assignments;
create policy "student_select_assigned_assignments" on public.assignments
  for select using (
    public.is_student() and exists (
      select 1 from public.students s
      where s.id = public.current_student_id()
        and s.year = assignments.year
        and s.branch = assignments.branch
        and s.semester = assignments.semester
        and s.class_name = assignments.class_name
    )
  );

drop policy if exists "student_select_own_assignment_submissions" on public.assignment_submissions;
create policy "student_select_own_assignment_submissions" on public.assignment_submissions
  for select using (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_insert_own_assignment_submissions" on public.assignment_submissions;
create policy "student_insert_own_assignment_submissions" on public.assignment_submissions
  for insert with check (public.is_student() and student_id = public.current_student_id());

drop policy if exists "student_select_assigned_notes" on public.notes;
create policy "student_select_assigned_notes" on public.notes
  for select using (
    public.is_student() and exists (
      select 1 from public.students s
      where s.id = public.current_student_id()
        and s.year = notes.year
        and s.branch = notes.branch
        and s.semester = notes.semester
        and s.class_name = notes.class_name
    )
  );

drop policy if exists "student_select_published_announcements" on public.announcements;
create policy "student_select_published_announcements" on public.announcements
  for select using (
    public.is_student()
    and is_published = true
    and (
      class_name is null
      or exists (
        select 1 from public.students s
        where s.id = public.current_student_id()
          and s.year = announcements.year
          and s.branch = announcements.branch
          and s.semester = announcements.semester
          and s.class_name = announcements.class_name
      )
    )
  );

drop policy if exists "student_select_activities" on public.activities;
create policy "student_select_activities" on public.activities
  for select using (
    public.is_student() and (
      (target_branch is null and target_class is null)
      or exists (
        select 1 from public.students s
        where s.id = public.current_student_id()
          and (activities.target_branch is null or activities.target_branch = '' or activities.target_branch = s.branch)
          and (activities.target_class is null or activities.target_class = '' or activities.target_class = s.class_name)
      )
    )
  );

drop policy if exists "student_select_own_defaulter_activities" on public.defaulter_activities;
create policy "student_select_own_defaulter_activities" on public.defaulter_activities
  for select using (public.is_student() and student_id = public.current_student_id());

-- Event Attendance (duplicate prevented)
create table if not exists public.event_attendance (
  id uuid primary key default uuid_generate_v4(),
  activity_id uuid not null references public.activities(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status text not null default 'PRESENT' check (status in ('PRESENT')),
  recorded_at timestamp with time zone default timezone('utc'::text, now()),
  unique (activity_id, student_id)
);

-- Event Feedback
create table if not exists public.event_feedback (
  id uuid primary key default uuid_generate_v4(),
  activity_id uuid not null references public.activities(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  rating integer not null check (rating between 1 and 5),
  comments text not null,
  submitted_at timestamp with time zone default timezone('utc'::text, now()),
  unique (activity_id, student_id)
);

alter table public.event_attendance enable row level security;
alter table public.event_feedback enable row level security;

create policy "student_select_own_event_attendance" on public.event_attendance
  for select using (public.is_student() and student_id = public.current_student_id());
create policy "student_insert_own_event_attendance" on public.event_attendance
  for insert with check (public.is_student() and student_id = public.current_student_id());

create policy "student_select_own_event_feedback" on public.event_feedback
  for select using (public.is_student() and student_id = public.current_student_id());
create policy "student_insert_own_event_feedback" on public.event_feedback
  for insert with check (public.is_student() and student_id = public.current_student_id());

create policy "hod_admin_all_event_attendance" on public.event_attendance
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
create policy "hod_admin_all_event_feedback" on public.event_feedback
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
