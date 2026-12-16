-- ============================================================================
-- E-INSTITUTE: ZERO-LOCK CONCURRENT INDEX EDITION (OPTIONAL PRE-MIGRATION)
-- Script: 037_indexes_concurrent_optional.sql
-- Date: 2026-12-16
-- Purpose:
--   Optional standalone script for zero-lock production maintenance windows.
--   PostgreSQL forbids CREATE INDEX CONCURRENTLY inside a BEGIN/COMMIT block or
--   multi-statement SQL Editor transaction (`SQLSTATE 25001`).
--   Run these statements individually (auto-commit / one command per execution)
--   BEFORE executing 037_rls_initplan_indexes_and_trigger_fastpath.sql if tables
--   have active writes during working hours.
-- ============================================================================

-- 1. Drop redundant duplicate index on theory_attendance_records(session_id, student_id)
--    already covered by UNIQUE (session_id, student_id) from 003_faculty_module.sql.
DROP INDEX CONCURRENTLY IF EXISTS public.idx_theory_records_session_student;

-- 2. Flipped covering index for Student attendance queries & summary aggregation
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_theory_records_student_session_status
  ON public.theory_attendance_records (student_id, session_id)
  INCLUDE (status);

-- 3. HOD user_id & normalized email lookup indexes (speeds up RLS & Auth hydration)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hods_user_id
  ON public.hods (user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hods_email_lower
  ON public.hods (lower(trim(email)));

-- 4. Theory sessions & practicals composite covering indexes for dashboards & keyset paging
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_theory_sessions_faculty_date_id
  ON public.theory_attendance_sessions (faculty_id, lecture_date DESC, start_time DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_theory_sessions_branch_date_id
  ON public.theory_attendance_sessions (branch_id, lecture_date DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_practicals_faculty_date_id
  ON public.practicals (faculty_id, practical_date DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_practicals_branch_date_id
  ON public.practicals (branch_id, practical_date DESC, id DESC);

-- 5. Students roster sorting, roll-number lookups & login email lookups
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_students_branch_class_roll_id
  ON public.students (branch_id, class_name, roll_no, id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_students_email_lower
  ON public.students (lower(trim(email)))
  WHERE email IS NOT NULL AND trim(email) <> '';

-- 6. Faculty allocations & timetables FK indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_subject_allocations_faculty_status
  ON public.subject_allocations (faculty_id, status);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_class_allocations_faculty_classroom
  ON public.class_allocations (faculty_id, classroom_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_timetables_faculty_day_time
  ON public.timetables (faculty_id, day_of_week, start_time);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_timetables_classroom_id
  ON public.timetables (classroom_id)
  WHERE classroom_id IS NOT NULL;

-- 7. Practical attendance, submissions, assignments & faculty materials FK indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_practical_attendance_student_practical
  ON public.practical_attendance (student_id, practical_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_practical_submissions_student_practical
  ON public.practical_submissions (student_id, practical_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_assignment_submissions_student_assignment
  ON public.assignment_submissions (student_id, assignment_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_assignments_faculty_due_date
  ON public.assignments (faculty_id, due_date DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notes_faculty_created
  ON public.notes (faculty_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_course_files_faculty_created
  ON public.course_files (faculty_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_announcements_faculty_created
  ON public.announcements (faculty_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_defaulter_activities_student_faculty
  ON public.defaulter_activities (student_id, faculty_id, status);

-- 8. Activity events, lab status logs & attendance corrections indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_event_attendance_student_activity
  ON public.event_attendance (student_id, activity_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_event_feedback_student_activity
  ON public.event_feedback (student_id, activity_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_lab_assistant_allocs_assistant_lab
  ON public.lab_assistant_allocations (lab_assistant_id, lab_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_lab_status_logs_lab_updated_id
  ON public.lab_status_logs (lab_id, updated_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_att_corrections_status_created_id
  ON public.attendance_correction_requests (status, created_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_att_corrections_faculty_created
  ON public.attendance_correction_requests (faculty_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_att_corrections_session_status
  ON public.attendance_correction_requests (session_id, status);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_seating_allocations_faculty
  ON public.seating_allocations (faculty_id);

-- 9. Audit timeline & faculty branches fast lookups
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pw_reset_audit_created_id
  ON public.password_reset_audit_logs (created_at DESC, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_faculty_branches_faculty_primary
  ON public.faculty_branches (faculty_id, is_primary DESC, branch_id);
