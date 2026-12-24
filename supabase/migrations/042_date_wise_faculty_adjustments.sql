-- ============================================================================
-- Migration 042: Date-Wise Faculty Adjustments & Substitute Attendance Auth
-- ============================================================================
-- Classification : REQUIRED (manual execution in Supabase SQL Editor)
-- Prerequisite   : 002_hod_module.sql, 003_faculty_module.sql,
--                  007_timetable_coordinator_module.sql, 020_institute_admin_system.sql,
--                  023_security_rls_and_isolation_hardening.sql,
--                  028_course_wise_semester_system.sql, 033_faculty_multi_branch.sql,
--                  036_enterprise_security_rls_and_storage_hardening.sql
-- Execution Mode : Idempotent (safe to re-run)
-- Data Impact    : NONE — creates independent public.faculty_adjustments table.
--                  Does NOT alter, migrate, overwrite, or delete existing
--                  public.timetables rows (including legacy adjusted_at rows).
-- Security       : Zero direct client INSERT/UPDATE/DELETE grants or policies.
--                  All writes go exclusively through SECURITY DEFINER RPCs with
--                  role checks, strict branch isolation, time-overlap conflict
--                  checks, and ordered advisory transaction locks.
-- ============================================================================

-- 1. Independent Date-Wise Adjustment Table
CREATE TABLE IF NOT EXISTS public.faculty_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timetable_id uuid NOT NULL REFERENCES public.timetables(id) ON DELETE RESTRICT,
  adjustment_date date NOT NULL,
  original_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  replacement_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  reason text,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  academic_level text CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE')),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  cancelled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  cancelled_at timestamptz,
  CONSTRAINT chk_faculty_adj_diff_faculty CHECK (original_faculty_id <> replacement_faculty_id),
  CONSTRAINT chk_faculty_adj_cancel_fields CHECK (
    (status = 'ACTIVE' AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
  )
);

-- 2. Partial Unique & Lookup Indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_faculty_adj_unique_active
  ON public.faculty_adjustments (timetable_id, adjustment_date)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_faculty_adj_date_status
  ON public.faculty_adjustments (adjustment_date, status);

CREATE INDEX IF NOT EXISTS idx_faculty_adj_repl_date_active
  ON public.faculty_adjustments (replacement_faculty_id, adjustment_date)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_faculty_adj_orig_date_active
  ON public.faculty_adjustments (original_faculty_id, adjustment_date)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_faculty_adj_branch_date
  ON public.faculty_adjustments (branch_id, academic_level, adjustment_date);

-- 3. Strict RLS & Privileges (SELECT only for clients; writes via RPC only)
ALTER TABLE public.faculty_adjustments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.faculty_adjustments FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.faculty_adjustments FROM authenticated;
GRANT SELECT ON public.faculty_adjustments TO authenticated;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.faculty_adjustments;
CREATE POLICY "active_account_only_restrictive" ON public.faculty_adjustments
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "faculty_adjustments_select_scoped" ON public.faculty_adjustments;
CREATE POLICY "faculty_adjustments_select_scoped" ON public.faculty_adjustments
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_timetable_coordinator()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1
        FROM public.timetables t
        WHERE t.id = faculty_adjustments.timetable_id
          AND public.hod_matches_branch_scope(
            t.branch,
            COALESCE(faculty_adjustments.branch_id, t.branch_id),
            COALESCE(faculty_adjustments.academic_level, t.academic_level)
          )
      )
    )
    OR (
      public.is_faculty()
      AND (
        original_faculty_id = public.current_faculty_id()
        OR replacement_faculty_id = public.current_faculty_id()
      )
    )
  );

-- 4. Helper: Verify Faculty Belongs to Exact Lecture Branch (No Cross-Branch Fallback)
CREATE OR REPLACE FUNCTION public.faculty_belongs_to_branch_strict(
  p_faculty_id uuid,
  p_branch_id uuid,
  p_academic_level text,
  p_branch_name text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac public.faculty%rowtype;
  v_has_fb boolean := to_regclass('public.faculty_branches') IS NOT NULL;
  v_fb_match boolean := false;
BEGIN
  IF p_faculty_id IS NULL OR p_branch_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_fac
  FROM public.faculty
  WHERE id = p_faculty_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_fac.branch_id IS NOT NULL AND v_fac.branch_id = p_branch_id THEN
    RETURN true;
  END IF;

  IF v_has_fb THEN
    EXECUTE $q$
      SELECT EXISTS (
        SELECT 1
        FROM public.faculty_branches fb
        WHERE fb.faculty_id = $1
          AND fb.branch_id = $2
          AND COALESCE(upper(trim(fb.status)), 'ACTIVE') = 'ACTIVE'
      )
    $q$
    INTO v_fb_match
    USING p_faculty_id, p_branch_id;

    IF v_fb_match THEN
      RETURN true;
    END IF;
  END IF;

  -- Legacy text fallback ONLY when faculty.branch_id is NULL and academic_level matches (no Diploma/Degree leak)
  IF v_fac.branch_id IS NULL
     AND NULLIF(trim(coalesce(v_fac.department, '')), '') IS NOT NULL
     AND lower(trim(v_fac.department)) = lower(trim(coalesce(p_branch_name, '')))
     AND v_fac.academic_level IS NOT NULL
     AND upper(trim(v_fac.academic_level)) = upper(trim(coalesce(p_academic_level, ''))) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.faculty_belongs_to_branch_strict(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

-- 5. Atomic RPC: Create Date-Wise Faculty Adjustment (HOD or Time Table Coordinator)
CREATE OR REPLACE FUNCTION public.create_faculty_adjustment(
  p_timetable_id uuid,
  p_adjustment_date date,
  p_replacement_faculty_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_hod boolean := public.is_hod();
  v_is_ttc boolean := public.is_timetable_coordinator();
  v_tt public.timetables%rowtype;
  v_branch public.branches%rowtype;
  v_branch_id uuid;
  v_academic_level text;
  v_weekday text;
  v_conflict_desc text;
  v_clean_reason text;
  v_adj_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  IF NOT (v_is_hod OR v_is_ttc) THEN
    RAISE EXCEPTION 'Unauthorized: Only HOD or Time Table Coordinator can create faculty adjustments.';
  END IF;

  IF p_timetable_id IS NULL OR p_adjustment_date IS NULL OR p_replacement_faculty_id IS NULL THEN
    RAISE EXCEPTION 'Timetable lecture, adjustment date, and replacement faculty are required.';
  END IF;

  -- Reject Sundays (timetable schedule covers Monday-Saturday only)
  IF EXTRACT(DOW FROM p_adjustment_date) = 0 THEN
    RAISE EXCEPTION 'Adjustments cannot be scheduled on Sunday.';
  END IF;

  v_weekday := trim(to_char(p_adjustment_date, 'FMDay'));

  SELECT * INTO v_tt
  FROM public.timetables
  WHERE id = p_timetable_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected timetable lecture does not exist.';
  END IF;

  IF trim(coalesce(v_tt.day_of_week, '')) <> v_weekday THEN
    RAISE EXCEPTION 'Selected date (%) is a %, which does not match this lecture''s scheduled day (%).',
      p_adjustment_date, v_weekday, v_tt.day_of_week;
  END IF;

  IF v_tt.faculty_id IS NULL THEN
    RAISE EXCEPTION 'Selected timetable lecture has no assigned original faculty member.';
  END IF;

  IF v_tt.start_time IS NULL OR v_tt.end_time IS NULL OR v_tt.end_time <= v_tt.start_time THEN
    RAISE EXCEPTION 'Selected timetable lecture does not have a valid start/end time range.';
  END IF;

  -- Resolve authoritative branch UUID & academic_level (fail closed on ambiguous names)
  IF v_tt.branch_id IS NOT NULL THEN
    SELECT * INTO v_branch FROM public.branches WHERE id = v_tt.branch_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Lecture branch reference does not exist in branches master.';
    END IF;
    v_branch_id := v_branch.id;
    v_academic_level := v_branch.academic_level;
  ELSIF NULLIF(trim(coalesce(v_tt.academic_level, '')), '') IS NOT NULL
        AND NULLIF(trim(coalesce(v_tt.branch, '')), '') IS NOT NULL THEN
    SELECT * INTO v_branch
    FROM public.branches
    WHERE academic_level = upper(trim(v_tt.academic_level))
      AND lower(trim(branch_name)) = lower(trim(v_tt.branch))
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Branch "%" (%) could not be resolved in branches master.', v_tt.branch, v_tt.academic_level;
    END IF;
    v_branch_id := v_branch.id;
    v_academic_level := v_branch.academic_level;
  ELSE
    SELECT * INTO STRICT v_branch
    FROM public.branches
    WHERE lower(trim(branch_name)) = lower(trim(coalesce(v_tt.branch, '')));
    v_branch_id := v_branch.id;
    v_academic_level := v_branch.academic_level;
  END IF;

  -- Enforce HOD branch isolation strictly (TTC manages within selected lecture's resolved branch)
  IF v_is_hod AND NOT v_is_ttc THEN
    IF NOT public.hod_matches_branch_scope(v_tt.branch, v_branch_id, v_academic_level) THEN
      RAISE EXCEPTION 'Unauthorized: HOD can create adjustments only for their assigned branch.';
    END IF;
  END IF;

  IF p_replacement_faculty_id = v_tt.faculty_id THEN
    RAISE EXCEPTION 'Replacement faculty must be different from the original assigned faculty.';
  END IF;

  -- Strict same-branch replacement enforcement for BOTH HOD and Time Table Coordinator
  IF NOT public.faculty_belongs_to_branch_strict(
    p_replacement_faculty_id, v_branch_id, v_academic_level, v_tt.branch
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Replacement faculty must belong to the same branch (% - %) as the selected lecture.',
      v_academic_level, v_tt.branch;
  END IF;

  -- Ordered transaction-scoped advisory locks prevent concurrent duplicate or double-booking races
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_tt|' || p_timetable_id::text || '|' || p_adjustment_date::text, 0)
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_fac|' || p_replacement_faculty_id::text || '|' || p_adjustment_date::text, 0)
  );

  -- Duplicate active adjustment check
  IF EXISTS (
    SELECT 1
    FROM public.faculty_adjustments fa
    WHERE fa.timetable_id = p_timetable_id
      AND fa.adjustment_date = p_adjustment_date
      AND fa.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'An active adjustment already exists for this lecture on %. Cancel it first to reassign.',
      p_adjustment_date;
  END IF;

  -- Conflict Check A: Replacement faculty's regular timetable on that weekday
  -- (Exclude slots where replacement is ALREADY substituted out on p_adjustment_date)
  SELECT format('%s (%s-%s, %s %s)', tt2.subject_name, left(tt2.start_time::text, 5), left(tt2.end_time::text, 5), tt2.branch, tt2.class_name)
    INTO v_conflict_desc
  FROM public.timetables tt2
  WHERE tt2.faculty_id = p_replacement_faculty_id
    AND tt2.id <> v_tt.id
    AND trim(coalesce(tt2.day_of_week, '')) = v_weekday
    AND tt2.start_time < v_tt.end_time
    AND v_tt.start_time < tt2.end_time
    AND NOT EXISTS (
      SELECT 1
      FROM public.faculty_adjustments fa_out
      WHERE fa_out.timetable_id = tt2.id
        AND fa_out.adjustment_date = p_adjustment_date
        AND fa_out.original_faculty_id = p_replacement_faculty_id
        AND fa_out.status = 'ACTIVE'
    )
  LIMIT 1;

  IF v_conflict_desc IS NOT NULL THEN
    RAISE EXCEPTION 'Schedule conflict: Replacement faculty is already assigned to % on %.', v_conflict_desc, v_weekday;
  END IF;

  -- Conflict Check B: Replacement faculty's other ACTIVE substitute adjustments on p_adjustment_date
  SELECT format('%s (%s-%s, %s %s)', tt3.subject_name, left(tt3.start_time::text, 5), left(tt3.end_time::text, 5), tt3.branch, tt3.class_name)
    INTO v_conflict_desc
  FROM public.faculty_adjustments fa_in
  JOIN public.timetables tt3 ON tt3.id = fa_in.timetable_id
  WHERE fa_in.replacement_faculty_id = p_replacement_faculty_id
    AND fa_in.adjustment_date = p_adjustment_date
    AND fa_in.status = 'ACTIVE'
    AND tt3.start_time < v_tt.end_time
    AND v_tt.start_time < tt3.end_time
  LIMIT 1;

  IF v_conflict_desc IS NOT NULL THEN
    RAISE EXCEPTION 'Schedule conflict: Replacement faculty is already substituting for % on %.', v_conflict_desc, p_adjustment_date;
  END IF;

  v_clean_reason := NULLIF(left(trim(coalesce(p_reason, '')), 300), '');

  INSERT INTO public.faculty_adjustments (
    timetable_id,
    adjustment_date,
    original_faculty_id,
    replacement_faculty_id,
    reason,
    status,
    branch_id,
    academic_level,
    created_by
  ) VALUES (
    v_tt.id,
    p_adjustment_date,
    v_tt.faculty_id,
    p_replacement_faculty_id,
    v_clean_reason,
    'ACTIVE',
    v_branch_id,
    v_academic_level,
    auth.uid()
  )
  RETURNING id INTO v_adj_id;

  RETURN v_adj_id;
EXCEPTION
  WHEN NO_DATA_FOUND THEN
    RAISE EXCEPTION 'Lecture branch "%" does not exist in branches master.', v_tt.branch;
  WHEN unique_violation THEN
    RAISE EXCEPTION 'An active adjustment already exists for this lecture on %.', p_adjustment_date;
  WHEN TOO_MANY_ROWS THEN
    RAISE EXCEPTION 'Lecture branch "%" is ambiguous across Diploma and Degree. Update the timetable branch mapping first.', v_tt.branch;
END;
$$;

REVOKE ALL ON FUNCTION public.create_faculty_adjustment(uuid, date, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_faculty_adjustment(uuid, date, uuid, text) TO authenticated;

-- 6. Atomic RPC: Cancel Date-Wise Faculty Adjustment (Soft Cancel Only; No Physical DELETE)
CREATE OR REPLACE FUNCTION public.cancel_faculty_adjustment(
  p_adjustment_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_hod boolean := public.is_hod();
  v_is_ttc boolean := public.is_timetable_coordinator();
  v_adj public.faculty_adjustments%rowtype;
  v_tt public.timetables%rowtype;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  IF NOT (v_is_hod OR v_is_ttc) THEN
    RAISE EXCEPTION 'Unauthorized: Only HOD or Time Table Coordinator can cancel faculty adjustments.';
  END IF;

  IF p_adjustment_id IS NULL THEN
    RAISE EXCEPTION 'Adjustment ID is required.';
  END IF;

  SELECT * INTO v_adj
  FROM public.faculty_adjustments
  WHERE id = p_adjustment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty adjustment record was not found.';
  END IF;

  SELECT * INTO v_tt
  FROM public.timetables
  WHERE id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable record was not found.';
  END IF;

  IF v_is_hod AND NOT v_is_ttc THEN
    IF NOT public.hod_matches_branch_scope(
      v_tt.branch,
      COALESCE(v_adj.branch_id, v_tt.branch_id),
      COALESCE(v_adj.academic_level, v_tt.academic_level)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: HOD can cancel adjustments only for their assigned branch.';
    END IF;
  END IF;

  IF v_adj.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'This adjustment has already been cancelled.';
  END IF;

  UPDATE public.faculty_adjustments
  SET status = 'CANCELLED',
      cancelled_by = auth.uid(),
      cancelled_at = timezone('utc'::text, now())
  WHERE id = p_adjustment_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_faculty_adjustment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_faculty_adjustment(uuid) TO authenticated;

-- 7. Narrow RPC: Fetch Students Strictly for an Active Assigned Substitute Lecture
CREATE OR REPLACE FUNCTION public.get_adjusted_lecture_students(
  p_adjustment_id uuid
)
RETURNS TABLE (
  id uuid,
  roll_no text,
  name text,
  year text,
  semester text,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac_id uuid;
  v_adj public.faculty_adjustments%rowtype;
  v_tt public.timetables%rowtype;
  v_tt_sem_num integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Faculty authentication required.';
  END IF;

  v_fac_id := public.current_faculty_id();
  IF v_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  SELECT * INTO v_adj
  FROM public.faculty_adjustments fa
  WHERE fa.id = p_adjustment_id
    AND fa.status = 'ACTIVE'
    AND fa.replacement_faculty_id = v_fac_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: No active adjustment found assigning this lecture to you.';
  END IF;

  SELECT * INTO v_tt
  FROM public.timetables t
  WHERE t.id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable lecture not found.';
  END IF;

  v_tt_sem_num := public.parse_semester_number(v_tt.semester);

  RETURN QUERY
  SELECT
    st.id,
    st.roll_no,
    st.name,
    st.year,
    st.semester,
    st.status
  FROM public.students st
  WHERE COALESCE(upper(trim(st.status)), 'ACTIVE') = 'ACTIVE'
    AND lower(trim(st.class_name)) = lower(trim(v_tt.class_name))
    AND (
      (COALESCE(v_adj.branch_id, v_tt.branch_id) IS NOT NULL
        AND st.branch_id IS NOT NULL
        AND st.branch_id = COALESCE(v_adj.branch_id, v_tt.branch_id))
      OR (
        (COALESCE(v_adj.branch_id, v_tt.branch_id) IS NULL OR st.branch_id IS NULL)
        AND lower(trim(st.branch)) = lower(trim(v_tt.branch))
        AND COALESCE(v_adj.academic_level, v_tt.academic_level) IS NOT NULL
        AND upper(trim(coalesce(st.academic_level, ''))) = upper(trim(COALESCE(v_adj.academic_level, v_tt.academic_level)))
      )
    )
    AND (
      (v_tt_sem_num IS NOT NULL AND public.parse_semester_number(st.semester) = v_tt_sem_num)
      OR lower(trim(st.semester)) = lower(trim(v_tt.semester))
    )
    AND (
      NULLIF(trim(coalesce(v_tt.year, '')), '') IS NULL
      OR lower(trim(st.year)) = lower(trim(v_tt.year))
    )
  ORDER BY st.roll_no, st.id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_adjusted_lecture_students(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_adjusted_lecture_students(uuid) TO authenticated;

-- 8. Atomic RPC: Mark Theory Attendance Strictly for an Active Substitute Lecture & Date
CREATE OR REPLACE FUNCTION public.save_substitute_theory_attendance_atomic(
  p_adjustment_id uuid,
  p_faculty_lat double precision,
  p_faculty_lng double precision,
  p_records jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac_id uuid;
  v_adj public.faculty_adjustments%rowtype;
  v_tt public.timetables%rowtype;
  v_branch_id uuid;
  v_academic_level text;
  v_tt_sem_num integer;
  v_alloc_id uuid;
  v_session_id uuid;
  v_invalid_count integer;
  v_total_records integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Faculty authentication required.';
  END IF;

  v_fac_id := public.current_faculty_id();
  IF v_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  IF p_adjustment_id IS NULL THEN
    RAISE EXCEPTION 'Adjustment ID is required.';
  END IF;

  IF p_faculty_lat IS NULL OR p_faculty_lng IS NULL
     OR p_faculty_lat < -90 OR p_faculty_lat > 90
     OR p_faculty_lng < -180 OR p_faculty_lng > 180 THEN
    RAISE EXCEPTION 'Valid campus GPS coordinates are required.';
  END IF;

  IF p_records IS NULL OR jsonb_typeof(p_records) <> 'array' OR jsonb_array_length(p_records) = 0 THEN
    RAISE EXCEPTION 'Attendance records payload cannot be empty.';
  END IF;

  SELECT * INTO v_adj
  FROM public.faculty_adjustments fa
  WHERE fa.id = p_adjustment_id
    AND fa.status = 'ACTIVE'
    AND fa.replacement_faculty_id = v_fac_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: Active substitute adjustment not found for your account.';
  END IF;

  SELECT * INTO v_tt
  FROM public.timetables t
  WHERE t.id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable lecture not found.';
  END IF;

  IF trim(to_char(v_adj.adjustment_date, 'FMDay')) <> trim(coalesce(v_tt.day_of_week, '')) THEN
    RAISE EXCEPTION 'Adjustment date does not match the linked timetable day.';
  END IF;

  v_branch_id := COALESCE(v_adj.branch_id, v_tt.branch_id);
  v_academic_level := COALESCE(v_adj.academic_level, v_tt.academic_level);
  v_tt_sem_num := public.parse_semester_number(v_tt.semester);

  -- Lock lecture+date slot to block duplicate attendance submissions (including concurrent retries)
  PERFORM pg_advisory_xact_lock(
    hashtextextended('att_slot|' || v_tt.id::text || '|' || v_adj.adjustment_date::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.theory_attendance_sessions s
    WHERE s.lecture_date = v_adj.adjustment_date
      AND s.start_time = v_tt.start_time
      AND s.end_time = v_tt.end_time
      AND lower(trim(s.class_name)) = lower(trim(v_tt.class_name))
      AND lower(trim(s.subject_name)) = lower(trim(v_tt.subject_name))
      AND (
        (v_branch_id IS NOT NULL AND s.branch_id IS NOT NULL AND s.branch_id = v_branch_id)
        OR lower(trim(s.branch)) = lower(trim(v_tt.branch))
      )
  ) THEN
    RAISE EXCEPTION 'Attendance for this exact adjusted lecture and date has already been recorded.';
  END IF;

  -- Validate every submitted record status + active student membership in the adjusted class
  SELECT count(*) INTO v_total_records
  FROM jsonb_to_recordset(p_records) AS r(student_id uuid, status text);

  IF v_total_records = 0 THEN
    RAISE EXCEPTION 'Attendance records payload cannot be empty.';
  END IF;

  SELECT count(*) INTO v_invalid_count
  FROM jsonb_to_recordset(p_records) AS r(student_id uuid, status text)
  LEFT JOIN public.students st ON st.id = r.student_id
  WHERE r.student_id IS NULL
     OR r.status NOT IN ('PRESENT', 'ABSENT')
     OR st.id IS NULL
     OR COALESCE(upper(trim(st.status)), 'ACTIVE') <> 'ACTIVE'
     OR lower(trim(st.class_name)) <> lower(trim(v_tt.class_name))
     OR NOT (
       (v_branch_id IS NOT NULL AND st.branch_id IS NOT NULL AND st.branch_id = v_branch_id)
       OR (
         (v_branch_id IS NULL OR st.branch_id IS NULL)
         AND lower(trim(st.branch)) = lower(trim(v_tt.branch))
         AND v_academic_level IS NOT NULL
         AND upper(trim(coalesce(st.academic_level, ''))) = upper(trim(v_academic_level))
       )
     )
     OR NOT (
       (v_tt_sem_num IS NOT NULL AND public.parse_semester_number(st.semester) = v_tt_sem_num)
       OR lower(trim(st.semester)) = lower(trim(v_tt.semester))
     )
     OR NOT (
       NULLIF(trim(coalesce(v_tt.year, '')), '') IS NULL
       OR lower(trim(st.year)) = lower(trim(v_tt.year))
     );

  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION 'Unauthorized or invalid student attendance entry detected for this adjusted lecture.';
  END IF;

  -- Optional relational link to the lecture's active subject allocation (does NOT grant ongoing rights)
  SELECT sa.id INTO v_alloc_id
  FROM public.subject_allocations sa
  WHERE sa.faculty_id = v_adj.original_faculty_id
    AND COALESCE(upper(trim(sa.status)), 'ACTIVE') = 'ACTIVE'
    AND lower(trim(sa.class_name)) = lower(trim(v_tt.class_name))
    AND lower(trim(sa.subject_name)) = lower(trim(v_tt.subject_name))
    AND (
      (v_branch_id IS NOT NULL AND sa.branch_id = v_branch_id)
      OR lower(trim(sa.branch)) = lower(trim(v_tt.branch))
    )
  LIMIT 1;

  INSERT INTO public.theory_attendance_sessions (
    faculty_id,
    subject_allocation_id,
    subject_id,
    subject_name,
    year,
    branch,
    branch_id,
    academic_level,
    semester,
    class_name,
    lecture_date,
    start_time,
    end_time,
    faculty_lat,
    faculty_lng
  ) VALUES (
    v_fac_id,
    v_alloc_id,
    v_tt.subject_id,
    v_tt.subject_name,
    v_tt.year,
    v_tt.branch,
    v_branch_id,
    v_academic_level,
    v_tt.semester,
    v_tt.class_name,
    v_adj.adjustment_date,
    v_tt.start_time,
    v_tt.end_time,
    p_faculty_lat,
    p_faculty_lng
  )
  RETURNING id INTO v_session_id;

  INSERT INTO public.theory_attendance_records (session_id, student_id, status)
  SELECT v_session_id, r.student_id, r.status
  FROM jsonb_to_recordset(p_records) AS r(student_id uuid, status text);

  RETURN v_session_id;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Duplicate student entry detected in attendance submission.';
END;
$$;

REVOKE ALL ON FUNCTION public.save_substitute_theory_attendance_atomic(uuid, double precision, double precision, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_substitute_theory_attendance_atomic(uuid, double precision, double precision, jsonb) TO authenticated;

-- ============================================================================
-- VERIFICATION & LEGACY REVIEW QUERIES (run manually in Supabase SQL Editor)
-- ============================================================================
-- 1. Check legacy in-place adjusted timetable rows (do NOT auto-delete/reset):
--    SELECT id, day_of_week, start_time, end_time, branch, class_name,
--           subject_name, faculty_id, original_faculty_id, adjusted_at, adjustment_reason
--    FROM public.timetables
--    WHERE original_faculty_id IS NOT NULL OR adjusted_at IS NOT NULL
--    ORDER BY adjusted_at DESC NULLS LAST;
--
-- 2. Confirm table + partial unique index + restrictive RLS policy:
--    SELECT indexname, indexdef FROM pg_indexes
--    WHERE schemaname = 'public' AND tablename = 'faculty_adjustments';
--
--    SELECT policyname, cmd, permissive, roles FROM pg_policies
--    WHERE schemaname = 'public' AND tablename = 'faculty_adjustments';
--
-- 3. Confirm direct writes are revoked from authenticated:
--    SELECT privilege_type FROM information_schema.role_table_grants
--    WHERE table_schema = 'public' AND table_name = 'faculty_adjustments'
--      AND grantee = 'authenticated';
--    -- Expected: SELECT only
-- ============================================================================
-- ROLLBACK SQL (manual recovery ONLY — removes new table/RPCs, leaves timetables intact)
-- ============================================================================
-- DROP FUNCTION IF EXISTS public.save_substitute_theory_attendance_atomic(uuid, double precision, double precision, jsonb);
-- DROP FUNCTION IF EXISTS public.get_adjusted_lecture_students(uuid);
-- DROP FUNCTION IF EXISTS public.cancel_faculty_adjustment(uuid);
-- DROP FUNCTION IF EXISTS public.create_faculty_adjustment(uuid, date, uuid, text);
-- DROP FUNCTION IF EXISTS public.faculty_belongs_to_branch_strict(uuid, uuid, text, text);
-- DROP TABLE IF EXISTS public.faculty_adjustments;
-- ============================================================================
