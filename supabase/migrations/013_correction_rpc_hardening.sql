-- supabase/migrations/013_correction_rpc_hardening.sql
-- Enforce strict hod_matches_branch() and prevent self-approval inside review_attendance_correction RPC.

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

  if v_req.faculty_id = public.current_faculty_id() then
    raise exception 'Faculty cannot approve or reject their own correction request.';
  end if;

  if v_req.status <> 'PENDING' then
    raise exception 'This correction request has already been reviewed.';
  end if;

  if not public.hod_matches_branch(v_req.branch) then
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
