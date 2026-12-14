-- supabase/migrations/008_attendance_unique_lecture.sql
-- Prevent duplicate theory attendance sessions for the same faculty, class, branch, subject, date, and lecture time
alter table public.theory_attendance_sessions
  drop constraint if exists unique_faculty_lecture_session;

alter table public.theory_attendance_sessions
  add constraint unique_faculty_lecture_session
  unique (faculty_id, branch, class_name, subject_name, lecture_date, start_time, end_time);
