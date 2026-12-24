// src/lib/subjectHelpers.ts
import { supabase } from './supabaseClient';
import {
  AcademicLevel,
  BranchRow,
  fetchAllPages,
  isMissingColumnError,
  isSameCourseBranch,
  normKey,
  resolveRecordBranch,
} from './adminHelpers';
import { sanitizeErrorMessage } from './security';
import {
  isSemesterValidForCourse,
  matchesSemesterFilter,
  matchesYearFilter,
  normalizeAcademicYear,
  normalizeSemesterValue,
} from './semesterHelpers';

export type SubjectType = 'THEORY' | 'PRACTICAL' | 'BOTH';
export type FacultySubjectSection = 'THEORY' | 'PRACTICAL';

export const SUBJECT_TYPE_OPTIONS: ReadonlyArray<{ value: SubjectType; label: string }> = [
  { value: 'THEORY', label: 'Theory' },
  { value: 'PRACTICAL', label: 'Practical' },
  { value: 'BOTH', label: 'Both' },
];

export function normalizeSubjectType(value: unknown): SubjectType | null {
  const norm = String(value ?? '').trim().toUpperCase();
  if (norm === 'THEORY' || norm === 'PRACTICAL' || norm === 'BOTH') return norm;
  return null;
}

export function isSubjectAllowedInSection(
  subjectType: unknown,
  section: FacultySubjectSection
): boolean {
  const norm = normalizeSubjectType(subjectType);
  if (!norm) return false;
  if (section === 'THEORY') return norm === 'THEORY' || norm === 'BOTH';
  return norm === 'PRACTICAL' || norm === 'BOTH';
}

export function filterAllocationsBySection<
  T extends {
    id: string;
    subject_id?: string | null;
    subject_name: string;
    branch_id?: string | null;
    branch?: string | null;
    academic_level?: string | null;
    year?: string | null;
    semester?: string | null;
    class_name?: string | null;
    subject_type?: unknown;
  }
>(allocations: T[], section: FacultySubjectSection): T[] {
  const seenIds = new Set<string>();
  const seenScopes = new Set<string>();
  const result: T[] = [];
  for (const alloc of allocations) {
    if (!isSubjectAllowedInSection(alloc.subject_type, section)) continue;
    if (seenIds.has(alloc.id)) continue;
    const scopeKey = [
      normKey(alloc.subject_id || alloc.subject_name),
      normKey(alloc.branch_id || alloc.branch || ''),
      normKey(alloc.academic_level || ''),
      normKey(alloc.year || ''),
      normKey(alloc.semester || ''),
      normKey(alloc.class_name || ''),
    ].join('|');
    if (seenScopes.has(scopeKey)) continue;
    seenIds.add(alloc.id);
    seenScopes.add(scopeKey);
    result.push(alloc);
  }
  return result;
}

export function formatSubjectTypeLabel(value: unknown): string {
  const norm = normalizeSubjectType(value);
  if (norm === 'THEORY') return 'Theory';
  if (norm === 'PRACTICAL') return 'Practical';
  if (norm === 'BOTH') return 'Both';
  return '—';
}

export function getSubjectTypeBadgeClass(value: unknown): string {
  const norm = normalizeSubjectType(value);
  if (norm === 'THEORY') return 'badge-cyan';
  if (norm === 'PRACTICAL') return 'badge-amber';
  if (norm === 'BOTH') return 'badge-amethyst';
  return 'badge-neutral';
}

export function formatSubjectOptionLabel(
  subjectName: string,
  subjectCode?: string | null,
  subjectType?: unknown
): string {
  const name = subjectName.trim();
  const code = subjectCode?.trim() || null;
  const normType = normalizeSubjectType(subjectType);
  const base = code ? `${name} (${code})` : name;
  return normType ? `${base} · ${formatSubjectTypeLabel(normType)}` : base;
}

export interface SubjectMasterRow {
  id: string;
  subject_name: string;
  subject_code: string | null;
  subject_type?: SubjectType | null;
  academic_level: AcademicLevel | null;
  branch_id: string | null;
  branch: string;
  semester: string;
  academic_year: string;
  status: 'ACTIVE' | 'INACTIVE';
  created_by?: string | null;
  created_by_hod_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SubjectAllocationRecord {
  id: string;
  faculty_id: string;
  subject_id?: string | null;
  subject_name: string;
  subject_code: string | null;
  subject_type?: SubjectType | null;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  semester: string;
  class_name: string;
  status?: 'ACTIVE' | 'INACTIVE';
  reassigned_from_allocation_id?: string | null;
  created_at?: string;
  updated_at?: string;
  faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
  subject?: { subject_type?: string | null } | { subject_type?: string | null }[] | null;
}

export interface SubjectCatalogRow {
  id: string;
  subject_id?: string | null;
  subject_name: string;
  subject_code: string | null;
  subject_type?: SubjectType | null;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  semester: string;
  class_name: string;
  faculty_id?: string | null;
}

export interface SubjectFilterCriteria {
  academicLevel?: AcademicLevel | 'ALL' | '' | null;
  branchId?: string | null;
  branchName?: string | null;
  academicYear?: string | null;
  semester?: string | null;
  className?: string | null;
}

export interface SubjectDropdownOption {
  key: string;
  subject_id?: string | null;
  subject_name: string;
  subject_code: string | null;
  subject_type?: SubjectType | null;
  year: string;
  branch: string;
  branch_id: string | null;
  academic_level: AcademicLevel | null;
  semester: string;
  class_name: string;
  faculty_id: string | null;
  label: string;
}

export interface AvailableAllocationSubjectsResult {
  availableOptions: SubjectDropdownOption[];
  totalMatchingMasterCount: number;
  allocatedCount: number;
}

export function isSubjectMasterMissingError(error: any): boolean {
  if (!error) return false;
  const code = String(error?.code ?? '');
  const msg = String(error?.message ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42703' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('subjects') && msg.includes('does not exist')) ||
    isMissingColumnError(error)
  );
}

export async function mutateWithOptionalFields<T extends Record<string, any>>(
  basePayload: T,
  optionalPayload: Record<string, any>,
  runMutation: (payload: Record<string, any>) => Promise<{ error: any; data?: any }>
): Promise<{ error: any; data?: any }> {
  const cleanOpt = Object.fromEntries(
    Object.entries(optionalPayload).filter(([, v]) => v !== undefined)
  );
  if (Object.keys(cleanOpt).length === 0) {
    return await runMutation(basePayload);
  }
  const firstRes = await runMutation({ ...basePayload, ...cleanOpt });
  if (firstRes.error && isMissingColumnError(firstRes.error)) {
    return await runMutation(basePayload);
  }
  return firstRes;
}

/**
 * Loads subjects directly from the central `public.subjects` Subject Master table.
 * Gracefully sets `migrationPending: true` if migration 027 has not been run yet.
 */
export async function fetchSubjectMasterSafe(options?: {
  branchId?: string | null;
  branchName?: string | null;
  academicLevel?: AcademicLevel | null;
  includeInactive?: boolean;
}): Promise<{ data: SubjectMasterRow[]; migrationPending: boolean; error: string | null }> {
  const { data, error } = await fetchAllPages<SubjectMasterRow>((from, to) => {
    let q = supabase
      .from('subjects')
      .select(
        'id,subject_name,subject_code,subject_type,academic_level,branch_id,branch,semester,academic_year,status,created_by,created_by_hod_id,created_at,updated_at'
      )
      .order('semester')
      .order('subject_name')
      .order('id')
      .range(from, to);

    if (options?.branchId) {
      q = q.eq('branch_id', options.branchId);
    }
    if (!options?.includeInactive) {
      q = q.eq('status', 'ACTIVE');
    }
    return q;
  });

  if (error) {
    if (isSubjectMasterMissingError(error)) {
      return { data: [], migrationPending: true, error: null };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(error, 'Failed to load Subject Master records.'),
    };
  }

  let rows = (data ?? [])
    .filter((r) => Boolean(r.semester) && Boolean(r.branch))
    .map((r) => ({ ...r, subject_type: normalizeSubjectType(r.subject_type) }));
  if (options?.branchId || options?.branchName || options?.academicLevel) {
    rows = rows.filter((r) => {
      if (options.branchId && r.branch_id) return r.branch_id === options.branchId;
      if (options.academicLevel && r.academic_level && r.academic_level !== options.academicLevel) {
        return false;
      }
      if (options.branchName && normKey(r.branch) !== normKey(options.branchName)) return false;
      return true;
    });
  }

  return { data: rows, migrationPending: false, error: null };
}

/**
 * Loads `public.subject_allocations` safely across both post-027 schema (`subject_id`, `status`)
 * and pre-027 schema, filtering out historical `INACTIVE` reallocations by default.
 */
export async function fetchActiveSubjectAllocationsSafe(options?: {
  facultyId?: string | null;
  branchName?: string | null;
  includeInactive?: boolean;
  includeFaculty?: boolean;
}): Promise<{ data: SubjectAllocationRecord[]; error: string | null }> {
  const withFaculty = options?.includeFaculty !== false;
  const fullSelectWithSubjectType = withFaculty
    ? 'id,faculty_id,subject_id,subject_name,subject_code,year,branch,branch_id,academic_level,semester,class_name,status,reassigned_from_allocation_id,created_at,updated_at,faculty:faculty_id(id,name),subject:subject_id(subject_type)'
    : 'id,faculty_id,subject_id,subject_name,subject_code,year,branch,branch_id,academic_level,semester,class_name,status,reassigned_from_allocation_id,created_at,updated_at,subject:subject_id(subject_type)';

  const fullSelect = withFaculty
    ? 'id,faculty_id,subject_id,subject_name,subject_code,year,branch,branch_id,academic_level,semester,class_name,status,reassigned_from_allocation_id,created_at,updated_at,faculty:faculty_id(id,name)'
    : 'id,faculty_id,subject_id,subject_name,subject_code,year,branch,branch_id,academic_level,semester,class_name,status,reassigned_from_allocation_id,created_at,updated_at';

  const legacySelect = withFaculty
    ? 'id,faculty_id,subject_name,subject_code,year,branch,branch_id,academic_level,semester,class_name,created_at,faculty:faculty_id(id,name)'
    : 'id,faculty_id,subject_name,subject_code,year,branch,branch_id,academic_level,semester,class_name,created_at';

  const isMissingRelationError = (err: any) => {
    if (!err) return false;
    const code = String(err?.code ?? '');
    const msg = String(err?.message ?? '').toLowerCase();
    return code === 'PGRST200' || msg.includes('could not find a relationship') || isMissingColumnError(err);
  };

  const runFetch = (cols: string) =>
    fetchAllPages<SubjectAllocationRecord>((from, to) => {
      let q = supabase.from('subject_allocations').select(cols).order('subject_name').order('id').range(from, to);
      if (options?.facultyId) q = q.eq('faculty_id', options.facultyId);
      if (options?.branchName) q = q.ilike('branch', options.branchName);
      return q;
    });

  let res = await runFetch(fullSelectWithSubjectType);
  if (res.error && isMissingRelationError(res.error)) {
    res = await runFetch(fullSelect);
  }
  if (res.error && isMissingColumnError(res.error)) {
    res = await runFetch(legacySelect);
  }

  if (res.error) {
    return {
      data: [],
      error: sanitizeErrorMessage(res.error, 'Failed to load subject allocations.'),
    };
  }

  let rows = (res.data ?? []).map((r) => {
    const joined = Array.isArray(r.subject) ? r.subject[0] : r.subject;
    return {
      ...r,
      subject_type: normalizeSubjectType(joined?.subject_type ?? r.subject_type),
    };
  });
  if (!options?.includeInactive) {
    rows = rows.filter((r) => !r.status || String(r.status).toUpperCase() === 'ACTIVE');
  }
  return { data: rows, error: null };
}

/**
 * Loads subject catalog entries from `public.subjects` (primary source once migration 027 is applied),
 * falling back to distinct `subject_allocations` only if `subjects` migration is pending.
 */
export async function fetchSubjectsCatalogSafe(options?: {
  branchId?: string | null;
  branchName?: string | null;
  academicLevel?: AcademicLevel | null;
  facultyId?: string | null;
}): Promise<{ data: SubjectCatalogRow[]; error: string | null; migrationPending?: boolean }> {
  if (!options?.facultyId) {
    const masterRes = await fetchSubjectMasterSafe({
      branchId: options?.branchId,
      branchName: options?.branchName,
      academicLevel: options?.academicLevel,
    });
    if (masterRes.error) {
      return { data: [], error: masterRes.error, migrationPending: false };
    }
    if (!masterRes.migrationPending) {
      const mapped: SubjectCatalogRow[] = masterRes.data.map((m) => ({
        id: m.id,
        subject_id: m.id,
        subject_name: m.subject_name,
        subject_code: m.subject_code,
        subject_type: normalizeSubjectType(m.subject_type),
        year: m.academic_year,
        branch: m.branch,
        branch_id: m.branch_id,
        academic_level: m.academic_level,
        semester: m.semester,
        class_name: '',
        faculty_id: null,
      }));
      return { data: mapped, error: null, migrationPending: false };
    }
  }

  const allocRes = await fetchActiveSubjectAllocationsSafe({
    facultyId: options?.facultyId,
    branchName: options?.branchName,
    includeFaculty: false,
  });

  if (allocRes.error) {
    return { data: [], error: allocRes.error };
  }

  let rows = allocRes.data.map((a) => ({
    id: a.id,
    subject_id: a.subject_id ?? null,
    subject_name: a.subject_name,
    subject_code: a.subject_code,
    subject_type: normalizeSubjectType(a.subject_type),
    year: a.year,
    branch: a.branch,
    branch_id: a.branch_id ?? null,
    academic_level: a.academic_level ?? null,
    semester: a.semester,
    class_name: a.class_name,
    faculty_id: a.faculty_id,
  }));

  if (options?.branchId || options?.branchName || options?.academicLevel) {
    rows = rows.filter((r) => {
      if (options.branchId && r.branch_id) return r.branch_id === options.branchId;
      if (options.academicLevel && r.academic_level && r.academic_level !== options.academicLevel) {
        return false;
      }
      if (options.branchName && normKey(r.branch) !== normKey(options.branchName)) return false;
      return true;
    });
  }

  return { data: rows, error: null, migrationPending: true };
}

/**
 * Computes Subject Master dropdown options for HOD Faculty Subject Allocation,
 * strictly excluding subjects already actively allocated in the same
 * (Course Type + Branch + Academic Year + Semester + Class) scope.
 */
export function buildAvailableSubjectsForAllocation(
  masterSubjects: SubjectMasterRow[],
  activeAllocations: SubjectAllocationRecord[],
  criteria: SubjectFilterCriteria,
  editingAllocationId?: string | null,
  branches: BranchRow[] = []
): AvailableAllocationSubjectsResult {
  const normYear = normalizeAcademicYear(criteria.academicYear ?? '');
  const normSem = normalizeSemesterValue(criteria.semester ?? '', {
    academicLevel: criteria.academicLevel,
  });
  const normClass = (criteria.className ?? '').trim();

  if (!normSem || !normYear) {
    return { availableOptions: [], totalMatchingMasterCount: 0, allocatedCount: 0 };
  }

  const matchingMaster = masterSubjects.filter((s) => {
    if (s.status !== 'ACTIVE') return false;

    const resolvedBranch = branches.length
      ? resolveRecordBranch(
          { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
          branches
        )
      : null;

    const effectiveLevel =
      criteria.academicLevel === 'DIPLOMA' || criteria.academicLevel === 'DEGREE'
        ? criteria.academicLevel
        : s.academic_level ?? resolvedBranch?.academic_level ?? null;

    if (!isSemesterValidForCourse(s.semester, effectiveLevel)) return false;

    if (criteria.academicLevel === 'DIPLOMA' || criteria.academicLevel === 'DEGREE') {
      const rowLvl = s.academic_level ?? resolvedBranch?.academic_level ?? null;
      if (rowLvl && rowLvl !== criteria.academicLevel) return false;
      if (!rowLvl && branches.length > 0 && !resolvedBranch) return false;
    }

    if (criteria.branchId || criteria.branchName) {
      if (
        !isSameCourseBranch(
          { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
          {
            branch_id: criteria.branchId,
            academic_level:
              criteria.academicLevel === 'DIPLOMA' || criteria.academicLevel === 'DEGREE'
                ? criteria.academicLevel
                : null,
            branchName: criteria.branchName,
          },
          branches
        )
      ) {
        return false;
      }
    }

    if (!matchesYearFilter(s.academic_year, normYear)) return false;
    if (!matchesSemesterFilter(s.semester, normSem)) return false;
    return true;
  });

  if (!normClass) {
    return {
      availableOptions: [],
      totalMatchingMasterCount: matchingMaster.length,
      allocatedCount: 0,
    };
  }

  const scopedActive = activeAllocations.filter((a) => {
    if (editingAllocationId && a.id === editingAllocationId) return false;
    if (a.status && String(a.status).toUpperCase() !== 'ACTIVE') return false;
    if (!matchesYearFilter(a.year, normYear)) return false;
    if (!matchesSemesterFilter(a.semester, normSem)) return false;
    if (normKey(a.class_name) !== normKey(normClass)) return false;

    if (criteria.branchId || criteria.branchName) {
      return isSameCourseBranch(
        { branch_id: a.branch_id, academic_level: a.academic_level, branchName: a.branch },
        {
          branch_id: criteria.branchId,
          academic_level:
            criteria.academicLevel === 'DIPLOMA' || criteria.academicLevel === 'DEGREE'
              ? criteria.academicLevel
              : null,
          branchName: criteria.branchName,
        },
        branches
      );
    }
    return true;
  });

  const takenIds = new Set(scopedActive.map((a) => a.subject_id).filter(Boolean) as string[]);
  const takenNames = new Set(scopedActive.map((a) => normKey(a.subject_name)).filter(Boolean));

  let allocatedCount = 0;
  const availableOptions: SubjectDropdownOption[] = [];

  for (const s of matchingMaster) {
    const isTaken = takenIds.has(s.id) || takenNames.has(normKey(s.subject_name));
    if (isTaken) {
      allocatedCount++;
      continue;
    }
    const name = s.subject_name.trim();
    const code = s.subject_code?.trim() || null;
    const type = normalizeSubjectType(s.subject_type);
    availableOptions.push({
      key: s.id,
      subject_id: s.id,
      subject_name: name,
      subject_code: code,
      subject_type: type,
      year: s.academic_year,
      branch: s.branch,
      branch_id: s.branch_id,
      academic_level: s.academic_level,
      semester: s.semester,
      class_name: normClass,
      faculty_id: null,
      label: formatSubjectOptionLabel(name, code, type),
    });
  }

  availableOptions.sort((a, b) => a.subject_name.localeCompare(b.subject_name));

  return {
    availableOptions,
    totalMatchingMasterCount: matchingMaster.length,
    allocatedCount,
  };
}

/**
 * Filters subject catalog entries dynamically according to the selected
 * Course Type, Branch, Academic Year, Semester, and Class/Division (when set),
 * deduplicating subject names deterministically while keeping subject codes.
 */
export function buildFilteredSubjectOptions(
  catalog: SubjectCatalogRow[],
  criteria: SubjectFilterCriteria,
  branches: BranchRow[] = []
): SubjectDropdownOption[] {
  const matching = catalog.filter((row) => {
    const resolvedBranch = branches.length
      ? resolveRecordBranch(
          { branch_id: row.branch_id, academic_level: row.academic_level, branchName: row.branch },
          branches
        )
      : null;

    if (criteria.academicLevel === 'DIPLOMA' || criteria.academicLevel === 'DEGREE') {
      const rowLvl = row.academic_level ?? resolvedBranch?.academic_level ?? null;
      if (rowLvl && rowLvl !== criteria.academicLevel) return false;
      if (!rowLvl && branches.length > 0 && !resolvedBranch) return false;
    }

    if (criteria.branchId || criteria.branchName) {
      if (
        !isSameCourseBranch(
          { branch_id: row.branch_id, academic_level: row.academic_level, branchName: row.branch },
          {
            branch_id: criteria.branchId,
            academic_level:
              criteria.academicLevel === 'DIPLOMA' || criteria.academicLevel === 'DEGREE'
                ? criteria.academicLevel
                : null,
            branchName: criteria.branchName,
          },
          branches
        )
      ) {
        return false;
      }
    }

    if (criteria.academicYear && !matchesYearFilter(row.year, criteria.academicYear)) {
      return false;
    }

    if (criteria.semester && !matchesSemesterFilter(row.semester, criteria.semester)) {
      return false;
    }

    if (criteria.className && row.class_name && normKey(row.class_name) !== normKey(criteria.className)) {
      return false;
    }

    return true;
  });

  const deduped = new Map<string, SubjectDropdownOption>();
  matching.forEach((r) => {
    const name = r.subject_name.trim();
    if (!name) return;
    const code = r.subject_code?.trim() || null;
    const dedupeKey = normKey(name);
    if (!deduped.has(dedupeKey)) {
      const type = normalizeSubjectType(r.subject_type);
      deduped.set(dedupeKey, {
        key: r.subject_id ?? r.id,
        subject_id: r.subject_id ?? null,
        subject_name: name,
        subject_code: code,
        subject_type: type,
        year: r.year,
        branch: r.branch,
        branch_id: r.branch_id ?? null,
        academic_level: r.academic_level ?? null,
        semester: r.semester,
        class_name: r.class_name,
        faculty_id: r.faculty_id ?? null,
        label: formatSubjectOptionLabel(name, code, type),
      });
    }
  });

  return Array.from(deduped.values()).sort((a, b) => a.subject_name.localeCompare(b.subject_name));
}

export function isLegacySubjectOption(
  currentValue: string | null | undefined,
  options: SubjectDropdownOption[],
  valueKey: 'id' | 'name' = 'name'
): boolean {
  const val = (currentValue ?? '').trim();
  if (!val) return false;
  return !options.some((o) =>
    valueKey === 'id' ? (o.subject_id ?? o.key) === val : normKey(o.subject_name) === normKey(val)
  );
}
