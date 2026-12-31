// src/lib/hodHelpers.ts
import { supabase } from './supabaseClient';
import { createUserScopedResource } from './referenceCache';
import {
  AcademicLevel,
  AdminFacultyBranchRow,
  AdminFacultyRow,
  BranchRow,
  buildFacultyBranchAssignmentsMap,
  fetchAllPages,
  fetchBranchesSafe,
  fetchFacultyBranchesSafe,
  isMissingColumnError,
  isMissingRelationError,
  normKey,
  resolveRecordBranch,
} from './adminHelpers';
import { normalizeAcademicYear, normalizeSemesterValue } from './semesterHelpers';
import { escapeLikePattern, sanitizeErrorMessage } from './security';

export interface HodBranchScope {
  hodId: string | null;
  hodName: string | null;
  hodEmail: string | null;
  branchId: string | null;
  academicLevel: AcademicLevel | null;
  branchName: string | null;
  branchCode: string | null;
  accountStatus: string | null;
  /** Group HOD support (e.g., DESH covering 9 actual branches, FY / Sem 1-2 only) */
  isGroupHod?: boolean;
  groupId?: string | null;
  groupCode?: string | null;
  groupName?: string | null;
  firstYearOnly?: boolean;
  maxSemester?: number | null;
  assignedBranches?: BranchRow[];
  activeBranchId?: string | null;
  /** True when the HOD account has missing, disabled, or ambiguous (shared-name without course level) assignment */
  invalid: boolean;
  error: string | null;
}

export const getHodAllowedBranches = (scope: HodBranchScope): BranchRow[] =>
  Array.isArray(scope.assignedBranches) ? scope.assignedBranches : [];

export const resolveHodTargetBranch = (
  scope: HodBranchScope,
  targetBranchId?: string | null
): BranchRow | null => {
  if (scope.invalid) return null;
  const list = getHodAllowedBranches(scope);
  if (scope.isGroupHod) {
    if (!targetBranchId) return null;
    return list.find((b) => b.id === targetBranchId) ?? null;
  }
  if (targetBranchId) {
    const matched = list.find((b) => b.id === targetBranchId);
    if (matched) return matched;
    if (scope.branchId && targetBranchId !== scope.branchId) return null;
  }
  return list[0] ?? (scope.branchId && scope.branchName && scope.academicLevel
    ? {
        id: scope.branchId,
        academic_level: scope.academicLevel,
        branch_name: scope.branchName,
        branch_code: scope.branchCode ?? '',
        description: null,
        status: 'ACTIVE',
        created_at: '',
      }
    : null);
};

export const isRecordWithinHodYearSemScope = (
  record: {
    year?: string | null;
    target_year?: string | null;
    academic_year?: string | null;
    semester?: string | null;
    target_semester?: string | null;
  },
  scope: HodBranchScope
): boolean => {
  if (!scope.firstYearOnly) return true;
  const maxSem = scope.maxSemester ?? 2;
  const rawSem = record.target_semester ?? record.semester;
  const rawYear = record.target_year ?? record.year ?? record.academic_year;

  if (rawYear !== undefined && rawYear !== null && String(rawYear).trim() !== '') {
    const firstYearAliases = new Set([
      'fy', '1', '1st', '1styear', '1styr', 'first', 'firstyear',
      'year1', 'fe', 'fydiploma', 'fydegree',
    ]);
    const parts = String(rawYear)
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return false;
    for (const part of parts) {
      const compactYr = part.toLowerCase().replace(/[.\s-]+/g, '');
      const normYr = normalizeAcademicYear(part);
      if (normYr !== 'FY' && !firstYearAliases.has(compactYr)) return false;
    }
  }
  if (rawSem !== undefined && rawSem !== null && String(rawSem).trim() !== '') {
    const normSem = normalizeSemesterValue(String(rawSem));
    const semNum = normSem ? Number.parseInt(normSem, 10) : NaN;
    if (!Number.isFinite(semNum) || semNum < 1 || semNum > maxSem) return false;
  }
  return true;
};

export const formatBranchOptionText = (b: Pick<BranchRow, 'academic_level' | 'branch_name' | 'branch_code'>): string => {
  const lvl = b.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree';
  return b.branch_code ? `${lvl} · ${b.branch_name} (${b.branch_code})` : `${lvl} · ${b.branch_name}`;
};

export const getCurrentHodDepartment = async (): Promise<string | null> => {
  const scope = await getCurrentHodScope();
  return scope.invalid ? null : scope.branchName;
};

const hodScopeCache = createUserScopedResource<HodBranchScope>(60_000, 10);

export function invalidateCurrentHodScopeCache(): void {
  hodScopeCache.invalidate();
}

export const getCurrentHodScope = async (
  branchesHint?: BranchRow[],
  forceRefresh = false
): Promise<HodBranchScope> => {
  const empty = (error: string | null, invalid = true): HodBranchScope => ({
    hodId: null,
    hodName: null,
    hodEmail: null,
    branchId: null,
    academicLevel: null,
    branchName: null,
    branchCode: null,
    accountStatus: null,
    isGroupHod: false,
    groupId: null,
    groupCode: null,
    groupName: null,
    firstYearOnly: false,
    maxSemester: null,
    assignedBranches: [],
    activeBranchId: null,
    invalid,
    error,
  });

  const [sessionRes, branchRes] = await Promise.all([
    supabase.auth.getSession(),
    branchesHint ? Promise.resolve({ data: branchesHint, error: null }) : fetchBranchesSafe(),
  ]);

  const user = sessionRes.data.session?.user ?? null;
  const branches = branchRes.data ?? [];

  if (!user) {
    return empty('Active session is required to resolve HOD branch ownership.');
  }

  return hodScopeCache.get(
    user.id,
    async () => {

  let hodRow: {
    id: string;
    name: string;
    email: string;
    department: string | null;
    branch_id?: string | null;
    academic_level?: string | null;
    account_status?: string | null;
  } | null = null;

  const tryFetchHod = async (col: 'user_id' | 'id' | 'email', val: string) => {
    const run = async (cols: string) => {
      const q = supabase.from('hods').select(cols);
      return col === 'email'
        ? q.ilike('email', escapeLikePattern(val)).maybeSingle()
        : q.eq(col, val).maybeSingle();
    };
    const res = await run('id,name,email,department,branch_id,academic_level,account_status');
    if (!res.error && res.data) return res.data as any;
    if (res.error && isMissingColumnError(res.error)) {
      const legacy = await run('id,name,email,department');
      if (!legacy.error && legacy.data) return legacy.data as any;
    }
    return null;
  };

  hodRow = (await tryFetchHod('user_id', user.id)) ?? (await tryFetchHod('id', user.id));
  if (!hodRow && user.email) {
    hodRow = await tryFetchHod('email', user.email);
  }

  // Reject inactive or disabled HOD accounts before any group or branch resolution
  if (hodRow && ['DISABLED', 'INACTIVE'].includes(String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase())) {
    return {
      ...empty('Your HOD account is currently inactive or disabled. Contact Admin for reactivation.'),
      hodId: hodRow.id,
      hodName: hodRow.name ?? null,
      hodEmail: hodRow.email ?? user.email ?? null,
      branchId: hodRow.branch_id ?? null,
      academicLevel: (hodRow.academic_level?.trim().toUpperCase() as AcademicLevel) || null,
      branchName: hodRow.department ?? null,
      accountStatus: String(hodRow.account_status).trim().toUpperCase(),
    };
  }

  // Check Department Group HOD assignment when no individual branch_id is set (e.g., DESH -> 11 branches)
  if (hodRow?.id && !hodRow.branch_id) {
    const grpLinkRes = await supabase
      .from('hod_department_groups')
      .select('group_id,assigned_at')
      .eq('hod_id', hodRow.id)
      .eq('is_active', true)
      .order('assigned_at', { ascending: true });

    if (grpLinkRes.error && !isMissingRelationError(grpLinkRes.error)) {
      return {
        ...empty(sanitizeErrorMessage(grpLinkRes.error, 'Unable to verify HOD department group assignment.')),
        hodId: hodRow.id,
        hodName: hodRow.name ?? null,
        hodEmail: hodRow.email ?? user.email ?? null,
      };
    }

    if (!grpLinkRes.error && Array.isArray(grpLinkRes.data) && grpLinkRes.data.length > 0) {
      const groupIds = grpLinkRes.data.map((r: any) => r.group_id).filter(Boolean);
      const [grpRes, dgbRes] = await Promise.all([
        supabase
          .from('department_groups')
          .select('id,group_code,group_name,first_year_only,max_semester,status')
          .in('id', groupIds)
          .eq('status', 'ACTIVE'),
        supabase
          .from('department_group_branches')
          .select('group_id,branch_id,display_order')
          .in('group_id', groupIds)
          .order('display_order', { ascending: true }),
      ]);

      const groupLoadErr = grpRes.error || dgbRes.error;
      if (groupLoadErr && !isMissingRelationError(groupLoadErr)) {
        return {
          ...empty(sanitizeErrorMessage(groupLoadErr, 'Unable to load assigned department group branches.')),
          hodId: hodRow.id,
          hodName: hodRow.name ?? null,
          hodEmail: hodRow.email ?? user.email ?? null,
        };
      }

      const grpRows = grpRes.data ?? [];
      const dgbRows = dgbRes.data ?? [];
      const grpById = new Map(grpRows.map((g: any) => [g.id, g]));
      // Preserve earliest assigned_at order matching SQL current_hod_scope()
      const orderedGroups = groupIds.map((gid: string) => grpById.get(gid)).filter(Boolean);
      const activeGroup = orderedGroups.length > 0 ? orderedGroups[0] : null;
      const activeGroupIds = new Set(grpRows.map((g: any) => g.id));
      const branchById = new Map(branches.map((b) => [b.id, b]));
      const seenIds = new Set<string>();
      const assignedBranches: BranchRow[] = [];

      for (const link of dgbRows) {
        if (!activeGroupIds.has(link.group_id)) continue;
        const br = branchById.get(link.branch_id);
        if (br && br.status === 'ACTIVE' && !seenIds.has(br.id)) {
          seenIds.add(br.id);
          assignedBranches.push(br);
        }
      }

      if (activeGroup && assignedBranches.length > 0) {
        const fyOnly = orderedGroups.some((g: any) => Boolean(g.first_year_only));
        const maxSemVals = orderedGroups
          .map((g: any) => Number(g.max_semester))
          .filter((n: number) => Number.isFinite(n) && n > 0);
        return {
          hodId: hodRow.id,
          hodName: hodRow.name ?? null,
          hodEmail: hodRow.email ?? user.email ?? null,
          branchId: null,
          academicLevel: null,
          branchName: String(activeGroup.group_code),
          branchCode: String(activeGroup.group_code),
          accountStatus: hodRow.account_status ?? 'ACTIVE',
          isGroupHod: true,
          groupId: activeGroup.id,
          groupCode: String(activeGroup.group_code),
          groupName: String(activeGroup.group_name),
          firstYearOnly: fyOnly,
          maxSemester: maxSemVals.length > 0 ? Math.min(...maxSemVals) : fyOnly ? 2 : null,
          assignedBranches,
          activeBranchId: null,
          invalid: false,
          error: null,
        };
      }
    }
  }

  // Legacy RPC fallback for environments where hod row wasn't readable directly
  let rpcDept: string | null = null;
  if (!hodRow || !hodRow.department) {
    const { data: rpcVal } = await supabase.rpc('current_hod_department');
    if (typeof rpcVal === 'string' && rpcVal.trim()) rpcDept = rpcVal.trim();
  }

  const rawDept = (hodRow?.department ?? rpcDept ?? '').trim();
  const rawLevel = hodRow?.academic_level?.trim().toUpperCase();
  const explicitLevel: AcademicLevel | null =
    rawLevel === 'DIPLOMA' || rawLevel === 'DEGREE' ? rawLevel : null;
  const rawBranchId = hodRow?.branch_id ?? null;

  if (!rawDept && !rawBranchId) {
    return {
      ...empty('Your HOD profile does not have an assigned Course Type and Branch. Contact Admin to assign one before continuing.'),
      hodId: hodRow?.id ?? user.id,
      hodName: hodRow?.name ?? null,
      hodEmail: hodRow?.email ?? user.email ?? null,
      accountStatus: hodRow?.account_status ?? null,
    };
  }

  // Fail closed for bare 'DESH' without branch_id / academic_level / active group link (never fall back to DIP-DESH)
  if (rawDept.toUpperCase() === 'DESH' && !explicitLevel && !rawBranchId) {
    return {
      ...empty('DESH Group HOD assignment is missing, inactive, or empty. Contact Admin to restore your DESH group mapping.'),
      hodId: hodRow?.id ?? user.id,
      hodName: hodRow?.name ?? null,
      hodEmail: hodRow?.email ?? user.email ?? null,
      branchName: 'DESH',
      accountStatus: hodRow?.account_status ?? 'ACTIVE',
    };
  }

  if (hodRow && ['DISABLED', 'INACTIVE'].includes(String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase())) {
    return {
      ...empty('Your HOD account is currently disabled. Contact Admin for reactivation.'),
      hodId: hodRow.id,
      hodName: hodRow.name,
      hodEmail: hodRow.email,
      branchId: rawBranchId,
      academicLevel: explicitLevel,
      branchName: rawDept || null,
      branchCode: null,
      accountStatus: 'DISABLED',
    };
  }

  const matched = resolveRecordBranch(
    { branch_id: rawBranchId, academic_level: explicitLevel, branchName: rawDept || null },
    branches
  );

  // Guard against shared branch names (Computer, AIML, Civil, Mechanical) without branch_id / academic_level
  if (!matched && rawDept && !explicitLevel && !rawBranchId) {
    const candidates = branches.filter((b) => normKey(b.branch_name) === normKey(rawDept));
    if (candidates.length > 1) {
      return {
        ...empty(
          `Your HOD department "${rawDept}" exists under multiple Course Types (Diploma and Degree) without an explicit branch assignment. Contact Admin to assign your exact Diploma or Degree branch.`
        ),
        hodId: hodRow?.id ?? user.id,
        hodName: hodRow?.name ?? null,
        hodEmail: hodRow?.email ?? user.email ?? null,
        branchId: null,
        academicLevel: null,
        branchName: rawDept,
        branchCode: null,
        accountStatus: hodRow?.account_status ?? 'ACTIVE',
      };
    }
  }

  const branchName = matched?.branch_name ?? (rawDept || null);
  const academicLevel = matched?.academic_level ?? explicitLevel;
  const branchId = matched?.id ?? rawBranchId;

  if (!branchName) {
    return {
      ...empty('Unable to resolve a valid branch for your HOD account. Contact Admin.'),
      hodId: hodRow?.id ?? user.id,
      hodName: hodRow?.name ?? null,
      hodEmail: hodRow?.email ?? user.email ?? null,
    };
  }

  return {
    hodId: hodRow?.id ?? user.id,
    hodName: hodRow?.name ?? null,
    hodEmail: hodRow?.email ?? user.email ?? null,
    branchId: branchId ?? null,
    academicLevel: academicLevel ?? null,
    branchName,
    branchCode: matched?.branch_code ?? null,
    accountStatus: hodRow?.account_status ?? 'ACTIVE',
    isGroupHod: false,
    groupId: null,
    groupCode: null,
    groupName: null,
    firstYearOnly: false,
    maxSemester: null,
    assignedBranches: matched ? [matched] : [],
    activeBranchId: branchId ?? null,
    invalid: false,
    error: null,
  };
    },
    {
      force: forceRefresh,
      shouldCache: (scope) => !scope.invalid,
    }
  );
};

export const matchesHodRecordScope = (
  record: {
    branch?: string | null;
    department?: string | null;
    target_branch?: string | null;
    branch_id?: string | null;
    academic_level?: string | null;
    year?: string | null;
    target_year?: string | null;
    academic_year?: string | null;
    semester?: string | null;
    target_semester?: string | null;
  },
  scope: HodBranchScope,
  branches: BranchRow[] = []
): boolean => {
  if (scope.invalid) return false;

  if (scope.isGroupHod) {
    const allowed = getHodAllowedBranches(scope);
    if (allowed.length === 0) return false;
    if (!isRecordWithinHodYearSemScope(record, scope)) return false;

    const targetPool = scope.activeBranchId
      ? allowed.filter((b) => b.id === scope.activeBranchId)
      : allowed;
    if (targetPool.length === 0) return false;

    if (record.branch_id) {
      return targetPool.some((b) => b.id === record.branch_id);
    }

    const rawLevel = record.academic_level?.trim().toUpperCase();
    const recLevel: AcademicLevel | null =
      rawLevel === 'DIPLOMA' || rawLevel === 'DEGREE' ? rawLevel : null;
    const rawName = (record.branch ?? record.department ?? record.target_branch ?? '').trim();
    if (!recLevel || !rawName) return false;

    return targetPool.some(
      (b) => b.academic_level === recLevel && normKey(b.branch_name) === normKey(rawName)
    );
  }

  if (!scope.branchName) return false;

  if (record.branch_id && scope.branchId) {
    return record.branch_id === scope.branchId;
  }

  const rawLevel = record.academic_level?.trim().toUpperCase();
  const recLevel: AcademicLevel | null =
    rawLevel === 'DIPLOMA' || rawLevel === 'DEGREE' ? rawLevel : null;

  if (recLevel && scope.academicLevel && recLevel !== scope.academicLevel) {
    return false;
  }

  const rawName = (record.branch ?? record.department ?? record.target_branch ?? '').trim();
  if (!rawName) return false;

  if (branches.length > 0) {
    const resolvedRec = resolveRecordBranch(
      { branch_id: record.branch_id, academic_level: recLevel, branchName: rawName },
      branches
    );
    if (resolvedRec && scope.branchId) {
      return resolvedRec.id === scope.branchId;
    }
    if (resolvedRec && scope.academicLevel && resolvedRec.academic_level !== scope.academicLevel) {
      return false;
    }
  }

  return normKey(rawName) === normKey(scope.branchName);
};

export const formatHodScopeLabel = (scope: HodBranchScope): string => {
  if (scope.isGroupHod) {
    const count = getHodAllowedBranches(scope).length;
    const groupTitle = scope.groupCode || scope.branchName || 'Group';
    const yearTag =
      scope.firstYearOnly
        ? ` · FY (Sem 1–${scope.maxSemester ?? 2})`
        : scope.maxSemester
          ? ` · Sem 1–${scope.maxSemester}`
          : '';
    return `${groupTitle} · ${count} Branches${yearTag}`;
  }
  if (!scope.branchName) return 'Unassigned Branch';
  const lvl = scope.academicLevel === 'DIPLOMA' ? 'Diploma' : scope.academicLevel === 'DEGREE' ? 'Degree' : '';
  const code = scope.branchCode ? ` (${scope.branchCode})` : '';
  return lvl ? `${lvl} · ${scope.branchName}${code}` : `${scope.branchName}${code}`;
};

export interface ScopeFields {
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
}

/**
 * Executes a Supabase mutation including optional scope columns (`branch_id`, `academic_level`)
 * and retries cleanly without missing columns if a secondary table hasn't had migration 026 applied.
 */
export async function mutateWithOptionalScope<T extends { error: any; data?: any }>(
  payload: Record<string, any>,
  scope:
    | (ScopeFields & { branchId?: string | null; academicLevel?: AcademicLevel | null })
    | null
    | undefined,
  execute: (finalPayload: Record<string, any>) => Promise<T>
): Promise<T> {
  const bId = scope ? (scope.branchId ?? scope.branch_id) : undefined;
  const lvl = scope ? (scope.academicLevel ?? scope.academic_level) : undefined;

  const fullPayload: Record<string, any> = { ...payload };
  if (bId !== undefined) fullPayload.branch_id = bId ?? null;
  if (lvl !== undefined) fullPayload.academic_level = lvl ?? null;

  const firstAttempt = await execute(fullPayload);
  if (!firstAttempt.error || !isMissingColumnError(firstAttempt.error)) {
    return firstAttempt;
  }

  // Retry stripping `academic_level` first (tables from 020 like classrooms/labs have `branch_id` only)
  const msg = `${firstAttempt.error?.message ?? ''} ${firstAttempt.error?.details ?? ''}`.toLowerCase();
  const retryPayload: Record<string, any> = { ...payload };
  if (!msg.includes('branch_id') && bId !== undefined) {
    retryPayload.branch_id = bId ?? null;
  }

  const secondAttempt = await execute(retryPayload);
  if (!secondAttempt.error || !isMissingColumnError(secondAttempt.error)) {
    return secondAttempt;
  }

  // Final legacy retry without either scope column
  return execute({ ...payload });
}

export interface HodBranchFacultyResult {
  faculty: AdminFacultyRow[];
  allFaculty: AdminFacultyRow[];
  facultyBranches: AdminFacultyBranchRow[];
  branchAssignmentsMap: Map<string, BranchRow[]>;
  migrationPending: boolean;
  error: string | null;
}

/**
 * Fetches all Faculty directory rows assigned to the logged-in HOD's Course Type + Branch,
 * covering both primary `faculty` assignments and secondary `faculty_branches` assignments
 * without breaking pre-migration environments or leaking cross-branch records.
 */
export async function fetchHodBranchFaculty(
  scope: HodBranchScope,
  branches: BranchRow[],
  filterBranchId?: string | null
): Promise<HodBranchFacultyResult> {
  if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
    return {
      faculty: [],
      allFaculty: [],
      facultyBranches: [],
      branchAssignmentsMap: new Map(),
      migrationPending: false,
      error: scope.error || 'HOD branch assignment is missing.',
    };
  }

  const effectiveScope: HodBranchScope =
    scope.isGroupHod && filterBranchId
      ? { ...scope, activeBranchId: filterBranchId }
      : scope;

  const fetchFacultyQuery = async () => {
    let res = await fetchAllPages<AdminFacultyRow>((from, to) =>
      supabase
        .from('faculty')
        .select('id,name,email,department,employee_id,designation,account_status,academic_level,branch_id,created_at')
        .order('name')
        .order('id')
        .range(from, to)
    );
    if (res.error && isMissingColumnError(res.error)) {
      res = await fetchAllPages<AdminFacultyRow>((from, to) =>
        supabase.from('faculty').select('id,name,email,department,created_at').order('name').order('id').range(from, to)
      );
    }
    return res;
  };

  const [facRes, fbRes] = await Promise.all([
    fetchFacultyQuery(),
    fetchFacultyBranchesSafe(
      effectiveScope.isGroupHod
        ? undefined
        : effectiveScope.branchId
          ? { branchId: effectiveScope.branchId }
          : undefined
    ),
  ]);

  if (facRes.error) {
    return {
      faculty: [],
      allFaculty: [],
      facultyBranches: [],
      branchAssignmentsMap: new Map(),
      migrationPending: fbRes.migrationPending,
      error: sanitizeErrorMessage(facRes.error, 'Unable to load faculty records.'),
    };
  }

  const scopedJunctionIds = new Set<string>();
  for (const fb of fbRes.data) {
    if (
      matchesHodRecordScope(
        { department: fb.department, branch_id: fb.branch_id, academic_level: fb.academic_level },
        effectiveScope,
        branches
      )
    ) {
      scopedJunctionIds.add(fb.faculty_id);
    }
  }

  const branchScopedFaculty = (facRes.data ?? []).filter(
    (row) => scopedJunctionIds.has(row.id) || matchesHodRecordScope(row, effectiveScope, branches)
  );

  // Also load full active assignments for matched multi-branch faculty if visible (for badge count)
  const branchAssignmentsMap = buildFacultyBranchAssignmentsMap(
    branchScopedFaculty,
    fbRes.data,
    branches
  );

  return {
    faculty: branchScopedFaculty,
    allFaculty: facRes.data ?? [],
    facultyBranches: fbRes.data,
    branchAssignmentsMap,
    migrationPending: fbRes.migrationPending,
    error: null,
  };
}
