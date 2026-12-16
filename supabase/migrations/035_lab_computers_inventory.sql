-- ============================================================================
-- E-INSTITUTE: LAB-WISE PC INVENTORY & INDEPENDENT STATUS MANAGEMENT
-- Migration: 035_lab_computers_inventory.sql
-- Purpose:
--   1. Add public.lab_computers to register individual workstations per lab
--      and track independent manual System Status (WORKING / NOT_WORKING),
--      Internet Status (AVAILABLE / NOT_AVAILABLE), and issue remarks.
--   2. Preserve and reuse existing public.labs & public.lab_assistant_allocations.
--   3. Enforce (lab_id, pc_number) uniqueness + case/space normalization and
--      server-authoritative created_by / updated_by / updated_at auditing.
--   4. Enforce strict RLS isolation for Lab Assistants (allocated labs only),
--      HODs (read-only within assigned Course Type + Branch), and Admins.
-- Idempotent & non-destructive. Zero existing RLS policies or tables altered.
-- ============================================================================

BEGIN;

-- 1. Lab Assistant assignment verification helper (matches active allocations)
CREATE OR REPLACE FUNCTION public.lab_assigned_to_current_assistant(p_lab_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_lab_id IS NOT NULL
    AND public.is_account_active()
    AND public.is_lab_assistant()
    AND EXISTS (
      SELECT 1
      FROM public.lab_assistant_allocations a
      WHERE a.lab_id = p_lab_id
        AND a.lab_assistant_id = auth.uid()
    );
$$;

REVOKE ALL ON FUNCTION public.lab_assigned_to_current_assistant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lab_assigned_to_current_assistant(uuid) TO authenticated;

-- 2. Dedicated Lab Computers / PC Inventory Table
CREATE TABLE IF NOT EXISTS public.lab_computers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lab_id uuid NOT NULL REFERENCES public.labs(id) ON DELETE CASCADE,
  pc_number text NOT NULL
    CHECK (char_length(trim(pc_number)) BETWEEN 1 AND 50),
  computer_name text
    CHECK (computer_name IS NULL OR char_length(trim(computer_name)) <= 100),
  asset_id text
    CHECK (asset_id IS NULL OR char_length(trim(asset_id)) <= 80),
  configuration text
    CHECK (configuration IS NULL OR char_length(trim(configuration)) <= 300),
  system_status text NOT NULL DEFAULT 'WORKING'
    CHECK (system_status IN ('WORKING', 'NOT_WORKING')),
  internet_status text NOT NULL DEFAULT 'AVAILABLE'
    CHECK (internet_status IN ('AVAILABLE', 'NOT_AVAILABLE')),
  remarks text
    CHECK (remarks IS NULL OR char_length(trim(remarks)) <= 500),
  status_source text NOT NULL DEFAULT 'MANUAL'
    CHECK (status_source IN ('MANUAL', 'TELEMETRY')),
  created_by uuid DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_by uuid DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_lab_computers_lab_pc UNIQUE (lab_id, pc_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_computers_lab_pc_ci
  ON public.lab_computers (lab_id, lower(trim(pc_number)));

CREATE INDEX IF NOT EXISTS idx_lab_computers_lab_status
  ON public.lab_computers (lab_id, system_status, internet_status);

CREATE INDEX IF NOT EXISTS idx_lab_computers_updated_at
  ON public.lab_computers (lab_id, updated_at DESC);

-- 3. Authoritative Normalization, Ownership & Audit Trigger
CREATE OR REPLACE FUNCTION public.trg_lab_computers_normalize_and_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc'::text, now());
BEGIN
  NEW.pc_number := regexp_replace(trim(coalesce(NEW.pc_number, '')), '\s+', ' ', 'g');
  IF NEW.pc_number = '' THEN
    RAISE EXCEPTION 'PC number is required.';
  END IF;

  NEW.computer_name := nullif(trim(coalesce(NEW.computer_name, '')), '');
  NEW.asset_id := nullif(trim(coalesce(NEW.asset_id, '')), '');
  NEW.configuration := nullif(trim(coalesce(NEW.configuration, '')), '');
  NEW.remarks := nullif(trim(coalesce(NEW.remarks, '')), '');
  NEW.system_status := upper(trim(coalesce(NEW.system_status, 'WORKING')));
  NEW.internet_status := upper(trim(coalesce(NEW.internet_status, 'AVAILABLE')));

  IF TG_OP = 'INSERT' THEN
    NEW.created_at := v_now;
    NEW.updated_at := v_now;
    IF v_uid IS NOT NULL THEN
      NEW.created_by := v_uid;
      NEW.updated_by := v_uid;
      NEW.status_source := 'MANUAL';
    END IF;
  ELSE
    IF v_uid IS NOT NULL AND NEW.lab_id IS DISTINCT FROM OLD.lab_id AND NOT public.is_admin() THEN
      RAISE EXCEPTION 'Moving a registered system to a different laboratory is restricted to Administrators.';
    END IF;
    NEW.created_at := OLD.created_at;
    NEW.created_by := OLD.created_by;
    NEW.updated_at := v_now;
    IF v_uid IS NOT NULL THEN
      NEW.updated_by := v_uid;
      NEW.status_source := 'MANUAL';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lab_computers_before_write ON public.lab_computers;
CREATE TRIGGER trg_lab_computers_before_write
  BEFORE INSERT OR UPDATE ON public.lab_computers
  FOR EACH ROW EXECUTE FUNCTION public.trg_lab_computers_normalize_and_audit();

-- 4. Permissions & Strict Row-Level Security
ALTER TABLE public.lab_computers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.lab_computers FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.lab_computers TO authenticated;
GRANT ALL ON public.lab_computers TO service_role;

DROP POLICY IF EXISTS "active_account_only_restrictive" ON public.lab_computers;
CREATE POLICY "active_account_only_restrictive" ON public.lab_computers
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_account_active())
  WITH CHECK (public.is_account_active());

DROP POLICY IF EXISTS "lab_computers_admin_all" ON public.lab_computers;
CREATE POLICY "lab_computers_admin_all" ON public.lab_computers
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "lab_computers_hod_select_branch" ON public.lab_computers;
CREATE POLICY "lab_computers_hod_select_branch" ON public.lab_computers
  FOR SELECT TO authenticated
  USING (
    public.is_hod()
    AND EXISTS (
      SELECT 1
      FROM public.labs l
      WHERE l.id = lab_computers.lab_id
        AND public.hod_matches_branch_scope(l.department, l.branch_id, l.academic_level)
    )
  );

DROP POLICY IF EXISTS "lab_computers_assistant_select" ON public.lab_computers;
CREATE POLICY "lab_computers_assistant_select" ON public.lab_computers
  FOR SELECT TO authenticated
  USING (public.lab_assigned_to_current_assistant(lab_id));

DROP POLICY IF EXISTS "lab_computers_assistant_insert" ON public.lab_computers;
CREATE POLICY "lab_computers_assistant_insert" ON public.lab_computers
  FOR INSERT TO authenticated
  WITH CHECK (public.lab_assigned_to_current_assistant(lab_id));

DROP POLICY IF EXISTS "lab_computers_assistant_update" ON public.lab_computers;
CREATE POLICY "lab_computers_assistant_update" ON public.lab_computers
  FOR UPDATE TO authenticated
  USING (public.lab_assigned_to_current_assistant(lab_id))
  WITH CHECK (public.lab_assigned_to_current_assistant(lab_id));

DROP POLICY IF EXISTS "lab_computers_assistant_delete" ON public.lab_computers;
CREATE POLICY "lab_computers_assistant_delete" ON public.lab_computers
  FOR DELETE TO authenticated
  USING (public.lab_assigned_to_current_assistant(lab_id));

NOTIFY pgrst, 'reload schema';

COMMIT;
