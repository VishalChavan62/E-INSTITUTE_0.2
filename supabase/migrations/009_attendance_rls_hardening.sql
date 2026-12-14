-- supabase/migrations/009_attendance_rls_hardening.sql
-- Restrict faculty to SELECT and INSERT only on saved attendance (prevent unauthorized UPDATE/DELETE)
-- and enforce that faculty can only mark attendance for their assigned subject_allocations.

drop policy if exists "faculty_own_theory_sessions" on public.theory_attendance_sessions;
create policy "faculty_select_own_theory_sessions" on public.theory_attendance_sessions
  for select using (public.is_faculty() and faculty_id = public.current_faculty_id());

create policy "faculty_insert_assigned_theory_sessions" on public.theory_attendance_sessions
  for insert with check (
    public.is_faculty()
    and faculty_id = public.current_faculty_id()
    and exists (
      select 1 from public.subject_allocations sa
      where sa.faculty_id = public.current_faculty_id()
        and sa.subject_name = theory_attendance_sessions.subject_name
        and sa.year = theory_attendance_sessions.year
        and sa.branch = theory_attendance_sessions.branch
        and sa.semester = theory_attendance_sessions.semester
        and sa.class_name = theory_attendance_sessions.class_name
    )
  );

drop policy if exists "faculty_own_theory_records" on public.theory_attendance_records;
create policy "faculty_select_own_theory_records" on public.theory_attendance_records
  for select using (
    public.is_faculty() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id
        and s.faculty_id = public.current_faculty_id()
    )
  );

create policy "faculty_insert_own_theory_records" on public.theory_attendance_records
  for insert with check (
    public.is_faculty() and exists (
      select 1 from public.theory_attendance_sessions s
      where s.id = theory_attendance_records.session_id
        and s.faculty_id = public.current_faculty_id()
    )
  );
