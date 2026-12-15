// src/lib/hodHelpers.ts
import { supabase } from './supabaseClient';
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
  normKey,
  resolveRecordBranch,
} from './adminHelpers';
import { sanitizeErrorMessage } from './security';

export interface HodBranchScope {
  hodId: string | null;
  hodName: string | null;
  hodEmail: string | null;
  branchId: string | null;
  academicLevel: AcademicLevel | null;
  branchName: string | null;
  branchCode: string | null;
  accountStatus: string | null;
  /** True when the HOD account has missing, disabled, or ambiguous (shared-name without course level) assignment */
  invalid: boolean;
  error: string | null;
}

export const getCurrentHodDepartment = async (): Promise<string | null> => {
  const scope = await getCurrentHodScope();
  return scope.invalid ? null : scope.branchName;
};

export const getCurrentHodScope = async (branchesHint?: BranchRow[]): Promise<HodBranchScope> => {
  const empty = (error: string | null, invalid = true): HodBranchScope => ({
    hodId: null,
    hodName: null,
    hodEmail: null,
    branchId: null,
    academicLevel: null,
    branchName: null,
    branchCode: null,
    accountStatus: null,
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

  let hodRow: {
    id: string;
    name: string;
    email: string;
    department: string | null;
    branch_id?: string | null;
    academic_level?: string | null;
    account_status?: string | null;
  } | null = null;

  const byId = await supabase
    .from('hods')
    .select('id,name,email,department,branch_id,academic_level,account_status')
    .eq('id', user.id)
    .maybeSingle();

  if (!byId.error && byId.data) {
    hodRow = byId.data as any;
  } else if (byId.error && isMissingColumnError(byId.error)) {
    const legacy = await supabase
      .from('hods')
      .select('id,name,email,department')
      .eq('id', user.id)
      .maybeSingle();
    if (!legacy.error && legacy.data) hodRow = legacy.data as any;
  }

  if (!hodRow && user.email) {
    const byEmail = await supabase
      .from('hods')
      .select('id,name,email,department,branch_id,academic_level,account_status')
      .ilike('email', user.email)
      .maybeSingle();

    if (!byEmail.error && byEmail.data) {
      hodRow = byEmail.data as any;
    } else if (byEmail.error && isMissingColumnError(byEmail.error)) {
      const legacyEmail = await supabase
        .from('hods')
        .select('id,name,email,department')
        .ilike('email', user.email)
        .maybeSingle();
      if (!legacyEmail.error && legacyEmail.data) hodRow = legacyEmail.data as any;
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

  if (hodRow?.account_status === 'DISABLED') {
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
    invalid: false,
    error: null,
  };
};

/**
 * Checks whether a database row belongs to the logged-in HOD's Course Type + Branch.
 * Enforces strict separation between same-named Diploma and Degree branches (e.g., Computer).
 */
export const matchesHodRecordScope = (
  record: {
    branch?: string | null;
    department?: string | null;
    target_branch?: string | null;
    branch_id?: string | null;
    academic_level?: string | null;
  },
  scope: HodBranchScope,
  branches: BranchRow[] = []
): boolean => {
  if (scope.invalid || !scope.branchName) return false;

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
  branches: BranchRow[]
): Promise<HodBranchFacultyResult> {
  if (scope.invalid || !scope.branchName) {
    return {
      faculty: [],
      facultyBranches: [],
      branchAssignmentsMap: new Map(),
      migrationPending: false,
      error: scope.error || 'HOD branch assignment is missing.',
    };
  }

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
    fetchFacultyBranchesSafe(scope.branchId ? { branchId: scope.branchId } : undefined),
  ]);

  if (facRes.error) {
    return {
      faculty: [],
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
        scope,
        branches
      )
    ) {
      scopedJunctionIds.add(fb.faculty_id);
    }
  }

  const branchScopedFaculty = (facRes.data ?? []).filter(
    (row) => scopedJunctionIds.has(row.id) || matchesHodRecordScope(row, scope, branches)
  );

  // Also load full active assignments for matched multi-branch faculty if visible (for badge count)
  const branchAssignmentsMap = buildFacultyBranchAssignmentsMap(
    branchScopedFaculty,
    fbRes.data,
    branches
  );

  return {
    faculty: branchScopedFaculty,
    facultyBranches: fbRes.data,
    branchAssignmentsMap,
    migrationPending: fbRes.migrationPending,
    error: null,
  };
}
