// src/lib/adminHelpers.ts
import { supabase } from './supabaseClient';
import { sanitizeErrorMessage } from './security';
import { createTimedResource } from './referenceCache';

export type AcademicLevel = 'DIPLOMA' | 'DEGREE';
export type AccountStatus = 'ACTIVE' | 'DISABLED';
export type BranchStatus = 'ACTIVE' | 'INACTIVE';

export interface PostgrestErrorLike {
  message?: string;
  code?: string;
}

export interface BranchRow {
  id: string;
  academic_level: AcademicLevel;
  branch_name: string;
  branch_code: string;
  description: string | null;
  status: BranchStatus;
  created_at: string;
  updated_at?: string;
}

export interface AdminProfileRow {
  id: string;
  email: string;
  role: string;
  account_status?: AccountStatus;
  must_change_password?: boolean;
  disabled_at?: string | null;
  last_login_at?: string | null;
  created_at?: string | null;
}

export interface AdminHodRow {
  id: string;
  user_id?: string | null;
  name: string;
  email: string;
  department: string | null;
  employee_id?: string | null;
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
  account_status?: AccountStatus;
  status_updated_at?: string | null;
  created_at?: string | null;
}

export interface AdminFacultyRow {
  id: string;
  name: string;
  email: string;
  department: string | null;
  employee_id?: string | null;
  designation?: string | null;
  account_status?: 'ACTIVE' | 'INACTIVE';
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
  created_at?: string | null;
}

export interface AdminFacultyBranchRow {
  id: string;
  faculty_id: string;
  branch_id: string;
  academic_level: AcademicLevel;
  department: string;
  is_primary: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  created_at?: string | null;
  updated_at?: string | null;
}

export interface AdminStudentRow {
  id: string;
  roll_no: string;
  name: string;
  email: string | null;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  attendance_percentage: number;
  is_defaulter: boolean;
  status?: 'ACTIVE' | 'INACTIVE';
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
  student_code?: string | null;
  user_id?: string | null;
  credential_issued_at?: string | null;
  recovery_version?: number;
  created_at?: string | null;
}

export interface AdminSubjectAllocationRow {
  id: string;
  faculty_id: string;
  subject_name: string;
  subject_code: string | null;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
  status?: string;
}

export interface AdminTimetableRow {
  id: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  faculty_id: string | null;
  classroom_id: string | null;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
}

export interface AdminTheorySessionRow {
  id: string;
  faculty_id: string;
  subject_name: string;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  lecture_date: string;
  start_time: string;
  end_time: string;
  session_status?: 'SCHEDULED' | 'CONDUCTED' | 'CANCELLED';
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
}

export interface AdminTheoryRecordRow {
  session_id: string;
  student_id: string;
  status: 'PRESENT' | 'ABSENT';
}

export interface AdminPracticalRow {
  id: string;
  faculty_id: string;
  title: string;
  subject_name: string;
  year: string;
  branch: string;
  semester: string;
  class_name: string;
  practical_date: string;
  practical_time: string;
  max_marks: number;
  session_status?: 'SCHEDULED' | 'CONDUCTED' | 'CANCELLED';
  academic_level?: AcademicLevel | null;
  branch_id?: string | null;
}

export interface AdminPracticalAttendanceRow {
  practical_id: string;
  student_id: string;
  status: 'PRESENT' | 'ABSENT';
}

export interface AdminHodAssignmentRow {
  id: string;
  hod_id: string;
  branch_id: string;
  is_current: boolean;
  assigned_by: string | null;
  assigned_at: string;
  unassigned_by: string | null;
  unassigned_at: string | null;
  notes: string | null;
}

export interface AdminHodAuditRow {
  id: string;
  hod_id: string | null;
  action: string;
  branch_id: string | null;
  actor_id: string | null;
  actor_email: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export const STANDARD_BRANCH_CATALOG: {
  academic_level: AcademicLevel;
  branch_name: string;
  branch_code: string;
}[] = [
  { academic_level: 'DIPLOMA', branch_name: 'Computer', branch_code: 'DIP-COMP' },
  { academic_level: 'DIPLOMA', branch_name: 'IF', branch_code: 'DIP-IF' },
  { academic_level: 'DIPLOMA', branch_name: 'AIML', branch_code: 'DIP-AIML' },
  { academic_level: 'DIPLOMA', branch_name: 'Civil', branch_code: 'DIP-CIVIL' },
  { academic_level: 'DIPLOMA', branch_name: 'Mechanical', branch_code: 'DIP-MECH' },
  { academic_level: 'DIPLOMA', branch_name: 'DESH', branch_code: 'DIP-DESH' },
  { academic_level: 'DEGREE', branch_name: 'Computer', branch_code: 'DEG-COMP' },
  { academic_level: 'DEGREE', branch_name: 'AIML', branch_code: 'DEG-AIML' },
  { academic_level: 'DEGREE', branch_name: 'CS-IOT', branch_code: 'DEG-CSIOT' },
  { academic_level: 'DEGREE', branch_name: 'Mechanical', branch_code: 'DEG-MECH' },
  { academic_level: 'DEGREE', branch_name: 'Civil', branch_code: 'DEG-CIVIL' },
  { academic_level: 'DEGREE', branch_name: 'EXTC', branch_code: 'DEG-EXTC' },
];

export function normKey(v?: string | null): string {
  return (v ?? '').trim().toLowerCase();
}

export function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCurrentHHMM(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export function isMissingRelationError(err: PostgrestErrorLike | null): boolean {
  if (!err) return false;
  const msg = (err.message ?? '').toLowerCase();
  return err.code === '42P01' || err.code === 'PGRST205' || msg.includes('does not exist') || msg.includes('schema cache');
}

export function isMissingColumnError(err: PostgrestErrorLike | null): boolean {
  if (!err) return false;
  const msg = (err.message ?? '').toLowerCase();
  return err.code === '42703' || (msg.includes('column') && msg.includes('does not exist'));
}

/**
 * Returns true when PostgREST reports a missing PostgreSQL RPC function (e.g., pending SQL migration).
 */
export function isRpcMissingError(err: PostgrestErrorLike | null, fnName: string): boolean {
  if (!err) return false;
  const msg = String(err.message ?? '').toLowerCase();
  return (
    err.code === 'PGRST202' ||
    msg.includes(fnName.toLowerCase()) ||
    msg.includes('could not find the function')
  );
}

export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: PostgrestErrorLike | null }>,
  pageSize = 1000
): Promise<{ data: T[]; error: PostgrestErrorLike | null }> {
  const rows: T[] = [];
  let from = 0;
  while (true) {
    const to = from + pageSize - 1;
    const res = await fetchPage(from, to);
    if (res.error) return { data: rows, error: res.error };
    const batch = (res.data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }
  return { data: rows, error: null };
}

export async function fetchByIdsChunked<T>(
  ids: string[],
  fetchChunkPage: (chunk: string[], from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: PostgrestErrorLike | null }>,
  chunkSize = 60,
  concurrency = 4
): Promise<{ data: T[]; error: PostgrestErrorLike | null }> {
  if (ids.length === 0) return { data: [], error: null };
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    chunks.push(ids.slice(i, i + chunkSize));
  }
  const results = new Array<T[]>(chunks.length);
  let nextIdx = 0;
  let firstError: PostgrestErrorLike | null = null;
  const workerCount = Math.min(Math.max(1, concurrency), chunks.length);

  const worker = async () => {
    while (true) {
      if (firstError) return;
      const idx = nextIdx++;
      if (idx >= chunks.length) return;
      const res = await fetchAllPages<T>((from, to) => fetchChunkPage(chunks[idx], from, to));
      if (res.error) {
        if (!firstError) firstError = res.error;
        results[idx] = res.data;
        return;
      }
      results[idx] = res.data;
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  const rows: T[] = [];
  for (const part of results) {
    if (part && part.length > 0) rows.push(...part);
  }
  return { data: rows, error: firstError };
}

const branchesCache = createTimedResource<{
  data: BranchRow[];
  migrationPending: boolean;
  error: string | null;
}>(5 * 60 * 1000);

export function invalidateBranchesCache(): void {
  branchesCache.invalidate();
}

export async function fetchBranchesSafe(forceRefresh = false): Promise<{
  data: BranchRow[];
  migrationPending: boolean;
  error: string | null;
}> {
  return branchesCache.get(
    async () => {
      const res = await fetchAllPages<BranchRow>((from, to) =>
        supabase
          .from('branches')
          .select('id,academic_level,branch_name,branch_code,description,status,created_at,updated_at')
          .order('academic_level')
          .order('branch_name')
          .range(from, to)
      );
      if (isMissingRelationError(res.error)) {
        return { data: [], migrationPending: true, error: null };
      }
      if (res.error) {
        return {
          data: [],
          migrationPending: false,
          error: sanitizeErrorMessage(res.error, 'Unable to load branch master list.'),
        };
      }
      return { data: res.data, migrationPending: false, error: null };
    },
    {
      force: forceRefresh,
      swr: true,
      shouldCache: (val) => !val.error && !val.migrationPending,
    }
  );
}

export async function fetchHodsSafe(): Promise<{ data: AdminHodRow[]; error: string | null }> {
  const extRes = await fetchAllPages<AdminHodRow>((from, to) =>
    supabase
      .from('hods')
      .select('id,user_id,name,email,department,employee_id,academic_level,branch_id,account_status,status_updated_at,created_at')
      .order('name')
      .order('id')
      .range(from, to)
  );
  if (!extRes.error) return { data: extRes.data, error: null };
  if (isMissingColumnError(extRes.error)) {
    const fbRes = await fetchAllPages<AdminHodRow>((from, to) =>
      supabase.from('hods').select('id,name,email,department,created_at').order('name').order('id').range(from, to)
    );
    return {
      data: fbRes.data.map((h) => ({ ...h, account_status: 'ACTIVE' })),
      error: fbRes.error ? sanitizeErrorMessage(fbRes.error, 'Unable to load HOD records.') : null,
    };
  }
  return { data: [], error: sanitizeErrorMessage(extRes.error, 'Unable to load HOD records.') };
}

export async function fetchProfilesSafe(): Promise<{ data: AdminProfileRow[]; error: string | null }> {
  const extRes = await fetchAllPages<AdminProfileRow>((from, to) =>
    supabase
      .from('profiles')
      .select('id,email,role,account_status,must_change_password,disabled_at,last_login_at,created_at')
      .order('email')
      .order('id')
      .range(from, to)
  );
  if (!extRes.error) return { data: extRes.data, error: null };
  if (isMissingColumnError(extRes.error)) {
    const fbRes = await fetchAllPages<AdminProfileRow>((from, to) =>
      supabase.from('profiles').select('id,email,role,created_at').order('email').order('id').range(from, to)
    );
    return {
      data: fbRes.data.map((p) => ({ ...p, account_status: 'ACTIVE' })),
      error: fbRes.error ? sanitizeErrorMessage(fbRes.error, 'Unable to load user profiles.') : null,
    };
  }
  return { data: [], error: sanitizeErrorMessage(extRes.error, 'Unable to load user profiles.') };
}

export async function fetchFacultySafe(): Promise<{ data: AdminFacultyRow[]; error: string | null }> {
  const extRes = await fetchAllPages<AdminFacultyRow>((from, to) =>
    supabase
      .from('faculty')
      .select('id,name,email,department,employee_id,designation,account_status,academic_level,branch_id,created_at')
      .order('name')
      .order('id')
      .range(from, to)
  );
  if (!extRes.error) return { data: extRes.data, error: null };
  if (isMissingColumnError(extRes.error)) {
    const fbRes = await fetchAllPages<AdminFacultyRow>((from, to) =>
      supabase.from('faculty').select('id,name,email,department,created_at').order('name').order('id').range(from, to)
    );
    return {
      data: fbRes.data.map((f) => ({ ...f, account_status: 'ACTIVE' })),
      error: fbRes.error ? sanitizeErrorMessage(fbRes.error, 'Unable to load faculty records.') : null,
    };
  }
  return { data: [], error: sanitizeErrorMessage(extRes.error, 'Unable to load faculty records.') };
}

export async function fetchFacultyBranchesSafe(options?: {
  facultyId?: string;
  branchId?: string;
  includeInactive?: boolean;
}): Promise<{ data: AdminFacultyBranchRow[]; migrationPending: boolean; error: string | null }> {
  const res = await fetchAllPages<AdminFacultyBranchRow>((from, to) => {
    let q = supabase
      .from('faculty_branches')
      .select('id,faculty_id,branch_id,academic_level,department,is_primary,status,created_at,updated_at')
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: true })
      .order('id')
      .range(from, to);
    if (options?.facultyId) q = q.eq('faculty_id', options.facultyId);
    if (options?.branchId) q = q.eq('branch_id', options.branchId);
    if (!options?.includeInactive) q = q.eq('status', 'ACTIVE');
    return q;
  });

  if (isMissingRelationError(res.error)) {
    return { data: [], migrationPending: true, error: null };
  }
  if (res.error) {
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(res.error, 'Unable to load faculty branch assignments.'),
    };
  }
  return { data: res.data, migrationPending: false, error: null };
}

/**
 * Maps every faculty_id -> unique active BranchRow[] (primary branch first), falling back to
 * legacy scalar faculty.branch_id / department when `faculty_branches` has not yet populated a row.
 */
export function buildFacultyBranchAssignmentsMap(
  facultyList: AdminFacultyRow[],
  facultyBranches: AdminFacultyBranchRow[],
  branches: BranchRow[]
): Map<string, BranchRow[]> {
  const byBranchId = new Map<string, BranchRow>(branches.map((b) => [b.id, b]));
  const result = new Map<string, BranchRow[]>();

  const toSyntheticBranch = (row: AdminFacultyBranchRow): BranchRow => ({
    id: row.branch_id,
    academic_level: row.academic_level,
    branch_name: row.department,
    branch_code: '',
    description: null,
    status: 'ACTIVE',
    created_at: row.created_at ?? '',
  });

  const rowsByFac = new Map<string, AdminFacultyBranchRow[]>();
  for (const fb of facultyBranches) {
    if (String(fb.status ?? 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
    const arr = rowsByFac.get(fb.faculty_id) ?? [];
    arr.push(fb);
    rowsByFac.set(fb.faculty_id, arr);
  }

  for (const f of facultyList) {
    const entries = [...(rowsByFac.get(f.id) ?? [])].sort(
      (a, b) => Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary))
    );
    const assigned: BranchRow[] = [];
    const seen = new Set<string>();

    for (const fb of entries) {
      const resolved = byBranchId.get(fb.branch_id) ?? toSyntheticBranch(fb);
      if (!seen.has(resolved.id)) {
        seen.add(resolved.id);
        assigned.push(resolved);
      }
    }

    const legacyPrimary = resolveRecordBranch(
      {
        branch_id: f.branch_id ?? null,
        academic_level: f.academic_level ?? null,
        branchName: f.department ?? null,
      },
      branches
    );
    if (assigned.length === 0 && legacyPrimary) {
      assigned.push(legacyPrimary);
    }

    result.set(f.id, assigned);
  }

  return result;
}

export function facultyMatchesBranch(
  fac: AdminFacultyRow,
  targetBranch: BranchRow,
  assignmentMap: Map<string, BranchRow[]>,
  branches: BranchRow[]
): boolean {
  const assigned = assignmentMap.get(fac.id) ?? [];
  if (assigned.some((b) => b.id === targetBranch.id)) return true;
  return isSameCourseBranch(
    { branch_id: fac.branch_id, academic_level: fac.academic_level, branchName: fac.department },
    { branch_id: targetBranch.id, academic_level: targetBranch.academic_level, branchName: targetBranch.branch_name },
    branches
  );
}

export async function assignFacultyBranches(params: {
  facultyId: string;
  branchIds: string[];
  primaryBranchId?: string | null;
  branches: BranchRow[];
}): Promise<{ ok: boolean; error?: string }> {
  const uniqueIds = Array.from(new Set(params.branchIds.map((x) => x.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { ok: false, error: 'Select at least one active branch for this Faculty member.' };
  }

  const chosenPrimaryId =
    params.primaryBranchId && uniqueIds.includes(params.primaryBranchId)
      ? params.primaryBranchId
      : uniqueIds[0];

  const { error: rpcErr } = await supabase.rpc('admin_assign_faculty_branches', {
    p_faculty_id: params.facultyId,
    p_branch_ids: uniqueIds,
    p_primary_branch_id: chosenPrimaryId,
  });

  if (!rpcErr) {
    return { ok: true };
  }

  if (!isRpcMissingError(rpcErr, 'admin_assign_faculty_branches') && !isMissingRelationError(rpcErr)) {
    return {
      ok: false,
      error: sanitizeErrorMessage(rpcErr, 'Unable to update Faculty branch assignments.'),
    };
  }

  // Fallback before migration 033 is run: single-branch update on scalar columns works cleanly
  if (uniqueIds.length === 1) {
    const singleBranch = params.branches.find((b) => b.id === uniqueIds[0]);
    if (singleBranch) {
      const { error: updErr } = await supabase
        .from('faculty')
        .update({
          department: singleBranch.branch_name,
          branch_id: singleBranch.id,
          academic_level: singleBranch.academic_level,
        })
        .eq('id', params.facultyId);
      if (!updErr) return { ok: true };
      return { ok: false, error: sanitizeErrorMessage(updErr, 'Failed to update primary faculty branch.') };
    }
  }

  return {
    ok: false,
    error:
      'Multi-branch Faculty assignment requires applying supabase/migrations/033_faculty_multi_branch.sql in the Supabase SQL Editor first.',
  };
}

export async function fetchStudentsSafe(): Promise<{ data: AdminStudentRow[]; error: string | null }> {
  const withAuthCols = await fetchAllPages<AdminStudentRow>((from, to) =>
    supabase
      .from('students')
      .select(
        'id,roll_no,name,email,year,branch,semester,class_name,attendance_percentage,is_defaulter,status,academic_level,branch_id,student_code,user_id,credential_issued_at,recovery_version,created_at'
      )
      .order('roll_no')
      .order('id')
      .range(from, to)
  );
  if (!withAuthCols.error) return { data: withAuthCols.data, error: null };

  if (isMissingColumnError(withAuthCols.error)) {
    const extRes = await fetchAllPages<AdminStudentRow>((from, to) =>
      supabase
        .from('students')
        .select(
          'id,roll_no,name,email,year,branch,semester,class_name,attendance_percentage,is_defaulter,status,academic_level,branch_id,created_at'
        )
        .order('roll_no')
        .order('id')
        .range(from, to)
    );
    if (!extRes.error) return { data: extRes.data, error: null };
    if (isMissingColumnError(extRes.error)) {
      const fbRes = await fetchAllPages<AdminStudentRow>((from, to) =>
        supabase
          .from('students')
          .select('id,roll_no,name,email,year,branch,semester,class_name,attendance_percentage,is_defaulter,created_at')
          .order('roll_no')
          .order('id')
          .range(from, to)
      );
      return {
        data: fbRes.data.map((s) => ({ ...s, status: 'ACTIVE' })),
        error: fbRes.error ? sanitizeErrorMessage(fbRes.error, 'Unable to load student records.') : null,
      };
    }
    return { data: [], error: sanitizeErrorMessage(extRes.error, 'Unable to load student records.') };
  }
  return { data: [], error: sanitizeErrorMessage(withAuthCols.error, 'Unable to load student records.') };
}

const campusSettingsCache = createTimedResource<{
  campusName: string;
  attendanceThreshold: number;
}>(5 * 60 * 1000);

export function invalidateInstituteNameCache(): void {
  campusSettingsCache.invalidate();
}

export async function fetchCampusSettingsSafe(
  forceRefresh = false
): Promise<{ campusName: string; attendanceThreshold: number }> {
  let loadSucceeded = false;
  return campusSettingsCache.get(
    async () => {
      const { data, error } = await supabase
        .from('campus_settings')
        .select('campus_name,attendance_threshold')
        .limit(1)
        .maybeSingle();
      if (!error) loadSucceeded = true;
      const row = !error && data ? (data as { campus_name?: unknown; attendance_threshold?: unknown }) : null;
      const campusName = String(row?.campus_name ?? '').trim() || 'E-Institute';
      const rawThresh = Number(row?.attendance_threshold);
      const attendanceThreshold =
        Number.isFinite(rawThresh) && rawThresh > 0 && rawThresh <= 100 ? rawThresh : 75;
      return { campusName, attendanceThreshold };
    },
    { force: forceRefresh, swr: true, shouldCache: () => loadSucceeded }
  );
}

export async function fetchInstituteName(forceRefresh = false): Promise<string> {
  const cfg = await fetchCampusSettingsSafe(forceRefresh);
  return cfg.campusName;
}

interface BranchIndex {
  byId: Map<string, BranchRow>;
  byLevelName: Map<string, BranchRow>;
  uniqueByName: Map<string, BranchRow | null>;
}

const branchIndexCache = new WeakMap<BranchRow[], BranchIndex>();

function getBranchIndex(branches: BranchRow[]): BranchIndex {
  let idx = branchIndexCache.get(branches);
  if (idx) return idx;

  const byId = new Map<string, BranchRow>();
  const byLevelName = new Map<string, BranchRow>();
  const uniqueByName = new Map<string, BranchRow | null>();

  for (const b of branches) {
    byId.set(b.id, b);
    const nKey = normKey(b.branch_name);
    if (!nKey) continue;
    byLevelName.set(`${b.academic_level}::${nKey}`, b);
    uniqueByName.set(nKey, uniqueByName.has(nKey) ? null : b);
  }

  idx = { byId, byLevelName, uniqueByName };
  branchIndexCache.set(branches, idx);
  return idx;
}

/**
 * Resolves a record (`student`, `faculty`, `hod`, `session`, `timetable`) to its unambiguous
 * BranchRow in O(1) via cached WeakMap index so shared names never double-count.
 */
export function resolveRecordBranch(
  record: { branch_id?: string | null; academic_level?: string | null; branchName?: string | null },
  branches: BranchRow[]
): BranchRow | null {
  const idx = getBranchIndex(branches);
  if (record.branch_id) {
    const direct = idx.byId.get(record.branch_id);
    if (direct) return direct;
  }

  const nameKey = normKey(record.branchName);
  if (!nameKey) return null;

  const level = record.academic_level?.trim().toUpperCase();
  if (level === 'DIPLOMA' || level === 'DEGREE') {
    return idx.byLevelName.get(`${level}::${nameKey}`) ?? null;
  }

  // Only match by name alone when unambiguous AND NOT bare 'desh' (prevents DESH Group -> DIP-DESH collision).
  if (nameKey === 'desh') return null;
  return idx.uniqueByName.get(nameKey) ?? null;
}

/** Infers known academic level cleanly from branch match or unambiguous name without guessing shared names. */
export function inferAcademicLevel(
  record: { branch_id?: string | null; academic_level?: string | null; branchName?: string | null },
  branches: BranchRow[]
): AcademicLevel | 'UNASSIGNED' {
  const explicit = record.academic_level?.trim().toUpperCase();
  if (explicit === 'DIPLOMA' || explicit === 'DEGREE') return explicit;

  const matched = resolveRecordBranch(record, branches);
  if (matched) return matched.academic_level;

  return 'UNASSIGNED';
}

export function getBranchesForLevel(
  branches: BranchRow[],
  level: AcademicLevel | 'ALL' | '',
  options?: { includeInactive?: boolean }
): BranchRow[] {
  const includeInactive = options?.includeInactive ?? false;
  return branches.filter((b) => {
    if (!includeInactive && b.status !== 'ACTIVE') return false;
    if (level === 'DIPLOMA' || level === 'DEGREE') return b.academic_level === level;
    return true;
  });
}

export function formatBranchLabel(branch: Pick<BranchRow, 'academic_level' | 'branch_name' | 'branch_code'>, withLevel = false): string {
  const core = branch.branch_code ? `${branch.branch_name} (${branch.branch_code})` : branch.branch_name;
  return withLevel ? `${branch.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree'} · ${core}` : core;
}

/** Strict comparison preventing Diploma Computer from matching Degree Computer when course context exists. */
export function isSameCourseBranch(
  a: { branch_id?: string | null; academic_level?: string | null; branchName?: string | null },
  b: { branch_id?: string | null; academic_level?: string | null; branchName?: string | null },
  branches: BranchRow[]
): boolean {
  const resA = resolveRecordBranch(a, branches);
  const resB = resolveRecordBranch(b, branches);
  if (resA && resB) return resA.id === resB.id;

  const lvlA = a.academic_level?.trim().toUpperCase();
  const lvlB = b.academic_level?.trim().toUpperCase();
  const hasLvlA = lvlA === 'DIPLOMA' || lvlA === 'DEGREE';
  const hasLvlB = lvlB === 'DIPLOMA' || lvlB === 'DEGREE';
  if (hasLvlA && hasLvlB && lvlA !== lvlB) {
    return false;
  }
  if (resA && hasLvlB && resA.academic_level !== lvlB) return false;
  if (resB && hasLvlA && resB.academic_level !== lvlA) return false;
  if (!resA && !resB && (hasLvlA !== hasLvlB)) return false;

  const nameA = normKey(a.branchName ?? resA?.branch_name);
  const nameB = normKey(b.branchName ?? resB?.branch_name);
  return Boolean(nameA && nameB && nameA === nameB);
}

export function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export type KeysetResourceKind =
  | 'theory_sessions'
  | 'practicals'
  | 'attendance_corrections'
  | 'practical_attendance';

export interface KeysetCursor {
  cursor_date: string;
  cursor_id: string;
}

export interface KeysetPageResult<T> {
  items: T[];
  hasMore: boolean;
  nextCursor: KeysetCursor | null;
  rpcMissing: boolean;
  error: PostgrestErrorLike | null;
}

/** Checks whether an error indicates an un-applied Postgres RPC function (PGRST202 / 42883). */
export function isMissingRpcError(err: PostgrestErrorLike | null | undefined, fnName?: string): boolean {
  if (!err) return false;
  const code = String(err.code ?? '').trim().toUpperCase();
  const msg = String(err.message ?? '').toLowerCase();
  if (code === 'PGRST202' || code === '42883') return true;
  if (fnName && msg.includes(fnName.toLowerCase()) && (msg.includes('not found') || msg.includes('does not exist'))) {
    return true;
  }
  return false;
}

/**
 * Keyset cursor pagination helper backed by public.get_sessions_keyset_page (migration 038).
 * Reports `rpcMissing: true` when 038 has not been applied so pages fall back cleanly.
 */
export async function fetchKeysetPage<T>(params: {
  kind: KeysetResourceKind;
  limit?: number;
  cursor?: KeysetCursor | null;
  branchId?: string | null;
  academicLevel?: AcademicLevel | null;
  semester?: string | null;
  status?: string | null;
  search?: string | null;
}): Promise<KeysetPageResult<T>> {
  const { data, error } = await supabase.rpc('get_sessions_keyset_page', {
    p_kind: params.kind,
    p_limit: params.limit ?? 50,
    p_cursor_date: params.cursor?.cursor_date ?? null,
    p_cursor_id: params.cursor?.cursor_id ?? null,
    p_branch_id: params.branchId ?? null,
    p_academic_level: params.academicLevel ?? null,
    p_semester: params.semester ?? null,
    p_status: params.status ?? null,
    p_search: params.search ?? null,
  });

  if (error) {
    return {
      items: [],
      hasMore: false,
      nextCursor: null,
      rpcMissing: isMissingRpcError(error, 'get_sessions_keyset_page'),
      error,
    };
  }

  const payload = (data ?? {}) as {
    items?: T[];
    has_more?: boolean;
    next_cursor?: KeysetCursor | null;
  };
  return {
    items: Array.isArray(payload.items) ? payload.items : [],
    hasMore: Boolean(payload.has_more),
    nextCursor: payload.next_cursor ?? null,
    rpcMissing: false,
    error: null,
  };
}
