-- ============================================================================
-- E-INSTITUTE: DEFAULT SEMESTERS MASTER (1 TO 6) & REFERENTIAL INTEGRATION
-- Migration: 021_default_semesters_master.sql
-- Date: 2026-12-05
-- Idempotent, additive, preserves all existing academic records & RLS policies.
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
-- 1. Master Reference Table: public.semesters (Semester 1 through Semester 6)
-- ----------------------------------------------------------------------------
create table if not exists public.semesters (
  id uuid primary key default uuid_generate_v4(),
  semester_number integer not null,
  semester_code text not null,
  display_name text not null,
  status text not null default 'ACTIVE',
  sort_order integer not null,
  created_at timestamp with time zone not null default timezone('utc'::text, now()),
  updated_at timestamp with time zone not null default timezone('utc'::text, now()),
  constraint semesters_number_range_check check (semester_number between 1 and 6),
  constraint semesters_code_matches_number_check check (semester_code = semester_number::text),
  constraint semesters_display_name_nonempty_check check (trim(display_name) <> ''),
  constraint semesters_status_check check (status in ('ACTIVE', 'INACTIVE'))
);

create unique index if not exists unique_semesters_number
  on public.semesters (semester_number);

create unique index if not exists unique_semesters_code
  on public.semesters (trim(semester_code));

create unique index if not exists unique_semesters_display_name
  on public.semesters (lower(trim(display_name)));

create index if not exists idx_semesters_status_sort
  on public.semesters (status, sort_order, semester_number);

drop trigger if exists trg_semesters_updated_at on public.semesters;
create trigger trg_semesters_updated_at
  before update on public.semesters
  for each row execute function public.set_updated_at();

-- Idempotent seed for Default Semesters 1 to 6
insert into public.semesters (semester_number, semester_code, display_name, status, sort_order)
values
  (1, '1', 'Semester 1', 'ACTIVE', 1),
  (2, '2', 'Semester 2', 'ACTIVE', 2),
  (3, '3', 'Semester 3', 'ACTIVE', 3),
  (4, '4', 'Semester 4', 'ACTIVE', 4),
  (5, '5', 'Semester 5', 'ACTIVE', 5),
  (6, '6', 'Semester 6', 'ACTIVE', 6)
on conflict (semester_number) do nothing;

-- ----------------------------------------------------------------------------
-- 2. RLS on the new public.semesters master table ONLY
--    (Preserves all existing RLS policies across existing tables unchanged.)
-- ----------------------------------------------------------------------------
alter table public.semesters enable row level security;

drop policy if exists "semesters_admin_all" on public.semesters;
create policy "semesters_admin_all" on public.semesters
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

do $$
begin
  if to_regprocedure('public.is_account_active()') is not null then
    execute 'drop policy if exists "semesters_select_active" on public.semesters';
    execute 'drop policy if exists "semesters_select_authenticated" on public.semesters';
    execute '
      create policy "semesters_select_active" on public.semesters
        for select to authenticated
        using (public.is_account_active())
    ';
    execute 'drop policy if exists "restrict_disabled_account_access" on public.semesters';
    execute '
      create policy "restrict_disabled_account_access" on public.semesters
        as restrictive
        for all to authenticated
        using (public.is_account_active())
        with check (public.is_account_active())
    ';
  else
    execute 'drop policy if exists "semesters_select_active" on public.semesters';
    execute 'drop policy if exists "semesters_select_authenticated" on public.semesters';
    execute '
      create policy "semesters_select_authenticated" on public.semesters
        for select to authenticated
        using (auth.role() = ''authenticated'')
    ';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 3. Semester Parsing, Normalization & Relational Foreign Keys (semester_id)
-- ----------------------------------------------------------------------------
create or replace function public.parse_semester_number(p_raw text)
returns integer
language plpgsql
immutable
as $$
declare
  v_cleaned text;
  v_match text[];
begin
  if p_raw is null then
    return null;
  end if;

  v_cleaned := lower(trim(p_raw));
  if v_cleaned = '' then
    return null;
  end if;

  v_match := regexp_match(v_cleaned, '^(?:sem(?:ester)?[\s_-]*)?0*([1-6])$');
  if v_match is null then
    return null;
  end if;

  return v_match[1]::integer;
end;
$$;

-- Trigger helper enforcing valid Semester 1..6 values on new/modified rows
-- while preserving legacy rows during unrelated column updates.
create or replace function public.sync_and_validate_semester()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := coalesce(tg_argv[0], 'required');
  v_num integer;
  v_sem public.semesters%rowtype;
  v_sem_text_changed boolean := false;
  v_sem_id_changed boolean := false;
begin
  if tg_op = 'UPDATE' then
    v_sem_text_changed := new.semester is distinct from old.semester;
    v_sem_id_changed := new.semester_id is distinct from old.semester_id;

    if not v_sem_text_changed and not v_sem_id_changed then
      -- Preserve existing row when semester columns are untouched; link FK if resolvable.
      if new.semester_id is null and new.semester is not null then
        v_num := public.parse_semester_number(new.semester);
        if v_num is not null then
          select id into new.semester_id
          from public.semesters
          where semester_number = v_num
          limit 1;
        end if;
      end if;
      return new;
    end if;

    -- If caller updated semester_id only, sync text from master table.
    if v_sem_id_changed and not v_sem_text_changed and new.semester_id is not null then
      select * into v_sem
      from public.semesters
      where id = new.semester_id
        and status = 'ACTIVE'
      limit 1;

      if not found then
        raise exception 'Invalid semester_id reference. Selected semester must be active (Semester 1 to Semester 6).';
      end if;

      new.semester := v_sem.semester_code;
      return new;
    end if;
  end if;

  if new.semester_id is not null and nullif(trim(coalesce(new.semester, '')), '') is null then
    select * into v_sem
    from public.semesters
    where id = new.semester_id
      and status = 'ACTIVE'
    limit 1;

    if not found then
      raise exception 'Invalid semester_id reference. Selected semester must be active (Semester 1 to Semester 6).';
    end if;

    new.semester := v_sem.semester_code;
    return new;
  end if;

  if nullif(trim(coalesce(new.semester, '')), '') is null then
    if v_mode = 'nullable' then
      new.semester := null;
      new.semester_id := null;
      return new;
    end if;
    raise exception 'Semester is required. Allowed values are Semester 1 to Semester 6.';
  end if;

  v_num := public.parse_semester_number(new.semester);
  if v_num is null then
    raise exception 'Invalid semester value "%". Only Semester 1 to Semester 6 are allowed.', new.semester;
  end if;

  select * into v_sem
  from public.semesters
  where semester_number = v_num
    and status = 'ACTIVE'
  limit 1;

  if not found then
    raise exception 'Semester % is not active in the semesters master table.', v_num;
  end if;

  -- On UPDATE where only text changed, refresh semester_id instead of comparing against stale old semester_id.
  if (tg_op = 'INSERT' or v_sem_id_changed) and new.semester_id is not null and new.semester_id <> v_sem.id then
    raise exception 'Mismatched semester_id for Semester %.', v_num;
  end if;

  new.semester := v_sem.semester_code;
  new.semester_id := v_sem.id;
  return new;
end;
$$;

-- Add nullable semester_id FK + index + sync trigger across semester-bearing tables
do $$
declare
  rec record;
  v_idx text;
  v_trg text;
begin
  for rec in
    select * from (values
      ('students', 'required'),
      ('class_allocations', 'required'),
      ('subject_allocations', 'required'),
      ('class_subjects', 'required'),
      ('timetables', 'required'),
      ('theory_attendance_sessions', 'required'),
      ('practicals', 'required'),
      ('assignments', 'required'),
      ('notes', 'required'),
      ('announcements', 'nullable'),
      ('lab_status_logs', 'nullable')
    ) as t(tbl_name, mode_name)
  loop
    if to_regclass(format('public.%I', rec.tbl_name)) is null then
      continue;
    end if;

    execute format(
      'alter table public.%I add column if not exists semester_id uuid references public.semesters(id) on delete set null',
      rec.tbl_name
    );

    v_idx := format('idx_%s_semester_id', rec.tbl_name);
    execute format(
      'create index if not exists %I on public.%I (semester_id)',
      v_idx, rec.tbl_name
    );

    -- Non-destructive backfill of semester_id for existing rows matching Semesters 1..6
    execute format(
      'update public.%I tbl
       set semester_id = s.id
       from public.semesters s
       where tbl.semester_id is null
         and public.parse_semester_number(tbl.semester) = s.semester_number',
      rec.tbl_name
    );

    v_trg := format('trg_%s_sync_validate_semester', rec.tbl_name);
    execute format('drop trigger if exists %I on public.%I', v_trg, rec.tbl_name);
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function public.sync_and_validate_semester(%L)',
      v_trg, rec.tbl_name, rec.mode_name
    );
  end loop;
end $$;

-- Reload PostgREST schema cache so public.semesters and semester_id columns are immediately visible
notify pgrst, 'reload schema';
