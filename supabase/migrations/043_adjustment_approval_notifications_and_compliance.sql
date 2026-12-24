-- ============================================================================
-- Migration 043: Adjustment Approval (PENDING/ACCEPTED/REJECTED),
--                Persistent Notifications, Practical Completion & Defaulters
-- ============================================================================
-- Classification : REQUIRED (manual execution in Supabase SQL Editor — NOT executed)
-- Prerequisite   : 042_date_wise_faculty_adjustments.sql
--                  027_subject_master_and_unique_allocation.sql
--                  033_faculty_multi_branch.sql
--                  036_enterprise_security_rls_and_storage_hardening.sql
-- Execution Mode : Additive & Idempotent (NEVER overwrites or deletes 042)
-- Data Impact    : SAFE — preserves all existing public.faculty_adjustments,
--                  public.timetables, public.practicals, attendance records,
--                  and manual public.faculty_defaulters rows untouched.
--                  Legacy status='ACTIVE' rows are NOT auto-converted to 'ACCEPTED';
--                  they remain preserved as 'ACTIVE' pending operator inspection.
-- Subject Scope  : Evaluates ONLY timetable slots linked to public.subjects with
--                  subject_type = 'PRACTICAL'. Skips 'BOTH', 'THEORY', and NULL.
--                  Does NOT add timetables.lecture_type.
-- Timezone/Grace : Asia/Kolkata (IST) + minimum 30-minute grace post end_time.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Preflight Guard
-- ----------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regclass('public.faculty_adjustments') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.faculty_adjustments does not exist. Apply Migration 042 first.';
  END IF;
  IF to_regclass('public.subjects') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: public.subjects does not exist. Apply Migration 027 first.';
  END IF;
END $pre$;

-- ----------------------------------------------------------------------------
-- 1. Persistent In-App Notifications (Strict Recipient Ownership)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (
    category IN (
      'ADJ_REQUESTED',
      'ADJ_ACCEPTED',
      'ADJ_REJECTED',
      'ADJ_CANCELLED',
      'DEFAULTER_REASON_SUBMITTED',
      'DEFAULTER_REASON_REVIEWED'
    )
  ),
  title text NOT NULL,
  body text NOT NULL,
  entity_type text,
  entity_id uuid,
  action_url text,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications (recipient_user_id, is_read, created_at DESC);

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.notifications FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.notifications FROM authenticated;
GRANT SELECT ON public.notifications TO authenticated;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.notifications;
CREATE POLICY "active_account_only_restrictive" ON public.notifications
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "notifications_select_own" ON public.notifications;
CREATE POLICY "notifications_select_own" ON public.notifications
  FOR SELECT TO authenticated
  USING (recipient_user_id = auth.uid());

-- Internal notification helpers (revoked from client roles)
CREATE OR REPLACE FUNCTION public.resolve_faculty_profile_id(p_faculty_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id
  FROM public.faculty f
  JOIN public.profiles p
    ON p.id = f.id OR lower(trim(p.email)) = lower(trim(f.email))
  WHERE f.id = p_faculty_id
  ORDER BY (p.id = f.id) DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.resolve_faculty_profile_id(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.enqueue_notification(
  p_recipient_user_id uuid,
  p_category text,
  p_title text,
  p_body text,
  p_entity_type text,
  p_entity_id uuid,
  p_action_url text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_recipient_user_id IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.notifications (
    recipient_user_id, category, title, body, entity_type, entity_id, action_url
  ) VALUES (
    p_recipient_user_id, p_category, left(trim(p_title), 160), left(trim(p_body), 800),
    p_entity_type, p_entity_id, p_action_url
  );
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_notification(uuid, text, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notify_branch_hods_and_ttc(
  p_branch_id uuid,
  p_academic_level text,
  p_branch_name text,
  p_include_ttc boolean,
  p_exclude_user_id uuid,
  p_category text,
  p_title text,
  p_body text,
  p_entity_type text,
  p_entity_id uuid,
  p_hod_url text DEFAULT '/hod/adjustments',
  p_ttc_url text DEFAULT '/timetable-coordinator/adjustments'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec record;
BEGIN
  FOR v_rec IN
    SELECT DISTINCT uid, url
    FROM (
      SELECT
        COALESCE(h.user_id, p.id) AS uid,
        p_hod_url AS url
      FROM public.hods h
      LEFT JOIN public.profiles p ON lower(trim(p.email)) = lower(trim(h.email))
      WHERE COALESCE(upper(trim(h.account_status)), 'ACTIVE') = 'ACTIVE'
        AND COALESCE(h.user_id, p.id) IS NOT NULL
        AND (
          (p_branch_id IS NOT NULL AND h.branch_id = p_branch_id)
          OR (
            h.branch_id IS NULL
            AND lower(trim(coalesce(h.department, ''))) = lower(trim(coalesce(p_branch_name, '')))
            AND upper(trim(coalesce(h.academic_level, ''))) = upper(trim(coalesce(p_academic_level, '')))
          )
        )
      UNION ALL
      SELECT p2.id AS uid, p_ttc_url AS url
      FROM public.profiles p2
      WHERE p_include_ttc
        AND upper(trim(p2.role)) = 'TIME_TABLE_COORDINATOR'
    ) targets
    WHERE uid IS NOT NULL
      AND (p_exclude_user_id IS NULL OR uid <> p_exclude_user_id)
  LOOP
    PERFORM public.enqueue_notification(
      v_rec.uid, p_category, p_title, p_body, p_entity_type, p_entity_id, v_rec.url
    );
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.notify_branch_hods_and_ttc(uuid, text, text, boolean, uuid, text, text, text, text, uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_notification_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  UPDATE public.notifications
  SET is_read = true,
      read_at = COALESCE(read_at, timezone('utc'::text, now()))
  WHERE id = p_notification_id
    AND recipient_user_id = auth.uid();

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_notification_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  UPDATE public.notifications
  SET is_read = true,
      read_at = timezone('utc'::text, now())
  WHERE recipient_user_id = auth.uid()
    AND is_read = false;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Extend public.faculty_adjustments to Approval Lifecycle (Additive Only)
--    Preserves existing 'ACTIVE' rows WITHOUT auto-converting to 'ACCEPTED'.
-- ----------------------------------------------------------------------------
ALTER TABLE public.faculty_adjustments
  ADD COLUMN IF NOT EXISTS created_by_role text,
  ADD COLUMN IF NOT EXISTS responded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS responded_at timestamptz,
  ADD COLUMN IF NOT EXISTS rejection_reason text;

DO $chk_status$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'faculty_adjustments'
      AND c.contype = 'c'
      AND (
        c.conname = 'chk_faculty_adj_cancel_fields'
        OR pg_get_constraintdef(c.oid) ILIKE '%ACTIVE%CANCELLED%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.faculty_adjustments DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;
END $chk_status$;

ALTER TABLE public.faculty_adjustments
  ADD CONSTRAINT chk_faculty_adj_status_lifecycle
  CHECK (status IN ('PENDING', 'ACTIVE', 'ACCEPTED', 'REJECTED', 'CANCELLED'));

ALTER TABLE public.faculty_adjustments
  ADD CONSTRAINT chk_faculty_adj_decision_fields
  CHECK (
    (status IN ('PENDING', 'ACTIVE') AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'ACCEPTED' AND cancelled_at IS NULL AND cancelled_by IS NULL)
    OR (status = 'REJECTED' AND responded_at IS NOT NULL AND cancelled_at IS NULL)
    OR (status = 'CANCELLED' AND cancelled_at IS NOT NULL)
  );

ALTER TABLE public.faculty_adjustments
  ALTER COLUMN status SET DEFAULT 'PENDING';

-- Replace active-only partial unique index to guard PENDING, legacy ACTIVE, and ACCEPTED
DROP INDEX IF EXISTS public.idx_faculty_adj_unique_active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_faculty_adj_unique_open
  ON public.faculty_adjustments (timetable_id, adjustment_date)
  WHERE status IN ('PENDING', 'ACTIVE', 'ACCEPTED');

CREATE INDEX IF NOT EXISTS idx_faculty_adj_repl_status_date
  ON public.faculty_adjustments (replacement_faculty_id, status, adjustment_date);

-- ----------------------------------------------------------------------------
-- 3. Adjustment RPCs: Create (PENDING), Respond (ACCEPT/REJECT), Cancel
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
  v_is_hod boolean := public.is_hod();
  v_is_ttc boolean := public.is_timetable_coordinator();
  v_creator_role text;
  v_tt public.timetables%rowtype;
  v_branch public.branches%rowtype;
  v_branch_id uuid;
  v_academic_level text;
  v_weekday text;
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

  IF NOT (v_is_hod OR v_is_ttc) THEN
    RAISE EXCEPTION 'Unauthorized: Only HOD or Time Table Coordinator can create adjustment requests.';
  END IF;

  IF p_timetable_id IS NULL OR p_adjustment_date IS NULL OR p_replacement_faculty_id IS NULL THEN
    RAISE EXCEPTION 'Timetable lecture, adjustment date, and replacement faculty are required.';
  END IF;

  IF EXTRACT(DOW FROM p_adjustment_date) = 0 THEN
    RAISE EXCEPTION 'Adjustments cannot be scheduled on Sunday.';
  END IF;

  v_weekday := trim(to_char(p_adjustment_date, 'FMDay'));
  v_creator_role := CASE WHEN v_is_ttc AND NOT v_is_hod THEN 'TIME_TABLE_COORDINATOR' ELSE 'HOD' END;

  SELECT * INTO v_tt FROM public.timetables WHERE id = p_timetable_id FOR SHARE;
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

  IF v_is_hod AND NOT v_is_ttc THEN
    IF NOT public.hod_matches_branch_scope(v_tt.branch, v_branch_id, v_academic_level) THEN
      RAISE EXCEPTION 'Unauthorized: HOD can create adjustment requests only for their assigned branch.';
    END IF;
  END IF;

  IF p_replacement_faculty_id = v_tt.faculty_id THEN
    RAISE EXCEPTION 'Replacement faculty must be different from the original assigned faculty.';
  END IF;

  IF NOT public.faculty_belongs_to_branch_strict(
    p_replacement_faculty_id, v_branch_id, v_academic_level, v_tt.branch
  ) THEN
    RAISE EXCEPTION 'Unauthorized: Replacement faculty must belong to the same branch (% - %) as the selected lecture.',
      v_academic_level, v_tt.branch;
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

  -- Check conflict vs regular timetable (only ACCEPTED outgoing frees the slot)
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

  -- Check conflict vs ACCEPTED substitute lectures on the same date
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
  SELECT name INTO v_room_name FROM public.classrooms WHERE id = v_tt.classroom_id;
  v_repl_uid := public.resolve_faculty_profile_id(p_replacement_faculty_id);

  PERFORM public.enqueue_notification(
    v_repl_uid,
    'ADJ_REQUESTED',
    format('Adjustment Request: %s (%s)', v_tt.subject_name, p_adjustment_date),
    format(
      'Requested by %s. Covering for %s · %s Sem-%s %s · %s–%s%s.%s',
      CASE WHEN v_creator_role = 'TIME_TABLE_COORDINATOR' THEN 'Time Table Coordinator' ELSE 'HOD' END,
      coalesce(v_orig_name, 'Faculty'),
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5),
      CASE WHEN v_room_name IS NOT NULL THEN format(' · Room %s', v_room_name) ELSE '' END,
      CASE WHEN v_clean_reason IS NOT NULL THEN format(' Reason: %s', v_clean_reason) ELSE '' END
    ),
    'faculty_adjustment',
    v_adj_id,
    '/faculty'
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

-- Substitute Faculty explicit ACCEPT / REJECT RPC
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
  v_conflict_desc text;
  v_repl_name text;
  v_clean_rej text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Faculty authentication required.';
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

  IF v_decision = 'REJECTED' THEN
    v_clean_rej := NULLIF(left(trim(coalesce(p_rejection_reason, '')), 300), '');
    UPDATE public.faculty_adjustments
    SET status = 'REJECTED',
        responded_by = auth.uid(),
        responded_at = timezone('utc'::text, now()),
        rejection_reason = v_clean_rej
    WHERE id = p_adjustment_id;

    PERFORM public.notify_branch_hods_and_ttc(
      v_adj.branch_id, v_adj.academic_level, v_tt.branch, true, auth.uid(),
      'ADJ_REJECTED',
      format('Adjustment Rejected: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
      format('%s rejected the request for %s Sem-%s %s (%s–%s).%s',
        coalesce(v_repl_name, 'Faculty'), v_tt.branch, v_tt.semester, v_tt.class_name,
        left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5),
        CASE WHEN v_clean_rej IS NOT NULL THEN format(' Note: %s', v_clean_rej) ELSE '' END
      ),
      'faculty_adjustment', p_adjustment_id
    );
    RETURN 'REJECTED';
  END IF;

  -- ACCEPT path: ordered locks + full revalidation inside transaction
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_tt|' || v_adj.timetable_id::text || '|' || v_adj.adjustment_date::text, 0)
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('adj_fac|' || v_fac_id::text || '|' || v_adj.adjustment_date::text, 0)
  );

  v_weekday := trim(to_char(v_adj.adjustment_date, 'FMDay'));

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
    v_fac_id, v_adj.branch_id, v_adj.academic_level, v_tt.branch
  ) THEN
    RAISE EXCEPTION 'Unauthorized: You are no longer assigned to this lecture''s branch.';
  END IF;

  -- Revalidate regular timetable conflict (only ACCEPTED outgoing frees the slot)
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

  -- Revalidate ACCEPTED substitute clashes on the same date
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

  PERFORM public.notify_branch_hods_and_ttc(
    v_adj.branch_id, v_adj.academic_level, v_tt.branch, true, auth.uid(),
    'ADJ_ACCEPTED',
    format('Adjustment Accepted: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
    format('%s accepted the adjustment for %s Sem-%s %s (%s–%s).',
      coalesce(v_repl_name, 'Faculty'), v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
    ),
    'faculty_adjustment', p_adjustment_id
  );

  RETURN 'ACCEPTED';
END;
$$;
REVOKE ALL ON FUNCTION public.respond_faculty_adjustment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_faculty_adjustment(uuid, text, text) TO authenticated;

-- Update cancel_faculty_adjustment to support PENDING / ACTIVE / ACCEPTED + notify replacement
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
  v_repl_uid uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() THEN
    RAISE EXCEPTION 'Authentication required or account is disabled.';
  END IF;

  IF NOT (v_is_hod OR v_is_ttc) THEN
    RAISE EXCEPTION 'Unauthorized: Only HOD or Time Table Coordinator can cancel faculty adjustments.';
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

  IF v_is_hod AND NOT v_is_ttc THEN
    IF NOT public.hod_matches_branch_scope(
      v_tt.branch,
      COALESCE(v_adj.branch_id, v_tt.branch_id),
      COALESCE(v_adj.academic_level, v_tt.academic_level)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: HOD can cancel adjustments only for their assigned branch.';
    END IF;
  END IF;

  IF v_adj.status NOT IN ('PENDING', 'ACTIVE', 'ACCEPTED') THEN
    RAISE EXCEPTION 'This adjustment is already % and cannot be cancelled.', v_adj.status;
  END IF;

  UPDATE public.faculty_adjustments
  SET status = 'CANCELLED',
      cancelled_by = auth.uid(),
      cancelled_at = timezone('utc'::text, now())
  WHERE id = p_adjustment_id;

  v_repl_uid := public.resolve_faculty_profile_id(v_adj.replacement_faculty_id);
  PERFORM public.enqueue_notification(
    v_repl_uid,
    'ADJ_CANCELLED',
    format('Adjustment Cancelled: %s (%s)', v_tt.subject_name, v_adj.adjustment_date),
    format('The adjustment for %s Sem-%s %s (%s–%s) was cancelled. Original schedule restored.',
      v_tt.branch, v_tt.semester, v_tt.class_name,
      left(v_tt.start_time::text, 5), left(v_tt.end_time::text, 5)
    ),
    'faculty_adjustment', p_adjustment_id, '/faculty'
  );

  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_faculty_adjustment(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_faculty_adjustment(uuid) TO authenticated;

-- Tighten substitute student roster & attendance RPCs to ACCEPTED ONLY (never ACTIVE/PENDING/REJECTED)
CREATE OR REPLACE FUNCTION public.get_adjusted_lecture_students(
  p_adjustment_id uuid
)
RETURNS TABLE (
  id uuid, roll_no text, name text, year text, semester text, status text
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
    AND fa.status = 'ACCEPTED'
    AND fa.replacement_faculty_id = v_fac_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: No accepted adjustment found assigning this lecture to you.';
  END IF;

  SELECT * INTO v_tt FROM public.timetables t WHERE t.id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable lecture not found.';
  END IF;

  v_tt_sem_num := public.parse_semester_number(v_tt.semester);

  RETURN QUERY
  SELECT st.id, st.roll_no, st.name, st.year, st.semester, st.status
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
    AND fa.status = 'ACCEPTED'
    AND fa.replacement_faculty_id = v_fac_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unauthorized: Accepted substitute adjustment not found for your account.';
  END IF;

  SELECT * INTO v_tt FROM public.timetables t WHERE t.id = v_adj.timetable_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked timetable lecture not found.';
  END IF;

  IF trim(to_char(v_adj.adjustment_date, 'FMDay')) <> trim(coalesce(v_tt.day_of_week, '')) THEN
    RAISE EXCEPTION 'Adjustment date does not match the linked timetable day.';
  END IF;

  v_branch_id := COALESCE(v_adj.branch_id, v_tt.branch_id);
  v_academic_level := COALESCE(v_adj.academic_level, v_tt.academic_level);
  v_tt_sem_num := public.parse_semester_number(v_tt.semester);

  PERFORM pg_advisory_xact_lock(
    hashtextextended('att_slot|' || v_tt.id::text || '|' || v_adj.adjustment_date::text, 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.theory_attendance_sessions s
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
    faculty_id, subject_allocation_id, subject_id, subject_name, year, branch,
    branch_id, academic_level, semester, class_name, lecture_date, start_time, end_time,
    faculty_lat, faculty_lng
  ) VALUES (
    v_fac_id, v_alloc_id, v_tt.subject_id, v_tt.subject_name, v_tt.year, v_tt.branch,
    v_branch_id, v_academic_level, v_tt.semester, v_tt.class_name, v_adj.adjustment_date,
    v_tt.start_time, v_tt.end_time, p_faculty_lat, p_faculty_lng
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

-- ----------------------------------------------------------------------------
-- 4. Explicit Practical Lecture Completion Evidence (No session_status default!)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practical_lecture_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timetable_id uuid NOT NULL REFERENCES public.timetables(id) ON DELETE RESTRICT,
  scheduled_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  conducted_by_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  original_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  adjustment_id uuid REFERENCES public.faculty_adjustments(id) ON DELETE RESTRICT,
  practical_id uuid REFERENCES public.practicals(id) ON DELETE SET NULL,
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  academic_level text CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE')),
  completion_status text NOT NULL DEFAULT 'CONDUCTED' CHECK (completion_status IN ('CONDUCTED')),
  evidence_note text,
  confirmed_lat double precision,
  confirmed_lng double precision,
  confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  confirmed_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (timetable_id, scheduled_date)
);

CREATE INDEX IF NOT EXISTS idx_prac_completions_date
  ON public.practical_lecture_completions (scheduled_date, conducted_by_faculty_id);

ALTER TABLE public.practical_lecture_completions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.practical_lecture_completions FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.practical_lecture_completions FROM authenticated;
GRANT SELECT ON public.practical_lecture_completions TO authenticated;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.practical_lecture_completions;
CREATE POLICY "active_account_only_restrictive" ON public.practical_lecture_completions
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "prac_completions_select_scoped" ON public.practical_lecture_completions;
CREATE POLICY "prac_completions_select_scoped" ON public.practical_lecture_completions
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_timetable_coordinator()
    OR (
      public.is_hod()
      AND EXISTS (
        SELECT 1 FROM public.timetables t
        WHERE t.id = practical_lecture_completions.timetable_id
          AND public.hod_matches_branch_scope(
            t.branch,
            COALESCE(practical_lecture_completions.branch_id, t.branch_id),
            COALESCE(practical_lecture_completions.academic_level, t.academic_level)
          )
      )
    )
    OR (
      public.is_faculty()
      AND (
        conducted_by_faculty_id = public.current_faculty_id()
        OR original_faculty_id = public.current_faculty_id()
      )
    )
  );

CREATE OR REPLACE FUNCTION public.confirm_practical_lecture_conducted(
  p_timetable_id uuid,
  p_scheduled_date date,
  p_practical_id uuid DEFAULT NULL,
  p_evidence_note text DEFAULT NULL,
  p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac_id uuid;
  v_tt public.timetables%rowtype;
  v_sub_type text;
  v_weekday text;
  v_now_ist timestamp;
  v_accepted_adj public.faculty_adjustments%rowtype;
  v_has_accepted boolean := false;
  v_responsible_id uuid;
  v_prac public.practicals%rowtype;
  v_comp_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Faculty authentication required.';
  END IF;

  v_fac_id := public.current_faculty_id();
  IF v_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  IF p_timetable_id IS NULL OR p_scheduled_date IS NULL THEN
    RAISE EXCEPTION 'Timetable slot and scheduled date are required.';
  END IF;

  IF EXTRACT(DOW FROM p_scheduled_date) = 0 THEN
    RAISE EXCEPTION 'Practical lectures are not scheduled on Sunday.';
  END IF;

  SELECT * INTO v_tt FROM public.timetables WHERE id = p_timetable_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Scheduled timetable slot not found.';
  END IF;

  -- Strictly PRACTICAL subjects only (skip BOTH, THEORY, and NULL)
  SELECT upper(trim(coalesce(s.subject_type, ''))) INTO v_sub_type
  FROM public.subjects s
  WHERE s.id = v_tt.subject_id;

  IF COALESCE(v_sub_type, '') <> 'PRACTICAL' THEN
    RAISE EXCEPTION 'This confirmation applies only to timetable slots linked to PRACTICAL subjects.';
  END IF;

  v_weekday := trim(to_char(p_scheduled_date, 'FMDay'));
  IF trim(coalesce(v_tt.day_of_week, '')) <> v_weekday THEN
    RAISE EXCEPTION 'Selected date (%) is a %, which does not match this lecture''s scheduled day (%).',
      p_scheduled_date, v_weekday, v_tt.day_of_week;
  END IF;

  v_now_ist := now() AT TIME ZONE 'Asia/Kolkata';
  IF v_now_ist < (p_scheduled_date + v_tt.start_time) THEN
    RAISE EXCEPTION 'Cannot confirm practical lecture before its scheduled start time (% %).',
      p_scheduled_date, left(v_tt.start_time::text, 5);
  END IF;

  SELECT * INTO v_accepted_adj
  FROM public.faculty_adjustments fa
  WHERE fa.timetable_id = v_tt.id
    AND fa.adjustment_date = p_scheduled_date
    AND fa.status = 'ACCEPTED'
  LIMIT 1;
  v_has_accepted := FOUND;

  v_responsible_id := CASE WHEN v_has_accepted THEN v_accepted_adj.replacement_faculty_id ELSE v_tt.faculty_id END;

  IF v_responsible_id IS DISTINCT FROM v_fac_id THEN
    RAISE EXCEPTION 'Unauthorized: Only the responsible faculty (%for this date/slot) can confirm completion.',
      CASE WHEN v_has_accepted THEN 'accepted substitute ' ELSE 'scheduled ' END;
  END IF;

  IF p_practical_id IS NOT NULL THEN
    SELECT * INTO v_prac FROM public.practicals WHERE id = p_practical_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked practical record was not found.';
    END IF;
    IF v_prac.practical_date <> p_scheduled_date THEN
      RAISE EXCEPTION 'Linked practical date (%) does not match the scheduled lecture date (%).',
        v_prac.practical_date, p_scheduled_date;
    END IF;
    IF v_prac.faculty_id <> v_fac_id THEN
      RAISE EXCEPTION 'Linked practical record does not belong to your faculty account.';
    END IF;
    IF lower(trim(v_prac.class_name)) <> lower(trim(v_tt.class_name))
       OR lower(trim(v_prac.subject_name)) <> lower(trim(v_tt.subject_name)) THEN
      RAISE EXCEPTION 'Linked practical class/subject does not match this timetable slot.';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('prac_comp|' || v_tt.id::text || '|' || p_scheduled_date::text, 0)
  );

  INSERT INTO public.practical_lecture_completions (
    timetable_id, scheduled_date, start_time, end_time,
    conducted_by_faculty_id, original_faculty_id, adjustment_id, practical_id,
    branch_id, academic_level, completion_status, evidence_note,
    confirmed_lat, confirmed_lng, confirmed_by
  ) VALUES (
    v_tt.id, p_scheduled_date, v_tt.start_time, v_tt.end_time,
    v_fac_id, v_tt.faculty_id,
    CASE WHEN v_has_accepted THEN v_accepted_adj.id ELSE NULL END,
    p_practical_id,
    COALESCE(CASE WHEN v_has_accepted THEN v_accepted_adj.branch_id ELSE NULL END, v_tt.branch_id),
    COALESCE(CASE WHEN v_has_accepted THEN v_accepted_adj.academic_level ELSE NULL END, v_tt.academic_level),
    'CONDUCTED',
    NULLIF(left(trim(coalesce(p_evidence_note, '')), 400), ''),
    p_lat, p_lng, auth.uid()
  )
  ON CONFLICT (timetable_id, scheduled_date) DO NOTHING
  RETURNING id INTO v_comp_id;

  IF v_comp_id IS NULL THEN
    RAISE EXCEPTION 'Completion for this practical lecture and date has already been confirmed.';
  END IF;

  RETURN v_comp_id;
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_practical_lecture_conducted(uuid, date, uuid, text, double precision, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_practical_lecture_conducted(uuid, date, uuid, text, double precision, double precision) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Separate Practical Compliance Defaulters (faculty_defaulters untouched!)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.practical_compliance_defaulters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timetable_id uuid NOT NULL REFERENCES public.timetables(id) ON DELETE RESTRICT,
  scheduled_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  responsible_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  original_faculty_id uuid NOT NULL REFERENCES public.faculty(id) ON DELETE RESTRICT,
  adjustment_id uuid REFERENCES public.faculty_adjustments(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  academic_level text CHECK (academic_level IS NULL OR academic_level IN ('DIPLOMA', 'DEGREE')),
  branch text NOT NULL,
  class_name text NOT NULL,
  subject_name text NOT NULL,
  classroom_name text,
  defaulter_status text NOT NULL DEFAULT 'DEFAULTER' CHECK (defaulter_status IN ('DEFAULTER')),
  reason text,
  reason_status text NOT NULL DEFAULT 'REASON_PENDING'
    CHECK (reason_status IN ('REASON_PENDING', 'REASON_SUBMITTED', 'REVIEWED_BY_HOD')),
  reason_submitted_at timestamptz,
  hod_review_note text,
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (timetable_id, scheduled_date)
);

CREATE INDEX IF NOT EXISTS idx_prac_defaulters_faculty_date
  ON public.practical_compliance_defaulters (responsible_faculty_id, scheduled_date DESC);

CREATE INDEX IF NOT EXISTS idx_prac_defaulters_branch_status
  ON public.practical_compliance_defaulters (branch_id, academic_level, reason_status, scheduled_date DESC);

ALTER TABLE public.practical_compliance_defaulters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.practical_compliance_defaulters FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.practical_compliance_defaulters FROM authenticated;
GRANT SELECT ON public.practical_compliance_defaulters TO authenticated;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.practical_compliance_defaulters;
CREATE POLICY "active_account_only_restrictive" ON public.practical_compliance_defaulters
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.is_account_active()))
  WITH CHECK ((SELECT public.is_account_active()));

DROP POLICY IF EXISTS "prac_defaulters_select_scoped" ON public.practical_compliance_defaulters;
CREATE POLICY "prac_defaulters_select_scoped" ON public.practical_compliance_defaulters
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_hod()
      AND public.hod_matches_branch_scope(branch, branch_id, academic_level)
    )
    OR (
      public.is_faculty()
      AND responsible_faculty_id = public.current_faculty_id()
    )
  );

-- Idempotent IST evaluator: PRACTICAL subjects ONLY, end_time + >= 30min grace
CREATE OR REPLACE FUNCTION public.evaluate_missed_practical_lectures(
  p_date date DEFAULT NULL,
  p_grace_minutes integer DEFAULT 30
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now_ist timestamp := now() AT TIME ZONE 'Asia/Kolkata';
  v_target_date date := COALESCE(p_date, v_now_ist::date);
  v_grace integer := GREATEST(COALESCE(p_grace_minutes, 30), 30);
  v_weekday text;
  v_is_cron boolean := auth.uid() IS NULL;
  v_is_admin boolean := false;
  v_is_hod boolean := false;
  v_is_ttc boolean := false;
  v_slot record;
  v_adj public.faculty_adjustments%rowtype;
  v_has_accepted boolean;
  v_resp_id uuid;
  v_ins_id uuid;
  v_created integer := 0;
BEGIN
  IF NOT v_is_cron THEN
    IF NOT public.is_account_active() THEN
      RAISE EXCEPTION 'Account is disabled.';
    END IF;
    v_is_admin := public.is_admin();
    v_is_hod := public.is_hod();
    v_is_ttc := public.is_timetable_coordinator();
    IF NOT (v_is_admin OR v_is_hod OR v_is_ttc) THEN
      RAISE EXCEPTION 'Unauthorized: Only Admin, HOD, TTC, or scheduler may evaluate missed practical lectures.';
    END IF;
  END IF;

  IF EXTRACT(DOW FROM v_target_date) = 0 THEN
    RETURN 0;
  END IF;

  -- Never evaluate future dates
  IF v_target_date > v_now_ist::date THEN
    RETURN 0;
  END IF;

  v_weekday := trim(to_char(v_target_date, 'FMDay'));

  FOR v_slot IN
    SELECT
      t.id, t.faculty_id, t.branch_id, t.academic_level, t.branch, t.class_name,
      t.subject_name, t.start_time, t.end_time, c.name AS classroom_name
    FROM public.timetables t
    JOIN public.subjects s ON s.id = t.subject_id
    LEFT JOIN public.classrooms c ON c.id = t.classroom_id
    WHERE trim(coalesce(t.day_of_week, '')) = v_weekday
      AND upper(trim(coalesce(s.subject_type, ''))) = 'PRACTICAL'
      AND t.faculty_id IS NOT NULL
      AND t.end_time IS NOT NULL
      AND v_now_ist >= ((v_target_date + t.end_time) + make_interval(mins => v_grace))
      AND (
        v_is_cron OR v_is_admin OR v_is_ttc
        OR (v_is_hod AND public.hod_matches_branch_scope(t.branch, t.branch_id, t.academic_level))
      )
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('prac_def|' || v_slot.id::text || '|' || v_target_date::text, 0)
    );

    -- Skip if explicit valid completion record exists
    IF EXISTS (
      SELECT 1 FROM public.practical_lecture_completions plc
      WHERE plc.timetable_id = v_slot.id
        AND plc.scheduled_date = v_target_date
    ) THEN
      CONTINUE;
    END IF;

    -- Skip if defaulter already recorded (strictly idempotent)
    IF EXISTS (
      SELECT 1 FROM public.practical_compliance_defaulters pcd
      WHERE pcd.timetable_id = v_slot.id
        AND pcd.scheduled_date = v_target_date
    ) THEN
      CONTINUE;
    END IF;

    -- Only ACCEPTED adjustment transfers responsibility (PENDING/ACTIVE/REJECTED/CANCELLED do NOT)
    SELECT * INTO v_adj
    FROM public.faculty_adjustments fa
    WHERE fa.timetable_id = v_slot.id
      AND fa.adjustment_date = v_target_date
      AND fa.status = 'ACCEPTED'
    LIMIT 1;
    v_has_accepted := FOUND;
    v_resp_id := CASE WHEN v_has_accepted THEN v_adj.replacement_faculty_id ELSE v_slot.faculty_id END;

    INSERT INTO public.practical_compliance_defaulters (
      timetable_id, scheduled_date, start_time, end_time,
      responsible_faculty_id, original_faculty_id, adjustment_id,
      branch_id, academic_level, branch, class_name, subject_name, classroom_name,
      defaulter_status, reason_status
    ) VALUES (
      v_slot.id, v_target_date, v_slot.start_time, v_slot.end_time,
      v_resp_id, v_slot.faculty_id,
      CASE WHEN v_has_accepted THEN v_adj.id ELSE NULL END,
      v_slot.branch_id, v_slot.academic_level, v_slot.branch, v_slot.class_name,
      v_slot.subject_name, v_slot.classroom_name,
      'DEFAULTER', 'REASON_PENDING'
    )
    ON CONFLICT (timetable_id, scheduled_date) DO NOTHING
    RETURNING id INTO v_ins_id;

    IF v_ins_id IS NOT NULL THEN
      v_created := v_created + 1;
    END IF;
  END LOOP;

  RETURN v_created;
END;
$$;
REVOKE ALL ON FUNCTION public.evaluate_missed_practical_lectures(date, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.evaluate_missed_practical_lectures(date, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_defaulter_reason(
  p_defaulter_id uuid,
  p_reason text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fac_id uuid;
  v_clean_reason text := NULLIF(left(trim(coalesce(p_reason, '')), 1000), '');
  v_def public.practical_compliance_defaulters%rowtype;
  v_fac_name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: Faculty authentication required.';
  END IF;

  IF v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'A non-empty reason is mandatory.';
  END IF;

  v_fac_id := public.current_faculty_id();
  IF v_fac_id IS NULL THEN
    RAISE EXCEPTION 'Faculty profile not found.';
  END IF;

  SELECT * INTO v_def
  FROM public.practical_compliance_defaulters
  WHERE id = p_defaulter_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Defaulter record not found.';
  END IF;

  IF v_def.responsible_faculty_id <> v_fac_id THEN
    RAISE EXCEPTION 'Unauthorized: You can submit a reason only for your own defaulter records.';
  END IF;

  IF v_def.reason_status = 'REVIEWED_BY_HOD' THEN
    RAISE EXCEPTION 'This defaulter reason has already been reviewed by HOD and cannot be edited.';
  END IF;

  UPDATE public.practical_compliance_defaulters
  SET reason = v_clean_reason,
      reason_status = 'REASON_SUBMITTED',
      reason_submitted_at = timezone('utc'::text, now())
  WHERE id = p_defaulter_id;

  SELECT name INTO v_fac_name FROM public.faculty WHERE id = v_fac_id;

  PERFORM public.notify_branch_hods_and_ttc(
    v_def.branch_id, v_def.academic_level, v_def.branch, false, auth.uid(),
    'DEFAULTER_REASON_SUBMITTED',
    format('Defaulter Reason Submitted: %s (%s)', v_def.subject_name, v_def.scheduled_date),
    format('%s submitted a reason for missed practical %s %s (%s–%s).',
      coalesce(v_fac_name, 'Faculty'), v_def.branch, v_def.class_name,
      left(v_def.start_time::text, 5), left(v_def.end_time::text, 5)
    ),
    'practical_compliance_defaulter', p_defaulter_id, '/hod/adjustments', '/timetable-coordinator/adjustments'
  );

  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.submit_defaulter_reason(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_defaulter_reason(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_defaulter_reason(
  p_defaulter_id uuid,
  p_note text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_def public.practical_compliance_defaulters%rowtype;
  v_clean_note text := NULLIF(left(trim(coalesce(p_note, '')), 500), '');
  v_fac_uid uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_account_active() OR NOT public.is_hod() THEN
    RAISE EXCEPTION 'Unauthorized: Only HOD can review defaulter reasons.';
  END IF;

  SELECT * INTO v_def
  FROM public.practical_compliance_defaulters
  WHERE id = p_defaulter_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Defaulter record not found.';
  END IF;

  IF NOT public.hod_matches_branch_scope(v_def.branch, v_def.branch_id, v_def.academic_level) THEN
    RAISE EXCEPTION 'Unauthorized: HOD can review defaulters only within their assigned branch.';
  END IF;

  IF v_def.reason_status <> 'REASON_SUBMITTED' THEN
    RAISE EXCEPTION 'Cannot review: current status is %. Faculty must submit a reason first.', v_def.reason_status;
  END IF;

  UPDATE public.practical_compliance_defaulters
  SET reason_status = 'REVIEWED_BY_HOD',
      hod_review_note = v_clean_note,
      reviewed_by = auth.uid(),
      reviewed_at = timezone('utc'::text, now())
  WHERE id = p_defaulter_id;

  v_fac_uid := public.resolve_faculty_profile_id(v_def.responsible_faculty_id);
  PERFORM public.enqueue_notification(
    v_fac_uid,
    'DEFAULTER_REASON_REVIEWED',
    format('Defaulter Reason Reviewed: %s (%s)', v_def.subject_name, v_def.scheduled_date),
    format('HOD reviewed your reason for missed practical %s %s (%s–%s).%s',
      v_def.branch, v_def.class_name,
      left(v_def.start_time::text, 5), left(v_def.end_time::text, 5),
      CASE WHEN v_clean_note IS NOT NULL THEN format(' Note: %s', v_clean_note) ELSE '' END
    ),
    'practical_compliance_defaulter', p_defaulter_id, '/faculty'
  );

  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.review_defaulter_reason(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_defaulter_reason(uuid, text) TO authenticated;

-- ============================================================================
-- LEGACY DATA INSPECTION & OPTIONAL SCHEDULER NOTES (MANUAL ONLY — NOT EXECUTED)
-- ============================================================================
-- 1. Inspect existing 042 rows BEFORE any manual status conversion decision:
--    SELECT status, count(*) FROM public.faculty_adjustments GROUP BY status;
--    -- Do NOT auto-convert legacy 'ACTIVE' rows to 'ACCEPTED' without verifying consent!
--
-- 2. Scheduler Recommendation (no pg_cron job enabled by this migration):
--    Option A (Supabase pg_cron after operator approval & enabling pg_cron):
--      SELECT cron.schedule(
--        'evaluate-missed-practicals-ist',
--        '*/15 * * * *',
--        $$SELECT public.evaluate_missed_practical_lectures(NULL, 30);$$
--      );
--    Option B (if pg_cron unavailable): scheduled Edge Function or HOD on-demand
--      "Run Compliance Check" button calling evaluate_missed_practical_lectures().
-- ============================================================================
