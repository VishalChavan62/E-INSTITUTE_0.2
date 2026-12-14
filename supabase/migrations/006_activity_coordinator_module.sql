-- supabase/migrations/006_activity_coordinator_module.sql
-- Helper function for Activity Coordinator authorization
create or replace function public.is_activity_coordinator()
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
      and role = 'ACTIVITY_COORDINATOR'
  );
$$;

-- Extend existing public.activities table without duplicating it
alter table public.activities
  add column if not exists speaker_name text,
  add column if not exists event_time time,
  add column if not exists guest_details text,
  add column if not exists photo_urls text[] not null default '{}';

-- Allow Activity Coordinator to manage activities
drop policy if exists "activity_coordinator_all_activities" on public.activities;
create policy "activity_coordinator_all_activities" on public.activities
  for all using (public.is_activity_coordinator())
  with check (public.is_activity_coordinator());
