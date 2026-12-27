-- ============================================================================
-- Migration 045: Multi-Branch Bulk Timetable RPC + Strictly Faculty-Only
--                Adjustment Write Authorization
-- ============================================================================
-- Classification : REQUIRED (manual execution in Supabase SQL Editor — NOT executed)
-- Prerequisite   : 042_date_wise_faculty_adjustments.sql
--                  043_adjustment_approval_notifications_and_compliance.sql
--                  044_faculty_to_faculty_adjustments.sql
--                  027_subject_master_and_unique_allocation.sql
--                  033_faculty_multi_branch.sql
-- Execution Mode : Additive & Idempotent (NEVER overwrites 042, 043, or 044)
-- Data Impact    : SAFE — preserves all existing timetables, faculty_adjustments,
--                  subject_allocations, notifications, and attendance records.
-- Changes        :
--   1. New RPC public.create_multi_branch_timetables(p_entries jsonb)
--      - Per-branch PL/pgSQL subtransaction savepoint (valid branches saved;
--        conflicting branches rolled back with clear per-branch errors).
--      - Ordered pg_advisory_xact_lock prevents concurrent & intra-batch clashes.
--      - Validates branch, academic_level, year/sem, class, subject, active
--        subject allocation, faculty conflict, room conflict, class conflict.
--      - Restricted to active TIME_TABLE_COORDINATOR.
--   2. Updates create_faculty_adjustment & cancel_faculty_adjustment to be
--      STRICTLY FACULTY-ONLY (BOTH HOD and TTC denied server-side!).
--      - Keeps 044 strict active same-subject allocation eligibility.
--      - Keeps IST past/completed guards & advisory locking intact.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Preflight Guard
-- ----------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regclass('public.timetables') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.timetables does not exist.';
  END IF;
  IF to_regclass('public.subject_allocations') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.subject_allocations does not exist. Apply Migration 027 first.';
  END IF;
  IF to_regclass('public.faculty_adjustments') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.faculty_adjustments does not exist. Apply Migration 042 first.';
  END IF;
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.notifications does not exist. Apply Migration 043 first.';
  END IF;
  IF to_regprocedure('public.faculty_has_subject_allocation_strict(uuid,uuid,text,uuid,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: Migration 044 helpers not found. Apply Migration 044 first.';
  END IF;
END $pre$;

-- ----------------------------------------------------------------------------
-- 1. Multi-Branch Bulk Timetable Creation RPC (Per-Branch Savepoint)
--    Each element in p_entries JSON array creates an independent row in
--    public.timetables. Failing entries roll back ONLY their own subtransaction.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_multi_branch_timetables(
  p_entries jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_results jsonb := '[]'::jsonb;
  v_elem jsonb;
  v_idx integer := 0;
  v_branch_id uuid;
  v_branch public.branches%rowtype;
  v_academic_level text;
  v_year text;
  v_semester text;
  v_sem_num integer;
  v_class_name text;
  v_subject_id uuid;
  v_subject_name text;
  v_faculty_id uuid;
  v_classroom_id uuid;
  v_day text;
  v_start_time time;
  v_end_time time;
  v_alloc_id uuid;
  v_alloc_sub_id uuid;
  v_conflict text;
  v_inserted_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_timetable_coordinator() THEN
    RAISE EXCEPTION 'Unauthorized: Active Time Table Coordinator authentication required.';
  END IF;

  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RAISE EXCEPTION 'At least one branch timetable entry is required.';
  END IF;

  IF jsonb_array_length(p_entries) > 50 THEN
    RAISE EXCEPTION 'Bulk timetable batch exceeds maximum limit of 50 entries.';
  END IF;

  FOR v_elem IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_idx := v_idx + 1;
    v_branch_id := NULL;
    v_academic_level := NULL;
    v_year := NULL;
    v_semester := NULL;
    v_sem_num := NULL;
    v_class_name := NULL;
    v_subject_id := NULL;
    v_subject_name := NULL;
    v_faculty_id := NULL;
    v_classroom_id := NULL;
    v_day := NULL;
    v_start_time := NULL;
    v_end_time := NULL;
    v_alloc_id := NULL;
    v_alloc_sub_id := NULL;
    v_conflict := NULL;
    v_inserted_id := NULL;

    -- Per-branch subtransaction savepoint
    BEGIN
      v_branch_id := NULLIF(trim(coalesce(v_elem->>'branch_id', '')), '')::uuid;
      IF v_branch_id IS NULL THEN
        RAISE EXCEPTION 'Branch is required.';
      END IF;

      SELECT * INTO v_branch FROM public.branches WHERE id = v_branch_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Branch ID % does not exist.', v_branch_id;
      END IF;

      v_academic_level := upper(trim(coalesce(NULLIF(v_elem->>'academic_level', ''), v_branch.academic_level)));
      IF v_academic_level <> upper(trim(v_branch.academic_level)) THEN
        RAISE EXCEPTION 'Academic level (%) does not match branch % (%).',
          v_academic_level, v_branch.branch_name, v_branch.academic_level;
      END IF;

      v_year := trim(coalesce(v_elem->>'year', ''));
      v_semester := trim(coalesce(v_elem->>'semester', ''));
      v_class_name := trim(coalesce(v_elem->>'class_name', ''));
      v_subject_name := trim(coalesce(v_elem->>'subject_name', ''));
      v_subject_id := NULLIF(trim(coalesce(v_elem->>'subject_id', '')), '')::uuid;
      v_faculty_id := NULLIF(trim(coalesce(v_elem->>'faculty_id', '')), '')::uuid;
      v_classroom_id := NULLIF(trim(coalesce(v_elem->>'classroom_id', '')), '')::uuid;
      v_day := trim(coalesce(v_elem->>'day_of_week', ''));

      IF v_day NOT IN ('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday') THEN
        RAISE EXCEPTION 'Day must be Monday through Saturday.';
      END IF;

      v_start_time := NULLIF(trim(coalesce(v_elem->>'start_time', '')), '')::time;
      v_end_time := NULLIF(trim(coalesce(v_elem->>'end_time', '')), '')::time;

      IF v_start_time IS NULL OR v_end_time IS NULL OR v_end_time <= v_start_time THEN
        RAISE EXCEPTION 'End time must be after start time.';
      END IF;

      IF v_year = '' OR v_semester = '' OR v_class_name = '' OR v_subject_name = '' THEN
        RAISE EXCEPTION 'Year, semester, class/division, and subject are required.';
      END IF;

      IF v_faculty_id IS NULL THEN
        RAISE EXCEPTION 'Faculty selection is required.';
      END IF;

      IF v_classroom_id IS NULL THEN
        RAISE EXCEPTION 'Classroom/Lab selection is required.';
      END IF;

      IF NOT EXISTS (SELECT 1 FROM public.classrooms c WHERE c.id = v_classroom_id) THEN
        RAISE EXCEPTION 'Selected classroom/lab does not exist.';
      END IF;

      v_sem_num := public.parse_semester_number(v_semester);

      -- Verify active matching subject allocation for this exact branch/level/year/sem/class/subject/faculty
      SELECT sa.id, sa.subject_id
        INTO v_alloc_id, v_alloc_sub_id
      FROM public.subject_allocations sa
      WHERE sa.faculty_id = v_faculty_id
        AND COALESCE(upper(trim(sa.status)), 'ACTIVE') = 'ACTIVE'
        AND (
          (sa.branch_id IS NOT NULL AND sa.branch_id = v_branch.id)
          OR (
            sa.branch_id IS NULL
            AND upper(trim(coalesce(sa.academic_level, ''))) = v_academic_level
            AND lower(trim(sa.branch)) = lower(trim(v_branch.branch_name))
          )
        )
        AND (
          (v_sem_num IS NOT NULL AND public.parse_semester_number(sa.semester) = v_sem_num)
          OR lower(trim(sa.semester)) = lower(trim(v_semester))
        )
        AND lower(trim(sa.class_name)) = lower(trim(v_class_name))
        AND (
          (v_subject_id IS NOT NULL AND sa.subject_id IS NOT NULL AND sa.subject_id = v_subject_id)
          OR (
            (v_subject_id IS NULL OR sa.subject_id IS NULL)
            AND lower(trim(sa.subject_name)) = lower(trim(v_subject_name))
          )
        )
      LIMIT 1;

      IF v_alloc_id IS NULL THEN
        RAISE EXCEPTION 'Selected faculty does not hold an active allocation for "%" in % (% Sem-% %).',
          v_subject_name, v_branch.branch_name, v_academic_level, v_semester, v_class_name;
      END IF;

      -- Ordered advisory locks prevent concurrent & intra-batch clashes deterministically
      PERFORM pg_advisory_xact_lock(
        hashtextextended('tt_fac|' || v_day || '|' || v_faculty_id::text, 0)
      );
      PERFORM pg_advisory_xact_lock(
        hashtextextended('tt_room|' || v_day || '|' || v_classroom_id::text, 0)
      );
      PERFORM pg_advisory_xact_lock(
        hashtextextended('tt_cls|' || v_day || '|' || v_branch.id::text || '|' || coalesce(v_sem_num::text, lower(v_semester)) || '|' || lower(v_class_name), 0)
      );

      -- 1. Classroom availability check (DB + earlier succeeded rows in this batch)
      SELECT format('%s (%s–%s, %s %s)', t.subject_name, left(t.start_time::text, 5), left(t.end_time::text, 5), t.branch, t.class_name)
        INTO v_conflict
      FROM public.timetables t
      WHERE t.day_of_week = v_day
        AND t.classroom_id = v_classroom_id
        AND t.start_time < v_end_time
        AND v_start_time < t.end_time
      LIMIT 1;
      IF v_conflict IS NOT NULL THEN
        RAISE EXCEPTION 'Classroom conflict on %: room already booked for %.', v_day, v_conflict;
      END IF;

      -- 2. Faculty conflict check (DB + earlier succeeded rows in this batch)
      SELECT format('%s (%s–%s, %s %s)', t.subject_name, left(t.start_time::text, 5), left(t.end_time::text, 5), t.branch, t.class_name)
        INTO v_conflict
      FROM public.timetables t
      WHERE t.day_of_week = v_day
        AND t.faculty_id = v_faculty_id
        AND t.start_time < v_end_time
        AND v_start_time < t.end_time
      LIMIT 1;
      IF v_conflict IS NOT NULL THEN
        RAISE EXCEPTION 'Faculty conflict on %: faculty already teaching %.', v_day, v_conflict;
      END IF;

      -- 3. Class duplicate / overlap check
      SELECT format('%s (%s–%s)', t.subject_name, left(t.start_time::text, 5), left(t.end_time::text, 5))
        INTO v_conflict
      FROM public.timetables t
      WHERE t.day_of_week = v_day
        AND (
          (t.branch_id IS NOT NULL AND t.branch_id = v_branch.id)
          OR (
            t.branch_id IS NULL
            AND lower(trim(t.branch)) = lower(trim(v_branch.branch_name))
            AND upper(trim(coalesce(t.academic_level, ''))) = v_academic_level
          )
        )
        AND (
          (v_sem_num IS NOT NULL AND public.parse_semester_number(t.semester) = v_sem_num)
          OR lower(trim(t.semester)) = lower(trim(v_semester))
        )
        AND lower(trim(t.class_name)) = lower(trim(v_class_name))
        AND t.start_time < v_end_time
        AND v_start_time < t.end_time
      LIMIT 1;
      IF v_conflict IS NOT NULL THEN
        RAISE EXCEPTION 'Class conflict/duplicate on %: % Sem-% % already has %.',
          v_day, v_branch.branch_name, v_semester, v_class_name, v_conflict;
      END IF;

      INSERT INTO public.timetables (
        branch, branch_id, academic_level, year, semester, class_name,
        subject_id, subject_name, faculty_id, classroom_id,
        day_of_week, start_time, end_time
      ) VALUES (
        v_branch.branch_name, v_branch.id, v_academic_level, v_year, v_semester, v_class_name,
        COALESCE(v_subject_id, v_alloc_sub_id), v_subject_name, v_faculty_id, v_classroom_id,
        v_day, v_start_time, v_end_time
      )
      RETURNING id INTO v_inserted_id;

      v_results := v_results || jsonb_build_array(
        jsonb_build_object(
          'index', v_idx - 1,
          'branch_id', v_branch.id,
          'branch', v_branch.branch_name,
          'academic_level', v_academic_level,
          'class_name', v_class_name,
          'status', 'CREATED',
          'id', v_inserted_id,
          'error', NULL
        )
      );

    EXCEPTION WHEN OTHERS THEN
      v_results := v_results || jsonb_build_array(
        jsonb_build_object(
          'index', v_idx - 1,
          'branch_id', v_branch_id,
          'branch', COALESCE(v_branch.branch_name, v_elem->>'branch', 'Unknown Branch'),
          'academic_level', COALESCE(v_academic_level, v_elem->>'academic_level'),
          'class_name', COALESCE(v_class_name, v_elem->>'class_name'),
          'status', 'ERROR',
          'id', NULL,
          'error', SQLERRM
        )
      );
    END;
  END LOOP;

  RETURN v_results;
END;
$$;
REVOKE ALL ON FUNCTION public.create_multi_branch_timetables(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_multi_branch_timetables(jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Decision #4: Strictly Faculty-Only Adjustments
--    Blocks BOTH HOD and TTC from create/cancel (respond is already Faculty-only).
-- ----------------------------------------------------------------------------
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
  v_caller_fac_id uuid;
  v_tt public.timetables%rowtype;
  v_branch public.branches%rowtype;
  v_branch_id uuid;
  v_academic_level text;
  v_weekday text;
  v_block_reason text;
  v_conflict_desc text;
  v_clean_reason text;
  v_orig_name text;
  v_repl_name text;
  v_room_name text;
  v_repl_uid uuid;
  v_adj_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  IF NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Faculty adjustments are Faculty-only. HOD and TTC cannot create requests.';
  END IF;

  v_caller_fac_id := public.current_faculty_id();
  IF v_caller_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  IF p_timetable_id IS NULL OR p_adjustment_date IS NULL OR p_replacement_faculty_id IS NULL THEN
    RAISE EXCEPTION 'Timetable lecture, adjustment date, and replacement faculty are required.';
  END IF;

  IF EXTRACT(DOW FROM p_adjustment_date) = 0 THEN
    RAISE EXCEPTION 'Adjustments cannot be scheduled on Sunday.';
  END IF;

  v_weekday := trim(to_char(p_adjustment_date, 'FMDay'));

  SELECT * INTO v_tt FROM public.timetables WHERE id = p_timetable_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected timetable lecture does not exist.';
  END IF;

  IF v_tt.faculty_id IS NULL OR v_tt.faculty_id <> v_caller_fac_id THEN
    RAISE EXCEPTION 'Unauthorized: You can request an adjustment only for your own scheduled lecture.';
  END IF;

  IF trim(coalesce(v_tt.day_of_week, '')) <> v_weekday THEN
    RAISE EXCEPTION 'Selected date (%) is a %, which does not match this lecture''s scheduled day (%).',
      p_adjustment_date, v_weekday, v_tt.day_of_week;
  END IF;

  IF v_tt.start_time IS NULL OR v_tt.end_time IS NULL OR v_tt.end_time <= v_tt.start_time THEN
    RAISE EXCEPTION 'Selected timetable lecture does not have a valid start/end time range.';
  END IF;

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

  v_block_reason := public.adjustment_lecture_block_reason(
    v_tt.id, p_adjustment_date, v_tt.start_time, v_tt.end_time,
    v_branch_id, v_tt.branch, v_tt.class_name, v_tt.subject_name
  );
  IF v_block_reason IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block_reason;
  END IF;

  IF p_replacement_faculty_id = v_tt.faculty_id THEN
    RAISE EXCEPTION 'Replacement faculty must be different from the original assigned faculty.';
  END IF;

  IF NOT public.faculty_belongs_to_branch_strict(
    p_replacement_faculty_id, v_branch_id, v_academic_level, v_tt.branch
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Replacement faculty must belong to the same branch (% - %).',
      v_academic_level, v_tt.branch;
  END IF;

  IF NOT public.faculty_has_subject_allocation_strict(
    p_replacement_faculty_id, v_tt.subject_id, v_tt.subject_name,
    v_branch_id, v_academic_level, v_tt.branch, v_tt.semester
  ) THEN
    RAISE EXCEPTION 'Ineligible: Selected faculty does not hold an active allocation for "%" in % (% Sem-%).',
      v_tt.subject_name, v_tt.branch, v_academic_level, v_tt.semester;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_tt|' || p_timetable_id::text || '|' || p_adjustment_date::text, 0)
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_fac|' || p_replacement_faculty_id::text || '|' || p_adjustment_date::text, 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.faculty_adjustments fa
    WHERE fa.timetable_id = p_timetable_id
      AND fa.adjustment_date = p_adjustment_date
      AND fa.status IN ('PENDING', 'ACTIVE', 'ACCEPTED')
  ) THEN
    RAISE EXCEPTION 'An open or accepted adjustment already exists for this lecture on %. Cancel it first before creating a new request.',
      p_adjustment_date;
  END IF;

  SELECT format('%s (%s-%s, %s %s)', tt2.subject_name, left(tt2.start_time::text, 5), left(tt2.end_time::text, 5), tt2.branch, tt2.class_name)
    INTO v_conflict_desc
  FROM public.timetables tt2
  WHERE tt2.faculty_id = p_replacement_faculty_id
    AND tt2.id <> v_tt.id
    AND trim(coalesce(tt2.day_of_week, '')) = v_weekday
    AND tt2.start_time < v_tt.end_time
    AND v_tt.start_time < tt2.end_time
    AND NOT EXISTS (
      SELECT 1 FROM public.faculty_adjustments fa_out
      WHERE fa_out.timetable_id = tt2.id
        AND fa_out.adjustment_date = p_adjustment_date
        AND fa_out.original_faculty_id = p_replacement_faculty_id
        AND fa_out.status = 'ACCEPTED'
    )
  LIMIT 1;

  IF v_conflict_desc IS NOT NULL THEN
    RAISE EXCEPTION 'Schedule conflict: Replacement faculty is already assigned to % on %.', v_conflict_desc, v_weekday;
  END IF;

  SELECT format('%s (%s-%s, %s %s)', tt3.subject_name, left(tt3.start_time::text, 5), left(tt3.end_time::text, 5), tt3.branch, tt3.class_name)
    INTO v_conflict_desc
  FROM public.faculty_adjustments fa_in
  JOIN public.timetables tt3 ON tt3.id = fa_in.timetable_id
  WHERE fa_in.replacement_faculty_id = p_replacement_faculty_id
    AND fa_in.adjustment_date = p_adjustment_date
    AND fa_in.status = 'ACCEPTED'
    AND tt3.start_time < v_tt.end_time
    AND v_tt.start_time < tt3.end_time
  LIMIT 1;

  IF v_conflict_desc IS NOT NULL THEN
    RAISE EXCEPTION 'Schedule conflict: Replacement faculty has already accepted a substitute lecture for % on %.', v_conflict_desc, p_adjustment_date;
  END IF;

  v_clean_reason := NULLIF(left(trim(coalesce(p_reason, '')), 300), '');

  INSERT INTO public.faculty_adjustments (
    timetable_id, adjustment_date, original_faculty_id, replacement_faculty_id,
    reason, status, branch_id, academic_level, created_by, created_by_role
  ) VALUES (
    v_tt.id, p_adjustment_date, v_tt.faculty_id, p_replacement_faculty_id,
    v_clean_reason, 'PENDING', v_branch_id, v_academic_level, auth.uid(), 'FACULTY'
  )
  RETURNING id INTO v_adj_id;

  SELECT name INTO v_orig_name FROM public.faculty WHERE id = v_tt.faculty_id;
  SELECT name INTO v_repl_name FROM public.faculty WHERE id = p_replacement_faculty_id;
  SELECT name INTO v_room_name FROM public.classrooms WHERE id = v_tt.classroom_id;
  v_repl_uid := public.resolve_faculty_profile_id(p_replacement_faculty_id);

  PERFORM public.enqueue_notification(
    v_repl_uid,
    'ADJ_REQUESTED',
    format('Adjustment Request: %s (%s)', v_tt.subject_name, p_adjustment_date),
    format(
      'Requested by %s · %s Sem-%s %s · %s–%s%s.%s',
      coalesce(v_orig_name, 'Faculty'),
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5),
      CASE WHEN v_room_name IS NOT NULL THEN format(' · Room %s', v_room_name) ELSE '' END,
      CASE WHEN v_clean_reason IS NOT NULL THEN format(' Reason: %s', v_clean_reason) ELSE '' END
    ),
    'faculty_adjustment', v_adj_id, '/faculty'
  );

  PERFORM public.notify_branch_hods_and_ttc(
    v_branch_id, v_academic_level, v_tt.branch, true, auth.uid(),
    'ADJ_REQUESTED',
    format('New Adjustment Request: %s (%s)', v_tt.subject_name, p_adjustment_date),
    format('%s requested %s for %s Sem-%s %s (%s–%s). Status: PENDING.',
      coalesce(v_orig_name, 'Faculty'), coalesce(v_repl_name, 'Faculty'),
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
    ),
    'faculty_adjustment', v_adj_id, '/hod/adjustments', '/timetable-coordinator/adjustments'
  );

  RETURN v_adj_id;
EXCEPTION
  WHEN NO_DATA_FOUND THEN
    RAISE EXCEPTION 'Lecture branch "%" does not exist in branches master.', v_tt.branch;
  WHEN unique_violation THEN
    RAISE EXCEPTION 'An open or accepted adjustment already exists for this lecture on %.', p_adjustment_date;
  WHEN TOO_MANY_ROWS THEN
    RAISE EXCEPTION 'Lecture branch "%" is ambiguous across Diploma and Degree. Update the timetable branch mapping first.', v_tt.branch;
END;
$$;
REVOKE ALL ON FUNCTION public.create_faculty_adjustment(uuid, date, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_faculty_adjustment(uuid, date, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_faculty_adjustment(
  p_adjustment_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_fac_id uuid;
  v_adj public.faculty_adjustments%rowtype;
  v_tt public.timetables%rowtype;
  v_orig_uid uuid;
  v_repl_uid uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  IF NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Only the requesting faculty member can cancel pending requests. HOD and TTC are read-only.';
  END IF;

  v_caller_fac_id := public.current_faculty_id();
  IF v_caller_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  SELECT * INTO v_adj
  FROM public.faculty_adjustments
  WHERE id = p_adjustment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty adjustment record was not found.';
  END IF;

  IF v_adj.original_faculty_id <> v_caller_fac_id THEN
    RAISE EXCEPTION 'Unauthorized: You can cancel only your own outgoing adjustment requests.';
  END IF;

  IF v_adj.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Only PENDING requests can be cancelled by faculty (current status: %).', v_adj.status;
  END IF;

  SELECT * INTO v_tt FROM public.timetables WHERE id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable record was not found.';
  END IF;

  UPDATE public.faculty_adjustments
  SET status = 'CANCELLED',
      cancelled_by = auth.uid(),
      cancelled_at = timezone('utc'::text, now())
  WHERE id = p_adjustment_id;

  v_orig_uid := public.resolve_faculty_profile_id(v_adj.original_faculty_id);
  v_repl_uid := public.resolve_faculty_profile_id(v_adj.replacement_faculty_id);

  PERFORM public.enqueue_notification(
    v_orig_uid,
    'ADJ_CANCELLED',
    format('Adjustment Cancelled: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
    format('Your adjustment request for %s Sem-%s %s (%s–%s) was cancelled. Original schedule preserved.',
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
    ),
    'faculty_adjustment', p_adjustment_id, '/faculty'
  );

  IF v_repl_uid IS DISTINCT FROM v_orig_uid THEN
    PERFORM public.enqueue_notification(
      v_repl_uid,
      'ADJ_CANCELLED',
      format('Adjustment Cancelled: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
      format('The adjustment request for %s Sem-%s %s (%s–%s) was cancelled.',
        v_tt.branch, v_tt.semester, v_tt.class_name,
        left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
      ),
      'faculty_adjustment', p_adjustment_id, '/faculty'
    );
  END IF;

  PERFORM public.notify_branch_hods_and_ttc(
    v_adj.branch_id, v_adj.academic_level, v_tt.branch, true, auth.uid(),
    'ADJ_CANCELLED',
    format('Adjustment Cancelled: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
    format('Adjustment for %s Sem-%s %s (%s–%s) on %s was cancelled.',
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5), v_adj.adjustment_date
    ),
    'faculty_adjustment', p_adjustment_id, '/hod/adjustments', '/timetable-coordinator/adjustments'
  );

  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_faculty_adjustment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_faculty_adjustment(uuid) TO authenticated;

-- ============================================================================
-- ROLLBACK NOTES (Manual Only)
-- ============================================================================
-- 1. DROP FUNCTION IF EXISTS public.create_multi_branch_timetables(jsonb);
-- 2. Re-run create_faculty_adjustment and cancel_faculty_adjustment from
--    044_faculty_to_faculty_adjustments.sql if TTC write access must be restored.
-- Zero existing tables or rows modified by rollback.
-- ============================================================================
