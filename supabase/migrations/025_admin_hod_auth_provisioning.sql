-- ============================================================================
-- E-INSTITUTE: ADMIN -> HOD & USER AUTH PROVISIONING HARDENING
-- Migration: 025_admin_hod_auth_provisioning.sql
-- Date: 2026-12-07
-- Description:
--   1. Adds public.admin_confirm_provisioned_user(p_user_id, p_email) RPC so
--      freshly created HOD/Admin-provisioned auth accounts (created within 15m
--      with no prior login) get email_confirmed_at set safely without requiring
--      Edge Function CLI deployment when mailer_autoconfirm = false.
--   2. Hardens public.admin_register_hod_profile(...) to confirm freshly created
--      HOD auth records, prevent cross-UUID duplicate email collisions across
--      profiles/hods, normalize email matching case-insensitively on hods, and
--      guarantee role = 'HOD' and linked user_id.
--   3. Adds public.admin_finalize_user_account(...) for Admin -> Create User
--      accounts across all institutional roles.
--   4. Safely backfills hods.user_id on login in record_my_login() if an older
--      HOD record matched email without user_id set.
-- ============================================================================

-- 1. Helper RPC: Confirm freshly provisioned auth user email cleanly (Admin only)
create or replace function public.admin_confirm_provisioned_user(
  p_user_id uuid,
  p_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_auth_user record;
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can confirm provisioned accounts.';
  end if;

  if p_user_id is null then
    raise exception 'Verified authentication user ID is required.';
  end if;

  select id, lower(trim(email)) as auth_email, email_confirmed_at, last_sign_in_at, created_at
  into v_auth_user
  from auth.users
  where id = p_user_id;

  if not found then
    raise exception 'Authentication account was not found for user %.', p_user_id;
  end if;

  if v_email is not null and v_auth_user.auth_email <> v_email then
    raise exception 'Authentication email (%) does not match provisioned email (%).', v_auth_user.auth_email, v_email;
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

  return jsonb_build_object(
    'user_id', p_user_id,
    'email', v_auth_user.auth_email,
    'confirmed', true
  );
end;
$$;

grant execute on function public.admin_confirm_provisioned_user(uuid, text) to authenticated;

-- 2. Harden admin_register_hod_profile (keeps UUID return signature backward-compatible)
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
set search_path = public, auth
as $$
declare
  v_branch public.branches%rowtype;
  v_status text := upper(trim(coalesce(p_status, 'ACTIVE')));
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_name, ''));
  v_emp text := nullif(trim(coalesce(p_employee_id, '')), '');
  v_existing_hod public.hods%rowtype;
  v_same_email_hod_id uuid;
  v_hod_id uuid;
  v_actor_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can provision HOD accounts.';
  end if;

  if v_status not in ('ACTIVE', 'DISABLED') then
    raise exception 'Invalid account status %. Expected ACTIVE or DISABLED.', v_status;
  end if;

  if p_user_id is null or v_email = '' or length(v_name) < 2 then
    raise exception 'Verified authentication user ID, valid name, and email are required.';
  end if;

  -- Confirm freshly created Auth user email safely so HOD can sign in with exact entered password
  perform public.admin_confirm_provisioned_user(p_user_id, v_email);

  -- Guard against email collision across different UUIDs
  if exists (
    select 1 from public.profiles
    where lower(trim(email)) = v_email and id <> p_user_id
  ) then
    raise exception 'A user profile with email % already exists.', v_email;
  end if;

  select id into v_same_email_hod_id
  from public.hods
  where lower(trim(email)) = v_email
  limit 1;

  if v_same_email_hod_id is not null then
    select * into v_existing_hod from public.hods where id = v_same_email_hod_id;
    if v_existing_hod.user_id is not null and v_existing_hod.user_id <> p_user_id then
      raise exception 'An HOD record with email % is already linked to another login account.', v_email;
    end if;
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
    coalesce(p_must_change_password, true),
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

  if v_same_email_hod_id is not null then
    update public.hods
    set user_id = p_user_id,
        name = v_name,
        email = v_email,
        employee_id = coalesce(v_emp, public.hods.employee_id),
        department = case when v_branch.id is not null then v_branch.branch_name else null end,
        academic_level = case when v_branch.id is not null then v_branch.academic_level else null end,
        branch_id = p_branch_id,
        account_status = v_status,
        status_updated_at = timezone('utc'::text, now()),
        status_updated_by = auth.uid()
    where id = v_same_email_hod_id
    returning id into v_hod_id;
  else
    insert into public.hods (
      user_id, name, email, employee_id,
      department, academic_level, branch_id,
      account_status, status_updated_at, status_updated_by
    )
    values (
      p_user_id,
      v_name,
      v_email,
      v_emp,
      case when v_branch.id is not null then v_branch.branch_name else null end,
      case when v_branch.id is not null then v_branch.academic_level else null end,
      p_branch_id,
      v_status,
      timezone('utc'::text, now()),
      auth.uid()
    )
    returning id into v_hod_id;
  end if;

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

grant execute on function public.admin_register_hod_profile(uuid, text, text, text, uuid, text, boolean, boolean) to authenticated;

-- 3. Finalize Admin -> Create User accounts across all non-HOD (and fallback) roles
create or replace function public.admin_finalize_user_account(
  p_user_id uuid,
  p_email text,
  p_role text,
  p_must_change_password boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_role text := upper(trim(coalesce(p_role, '')));
begin
  if not public.is_admin() then
    raise exception 'Only active administrators can finalize user accounts.';
  end if;

  if p_user_id is null or v_email = '' then
    raise exception 'Verified user ID and email are required.';
  end if;

  if v_role not in (
    'ADMIN', 'HOD', 'FACULTY', 'LAB_ASSISTANT',
    'STUDENT', 'ACTIVITY_COORDINATOR', 'TIME_TABLE_COORDINATOR', 'PARENT'
  ) then
    raise exception 'Invalid institutional role: %', v_role;
  end if;

  if exists (
    select 1 from public.profiles
    where lower(trim(email)) = v_email and id <> p_user_id
  ) then
    raise exception 'A user profile with email % already exists.', v_email;
  end if;

  perform public.admin_confirm_provisioned_user(p_user_id, v_email);

  insert into public.profiles (id, email, role, account_status, must_change_password)
  values (p_user_id, v_email, v_role, 'ACTIVE', coalesce(p_must_change_password, false))
  on conflict (id) do update set
    email = excluded.email,
    role = excluded.role,
    account_status = 'ACTIVE',
    must_change_password = excluded.must_change_password;

  return jsonb_build_object(
    'user_id', p_user_id,
    'email', v_email,
    'role', v_role,
    'confirmed', true
  );
end;
$$;

grant execute on function public.admin_finalize_user_account(uuid, text, text, boolean) to authenticated;

-- 4. Keep login timestamp & self-heal hods.user_id linkage safely if null
create or replace function public.record_my_login()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
begin
  if auth.uid() is null then
    return;
  end if;

  update public.profiles
  set last_login_at = timezone('utc'::text, now())
  where id = auth.uid();

  if v_email <> '' then
    update public.hods
    set user_id = auth.uid()
    where user_id is null
      and lower(trim(email)) = v_email;
  end if;
end;
$$;

grant execute on function public.record_my_login() to authenticated;

notify pgrst, 'reload schema';
