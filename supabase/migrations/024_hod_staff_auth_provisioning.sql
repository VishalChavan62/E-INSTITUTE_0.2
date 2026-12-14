-- ============================================================================
-- E-INSTITUTE: HOD STAFF AUTH PROVISIONING, EMAIL CONFIRMATION & TRIGGER HARDENING
-- Migration: 024_hod_staff_auth_provisioning.sql
-- Date: 2026-12-07
-- Description:
--   1. Hardens public.handle_new_user() trigger so an existing faculty.email
--      never crashes auth.users creation with 23505, while preserving automatic
--      profile & faculty row syncing.
--   2. Adds public.hod_finalize_staff_account(...) SECURITY DEFINER RPC:
--      - Enforces active HOD (branch-isolated) or Admin authorization.
--      - Confirms email_confirmed_at on freshly created staff auth.users rows
--        when client Auth signUp runs with mailer_autoconfirm = false (and no
--        Edge Function deployed), enabling immediate login with the HOD-set
--        password.
--      - Atomically upserts public.profiles and public.faculty with exact role
--        and branch metadata (academic_level, branch_id, department).
--      - Never receives, logs, or stores any password.
-- ============================================================================

-- 1. Safe Auth User Creation Trigger (prevents faculty.email unique crash)
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_raw_role text;
  v_role text;
  v_name text;
  v_dept text;
  v_email text := lower(trim(new.email));
begin
  v_raw_role := upper(trim(coalesce(new.raw_user_meta_data->>'role', 'STUDENT')));
  if v_raw_role = 'ADMIN' then
    v_role := 'STUDENT';
  elsif v_raw_role in (
    'HOD',
    'FACULTY',
    'LAB_ASSISTANT',
    'STUDENT',
    'ACTIVITY_COORDINATOR',
    'TIME_TABLE_COORDINATOR',
    'PARENT'
  ) then
    v_role := v_raw_role;
  else
    v_role := 'STUDENT';
  end if;

  v_name := coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(v_email, '@', 1));
  v_dept := nullif(trim(new.raw_user_meta_data->>'department'), '');

  insert into public.profiles (id, email, role, must_change_password)
  values (
    new.id,
    v_email,
    v_role,
    coalesce((new.raw_user_meta_data->>'must_change_password')::boolean, false)
  )
  on conflict (id) do update set
    email = excluded.email,
    role = coalesce(public.profiles.role, excluded.role);

  if v_role in ('FACULTY', 'LAB_ASSISTANT') then
    if not exists (
      select 1 from public.faculty
      where lower(trim(email)) = v_email and id <> new.id
    ) then
      insert into public.faculty (id, name, email, department)
      values (new.id, v_name, v_email, v_dept)
      on conflict (id) do update set
        name = excluded.name,
        email = excluded.email,
        department = coalesce(excluded.department, public.faculty.department);
    end if;
  end if;

  return new;
end;
$$;

-- 2. Finalize Staff Account RPC for HOD/Admin (confirms freshly created staff login)
create or replace function public.hod_finalize_staff_account(
  p_user_id uuid,
  p_name text,
  p_email text,
  p_role text,
  p_department text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_name, ''));
  v_role text := upper(trim(coalesce(p_role, '')));
  v_dept text := nullif(trim(coalesce(p_department, '')), '');
  v_branch_id uuid := null;
  v_level text := null;
  v_is_admin boolean := public.is_admin();
  v_is_hod boolean := public.is_hod();
  v_caller_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_hod_dept text;
  v_auth_user record;
  v_has_fac_ext boolean := false;
begin
  if not public.is_account_active() or (not v_is_admin and not v_is_hod) then
    raise exception 'Only active HODs or Administrators can provision staff accounts.';
  end if;

  if p_user_id is null or v_email = '' or length(v_name) < 2 then
    raise exception 'Valid user ID, name, and email are required.';
  end if;

  if v_role not in ('FACULTY', 'LAB_ASSISTANT') then
    raise exception 'Invalid staff role %. Expected FACULTY or LAB_ASSISTANT.', v_role;
  end if;

  -- Verify HOD department scope cleanly
  if not v_is_admin then
    select
      h.branch_id,
      coalesce(b.academic_level, h.academic_level),
      coalesce(nullif(trim(b.branch_name), ''), nullif(trim(h.department), ''))
    into v_branch_id, v_level, v_hod_dept
    from public.hods h
    left join public.branches b on b.id = h.branch_id
    left join public.profiles p on p.id = auth.uid()
    where coalesce(h.account_status, 'ACTIVE') = 'ACTIVE'
      and (
        h.user_id = auth.uid()
        or (v_caller_email <> '' and lower(trim(h.email)) = v_caller_email)
        or (p.email is not null and lower(trim(p.email)) = lower(trim(h.email)))
      )
    limit 1;

    if v_hod_dept is null then
      raise exception 'Your HOD profile does not have an assigned department.';
    end if;

    if v_dept is not null and lower(v_dept) <> lower(v_hod_dept) then
      raise exception 'You are not authorized to provision staff for department %.', v_dept;
    end if;

    v_dept := v_hod_dept;
  elsif v_dept is null then
    raise exception 'Department is required.';
  end if;

  -- Guard against confirming arbitrary existing users: target auth user must match email
  -- and either already be unconfirmed/freshly created or match this onboarding request.
  select id, lower(trim(email)) as auth_email, email_confirmed_at, last_sign_in_at, created_at
  into v_auth_user
  from auth.users
  where id = p_user_id;

  if not found then
    raise exception 'Authentication account was not found for this staff user.';
  end if;

  if v_auth_user.auth_email <> v_email then
    raise exception 'Authentication email does not match staff email.';
  end if;

  if v_auth_user.email_confirmed_at is null then
    if v_auth_user.last_sign_in_at is not null
       or v_auth_user.created_at < (timezone('utc'::text, now()) - interval '15 minutes') then
      raise exception 'Cannot confirm pre-existing stale authentication account.';
    end if;

    update auth.users
    set
      email_confirmed_at = timezone('utc'::text, now()),
      updated_at = timezone('utc'::text, now())
    where id = p_user_id
      and email_confirmed_at is null;
  end if;

  -- Prevent duplicate email mismatch across different UUIDs
  if exists (
    select 1 from public.profiles
    where lower(trim(email)) = v_email and id <> p_user_id
  ) then
    raise exception 'A user profile with email % already exists.', v_email;
  end if;

  if exists (
    select 1 from public.faculty
    where lower(trim(email)) = v_email and id <> p_user_id
  ) then
    raise exception 'A faculty directory record with email % already exists.', v_email;
  end if;

  -- Atomically assign role & active status in public.profiles
  insert into public.profiles (id, email, role, account_status, must_change_password)
  values (p_user_id, v_email, v_role, 'ACTIVE', false)
  on conflict (id) do update set
    email = excluded.email,
    role = excluded.role,
    account_status = 'ACTIVE',
    must_change_password = coalesce(public.profiles.must_change_password, false);

  -- Atomically populate public.faculty (including 020 branch_id / academic_level when present)
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'faculty' and column_name = 'branch_id'
  ) into v_has_fac_ext;

  if v_has_fac_ext then
    insert into public.faculty (id, name, email, department, academic_level, branch_id, account_status)
    values (p_user_id, v_name, v_email, v_dept, v_level, v_branch_id, 'ACTIVE')
    on conflict (id) do update set
      name = excluded.name,
      email = excluded.email,
      department = excluded.department,
      academic_level = coalesce(excluded.academic_level, public.faculty.academic_level),
      branch_id = coalesce(excluded.branch_id, public.faculty.branch_id),
      account_status = 'ACTIVE';
  else
    insert into public.faculty (id, name, email, department)
    values (p_user_id, v_name, v_email, v_dept)
    on conflict (id) do update set
      name = excluded.name,
      email = excluded.email,
      department = excluded.department;
  end if;

  return jsonb_build_object(
    'user_id', p_user_id,
    'email', v_email,
    'role', v_role,
    'department', v_dept,
    'confirmed', true
  );
end;
$$;

grant execute on function public.hod_finalize_staff_account(uuid, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';
