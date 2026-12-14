-- supabase/migrations/005_lab_assistant_module.sql
-- Helper function for Lab Assistant authorization
create or replace function public.is_lab_assistant()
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
      and role = 'LAB_ASSISTANT'
  );
$$;

-- Extend report_templates categories to support DAY_WISE and LAB_WISE if needed
alter table public.report_templates drop constraint if exists report_templates_report_category_check;
alter table public.report_templates add constraint report_templates_report_category_check
  check (report_category in (
    'STUDENT_REPORT',
    'STUDENT_DEFAULTER',
    'FACULTY_LIST',
    'FACULTY_DEFAULTER',
    'CLASS_WISE',
    'SEMESTER_WISE',
    'WEEK_WISE',
    'MONTH_WISE',
    'YEAR_WISE',
    'BRANCH_WISE',
    'DAY_WISE',
    'LAB_WISE'
  ));

-- Lab Assistant RLS on existing tables (assigned labs only)
drop policy if exists "lab_assistant_select_own_allocations" on public.lab_assistant_allocations;
create policy "lab_assistant_select_own_allocations" on public.lab_assistant_allocations
  for select using (public.is_lab_assistant() and lab_assistant_id = auth.uid());

drop policy if exists "lab_assistant_select_assigned_labs" on public.labs;
create policy "lab_assistant_select_assigned_labs" on public.labs
  for select using (
    public.is_lab_assistant() and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = labs.id
        and a.lab_assistant_id = auth.uid()
    )
  );

drop policy if exists "lab_assistant_select_report_templates" on public.report_templates;
create policy "lab_assistant_select_report_templates" on public.report_templates
  for select using (public.is_lab_assistant());

-- Lab Status Logs table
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

alter table public.lab_status_logs enable row level security;

create policy "lab_assistant_select_assigned_status_logs" on public.lab_status_logs
  for select using (
    public.is_lab_assistant() and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = lab_status_logs.lab_id
        and a.lab_assistant_id = auth.uid()
    )
  );

create policy "lab_assistant_insert_assigned_status_logs" on public.lab_status_logs
  for insert with check (
    public.is_lab_assistant()
    and updated_by = auth.uid()
    and exists (
      select 1 from public.lab_assistant_allocations a
      where a.lab_id = lab_status_logs.lab_id
        and a.lab_assistant_id = auth.uid()
    )
  );

create policy "hod_admin_all_lab_status_logs" on public.lab_status_logs
  for all using (public.is_admin_or_hod()) with check (public.is_admin_or_hod());
