-- supabase/migrations/010_attendance_corrections.sql
-- Helper function to resolve HOD's assigned department/branch from public.hods
create or replace function public.current_hod_department()
returns text
language sql
security definer
stable
set search_path = public
as $$
  select h.department
  from public.hods h
  join public.profiles p on lower(p.email) = lower(h.email)
  where p.id = auth.uid()
  limit 1;
$$;

-- Attendance Correction Requests table
create table if not exists public.attendance_correction_requests (
  id uuid primary key default uuid_generate_v4(),
  session_id uuid not null references public.theory_attendance_sessions(id) on delete cascade,
  record_id uuid not null references public.theory_attendance_records(id) on delete cascade,
  faculty_id uuid not null references public.faculty(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  original_status text not null check (original_status in ('PRESENT', 'ABSENT')),
  requested_status text not null check (requested_status in ('PRESENT', 'ABSENT')),
  reason text not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
  rejection_remarks text,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamp with time zone,
  created_at timestamp with time zone default timezone('utc'::text, now())
);

-- Prevent duplicate PENDING correction requests for the same attendance record
create unique index if not exists unique_pending_correction_per_record
  on public.attendance_correction_requests (record_id)
  where (status = 'PENDING');

alter table public.attendance_correction_requests enable row level security;

-- Faculty: can SELECT and INSERT only their own correction requests
drop policy if exists "faculty_select_own_correction_requests" on public.attendance_correction_requests;
create policy "faculty_select_own_correction_requests" on public.attendance_correction_requests
  for select using (
    public.is_faculty() and faculty_id = public.current_faculty_id()
  );

drop policy if exists "faculty_insert_own_correction_requests" on public.attendance_correction_requests;
create policy "faculty_insert_own_correction_requests" on public.attendance_correction_requests
  for insert with check (
    public.is_faculty()
    and faculty_id = public.current_faculty_id()
    and status = 'PENDING'
    and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = attendance_correction_requests.session_id
        and s.faculty_id = public.current_faculty_id()
    )
  );

-- HOD: can SELECT and UPDATE requests for their assigned branch
drop policy if exists "hod_select_branch_correction_requests" on public.attendance_correction_requests;
create policy "hod_select_branch_correction_requests" on public.attendance_correction_requests
  for select using (
    public.is_hod() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = attendance_correction_requests.session_id
        and (
          nullif(trim(public.current_hod_department()), '') is null
          or lower(s.branch) = lower(public.current_hod_department())
        )
    )
  );

drop policy if exists "hod_update_branch_correction_requests" on public.attendance_correction_requests;
create policy "hod_update_branch_correction_requests" on public.attendance_correction_requests
  for update using (
    public.is_hod() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = attendance_correction_requests.session_id
        and (
          nullif(trim(public.current_hod_department()), '') is null
          or lower(s.branch) = lower(public.current_hod_department())
        )
    )
  );

-- Admin: full access
drop policy if exists "admin_all_correction_requests" on public.attendance_correction_requests;
create policy "admin_all_correction_requests" on public.attendance_correction_requests
  for all using (public.is_admin()) with check (public.is_admin());

-- Atomic RPC for HOD to approve or reject a correction request
create or replace function public.review_attendance_correction(
  p_request_id uuid,
  p_decision text,
  p_remarks text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req record;
  v_branch text;
  v_hod_dept text;
begin
  if not public.is_hod() then
    raise exception 'Only authorized HODs can review attendance correction requests.';
  end if;

  if p_decision not in ('APPROVED', 'REJECTED') then
    raise exception 'Invalid decision. Must be APPROVED or REJECTED.';
  end if;

  select r.*, s.branch
  into v_req
  from public.attendance_correction_requests r
  join public.theory_attendance_sessions s on s.id = r.session_id
  where r.id = p_request_id;

  if not found then
    raise exception 'Correction request not found.';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'This correction request has already been reviewed.';
  end if;

  v_hod_dept := nullif(trim(public.current_hod_department()), '');
  if v_hod_dept is not null and lower(v_req.branch) <> lower(v_hod_dept) then
    raise exception 'You are not authorized to review requests for branch %.', v_req.branch;
  end if;

  if p_decision = 'REJECTED' and nullif(trim(p_remarks), '') is null then
    raise exception 'Rejection remarks are required when rejecting a request.';
  end if;

  if p_decision = 'APPROVED' then
    update public.theory_attendance_records
    set status = v_req.requested_status
    where id = v_req.record_id;
  end if;

  update public.attendance_correction_requests
  set status = p_decision,
      rejection_remarks = case when p_decision = 'REJECTED' then trim(p_remarks) else null end,
      reviewed_by = auth.uid(),
      reviewed_at = timezone('utc'::text, now())
  where id = p_request_id;
end;
$$;
