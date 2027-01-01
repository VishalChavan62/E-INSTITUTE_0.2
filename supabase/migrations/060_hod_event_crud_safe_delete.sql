-- ============================================================================
-- E-INSTITUTE: HOD FULL EVENT CRUD — SAFE DELETE RPC (AUDIT & EVIDENCE PRESERVING)
-- Migration: 060_hod_event_crud_safe_delete.sql
-- Date: 2027-01-01
-- Status: LOCAL ONLY — DO NOT EXECUTE ON PRODUCTION WITHOUT APPROVAL.
-- Prerequisites: Migrations 054, 056 applied (compatible with 057, 058, 059).
--
-- Features:
--   1. Adds public.hod_delete_event(p_activity_id uuid) for HODs to safely
--      delete events (Draft, Published, Completed, Cancelled, Archived) that
--      have ZERO student feedback responses or attendance records.
--   2. Preserves institutional evidence: blocks deletion whenever ANY row
--      exists in event_feedback_responses, event_feedback, or event_attendance.
--   3. Preserves append-only event_audit_logs: drops only the FK constraint
--      blocking deletion of empty events while keeping all historical audit rows
--      completely intact and appending an EVENT_DELETED snapshot row.
--   4. Keeps Admin read-only & Activity Coordinator blocked (HOD-only).
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.activities') IS NULL
     OR to_regclass('public.event_feedback_forms') IS NULL
     OR to_regclass('public.event_audit_logs') IS NULL
     OR to_regprocedure('public.hod_can_manage_event(uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'Prerequisite missing: apply migrations 054 and 056 before migration 060.';
  END IF;
END $$;

-- 1. Allow empty/test events to be deleted without mutating append-only audit rows
ALTER TABLE public.event_audit_logs
  DROP CONSTRAINT IF EXISTS event_audit_logs_activity_id_fkey;

-- 2. Permit safe DELETE inside transaction-local hod_delete_event() ONLY
--    (direct client DELETE on published/answered rows stays blocked)
CREATE OR REPLACE FUNCTION public.prevent_published_event_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.event_feedback_responses r WHERE r.activity_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.event_attendance a WHERE a.activity_id = OLD.id)
     OR EXISTS (SELECT 1 FROM public.event_feedback f WHERE f.activity_id = OLD.id) THEN
    RAISE EXCEPTION 'Historical preservation: events with student feedback or attendance cannot be deleted. Archive instead.';
  END IF;

  IF current_setting('app.hod_safe_event_delete', true) = 'on' THEN
    RETURN OLD;
  END IF;

  IF OLD.event_status IN ('Published','Completed','Cancelled','Archived')
     AND EXISTS (SELECT 1 FROM public.event_feedback_forms fm WHERE fm.activity_id = OLD.id) THEN
    RAISE EXCEPTION 'Historical preservation: use hod_delete_event() or archive this event.';
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_immutable_version_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_version_id uuid;
  v_status text;
  v_has_responses boolean;
BEGIN
  IF TG_TABLE_NAME = 'event_feedback_form_versions' THEN
    v_version_id := COALESCE(OLD.id, NEW.id);
    IF TG_OP = 'UPDATE'
       AND OLD.status = 'Published'
       AND NEW.status = 'Archived'
       AND NEW.version_no = OLD.version_no
       AND NEW.form_id = OLD.form_id THEN
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND OLD.status = 'Draft'
       AND NEW.status = 'Published'
       AND NEW.version_no = OLD.version_no
       AND NEW.form_id = OLD.form_id THEN
      RETURN NEW;
    END IF;
  ELSIF TG_TABLE_NAME = 'event_feedback_sections' THEN
    v_version_id := COALESCE(OLD.version_id, NEW.version_id);
  ELSIF TG_TABLE_NAME = 'event_feedback_questions' THEN
    SELECT s.version_id INTO v_version_id
    FROM public.event_feedback_sections s
    WHERE s.id = COALESCE(OLD.section_id, NEW.section_id);
  ELSIF TG_TABLE_NAME = 'event_feedback_question_options' THEN
    SELECT s.version_id INTO v_version_id
    FROM public.event_feedback_questions q
    JOIN public.event_feedback_sections s ON s.id = q.section_id
    WHERE q.id = COALESCE(OLD.question_id, NEW.question_id);
  END IF;

  IF v_version_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT v.status INTO v_status
  FROM public.event_feedback_form_versions v
  WHERE v.id = v_version_id;

  SELECT EXISTS (
    SELECT 1 FROM public.event_feedback_responses r WHERE r.version_id = v_version_id
  ) INTO v_has_responses;

  IF TG_OP = 'DELETE'
     AND current_setting('app.hod_safe_event_delete', true) = 'on'
     AND NOT v_has_responses THEN
    RETURN OLD;
  END IF;

  IF v_status IN ('Published','Archived') OR v_has_responses THEN
    RAISE EXCEPTION 'Feedback form version is immutable once published or answered. Create a new draft version.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- 3. HOD-only safe event deletion RPC
CREATE OR REPLACE FUNCTION public.hod_delete_event(p_activity_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ev public.activities%rowtype;
  v_form_ids uuid[];
  v_ver_ids uuid[];
  v_sec_ids uuid[];
  v_q_ids uuid[];
BEGIN
  IF NOT (SELECT public.is_account_active()) THEN
    RAISE EXCEPTION 'Active account required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_ev FROM public.activities WHERE id = p_activity_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found.';
  END IF;
  IF NOT (SELECT public.is_hod()) OR NOT public.hod_can_manage_event(p_activity_id, true) THEN
    RAISE EXCEPTION 'Access denied: only the authorized branch HOD may delete this event.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM public.event_feedback_responses r WHERE r.activity_id = p_activity_id)
     OR EXISTS (SELECT 1 FROM public.event_attendance a WHERE a.activity_id = p_activity_id)
     OR EXISTS (SELECT 1 FROM public.event_feedback f WHERE f.activity_id = p_activity_id) THEN
    RAISE EXCEPTION 'Cannot delete event: student feedback or attendance already exists. Archive it instead.';
  END IF;

  PERFORM set_config('app.hod_safe_event_delete', 'on', true);

  SELECT array_agg(id) INTO v_form_ids
  FROM public.event_feedback_forms
  WHERE activity_id = p_activity_id;

  IF v_form_ids IS NOT NULL THEN
    UPDATE public.event_feedback_forms
    SET published_version_id = NULL
    WHERE id = ANY(v_form_ids);

    SELECT array_agg(id) INTO v_ver_ids
    FROM public.event_feedback_form_versions
    WHERE form_id = ANY(v_form_ids);

    IF v_ver_ids IS NOT NULL THEN
      SELECT array_agg(id) INTO v_sec_ids
      FROM public.event_feedback_sections
      WHERE version_id = ANY(v_ver_ids);

      IF v_sec_ids IS NOT NULL THEN
        SELECT array_agg(id) INTO v_q_ids
        FROM public.event_feedback_questions
        WHERE section_id = ANY(v_sec_ids);

        IF v_q_ids IS NOT NULL THEN
          DELETE FROM public.event_feedback_question_options WHERE question_id = ANY(v_q_ids);
        END IF;
        DELETE FROM public.event_feedback_questions WHERE section_id = ANY(v_sec_ids);
      END IF;
      DELETE FROM public.event_feedback_sections WHERE version_id = ANY(v_ver_ids);
      DELETE FROM public.event_feedback_form_versions WHERE id = ANY(v_ver_ids);
    END IF;
    DELETE FROM public.event_feedback_forms WHERE id = ANY(v_form_ids);
  END IF;

  DELETE FROM public.event_otp_attempts WHERE activity_id = p_activity_id;
  DELETE FROM public.event_attendance_otps WHERE activity_id = p_activity_id;
  DELETE FROM public.activities WHERE id = p_activity_id;

  PERFORM set_config('app.hod_safe_event_delete', 'off', true);

  PERFORM public.log_event_audit(
    p_activity_id, 'EVENT_DELETED', 'activities', p_activity_id,
    jsonb_build_object(
      'title', v_ev.title,
      'previous_status', v_ev.event_status,
      'branch_id', v_ev.branch_id,
      'academic_level', v_ev.academic_level
    )
  );

  RETURN jsonb_build_object('ok', true, 'deleted_id', p_activity_id);
END;
$$;

REVOKE ALL ON FUNCTION public.hod_delete_event(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hod_delete_event(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK SQL (Commented Reference Only)
-- 1. DROP FUNCTION IF EXISTS public.hod_delete_event(uuid);
-- 2. Restore prevent_published_event_delete & prevent_immutable_version_mutation
--    from 054_event_management_feedback_naac.sql.
-- 3. Re-add FK only if no deleted event audit rows remain.
-- 4. NOTIFY pgrst, 'reload schema';
-- ============================================================================
