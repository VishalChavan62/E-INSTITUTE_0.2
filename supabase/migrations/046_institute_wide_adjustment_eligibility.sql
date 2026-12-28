-- ============================================================================
-- Migration 046: Institute-Wide Faculty-to-Faculty Adjustment Eligibility
-- ============================================================================
-- Classification : REQUIRED (manual execution in Supabase SQL Editor — NOT executed)
-- Prerequisite   : 042_date_wise_faculty_adjustments.sql
--                  043_adjustment_approval_notifications_and_compliance.sql
--                  044_faculty_to_faculty_adjustments.sql
--                  045_multi_branch_timetables_and_faculty_only_adjustments.sql
-- Execution Mode : Additive & Idempotent (NEVER modifies 042, 043, 044, or 045)
-- Data Impact    : SAFE — preserves all existing faculty_adjustments, timetables,
--                  subject_allocations, notifications, and attendance history.
-- Changes        :
--   1. get_eligible_adjustment_faculty(uuid, date)
--      - Removes same-branch and same-subject allocation restrictions.
--      - Lists ANY active faculty across ALL institute branches (excludes self).
--      - Displays "Faculty Name (Branch · Academic Level)" in `name` (Option B),
--        preserving the exact 5-column return signature.
--      - Checks regular timetable clashes & ACCEPTED adjustments across all branches.
--      - Marks overlapping incoming PENDING requests as busy (Option A).
--   2. create_faculty_adjustment(uuid, date, uuid, text)
--      - Keeps 045 strictly Faculty-only (blocks HOD and TTC).
--      - Removes same-branch and same-subject allocation restrictions.
--      - Adds explicit active-account check for replacement faculty (faculty + profiles).
--      - Keeps IST past/completed guards, advisory locks, regular + ACCEPTED clash checks.
--   3. respond_faculty_adjustment(uuid, text, text)
--      - Removes same-branch and same-subject allocation restrictions on ACCEPT.
--      - Keeps receiver-only, PENDING-only, active-account, IST past/completed,
--        duplicate ACCEPTED, advisory lock, and regular + ACCEPTED clash checks.
--   4. Reloads PostgREST schema cache (NOTIFY pgrst, 'reload schema').
-- Unchanged      :
--   - cancel_faculty_adjustment(uuid) from 045 (Faculty requester PENDING-only).
--   - get_adjusted_lecture_students(uuid), save_substitute_theory_attendance_atomic,
--     and confirm_practical_lecture_conducted from 043 (already authorize by
--     ACCEPTED replacement_faculty_id without branch/subject restriction).
--   - Permanent public.timetables is NEVER modified.
--   - RLS policies are NOT loosened; helper functions from 042/044 are preserved.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Preflight Guard
-- ----------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regclass('public.timetables') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.timetables does not exist.';
  END IF;
  IF to_regclass('public.branches') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.branches does not exist. Apply Migration 020 first.';
  END IF;
  IF to_regclass('public.faculty') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.faculty does not exist.';
  END IF;
  IF to_regclass('public.faculty_adjustments') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.faculty_adjustments does not exist. Apply Migration 042 first.';
  END IF;
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.notifications does not exist. Apply Migration 043 first.';
  END IF;
  IF to_regprocedure('public.adjustment_lecture_block_reason(uuid,date,time,time,uuid,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: Migration 044 helper adjustment_lecture_block_reason not found. Apply Migration 044 (then 045) first.';
  END IF;
  IF to_regprocedure('public.resolve_faculty_profile_id(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: Migration 043 helper resolve_faculty_profile_id not found. Apply Migration 043 first.';
  END IF;
  IF to_regprocedure('public.enqueue_notification(uuid,text,text,text,text,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: Migration 043 helper enqueue_notification not found. Apply Migration 043 first.';
  END IF;
  IF to_regprocedure('public.notify_branch_hods_and_ttc(uuid,text,text,boolean,uuid,text,text,text,text,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: Migration 043 helper notify_branch_hods_and_ttc not found. Apply Migration 043 first.';
  END IF;
END $pre$;

-- ----------------------------------------------------------------------------
-- 1. Narrow Read RPC: Eligible Replacement Faculty (Institute-Wide)
--    Exact 5-column return contract preserved; `name` formats as
--    "Faculty Name (Branch · Academic Level)" (Option B).
--    Overlapping PENDING incoming requests remain marked busy (Option A).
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
  ELSE
    SELECT * INTO STRICT v_branch
    FROM public.branches
    WHERE lower(trim(branch_name)) = lower(trim(coalesce(v_tt.branch, '')));
    v_branch_id := v_branch.id;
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
      f.name AS raw_name,
      CASE
        WHEN NULLIF(trim(coalesce(fb.branch_name, f.department, '')), '') IS NOT NULL
             AND NULLIF(trim(coalesce(fb.academic_level, f.academic_level, '')), '') IS NOT NULL
          THEN format(
            '%s (%s · %s)',
            f.name,
            trim(coalesce(fb.branch_name, f.department)),
            upper(trim(coalesce(fb.academic_level, f.academic_level)))
          )
        WHEN NULLIF(trim(coalesce(fb.branch_name, f.department, '')), '') IS NOT NULL
          THEN format('%s (%s)', f.name, trim(coalesce(fb.branch_name, f.department)))
        WHEN NULLIF(trim(coalesce(fb.academic_level, f.academic_level, '')), '') IS NOT NULL
          THEN format('%s (%s)', f.name, upper(trim(coalesce(fb.academic_level, f.academic_level))))
        ELSE f.name
      END AS display_name,
      (f.branch_id IS NOT DISTINCT FROM v_branch_id) AS is_same_branch,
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
    LEFT JOIN public.branches fb ON fb.id = f.branch_id
    WHERE f.id <> v_fac_id
      AND COALESCE(upper(trim(f.account_status)), 'ACTIVE') = 'ACTIVE'
      AND NOT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = public.resolve_faculty_profile_id(f.id)
          AND upper(trim(coalesce(p.account_status, 'ACTIVE'))) = 'DISABLED'
      )
  )
  SELECT
    e.id AS faculty_id,
    e.display_name AS name,
    e.is_same_class AS same_class,
    (e.reg_clash IS NULL AND e.sub_clash IS NULL AND e.pending_clash IS NULL) AS available,
    COALESCE(e.reg_clash, e.sub_clash, e.pending_clash) AS conflict_label
  FROM eligible e
  ORDER BY
    (e.reg_clash IS NULL AND e.sub_clash IS NULL AND e.pending_clash IS NULL) DESC,
    e.is_same_branch DESC,
    e.is_same_class DESC,
    e.raw_name ASC;
END;
$$;
REVOKE ALL ON FUNCTION public.get_eligible_adjustment_faculty(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_eligible_adjustment_faculty(uuid, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. create_faculty_adjustment: Strictly Faculty-Only + Institute-Wide Active
--    Replacement (removes same-branch & same-subject restrictions; adds
--    active-account check on replacement faculty).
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
  v_repl_fac public.faculty%rowtype;
  v_branch_id uuid;
  v_academic_level text;
  v_weekday text;
  v_block_reason text;
  v_conflict_desc text;
  v_clean_reason text;
  v_orig_name text;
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

  SELECT * INTO v_repl_fac FROM public.faculty WHERE id = p_replacement_faculty_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected replacement faculty does not exist.';
  END IF;

  v_repl_uid := public.resolve_faculty_profile_id(p_replacement_faculty_id);
  IF COALESCE(upper(trim(v_repl_fac.account_status)), 'ACTIVE') <> 'ACTIVE'
     OR (
       v_repl_uid IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM public.profiles p
         WHERE p.id = v_repl_uid
           AND upper(trim(coalesce(p.account_status, 'ACTIVE'))) = 'DISABLED'
       )
     ) THEN
    RAISE EXCEPTION 'Selected replacement faculty account is inactive or disabled.';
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
  SELECT name INTO v_room_name FROM public.classrooms WHERE id = v_tt.classroom_id;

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
      coalesce(v_orig_name, 'Faculty'), coalesce(v_repl_fac.name, 'Faculty'),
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
-- 3. respond_faculty_adjustment: Receiver-Only + Institute-Wide Active Account
--    (removes same-branch & same-subject restrictions on ACCEPT).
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

  -- ACCEPT path: ordered advisory locks + active account + IST + conflict validation
  IF NOT EXISTS (
    SELECT 1 FROM public.faculty f
    WHERE f.id = v_fac_id
      AND COALESCE(upper(trim(f.account_status)), 'ACTIVE') = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Your faculty account is inactive or disabled.';
  END IF;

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
-- 4. Reload PostgREST Schema Cache
-- ----------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- ROLLBACK NOTES (Manual Only — Restores strict 044/045 eligibility)
-- ============================================================================
-- 1. Re-run get_eligible_adjustment_faculty and respond_faculty_adjustment from
--    044_faculty_to_faculty_adjustments.sql.
-- 2. Re-run create_faculty_adjustment from
--    045_multi_branch_timetables_and_faculty_only_adjustments.sql.
-- 3. Execute: NOTIFY pgrst, 'reload schema';
-- Zero tables altered; all faculty_adjustments & notifications rows preserved.
-- ============================================================================
