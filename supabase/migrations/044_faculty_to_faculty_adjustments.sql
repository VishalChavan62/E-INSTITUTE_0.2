-- ============================================================================
-- Migration 044: Faculty-to-Faculty Timetable Adjustments & Strict Read-Only HOD
-- ============================================================================
-- Classification : REQUIRED (manual execution in Supabase SQL Editor — NOT executed)
-- Prerequisite   : 042_date_wise_faculty_adjustments.sql
--                  043_adjustment_approval_notifications_and_compliance.sql
--                  027_subject_master_and_unique_allocation.sql
--                  033_faculty_multi_branch.sql
-- Execution Mode : Additive & Idempotent (NEVER overwrites or deletes 042 or 043)
-- Data Impact    : SAFE — preserves all existing faculty_adjustments, timetables,
--                  subject_allocations, notifications, and attendance history.
-- Security Model :
--   - Faculty A creates PENDING adjustment requests ONLY for own future/uncompleted lectures.
--   - Replacement Faculty B MUST belong to same branch AND hold an ACTIVE matching
--     subject_allocations row (subject_id preferred, normalized subject_name fallback)
--     with compatible branch, academic_level, and semester.
--   - Faculty B accepts/rejects PENDING requests atomically under advisory locks.
--   - Faculty A can soft-cancel own PENDING requests (history preserved).
--   - HOD is STRICTLY READ-ONLY across create/respond/cancel (enforced server-side).
--   - TTC create/cancel remains preserved for existing /timetable-coordinator/adjustments.
--   - Zero loosening of subject_allocations or faculty_branches SELECT RLS.
--   - Timezone: Asia/Kolkata (IST) for all past/upcoming checks.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Preflight Guard
-- ----------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regclass('public.faculty_adjustments') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.faculty_adjustments does not exist. Apply Migration 042 first.';
  END IF;
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.notifications does not exist. Apply Migration 043 first.';
  END IF;
  IF to_regclass('public.subject_allocations') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.subject_allocations does not exist. Apply Migration 027 first.';
  END IF;
END $pre$;

-- ----------------------------------------------------------------------------
-- 1. Internal Helper: Strict Subject Allocation Eligibility (No RLS Loosening)
--    Checks same branch, academic_level, compatible semester, ACTIVE status,
--    and exact subject_id (normalized subject_name fallback only when ID absent).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.faculty_has_subject_allocation_strict(
  p_faculty_id uuid,
  p_subject_id uuid,
  p_subject_name text,
  p_branch_id uuid,
  p_academic_level text,
  p_branch_name text,
  p_semester text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sem_num integer := public.parse_semester_number(p_semester);
  v_clean_sub text := lower(trim(coalesce(p_subject_name, '')));
  v_clean_lvl text := upper(trim(coalesce(p_academic_level, '')));
  v_clean_branch text := lower(trim(coalesce(p_branch_name, '')));
  v_clean_sem text := lower(trim(coalesce(p_semester, '')));
BEGIN
  IF p_faculty_id IS NULL OR p_branch_id IS NULL OR v_clean_lvl = '' THEN
    RETURN false;
  END IF;
  IF p_subject_id IS NULL AND v_clean_sub = '' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.subject_allocations sa
    WHERE sa.faculty_id = p_faculty_id
      AND COALESCE(upper(trim(sa.status)), 'ACTIVE') = 'ACTIVE'
      -- Strict branch + academic_level match (never mix Diploma and Degree)
      AND (
        (
          sa.branch_id IS NOT NULL
          AND sa.branch_id = p_branch_id
          AND (sa.academic_level IS NULL OR upper(trim(sa.academic_level)) = v_clean_lvl)
        )
        OR (
          sa.branch_id IS NULL
          AND sa.academic_level IS NOT NULL
          AND upper(trim(sa.academic_level)) = v_clean_lvl
          AND lower(trim(sa.branch)) = v_clean_branch
        )
      )
      -- Semester compatibility (allows covering another division in the same branch & semester)
      AND (
        (v_sem_num IS NOT NULL AND public.parse_semester_number(sa.semester) = v_sem_num)
        OR lower(trim(sa.semester)) = v_clean_sem
      )
      -- Subject ID match preferred; normalized subject_name fallback only when either ID is NULL
      AND (
        (p_subject_id IS NOT NULL AND sa.subject_id IS NOT NULL AND sa.subject_id = p_subject_id)
        OR (
          (p_subject_id IS NULL OR sa.subject_id IS NULL)
          AND v_clean_sub <> ''
          AND lower(trim(sa.subject_name)) = v_clean_sub
        )
      )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.faculty_has_subject_allocation_strict(uuid, uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Internal Helper: Reject Past or Already-Completed Lectures (IST)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.adjustment_lecture_block_reason(
  p_timetable_id uuid,
  p_adjustment_date date,
  p_start_time time,
  p_end_time time,
  p_branch_id uuid,
  p_branch_name text,
  p_class_name text,
  p_subject_name text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now_ist timestamp := now() AT TIME ZONE 'Asia/Kolkata';
BEGIN
  IF p_adjustment_date < v_now_ist::date THEN
    RETURN format('Cannot adjust a past lecture date (%s).', p_adjustment_date);
  END IF;

  IF p_adjustment_date = v_now_ist::date AND p_end_time <= v_now_ist::time THEN
    RETURN format('Cannot adjust a lecture that has already ended today (%s IST).', left(p_end_time::text, 5));
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.theory_attendance_sessions s
    WHERE s.lecture_date = p_adjustment_date
      AND s.start_time < p_end_time
      AND p_start_time < s.end_time
      AND lower(trim(s.class_name)) = lower(trim(p_class_name))
      AND lower(trim(s.subject_name)) = lower(trim(p_subject_name))
      AND (
        (p_branch_id IS NOT NULL AND s.branch_id IS NOT NULL AND s.branch_id = p_branch_id)
        OR lower(trim(s.branch)) = lower(trim(p_branch_name))
      )
  ) THEN
    RETURN 'Cannot adjust: attendance has already been recorded for this lecture.';
  END IF;

  IF to_regclass('public.practical_lecture_completions') IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.practical_lecture_completions plc
    WHERE plc.timetable_id = p_timetable_id
      AND plc.scheduled_date = p_adjustment_date
  ) THEN
    RETURN 'Cannot adjust: this practical lecture has already been confirmed conducted.';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.adjustment_lecture_block_reason(uuid, date, time, time, uuid, text, text, text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Narrow Read RPC: Eligible Replacement Faculty (Branch + Subject + Clash)
--    Called by Faculty A for their OWN scheduled lecture (no broad RLS leak).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_eligible_adjustment_faculty(
  p_timetable_id uuid,
  p_adjustment_date date
)
RETURNS TABLE (
  faculty_id uuid,
  name text,
  same_class boolean,
  available boolean,
  conflict_label text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac_id uuid;
  v_tt public.timetables%rowtype;
  v_branch public.branches%rowtype;
  v_branch_id uuid;
  v_academic_level text;
  v_weekday text;
  v_block_reason text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Active faculty authentication required.';
  END IF;

  v_fac_id := public.current_faculty_id();
  IF v_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  IF p_timetable_id IS NULL OR p_adjustment_date IS NULL THEN
    RAISE EXCEPTION 'Timetable lecture and adjustment date are required.';
  END IF;

  IF EXTRACT(DOW FROM p_adjustment_date) = 0 THEN
    RAISE EXCEPTION 'Adjustments cannot be scheduled on Sunday.';
  END IF;

  SELECT * INTO v_tt FROM public.timetables WHERE id = p_timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected timetable lecture does not exist.';
  END IF;

  IF v_tt.faculty_id IS DISTINCT FROM v_fac_id THEN
    RAISE EXCEPTION 'Unauthorized: You can view eligible replacements only for your own scheduled lectures.';
  END IF;

  v_weekday := trim(to_char(p_adjustment_date, 'FMDay'));
  IF trim(coalesce(v_tt.day_of_week, '')) <> v_weekday THEN
    RAISE EXCEPTION 'Selected date (%) is a %, which does not match this lecture''s scheduled day (%).',
      p_adjustment_date, v_weekday, v_tt.day_of_week;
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

  RETURN QUERY
  WITH eligible AS (
    SELECT
      f.id,
      f.name,
      EXISTS (
        SELECT 1 FROM public.subject_allocations sa_cls
        WHERE sa_cls.faculty_id = f.id
          AND COALESCE(upper(trim(sa_cls.status)), 'ACTIVE') = 'ACTIVE'
          AND lower(trim(sa_cls.class_name)) = lower(trim(v_tt.class_name))
          AND (
            (v_tt.subject_id IS NOT NULL AND sa_cls.subject_id = v_tt.subject_id)
            OR ((v_tt.subject_id IS NULL OR sa_cls.subject_id IS NULL) AND lower(trim(sa_cls.subject_name)) = lower(trim(v_tt.subject_name)))
          )
      ) AS is_same_class,
      (
        SELECT format('Busy %s–%s (%s · %s)', left(tt2.start_time::text, 5), left(tt2.end_time::text, 5), tt2.subject_name, tt2.class_name)
        FROM public.timetables tt2
        WHERE tt2.faculty_id = f.id
          AND tt2.id <> v_tt.id
          AND trim(coalesce(tt2.day_of_week, '')) = v_weekday
          AND tt2.start_time < v_tt.end_time
          AND v_tt.start_time < tt2.end_time
          AND NOT EXISTS (
            SELECT 1 FROM public.faculty_adjustments fa_out
            WHERE fa_out.timetable_id = tt2.id
              AND fa_out.adjustment_date = p_adjustment_date
              AND fa_out.original_faculty_id = f.id
              AND fa_out.status = 'ACCEPTED'
          )
        LIMIT 1
      ) AS reg_clash,
      (
        SELECT format('Accepted sub %s–%s (%s)', left(tt3.start_time::text, 5), left(tt3.end_time::text, 5), tt3.subject_name)
        FROM public.faculty_adjustments fa_in
        JOIN public.timetables tt3 ON tt3.id = fa_in.timetable_id
        WHERE fa_in.replacement_faculty_id = f.id
          AND fa_in.adjustment_date = p_adjustment_date
          AND fa_in.status = 'ACCEPTED'
          AND tt3.start_time < v_tt.end_time
          AND v_tt.start_time < tt3.end_time
        LIMIT 1
      ) AS sub_clash,
      (
        SELECT format('Pending request %s–%s (%s)', left(tt4.start_time::text, 5), left(tt4.end_time::text, 5), tt4.subject_name)
        FROM public.faculty_adjustments fa_p
        JOIN public.timetables tt4 ON tt4.id = fa_p.timetable_id
        WHERE fa_p.replacement_faculty_id = f.id
          AND fa_p.adjustment_date = p_adjustment_date
          AND fa_p.status = 'PENDING'
          AND tt4.start_time < v_tt.end_time
          AND v_tt.start_time < tt4.end_time
        LIMIT 1
      ) AS pending_clash
    FROM public.faculty f
    WHERE f.id <> v_fac_id
      AND COALESCE(upper(trim(f.account_status)), 'ACTIVE') NOT IN ('INACTIVE', 'DISABLED')
      AND public.faculty_belongs_to_branch_strict(f.id, v_branch_id, v_academic_level, v_tt.branch)
      AND public.faculty_has_subject_allocation_strict(
        f.id, v_tt.subject_id, v_tt.subject_name,
        v_branch_id, v_academic_level, v_tt.branch, v_tt.semester
      )
  )
  SELECT
    e.id AS faculty_id,
    e.name,
    e.is_same_class AS same_class,
    (e.reg_clash IS NULL AND e.sub_clash IS NULL AND e.pending_clash IS NULL) AS available,
    COALESCE(e.reg_clash, e.sub_clash, e.pending_clash) AS conflict_label
  FROM eligible e
  ORDER BY
    (e.reg_clash IS NULL AND e.sub_clash IS NULL AND e.pending_clash IS NULL) DESC,
    e.is_same_class DESC,
    e.name ASC;
END;
$$;
REVOKE ALL ON FUNCTION public.get_eligible_adjustment_faculty(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_eligible_adjustment_faculty(uuid, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Update create_faculty_adjustment: Faculty A (own lecture) + TTC preserved;
--    HOD STRICTLY DENIED (Read-Only). Enforces subject eligibility + IST future.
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
  v_is_faculty boolean := public.is_faculty();
  v_is_ttc boolean := public.is_timetable_coordinator();
  v_is_hod boolean := public.is_hod();
  v_caller_fac_id uuid;
  v_creator_role text;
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

  IF v_is_hod AND NOT v_is_ttc AND NOT v_is_faculty THEN
    RAISE EXCEPTION 'Unauthorized: HOD access to faculty adjustments is strictly read-only.';
  END IF;

  IF NOT (v_is_faculty OR v_is_ttc) THEN
    RAISE EXCEPTION 'Unauthorized: Only the assigned faculty member (or TTC) can request an adjustment.';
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

  IF v_tt.faculty_id IS NULL THEN
    RAISE EXCEPTION 'Selected timetable lecture has no assigned original faculty member.';
  END IF;

  IF v_is_faculty AND NOT v_is_ttc THEN
    v_caller_fac_id := public.current_faculty_id();
    IF v_caller_fac_id IS NULL OR v_tt.faculty_id <> v_caller_fac_id THEN
      RAISE EXCEPTION 'Unauthorized: You can request an adjustment only for your own scheduled lecture.';
    END IF;
    v_creator_role := 'FACULTY';
  ELSE
    v_creator_role := 'TIME_TABLE_COORDINATOR';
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
    v_clean_reason, 'PENDING', v_branch_id, v_academic_level, auth.uid(), v_creator_role
  )
  RETURNING id INTO v_adj_id;

  SELECT name INTO v_orig_name FROM public.faculty WHERE id = v_tt.faculty_id;
  SELECT name INTO v_repl_name FROM public.faculty WHERE id = p_replacement_faculty_id;
  SELECT name INTO v_room_name FROM public.classrooms WHERE id = v_tt.classroom_id;
  v_repl_uid := public.resolve_faculty_profile_id(p_replacement_faculty_id);

  -- Notify Faculty B
  PERFORM public.enqueue_notification(
    v_repl_uid,
    'ADJ_REQUESTED',
    format('Adjustment Request: %s (%s)', v_tt.subject_name, p_adjustment_date),
    format(
      'Requested by %s · Covering for %s · %s Sem-%s %s · %s–%s%s.%s',
      CASE WHEN v_creator_role = 'FACULTY' THEN coalesce(v_orig_name, 'Faculty') ELSE 'Time Table Coordinator' END,
      coalesce(v_orig_name, 'Faculty'),
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5),
      CASE WHEN v_room_name IS NOT NULL THEN format(' · Room %s', v_room_name) ELSE '' END,
      CASE WHEN v_clean_reason IS NOT NULL THEN format(' Reason: %s', v_clean_reason) ELSE '' END
    ),
    'faculty_adjustment', v_adj_id, '/faculty'
  );

  -- Read-only activity notification to branch HOD (and TTC if created by Faculty)
  PERFORM public.notify_branch_hods_and_ttc(
    v_branch_id, v_academic_level, v_tt.branch, (v_creator_role = 'FACULTY'), auth.uid(),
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

-- ----------------------------------------------------------------------------
-- 5. Update respond_faculty_adjustment: Revalidate Branch, Subject Eligibility,
--    IST Future/Not-Completed, Advisory Locks & Notify Faculty A + HOD
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_faculty_adjustment(
  p_adjustment_id uuid,
  p_decision text,
  p_rejection_reason text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac_id uuid;
  v_decision text := upper(trim(coalesce(p_decision, '')));
  v_adj public.faculty_adjustments%rowtype;
  v_tt public.timetables%rowtype;
  v_weekday text;
  v_block_reason text;
  v_conflict_desc text;
  v_repl_name text;
  v_orig_uid uuid;
  v_clean_rej text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Active faculty authentication required. HOD access is read-only.';
  END IF;

  IF v_decision NOT IN ('ACCEPTED', 'REJECTED') THEN
    RAISE EXCEPTION 'Decision must be ACCEPTED or REJECTED.';
  END IF;

  v_fac_id := public.current_faculty_id();
  IF v_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  SELECT * INTO v_adj
  FROM public.faculty_adjustments
  WHERE id = p_adjustment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Adjustment request not found.';
  END IF;

  IF v_adj.replacement_faculty_id <> v_fac_id THEN
    RAISE EXCEPTION 'Unauthorized: Only the proposed substitute faculty can respond to this request.';
  END IF;

  IF v_adj.status <> 'PENDING' THEN
    RAISE EXCEPTION 'This adjustment request is already % and cannot be modified.', v_adj.status;
  END IF;

  SELECT * INTO v_tt FROM public.timetables WHERE id = v_adj.timetable_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable lecture no longer exists.';
  END IF;

  SELECT name INTO v_repl_name FROM public.faculty WHERE id = v_fac_id;
  v_orig_uid := public.resolve_faculty_profile_id(v_adj.original_faculty_id);

  IF v_decision = 'REJECTED' THEN
    v_clean_rej := NULLIF(left(trim(coalesce(p_rejection_reason, '')), 300), '');
    UPDATE public.faculty_adjustments
    SET status = 'REJECTED',
        responded_by = auth.uid(),
        responded_at = timezone('utc'::text, now()),
        rejection_reason = v_clean_rej
    WHERE id = p_adjustment_id;

    -- Notify Faculty A
    PERFORM public.enqueue_notification(
      v_orig_uid,
      'ADJ_REJECTED',
      format('Adjustment Rejected: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
      format('%s rejected your request for %s Sem-%s %s (%s–%s).%s',
        coalesce(v_repl_name, 'Faculty'), v_tt.branch, v_tt.semester, v_tt.class_name,
        left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5),
        CASE WHEN v_clean_rej IS NOT NULL THEN format(' Note: %s', v_clean_rej) ELSE '' END
      ),
      'faculty_adjustment', p_adjustment_id, '/faculty'
    );

    -- Notify branch HOD (read-only) + TTC
    PERFORM public.notify_branch_hods_and_ttc(
      v_adj.branch_id, v_adj.academic_level, v_tt.branch, true, auth.uid(),
      'ADJ_REJECTED',
      format('Adjustment Rejected: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
      format('%s rejected the request for %s Sem-%s %s (%s–%s).%s',
        coalesce(v_repl_name, 'Faculty'), v_tt.branch, v_tt.semester, v_tt.class_name,
        left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5),
        CASE WHEN v_clean_rej IS NOT NULL THEN format(' Note: %s', v_clean_rej) ELSE '' END
      ),
      'faculty_adjustment', p_adjustment_id, '/hod/adjustments', '/timetable-coordinator/adjustments'
    );
    RETURN 'REJECTED';
  END IF;

  -- ACCEPT path: ordered advisory locks + complete atomic revalidation
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_tt|' || v_adj.timetable_id::text || '|' || v_adj.adjustment_date::text, 0)
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_fac|' || v_fac_id::text || '|' || v_adj.adjustment_date::text, 0)
  );

  v_block_reason := public.adjustment_lecture_block_reason(
    v_tt.id, v_adj.adjustment_date, v_tt.start_time, v_tt.end_time,
    COALESCE(v_adj.branch_id, v_tt.branch_id), v_tt.branch, v_tt.class_name, v_tt.subject_name
  );
  IF v_block_reason IS NOT NULL THEN
    RAISE EXCEPTION '%', v_block_reason;
  END IF;

  v_weekday := trim(to_char(v_adj.adjustment_date, 'FMDay'));
  IF trim(coalesce(v_tt.day_of_week, '')) <> v_weekday THEN
    RAISE EXCEPTION 'Timetable day changed and no longer matches adjustment date %.', v_adj.adjustment_date;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.faculty_adjustments fa_dup
    WHERE fa_dup.timetable_id = v_adj.timetable_id
      AND fa_dup.adjustment_date = v_adj.adjustment_date
      AND fa_dup.status = 'ACCEPTED'
      AND fa_dup.id <> v_adj.id
  ) THEN
    RAISE EXCEPTION 'Another faculty adjustment has already been accepted for this lecture and date.';
  END IF;

  IF NOT public.faculty_belongs_to_branch_strict(
    v_fac_id, COALESCE(v_adj.branch_id, v_tt.branch_id), COALESCE(v_adj.academic_level, v_tt.academic_level), v_tt.branch
  ) THEN
    RAISE EXCEPTION 'Unauthorized: You are no longer assigned to this lecture''s branch.';
  END IF;

  IF NOT public.faculty_has_subject_allocation_strict(
    v_fac_id, v_tt.subject_id, v_tt.subject_name,
    COALESCE(v_adj.branch_id, v_tt.branch_id), COALESCE(v_adj.academic_level, v_tt.academic_level),
    v_tt.branch, v_tt.semester
  ) THEN
    RAISE EXCEPTION 'Ineligible: You do not hold an active subject allocation for "%" in % (% Sem-%).',
      v_tt.subject_name, v_tt.branch, COALESCE(v_adj.academic_level, v_tt.academic_level), v_tt.semester;
  END IF;

  SELECT format('%s (%s-%s, %s %s)', tt2.subject_name, left(tt2.start_time::text, 5), left(tt2.end_time::text, 5), tt2.branch, tt2.class_name)
    INTO v_conflict_desc
  FROM public.timetables tt2
  WHERE tt2.faculty_id = v_fac_id
    AND tt2.id <> v_tt.id
    AND trim(coalesce(tt2.day_of_week, '')) = v_weekday
    AND tt2.start_time < v_tt.end_time
    AND v_tt.start_time < tt2.end_time
    AND NOT EXISTS (
      SELECT 1 FROM public.faculty_adjustments fa_out
      WHERE fa_out.timetable_id = tt2.id
        AND fa_out.adjustment_date = v_adj.adjustment_date
        AND fa_out.original_faculty_id = v_fac_id
        AND fa_out.status = 'ACCEPTED'
    )
  LIMIT 1;

  IF v_conflict_desc IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot accept: conflicts with your scheduled lecture % on %.', v_conflict_desc, v_weekday;
  END IF;

  SELECT format('%s (%s-%s, %s %s)', tt3.subject_name, left(tt3.start_time::text, 5), left(tt3.end_time::text, 5), tt3.branch, tt3.class_name)
    INTO v_conflict_desc
  FROM public.faculty_adjustments fa_in
  JOIN public.timetables tt3 ON tt3.id = fa_in.timetable_id
  WHERE fa_in.replacement_faculty_id = v_fac_id
    AND fa_in.adjustment_date = v_adj.adjustment_date
    AND fa_in.status = 'ACCEPTED'
    AND fa_in.id <> v_adj.id
    AND tt3.start_time < v_tt.end_time
    AND v_tt.start_time < tt3.end_time
  LIMIT 1;

  IF v_conflict_desc IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot accept: conflicts with another accepted adjustment % on %.', v_conflict_desc, v_adj.adjustment_date;
  END IF;

  UPDATE public.faculty_adjustments
  SET status = 'ACCEPTED',
      responded_by = auth.uid(),
      responded_at = timezone('utc'::text, now())
  WHERE id = p_adjustment_id;

  -- Notify Faculty A
  PERFORM public.enqueue_notification(
    v_orig_uid,
    'ADJ_ACCEPTED',
    format('Adjustment Accepted: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
    format('%s accepted your request for %s Sem-%s %s (%s–%s).',
      coalesce(v_repl_name, 'Faculty'), v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
    ),
    'faculty_adjustment', p_adjustment_id, '/faculty'
  );

  -- Notify branch HOD (read-only) + TTC
  PERFORM public.notify_branch_hods_and_ttc(
    v_adj.branch_id, v_adj.academic_level, v_tt.branch, true, auth.uid(),
    'ADJ_ACCEPTED',
    format('Adjustment Accepted: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
    format('%s accepted the adjustment for %s Sem-%s %s (%s–%s).',
      coalesce(v_repl_name, 'Faculty'), v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
    ),
    'faculty_adjustment', p_adjustment_id, '/hod/adjustments', '/timetable-coordinator/adjustments'
  );

  RETURN 'ACCEPTED';
END;
$$;
REVOKE ALL ON FUNCTION public.respond_faculty_adjustment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_faculty_adjustment(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Update cancel_faculty_adjustment: Faculty A cancels own PENDING only;
--    TTC preserved; HOD STRICTLY DENIED (Read-Only). Soft cancel preserves history.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_faculty_adjustment(
  p_adjustment_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_faculty boolean := public.is_faculty();
  v_is_ttc boolean := public.is_timetable_coordinator();
  v_is_hod boolean := public.is_hod();
  v_caller_fac_id uuid;
  v_adj public.faculty_adjustments%rowtype;
  v_tt public.timetables%rowtype;
  v_orig_uid uuid;
  v_repl_uid uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  IF v_is_hod AND NOT v_is_ttc AND NOT v_is_faculty THEN
    RAISE EXCEPTION 'Unauthorized: HOD access to faculty adjustments is strictly read-only.';
  END IF;

  IF NOT (v_is_faculty OR v_is_ttc) THEN
    RAISE EXCEPTION 'Unauthorized: Only the requesting faculty member (or TTC) can cancel this adjustment.';
  END IF;

  SELECT * INTO v_adj
  FROM public.faculty_adjustments
  WHERE id = p_adjustment_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Faculty adjustment record was not found.';
  END IF;

  SELECT * INTO v_tt FROM public.timetables WHERE id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable record was not found.';
  END IF;

  IF v_is_faculty AND NOT v_is_ttc THEN
    v_caller_fac_id := public.current_faculty_id();
    IF v_caller_fac_id IS NULL OR v_adj.original_faculty_id <> v_caller_fac_id THEN
      RAISE EXCEPTION 'Unauthorized: You can cancel only your own outgoing adjustment requests.';
    END IF;
    IF v_adj.status <> 'PENDING' THEN
      RAISE EXCEPTION 'Only PENDING requests can be cancelled by faculty (current status: %).', v_adj.status;
    END IF;
  ELSE
    IF v_adj.status NOT IN ('PENDING', 'ACTIVE', 'ACCEPTED') THEN
      RAISE EXCEPTION 'This adjustment is already % and cannot be cancelled.', v_adj.status;
    END IF;
  END IF;

  UPDATE public.faculty_adjustments
  SET status = 'CANCELLED',
      cancelled_by = auth.uid(),
      cancelled_at = timezone('utc'::text, now())
  WHERE id = p_adjustment_id;

  v_orig_uid := public.resolve_faculty_profile_id(v_adj.original_faculty_id);
  v_repl_uid := public.resolve_faculty_profile_id(v_adj.replacement_faculty_id);

  -- Confirmation to Faculty A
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

  -- Notify Faculty B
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

  -- Notify branch HOD (read-only)
  PERFORM public.notify_branch_hods_and_ttc(
    v_adj.branch_id, v_adj.academic_level, v_tt.branch, (v_is_faculty AND NOT v_is_ttc), auth.uid(),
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
-- ROLLBACK NOTES (Manual Only — Reverts 044 functions back to 043 definitions)
-- ============================================================================
-- 1. Re-run Sections 3 (create_faculty_adjustment, respond_faculty_adjustment,
--    cancel_faculty_adjustment) from 043_adjustment_approval_notifications_and_compliance.sql.
-- 2. DROP FUNCTION IF EXISTS public.get_eligible_adjustment_faculty(uuid, date);
-- 3. DROP FUNCTION IF EXISTS public.adjustment_lecture_block_reason(uuid, date, time, time, uuid, text, text, text);
-- 4. DROP FUNCTION IF EXISTS public.faculty_has_subject_allocation_strict(uuid, uuid, text, uuid, text, text, text);
-- Note: Zero tables altered; all faculty_adjustments & notifications rows preserved.
-- ============================================================================
