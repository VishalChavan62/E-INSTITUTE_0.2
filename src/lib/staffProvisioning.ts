import type { SupabaseClient } from '@supabase/supabase-js';
import { createEphemeralAuthClient, supabase } from './supabaseClient';
import {
  classifyProvisioningError,
  isSessionTokenValid,
  isValidUuid,
  ProvisioningErrorCategory,
} from './security';
import { inspectEdgeInvokeFailure, invokeEdgeWithResilience } from './edgeInvokeHelper';
import {
  AcademicLevel,
  assignFacultyBranches,
  BranchRow,
  fetchFacultyBranchesSafe,
  isMissingColumnError,
  isMissingRelationError,
} from './adminHelpers';

export type ProvisionableStaffRole = 'FACULTY' | 'LAB_ASSISTANT';

export interface ProvisionStaffInput {
  name: string;
  email: string;
  password: string;
  staffRole: ProvisionableStaffRole;
  department: string;
  branchId?: string | null;
  branchIds?: string[];
  academicLevel?: AcademicLevel | null;
  employeeId?: string | null;
  accountStatus?: 'ACTIVE' | 'INACTIVE';
  mustChangePassword?: boolean;
  mobile?: string;
}

export interface ExistingFacultyLookup {
  exists: boolean;
  isFaculty: boolean;
  userId?: string;
  email?: string | null;
  role?: string | null;
  facultyId?: string;
  name?: string | null;
  department?: string | null;
  branchId?: string | null;
  academicLevel?: AcademicLevel | null;
  employeeId?: string | null;
  assignedBranchIds: string[];
}

export interface HodExistingFacultyCheck {
  status: 'not_found' | 'role_conflict' | 'already_in_branch' | 'existing_available' | 'assigned';
  exists: boolean;
  isFaculty: boolean;
  facultyId?: string;
  name?: string | null;
  role?: string | null;
  branchName?: string | null;
  academicLevel?: AcademicLevel | null;
  message?: string;
  error?: string;
  rpcMissing?: boolean;
}

export async function hodInspectOrAssignExistingFaculty(
  emailRaw: string,
  assign = false,
  name?: string,
  client: SupabaseClient = supabase,
  targetBranchId?: string | null
): Promise<HodExistingFacultyCheck> {
  const email = emailRaw.trim().toLowerCase();
  if (!email) {
    return { status: 'not_found', exists: false, isFaculty: false };
  }

  const rpcPayload: Record<string, unknown> = {
    p_email: email,
    p_assign: assign,
    p_name: name?.trim() || null,
  };
  if (targetBranchId) {
    rpcPayload.p_target_branch_id = targetBranchId;
  }

  const { data, error } = await client.rpc('hod_inspect_or_assign_existing_faculty', rpcPayload);

  if (error) {
    if (isRpcMissing(error, 'hod_inspect_or_assign_existing_faculty')) {
      return { status: 'not_found', exists: false, isFaculty: false, rpcMissing: true };
    }
    return {
      status: 'role_conflict',
      exists: false,
      isFaculty: false,
      error: error.message || 'Unable to inspect existing Faculty account.',
    };
  }

  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const status = String(row.status ?? 'not_found') as HodExistingFacultyCheck['status'];
  return {
    status,
    exists: Boolean(row.exists),
    isFaculty: Boolean(row.is_faculty),
    facultyId: row.faculty_id ? String(row.faculty_id) : undefined,
    name: row.name ? String(row.name) : null,
    role: row.role ? String(row.role) : null,
    branchName: row.branch_name ? String(row.branch_name) : null,
    academicLevel: (row.academic_level as AcademicLevel | null) ?? null,
    message: row.message ? String(row.message) : undefined,
  };
}

export async function lookupExistingStaffByEmail(
  emailRaw: string,
  branches: BranchRow[],
  client: SupabaseClient = supabase
): Promise<ExistingFacultyLookup> {
  const email = emailRaw.trim().toLowerCase();
  if (!email) {
    return { exists: false, isFaculty: false, assignedBranchIds: [] };
  }

  // Prefer server-side SECURITY DEFINER resolution so orphan auth.users / profiles rows are detected cleanly.
  const rpcRes = await client.rpc('admin_resolve_existing_faculty_email', { p_email: email });
  if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
    const r = rpcRes.data as Record<string, unknown>;
    if (!r.exists) {
      return { exists: false, isFaculty: false, assignedBranchIds: [] };
    }

    const resolvedRole = String(r.role ?? '').trim().toUpperCase();
    const isFaculty = Boolean(r.is_faculty) || resolvedRole === 'FACULTY';
    const assignedBranchIds: string[] = Array.isArray(r.assigned_branch_ids)
      ? Array.from(new Set(r.assigned_branch_ids.map((x) => String(x ?? '').trim()).filter(Boolean)))
      : [];

    if (isFaculty && assignedBranchIds.length === 0) {
      const legacyBranchId = r.branch_id ? String(r.branch_id) : null;
      const legacyDept = String(r.department ?? '').trim().toLowerCase();
      const legacyLevel = String(r.academic_level ?? '').trim().toUpperCase();
      const legacyMatched = branches.find((b) =>
        legacyBranchId
          ? b.id === legacyBranchId
          : legacyDept !== '' &&
          b.branch_name.trim().toLowerCase() === legacyDept &&
          (!legacyLevel || b.academic_level === legacyLevel)
      );
      if (legacyMatched) assignedBranchIds.push(legacyMatched.id);
    }

    return {
      exists: true,
      isFaculty,
      userId: r.user_id ? String(r.user_id) : undefined,
      email: r.email ? String(r.email) : email,
      role: resolvedRole || null,
      facultyId: (r.faculty_id ?? r.user_id) ? String(r.faculty_id ?? r.user_id) : undefined,
      name: r.name ? String(r.name) : null,
      department: r.department ? String(r.department) : null,
      branchId: r.branch_id ? String(r.branch_id) : null,
      academicLevel: (r.academic_level as AcademicLevel | null) ?? null,
      employeeId: r.employee_id ? String(r.employee_id) : null,
      assignedBranchIds,
    };
  }

  const [{ data: existingProf }, { data: existingFac }] = await Promise.all([
    client.from('profiles').select('id,email,role,account_status').ilike('email', email).limit(1).maybeSingle(),
    client
      .from('faculty')
      .select('id,name,email,department,branch_id,academic_level,employee_id,account_status')
      .ilike('email', email)
      .limit(1)
      .maybeSingle(),
  ]);

  if (!existingProf?.id && !existingFac?.id) {
    return { exists: false, isFaculty: false, assignedBranchIds: [] };
  }

  const resolvedId = (existingFac?.id ?? existingProf?.id) as string | undefined;
  const resolvedRole = String(existingProf?.role ?? (existingFac?.id ? 'FACULTY' : '')).trim().toUpperCase();
  const isFaculty = Boolean(resolvedId && resolvedRole === 'FACULTY');
  const assignedBranchIds: string[] = [];

  if (existingFac?.id) {
    const fbRes = await fetchFacultyBranchesSafe({ facultyId: existingFac.id });
    for (const row of fbRes.data) {
      if (row.branch_id && !assignedBranchIds.includes(row.branch_id)) {
        assignedBranchIds.push(row.branch_id);
      }
    }
    if (assignedBranchIds.length === 0) {
      const legacyMatched = branches.find((b) =>
        existingFac.branch_id
          ? b.id === existingFac.branch_id
          : b.branch_name.trim().toLowerCase() === String(existingFac.department ?? '').trim().toLowerCase() &&
          (!existingFac.academic_level ||
            b.academic_level === String(existingFac.academic_level).trim().toUpperCase())
      );
      if (legacyMatched) assignedBranchIds.push(legacyMatched.id);
    }
  }

  return {
    exists: true,
    isFaculty,
    userId: (existingProf?.id ?? existingFac?.id) as string | undefined,
    email: ((existingFac?.email ?? existingProf?.email ?? email) as string | null) ?? null,
    role: resolvedRole || null,
    facultyId: resolvedId,
    name: (existingFac?.name as string | null) ?? null,
    department: (existingFac?.department as string | null) ?? null,
    branchId: (existingFac?.branch_id as string | null) ?? null,
    academicLevel: (existingFac?.academic_level as AcademicLevel | null) ?? null,
    employeeId: (existingFac?.employee_id as string | null) ?? null,
    assignedBranchIds,
  };
}

/** Returns an explicit conflict error when none of the selected branches are new for an existing Faculty. */
export function getFacultyBranchConflictError(
  selectedBranchIds: string[],
  existingAssignedBranchIds: string[],
  branches: BranchRow[]
): string | null {
  const existingSet = new Set(existingAssignedBranchIds.map((x) => x.trim()).filter(Boolean));
  const requestedClean = selectedBranchIds.map((x) => x.trim()).filter(Boolean);
  if (requestedClean.length === 0) return null;

  const newlyAdded = requestedClean.filter((id) => !existingSet.has(id));
  if (newlyAdded.length > 0) return null;

  const matchedNames = requestedClean
    .map((bid) => branches.find((b) => b.id === bid))
    .filter(Boolean)
    .map((b) => `${b!.academic_level} · ${b!.branch_name}`);
  return matchedNames.length > 0
    ? `Faculty already assigned to this branch (${matchedNames.join(', ')}). Select at least one unassigned branch.`
    : 'Faculty already assigned to this branch.';
}

export async function assignExistingFacultyToBranches(params: {
  facultyId: string;
  email: string;
  branchIds: string[];
  primaryBranchId?: string | null;
  name?: string;
  employeeId?: string | null;
  appendToExisting?: boolean;
  requireNewBranch?: boolean;
  existingAssignedBranchIds?: string[];
  branches: BranchRow[];
}): Promise<ProvisionStaffResult> {
  const email = params.email.trim().toLowerCase();
  if (inFlightEmails.has(email)) {
    return {
      ok: false,
      errorCategory: 'duplicate',
      error: `A branch assignment request for "${email}" is already in progress. Please wait.`,
    };
  }

  inFlightEmails.add(email);
  try {
    const existingIds = (params.existingAssignedBranchIds ?? []).map((x) => x.trim()).filter(Boolean);
    const requestedClean = params.branchIds.map((x) => x.trim()).filter(Boolean);

    if (params.requireNewBranch && requestedClean.length > 0) {
      const conflictError = getFacultyBranchConflictError(requestedClean, existingIds, params.branches);
      if (conflictError) {
        return { ok: false, errorCategory: 'duplicate', error: conflictError };
      }
    }

    const baseIds = params.appendToExisting ? existingIds : [];
    const targetIds = Array.from(new Set([...baseIds, ...requestedClean]));
    if (targetIds.length === 0) {
      return {
        ok: false,
        errorCategory: 'validation',
        error: 'Select at least one active branch for this Faculty member.',
      };
    }

    // Assign branches first so orphan profiles/auth.users accounts get their public.faculty row created atomically.
    const assignRes = await assignFacultyBranches({
      facultyId: params.facultyId,
      branchIds: targetIds,
      primaryBranchId: params.primaryBranchId ?? targetIds[0],
      branches: params.branches,
    });

    if (!assignRes.ok) {
      return {
        ok: false,
        errorCategory: 'constraint',
        error: assignRes.error || 'Failed to update branch assignments.',
      };
    }

    const patch: Record<string, unknown> = {};
    if (params.name?.trim()) patch.name = params.name.trim();
    if (params.employeeId !== undefined) patch.employee_id = params.employeeId?.trim() || null;

    if (Object.keys(patch).length > 0) {
      const { error: patchErr } = await supabase.from('faculty').update(patch).eq('id', params.facultyId);
      if (patchErr && !isMissingColumnError(patchErr)) {
        return {
          ok: false,
          errorCategory: 'constraint',
          error: patchErr.message,
        };
      }
    }

    return { ok: true, method: 'rpc', userId: params.facultyId };
  } finally {
    inFlightEmails.delete(email);
  }
}

export interface ProvisionStaffResult {
  ok: boolean;
  method?: 'edge' | 'rpc' | 'autoconfirm';
  userId?: string;
  error?: string;
  errorCategory?: ProvisioningErrorCategory;
  clearPasswords?: boolean;
}

export interface StaffProvisioningDeps {
  client?: SupabaseClient;
  createEphemeralClient?: () => SupabaseClient;
}

// Track only identical target-email requests currently in-flight on this tab so
// independent Lab Assistant / Faculty creations run concurrently without blocking each other.
const inFlightEmails = new Set<string>();

function isRpcMissing(err: { code?: string; message?: string } | null, fnName: string): boolean {
  if (!err) return false;
  const msg = String(err.message ?? '').toLowerCase();
  return (
    err.code === 'PGRST202' ||
    err.code === '42883' ||
    msg.includes(fnName.toLowerCase()) ||
    msg.includes('could not find the function')
  );
}

/**
 * Provisions a Faculty or Lab Assistant authentication & database account cleanly:
 * 1. Allows multiple independent staff creations in parallel (no global lock), while
 *    deduplicating concurrent identical-email submissions cleanly.
 * 2. Tries server-side Edge Function `hod-staff-manager` (service role `email_confirm: true` + atomic sync).
 * 3. When Edge Function is undeployed (`404` / `FunctionsFetchError` / `RelayError`), falls back to an
 *    isolated non-persisted `signUp()` client + `provision_finalize_staff_atomic` RPC (with legacy
 *    `hod_finalize_staff_account` fallback) so unrelated requests remain unblocked and consistent.
 */
export async function provisionHodStaffAccount(
  input: ProvisionStaffInput,
  deps: StaffProvisioningDeps = {}
): Promise<ProvisionStaffResult> {
  const client = deps.client ?? supabase;
  const makeEphemeral = deps.createEphemeralClient ?? createEphemeralAuthClient;
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const department = input.department.trim();
  const mobile = input.mobile?.trim() || undefined;
  const entityLabel = input.staffRole === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'Faculty';
  const accountStatus = input.accountStatus === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
  const requestedBranchIds =
    input.staffRole === 'FACULTY'
      ? Array.from(
        new Set(
          [...(input.branchIds ?? []), ...(input.branchId ? [input.branchId] : [])]
            .map((v) => v.trim())
            .filter(Boolean)
        )
      )
      : input.branchId
        ? [input.branchId]
        : [];
  const primaryBranchId = input.branchId ?? requestedBranchIds[0] ?? null;

  const syncMultiBranchFallback = async (userId: string): Promise<string | null> => {
    if (input.staffRole !== 'FACULTY' || requestedBranchIds.length === 0) return null;
    const { error: mbErr } = await client.rpc('admin_assign_faculty_branches', {
      p_faculty_id: userId,
      p_branch_ids: requestedBranchIds,
      p_primary_branch_id: primaryBranchId,
    });
    if (!mbErr) return null;
    if (isRpcMissing(mbErr, 'admin_assign_faculty_branches') || isMissingRelationError(mbErr)) {
      if (requestedBranchIds.length <= 1) return null;
      return 'Multi-branch Faculty assignment requires applying migration 033_faculty_multi_branch.sql in Supabase SQL Editor.';
    }
    return mbErr.message || 'Failed to sync additional Faculty branches.';
  };

  if (inFlightEmails.has(email)) {
    return {
      ok: false,
      errorCategory: 'duplicate',
      error: `A creation request for "${email}" is already in progress. Please wait for it to finish.`,
    };
  }

  inFlightEmails.add(email);
  try {
    const [{ data: existingFac }, { data: existingProf }] = await Promise.all([
      client.from('faculty').select('id,branch_id,department,academic_level').ilike('email', email).limit(1).maybeSingle(),
      client.from('profiles').select('id,role').ilike('email', email).limit(1).maybeSingle(),
    ]);

    if (input.staffRole === 'FACULTY' && (existingFac?.id || existingProf?.id)) {
      const resolvedRole = String(existingProf?.role ?? (existingFac?.id ? 'FACULTY' : '')).trim().toUpperCase();
      if (resolvedRole !== 'FACULTY') {
        return {
          ok: false,
          errorCategory: 'duplicate',
          error: `Cannot reuse "${email}": this email already belongs to an existing ${resolvedRole || 'portal'} account.`,
        };
      }

      const existingId = (existingFac?.id ?? existingProf?.id) as string;
      const existingFb = await fetchFacultyBranchesSafe({ facultyId: existingId });
      const existingBranchSet = new Set<string>(
        [
          ...existingFb.data.map((r) => String(r.branch_id ?? '').trim()),
          existingFac?.branch_id ? String(existingFac.branch_id).trim() : '',
        ].filter(Boolean)
      );

      if (requestedBranchIds.length > 0) {
        const missingIds = requestedBranchIds.filter((bid) => !existingBranchSet.has(bid));
        if (missingIds.length === 0) {
          return {
            ok: false,
            errorCategory: 'duplicate',
            error: 'Faculty already assigned to this branch.',
          };
        }

        const mergedBranchIds = Array.from(new Set([...Array.from(existingBranchSet), ...requestedBranchIds]));
        const { error: mergeErr } = await client.rpc('admin_assign_faculty_branches', {
          p_faculty_id: existingId,
          p_branch_ids: mergedBranchIds,
          p_primary_branch_id: (existingFac?.branch_id as string | null) ?? primaryBranchId ?? mergedBranchIds[0],
        });
        if (!mergeErr) {
          return { ok: true, method: 'rpc', userId: existingId };
        }
        if (!isRpcMissing(mergeErr, 'admin_assign_faculty_branches') && !isMissingRelationError(mergeErr)) {
          return {
            ok: false,
            errorCategory: 'constraint',
            error: mergeErr.message || 'Failed to assign existing Faculty to branch.',
          };
        }
      }

      return {
        ok: false,
        errorCategory: 'duplicate',
        error: 'Faculty already assigned to this branch.',
      };
    }

    if (existingFac?.id || existingProf?.id) {
      return {
        ok: false,
        errorCategory: 'duplicate',
        error: `Duplicate ${entityLabel}: an account with email "${email}" already exists.`,
      };
    }

    const { data: currentAuth } = await client.auth.getSession();
    if (!isSessionTokenValid(currentAuth.session)) {
      return {
        ok: false,
        errorCategory: 'unauthorized',
        error: 'Your session has expired. Please sign in again.',
      };
    }

    // Primary path: privileged Edge Function (bypasses signup mailer limits & handles atomic sync)
    try {
      const { data: fnData, error: fnErr } = await invokeEdgeWithResilience(
        () =>
          client.functions.invoke('hod-staff-manager', {
            body: {
              action: 'create_staff',
              name,
              email,
              password: input.password,
              staffRole: input.staffRole,
              department,
              branchId: primaryBranchId,
              branchIds: input.staffRole === 'FACULTY' ? requestedBranchIds : undefined,
              academicLevel: input.academicLevel ?? null,
              employeeId: input.employeeId ?? null,
              accountStatus,
              mustChangePassword: Boolean(input.mustChangePassword),
              mobile,
            },
          }),
        { timeoutMs: 25_000, retryable: false, circuitKey: 'hod-staff-manager' }
      );

      const payloadErr = (fnData as { error?: string } | null)?.error;
      if (!fnErr && !payloadErr) {
        const uid = (fnData as { userId?: string } | null)?.userId;
        return {
          ok: true,
          method: 'edge',
          userId: uid,
        };
      }

      const inspected = await inspectEdgeInvokeFailure(
        fnData,
        fnErr,
        `Unable to provision ${entityLabel} account.`
      );
      if (!inspected.fallbackAllowed) {
        const classified = classifyProvisioningError(
          { message: inspected.errorMessage, status: inspected.status },
          { entityLabel, email, status: inspected.status, fallback: inspected.errorMessage }
        );
        return {
          ok: false,
          errorCategory: classified.category,
          error: classified.message,
        };
      }
    } catch (invokeErr) {
      const classified = classifyProvisioningError(invokeErr, { entityLabel, email });
      if (classified.category === 'timeout') {
        return {
          ok: false,
          errorCategory: 'timeout',
          error: classified.message,
        };
      }
      // Network/relay unavailable on Edge endpoint -> continue with isolated fallback
    }

    // Fallback path: verify migration 033 readiness up front if >1 branch requested
    if (input.staffRole === 'FACULTY' && requestedBranchIds.length > 1) {
      const probe = await client.from('faculty_branches').select('id').limit(1);
      if (probe.error && (isMissingRelationError(probe.error) || isRpcMissing(probe.error, 'faculty_branches'))) {
        return {
          ok: false,
          errorCategory: 'server',
          error:
            'Multi-branch Faculty creation requires applying supabase/migrations/033_faculty_multi_branch.sql in Supabase SQL Editor first.',
        };
      }
    }

    // Fallback path: isolated non-persisted signUp (preserves caller's active browser session)
    const ephemeralAuth = makeEphemeral();
    let signUpData: any;
    let signUpError: any;
    try {
      const res = await ephemeralAuth.auth.signUp({
        email,
        password: input.password,
        options: {
          data: {
            name,
            role: input.staffRole,
            department,
            mobile,
            must_change_password: Boolean(input.mustChangePassword),
          },
        },
      });
      signUpData = res.data;
      signUpError = res.error;
    } catch (netErr) {
      const classified = classifyProvisioningError(netErr, { entityLabel, email });
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    }

    if (signUpError) {
      const classified = classifyProvisioningError(signUpError, {
        entityLabel,
        email,
        fallback: `Unable to create ${entityLabel} account.`,
      });
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    }

    const newUserId = signUpData?.user?.id;
    const hasIdentities =
      Array.isArray(signUpData?.user?.identities) && signUpData.user.identities.length > 0;

    if (!isValidUuid(newUserId) || !hasIdentities) {
      return {
        ok: false,
        errorCategory: 'duplicate',
        error: `Duplicate ${entityLabel}: an authentication account with email "${email}" already exists.`,
      };
    }

    // Prefer single-transaction atomic RPC (032) covering profiles + faculty + branch scope
    const atomicRes = await client.rpc('provision_finalize_staff_atomic', {
      p_user_id: newUserId,
      p_name: name,
      p_email: email,
      p_role: input.staffRole,
      p_department: department,
      p_branch_id: input.branchId ?? null,
      p_academic_level: input.academicLevel ?? null,
      p_employee_id: input.employeeId ?? null,
      p_account_status: accountStatus,
      p_must_change_password: Boolean(input.mustChangePassword),
    });

    if (!atomicRes.error) {
      const mbWarn = await syncMultiBranchFallback(newUserId);
      if (mbWarn) {
        return { ok: false, errorCategory: 'server', error: mbWarn, userId: newUserId };
      }
      return { ok: true, method: 'rpc', userId: newUserId };
    }

    if (!isRpcMissing(atomicRes.error, 'provision_finalize_staff_atomic')) {
      const classified = classifyProvisioningError(atomicRes.error, {
        entityLabel,
        email,
        fallback: `Authentication login created for "${email}", but staff database sync failed.`,
      });
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    }

    // Legacy fallback: 024 `hod_finalize_staff_account`
    const { data: rpcData, error: rpcErr } = await client.rpc('hod_finalize_staff_account', {
      p_user_id: newUserId,
      p_name: name,
      p_email: email,
      p_role: input.staffRole,
      p_department: department,
    });

    const rpcMissing = isRpcMissing(rpcErr, 'hod_finalize_staff_account');
    if (rpcErr && !rpcMissing) {
      const classified = classifyProvisioningError(rpcErr, {
        entityLabel,
        email,
        fallback: 'Auth user created, but staff provisioning failed.',
      });
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    }

    if (rpcMissing) {
      const { error: profErr } = await client
        .from('profiles')
        .upsert({ id: newUserId, email, role: input.staffRole }, { onConflict: 'id' });
      if (profErr) {
        const classified = classifyProvisioningError(profErr, {
          entityLabel,
          email,
          fallback: 'Failed to assign staff account role.',
        });
        return { ok: false, errorCategory: classified.category, error: classified.message };
      }

      const facPayload: Record<string, unknown> = {
        id: newUserId,
        name,
        email,
        department: department || null,
        branch_id: input.branchId ?? null,
        academic_level: input.academicLevel ?? null,
      };
      let facRes = await client.from('faculty').upsert(facPayload, { onConflict: 'id' });
      if (facRes.error && isMissingColumnError(facRes.error)) {
        facRes = await client
          .from('faculty')
          .upsert({ id: newUserId, name, email, department: department || null }, { onConflict: 'id' });
      }
      if (facRes.error) {
        const classified = classifyProvisioningError(facRes.error, {
          entityLabel,
          email,
          fallback: 'Failed to save staff department profile.',
        });
        return { ok: false, errorCategory: classified.category, error: classified.message };
      }

      if (!signUpData.user?.email_confirmed_at) {
        return {
          ok: false,
          errorCategory: 'server',
          clearPasswords: true,
          error:
            `${entityLabel} account created, but email confirmation is pending because the institutional provisioning service is not active yet. Confirm the user email or contact your Administrator before immediate login.`,
        };
      }

      const mbWarn = await syncMultiBranchFallback(newUserId);
      if (mbWarn) {
        return { ok: false, errorCategory: 'server', error: mbWarn, userId: newUserId };
      }
      return { ok: true, method: 'autoconfirm', userId: newUserId };
    }

    const confirmed = Boolean((rpcData as { confirmed?: boolean } | null)?.confirmed);
    if (!confirmed && !signUpData.user?.email_confirmed_at) {
      return {
        ok: false,
        errorCategory: 'server',
        clearPasswords: true,
        error: `${entityLabel} account created, but email confirmation could not be verified.`,
      };
    }

    if (input.branchId || input.academicLevel || input.employeeId || accountStatus !== 'ACTIVE') {
      const scopePatch: Record<string, unknown> = { account_status: accountStatus };
      if (input.branchId) scopePatch.branch_id = input.branchId;
      if (input.academicLevel) scopePatch.academic_level = input.academicLevel;
      if (input.employeeId) scopePatch.employee_id = input.employeeId;
      const { error: scopeErr } = await client.from('faculty').update(scopePatch).eq('id', newUserId);
      if (scopeErr && !isMissingColumnError(scopeErr)) {
        const classified = classifyProvisioningError(scopeErr, {
          entityLabel,
          email,
          fallback: 'Account created, but failed to assign department metadata.',
        });
        return { ok: false, errorCategory: classified.category, error: classified.message };
      }
    }

    const mbWarn = await syncMultiBranchFallback(newUserId);
    if (mbWarn) {
      return { ok: false, errorCategory: 'server', error: mbWarn, userId: newUserId };
    }
    return { ok: true, method: 'rpc', userId: newUserId };
  } finally {
    inFlightEmails.delete(email);
  }
}
