-- ============================================================================
-- E-INSTITUTE: FY / SY / TY TO ACADEMIC SEMESTER (1 TO 6) MAPPING
-- Migration: 022_academic_year_semester_mapping.sql
-- Date: 2026-12-05
-- Idempotent, additive, preserves all existing academic records & RLS policies.
-- Mapping:
--   FY (First Year)  -> Semester 1, Semester 2
--   SY (Second Year) -> Semester 3, Semester 4
--   TY (Third Year)  -> Semester 5, Semester 6
-- ============================================================================

create extension if not exists "uuid-ossp";

-- ----------------------------------------------------------------------------
-- 0. Ensure updated_at trigger helper exists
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
-- 1. Ensure public.semesters master table exists & add academic_year mapping
-- ----------------------------------------------------------------------------
create table if not exists public.semesters (
  id uuid primary key default uuid_generate_v4(),
  semester_number integer not null,
  semester_code text not null,
  display_name text not null,
  academic_year text,
  status text not null default 'ACTIVE',
  sort_order integer not null,
  created_at timestamp with time zone not null default timezone('utc'::text, now()),
  updated_at timestamp with time zone not null default timezone('utc'::text, now()),
  constraint semesters_number_range_check check (semester_number between 1 and 6),
  constraint semesters_code_matches_number_check check (semester_code = semester_number::text),
  constraint semesters_display_name_nonempty_check check (trim(display_name) <> ''),
  constraint semesters_status_check check (status in ('ACTIVE', 'INACTIVE'))
);

alter table public.semesters
  add column if not exists academic_year text;

-- Map all semesters 1..6 cleanly to FY / SY / TY before setting NOT NULL
update public.semesters
set academic_year = case
  when semester_number in (1, 2) then 'FY'
  when semester_number in (3, 4) then 'SY'
  when semester_number in (5, 6) then 'TY'
end
where academic_year is distinct from (
  case
    when semester_number in (1, 2) then 'FY'
    when semester_number in (3, 4) then 'SY'
    when semester_number in (5, 6) then 'TY'
  end
);

insert into public.semesters (semester_number, semester_code, display_name, academic_year, status, sort_order)
values
  (1, '1', 'Semester 1', 'FY', 'ACTIVE', 1),
  (2, '2', 'Semester 2', 'FY', 'ACTIVE', 2),
  (3, '3', 'Semester 3', 'SY', 'ACTIVE', 3),
  (4, '4', 'Semester 4', 'SY', 'ACTIVE', 4),
  (5, '5', 'Semester 5', 'TY', 'ACTIVE', 5),
  (6, '6', 'Semester 6', 'TY', 'ACTIVE', 6)
on conflict (semester_number) do update
set
  semester_code = excluded.semester_code,
  display_name = excluded.display_name,
  academic_year = excluded.academic_year;

alter table public.semesters
  alter column academic_year set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'semesters_academic_year_check'
      and conrelid = 'public.semesters'::regclass
  ) then
    alter table public.semesters
      add constraint semesters_academic_year_check
      check (academic_year in ('FY', 'SY', 'TY'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'semesters_academic_year_mapping_check'
      and conrelid = 'public.semesters'::regclass
  ) then
    alter table public.semesters
      add constraint semesters_academic_year_mapping_check check (
        (semester_number in (1, 2) and academic_year = 'FY') or
        (semester_number in (3, 4) and academic_year = 'SY') or
        (semester_number in (5, 6) and academic_year = 'TY')
      );
  end if;
end $$;

create unique index if not exists unique_semesters_number
  on public.semesters (semester_number);

create unique index if not exists unique_semesters_code
  on public.semesters (trim(semester_code));

create unique index if not exists unique_semesters_display_name
  on public.semesters (lower(trim(display_name)));

create index if not exists idx_semesters_status_sort
  on public.semesters (status, sort_order, semester_number);

create index if not exists idx_semesters_academic_year_sort
  on public.semesters (academic_year, status, sort_order, semester_number);

drop trigger if exists trg_semesters_updated_at on public.semesters;
create trigger trg_semesters_updated_at
  before update on public.semesters
  for each row execute function public.set_updated_at();

-- Ensure RLS on public.semesters matches existing project security model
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
-- 2. Parsing & Canonical Academic Year <-> Semester Validation Helpers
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

create or replace function public.normalize_academic_year(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_cleaned text;
begin
  if p_raw is null then
    return null;
  end if;

  v_cleaned := regexp_replace(lower(trim(p_raw)), '[\s_-]+', ' ', 'g');
  if v_cleaned = '' then
    return null;
  end if;

  if v_cleaned in ('fy', 'first year', '1st year', '1st yr', 'first') then
    return 'FY';
  elsif v_cleaned in ('sy', 'second year', '2nd year', '2nd yr', 'second') then
    return 'SY';
  elsif v_cleaned in ('ty', 'third year', '3rd year', '3rd yr', 'third') then
    return 'TY';
  end if;

  return null;
end;
$$;

create or replace function public.get_expected_academic_year_for_semester(p_sem_num integer)
returns text
language plpgsql
immutable
as $$
begin
  if p_sem_num in (1, 2) then
    return 'FY';
  elsif p_sem_num in (3, 4) then
    return 'SY';
  elsif p_sem_num in (5, 6) then
    return 'TY';
  end if;
  return null;
end;
$$;

-- Central validation routine shared by triggers on year+semester, academic_year+semester, and semester-only tables
create or replace function public.resolve_and_validate_year_semester(
  p_raw_year text,
  p_raw_semester text,
  p_semester_id uuid,
  p_sem_id_changed boolean,
  p_sem_text_changed boolean,
  p_mode text default 'required',
  p_enforce_year boolean default true
)
returns table (
  out_year text,
  out_semester text,
  out_semester_id uuid
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sem public.semesters%rowtype;
  v_num integer;
  v_clean_sem text := nullif(trim(coalesce(p_raw_semester, '')), '');
  v_clean_year text := nullif(trim(coalesce(p_raw_year, '')), '');
  v_norm_year text;
begin
  -- 1. Resolve semester row from semester_id or semester text
  if p_semester_id is not null and (v_clean_sem is null or (p_sem_id_changed and not p_sem_text_changed)) then
    select * into v_sem
    from public.semesters
    where id = p_semester_id
      and status = 'ACTIVE'
    limit 1;

    if not found then
      raise exception 'Invalid semester_id reference. Selected semester must be active (Semester 1 to Semester 6).';
    end if;
  elsif v_clean_sem is null then
    if p_mode = 'nullable' then
      if p_enforce_year and v_clean_year is not null then
        v_norm_year := public.normalize_academic_year(v_clean_year);
        if v_norm_year is null then
          raise exception 'Invalid Academic Year "%". Allowed values are FY (First Year), SY (Second Year), and TY (Third Year).', v_clean_year;
        end if;
      else
        v_norm_year := null;
      end if;

      out_year := v_norm_year;
      out_semester := null;
      out_semester_id := null;
      return next;
      return;
    end if;

    raise exception 'Semester is required. Allowed values are Semester 1 to Semester 6.';
  else
    v_num := public.parse_semester_number(v_clean_sem);
    if v_num is null then
      raise exception 'Invalid semester value "%". Only Semester 1 to Semester 6 are allowed.', v_clean_sem;
    end if;

    select * into v_sem
    from public.semesters
    where semester_number = v_num
      and status = 'ACTIVE'
    limit 1;

    if not found then
      raise exception 'Semester % is not active in the semesters master table.', v_num;
    end if;

    if p_semester_id is not null and p_sem_id_changed and p_semester_id <> v_sem.id then
      raise exception 'Mismatched semester_id for %.', v_sem.display_name;
    end if;
  end if;

  -- 2. Resolve and enforce Academic Year <-> Semester mapping against public.semesters
  if p_enforce_year then
    if v_clean_year is null then
      if p_mode = 'nullable' then
        v_norm_year := v_sem.academic_year;
      else
        raise exception 'Academic Year is required. Allowed values are FY, SY, TY.';
      end if;
    else
      v_norm_year := public.normalize_academic_year(v_clean_year);
      if v_norm_year is null then
        raise exception 'Invalid Academic Year "%". Allowed values are FY (First Year), SY (Second Year), and TY (Third Year).', v_clean_year;
      end if;

      if v_norm_year <> v_sem.academic_year then
        raise exception 'Invalid Academic Year (%) and % combination. Valid mapping: FY -> Semester 1 & 2, SY -> Semester 3 & 4, TY -> Semester 5 & 6.', v_norm_year, v_sem.display_name;
      end if;
    end if;
  else
    v_norm_year := null;
  end if;

  out_year := v_norm_year;
  out_semester := v_sem.semester_code;
  out_semester_id := v_sem.id;
  return next;
end;
$$;

-- Trigger 1: Tables with (year, semester, semester_id)
create or replace function public.sync_and_validate_year_semester()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := coalesce(tg_argv[0], 'required');
  v_sem_text_changed boolean := true;
  v_sem_id_changed boolean := true;
  v_year_changed boolean := true;
  v_num integer;
  v_res record;
begin
  if tg_op = 'UPDATE' then
    v_sem_text_changed := new.semester is distinct from old.semester;
    v_sem_id_changed := new.semester_id is distinct from old.semester_id;
    v_year_changed := new.year is distinct from old.year;

    -- Preserve legacy records during unrelated column updates (e.g. attendance_percentage, faculty adjustment)
    if not v_sem_text_changed and not v_sem_id_changed and not v_year_changed then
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
  end if;

  select * into v_res
  from public.resolve_and_validate_year_semester(
    new.year,
    new.semester,
    new.semester_id,
    v_sem_id_changed,
    v_sem_text_changed,
    v_mode,
    true
  );

  new.year := v_res.out_year;
  new.semester := v_res.out_semester;
  new.semester_id := v_res.out_semester_id;
  return new;
end;
$$;

-- Trigger 2: Tables with (academic_year, semester, semester_id) e.g. class_subjects
create or replace function public.sync_and_validate_academic_year_semester()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := coalesce(tg_argv[0], 'required');
  v_sem_text_changed boolean := true;
  v_sem_id_changed boolean := true;
  v_year_changed boolean := true;
  v_num integer;
  v_res record;
begin
  if tg_op = 'UPDATE' then
    v_sem_text_changed := new.semester is distinct from old.semester;
    v_sem_id_changed := new.semester_id is distinct from old.semester_id;
    v_year_changed := new.academic_year is distinct from old.academic_year;

    if not v_sem_text_changed and not v_sem_id_changed and not v_year_changed then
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
  end if;

  select * into v_res
  from public.resolve_and_validate_year_semester(
    new.academic_year,
    new.semester,
    new.semester_id,
    v_sem_id_changed,
    v_sem_text_changed,
    v_mode,
    true
  );

  new.academic_year := v_res.out_year;
  new.semester := v_res.out_semester;
  new.semester_id := v_res.out_semester_id;
  return new;
end;
$$;

-- Trigger 3: Tables without year column (semester, semester_id) e.g. lab_status_logs
create or replace function public.sync_and_validate_semester()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := coalesce(tg_argv[0], 'required');
  v_sem_text_changed boolean := true;
  v_sem_id_changed boolean := true;
  v_num integer;
  v_res record;
begin
  if tg_op = 'UPDATE' then
    v_sem_text_changed := new.semester is distinct from old.semester;
    v_sem_id_changed := new.semester_id is distinct from old.semester_id;

    if not v_sem_text_changed and not v_sem_id_changed then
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
  end if;

  select * into v_res
  from public.resolve_and_validate_year_semester(
    null,
    new.semester,
    new.semester_id,
    v_sem_id_changed,
    v_sem_text_changed,
    v_mode,
    false
  );

  new.semester := v_res.out_semester;
  new.semester_id := v_res.out_semester_id;
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 3. Attach Non-Destructive FKs, Indexes & Year-Semester Validation Triggers
-- ----------------------------------------------------------------------------
do $$
declare
  rec record;
  v_idx text;
  v_trg_old text;
  v_trg text;
  v_fn text;
begin
  for rec in
    select * from (values
      ('students', 'required', 'year'),
      ('class_allocations', 'required', 'year'),
      ('subject_allocations', 'required', 'year'),
      ('class_subjects', 'required', 'academic_year'),
      ('timetables', 'required', 'year'),
      ('theory_attendance_sessions', 'required', 'year'),
      ('practicals', 'required', 'year'),
      ('assignments', 'required', 'year'),
      ('notes', 'required', 'year'),
      ('announcements', 'nullable', 'year'),
      ('lab_status_logs', 'nullable', 'none')
    ) as t(tbl_name, mode_name, year_col)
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

    -- Safely backfill semester_id on existing records without mutating legacy rows
    execute format(
      'update public.%I tbl
       set semester_id = s.id
       from public.semesters s
       where tbl.semester_id is null
         and public.parse_semester_number(tbl.semester) = s.semester_number',
      rec.tbl_name
    );

    if rec.year_col = 'year' then
      v_fn := 'sync_and_validate_year_semester';
    elsif rec.year_col = 'academic_year' then
      v_fn := 'sync_and_validate_academic_year_semester';
    else
      v_fn := 'sync_and_validate_semester';
    end if;

    v_trg_old := format('trg_%s_sync_validate_semester', rec.tbl_name);
    v_trg := format('trg_%s_sync_validate_year_semester', rec.tbl_name);
    execute format('drop trigger if exists %I on public.%I', v_trg_old, rec.tbl_name);
    execute format('drop trigger if exists %I on public.%I', v_trg, rec.tbl_name);
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function public.%I(%L)',
      v_trg, rec.tbl_name, v_fn, rec.mode_name
    );
  end loop;
end $$;

-- ----------------------------------------------------------------------------
-- 4. Upgrade HOD Analytics & Defaulter RPCs to Normalize FY/SY/TY & Sem Filters
-- ----------------------------------------------------------------------------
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
      (select nullif(to_jsonb(cs) ->> 'attendance_threshold', '')::numeric(5,2) from public.campus_settings cs limit 1),
      75.00
    ) as min_pct
  ),
  filtered_students as (
    select s.*
    from public.students s
    where (
        p_year is null or trim(p_year) = '' or
        coalesce(public.normalize_academic_year(s.year), lower(trim(s.year))) =
        coalesce(public.normalize_academic_year(p_year), lower(trim(p_year)))
      )
      and (
        p_semester is null or trim(p_semester) = '' or
        coalesce(public.parse_semester_number(s.semester)::text, lower(trim(s.semester))) =
        coalesce(public.parse_semester_number(p_semester)::text, lower(trim(p_semester)))
      )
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
    where coalesce(to_jsonb(ts) ->> 'session_status', 'CONDUCTED') = 'CONDUCTED'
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
      where coalesce(to_jsonb(c) ->> 'status', 'ACTIVE') = 'ACTIVE'
        and (p_branch is null or p_branch = '' or to_jsonb(c) ->> 'department' is null or to_jsonb(c) ->> 'department' = p_branch)
    ) as total_classrooms,
    (
      select count(*)
      from public.labs l
      where coalesce(to_jsonb(l) ->> 'status', 'ACTIVE') = 'ACTIVE'
        and (p_branch is null or p_branch = '' or to_jsonb(l) ->> 'department' is null or to_jsonb(l) ->> 'department' = p_branch)
    ) as total_labs,
    (
      select count(*)
      from public.students s
      where (
          p_year is null or trim(p_year) = '' or
          coalesce(public.normalize_academic_year(s.year), lower(trim(s.year))) =
          coalesce(public.normalize_academic_year(p_year), lower(trim(p_year)))
        )
        and (
          p_semester is null or trim(p_semester) = '' or
          coalesce(public.parse_semester_number(s.semester)::text, lower(trim(s.semester))) =
          coalesce(public.parse_semester_number(p_semester)::text, lower(trim(p_semester)))
        )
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
      where coalesce(to_jsonb(ts) ->> 'session_status', 'CONDUCTED') = 'CONDUCTED'
        and (
          p_year is null or trim(p_year) = '' or
          coalesce(public.normalize_academic_year(ts.year), lower(trim(ts.year))) =
          coalesce(public.normalize_academic_year(p_year), lower(trim(p_year)))
        )
        and (
          p_semester is null or trim(p_semester) = '' or
          coalesce(public.parse_semester_number(ts.semester)::text, lower(trim(ts.semester))) =
          coalesce(public.parse_semester_number(p_semester)::text, lower(trim(p_semester)))
        )
        and (p_branch is null or p_branch = '' or ts.branch = p_branch)
        and (p_class is null or p_class = '' or ts.class_name = p_class)
        and (p_start_date is null or ts.lecture_date >= p_start_date)
        and (p_end_date is null or ts.lecture_date <= p_end_date)
    ) as total_lectures,
    (
      select count(*)
      from public.practicals pr
      where coalesce(to_jsonb(pr) ->> 'session_status', 'CONDUCTED') = 'CONDUCTED'
        and (
          p_year is null or trim(p_year) = '' or
          coalesce(public.normalize_academic_year(pr.year), lower(trim(pr.year))) =
          coalesce(public.normalize_academic_year(p_year), lower(trim(p_year)))
        )
        and (
          p_semester is null or trim(p_semester) = '' or
          coalesce(public.parse_semester_number(pr.semester)::text, lower(trim(pr.semester))) =
          coalesce(public.parse_semester_number(p_semester)::text, lower(trim(p_semester)))
        )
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

-- Refresh PostgREST schema cache so academic_year and functions are immediately exposed
notify pgrst, 'reload schema';
