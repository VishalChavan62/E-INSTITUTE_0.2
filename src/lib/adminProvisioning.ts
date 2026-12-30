import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';
import {
  classifyProvisioningError,
  escapeLikePattern,
  isSessionTokenValid,
  ProvisioningErrorCategory,
  sanitizeErrorMessage,
} from './security';
import { inspectEdgeInvokeFailure, invokeEdgeWithResilience } from './edgeInvokeHelper';

export interface ProvisionAdminHodInput {
  name: string;
  email: string;
  password: string;
  employeeId?: string | null;
  branchId?: string | null;
  branchName?: string | null;
  groupCode?: string | null;
  accountStatus: 'ACTIVE' | 'DISABLED';
  replaceExisting: boolean;
  mustChangePassword: boolean;
}

export interface ProvisionAdminUserInput {
  email: string;
  password: string;
  role: string;
  mustChangePassword?: boolean;
  name?: string;
  department?: string | null;
  branchId?: string | null;
  branchIds?: string[];
  academicLevel?: 'DIPLOMA' | 'DEGREE' | null;
  employeeId?: string | null;
}

export interface AdminProvisionResult {
  ok: boolean;
  method?: 'edge' | 'rpc' | 'autoconfirm';
  userId?: string;
  hodId?: string;
  staffSynced?: boolean;
  error?: string;
  errorCategory?: ProvisioningErrorCategory;
  clearPasswords?: boolean;
}

const inFlightAdminEmails = new Set<string>();

export interface AdminProvisioningDeps {
  client?: SupabaseClient;
  createEphemeralClient?: () => SupabaseClient;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Provisions an HOD authentication + profile + `public.hods` + branch assignment record:
 * 1. Guards against duplicate emails in `profiles` and `hods` and verifies active Admin session.
 * 2. Invokes the privileged `admin-hod-manager` Edge Function (`email_confirm: true` server-side)
 *    with an `x-idempotency-key` header.
 * 3. Never falls back to public client-side `auth.signUp()` when server-side provisioning fails
 *    or is unavailable; returns explicit, safe error messages instead.
 */
export async function provisionAdminHodAccount(
  input: ProvisionAdminHodInput,
  deps: AdminProvisioningDeps = {}
): Promise<AdminProvisionResult> {
  const client = deps.client ?? supabase;
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const employeeId = input.employeeId?.trim() || null;
  const groupCode = input.groupCode?.trim().toUpperCase() || null;
  const branchId = groupCode ? null : (input.branchId || null);

  if (groupCode && input.branchId) {
    return {
      ok: false,
      errorCategory: 'validation',
      error: 'Select either a Department Group or an individual branch, not both.',
    };
  }

  if (inFlightAdminEmails.has(email)) {
    return {
      ok: false,
      errorCategory: 'duplicate',
      error: `An HOD creation request for "${email}" is already in progress. Please wait for it to finish.`,
    };
  }

  inFlightAdminEmails.add(email);
  try {
    const [{ data: existingProf }, { data: existingHod }] = await Promise.all([
      client.from('profiles').select('id').ilike('email', escapeLikePattern(email)).limit(1).maybeSingle(),
      client.from('hods').select('id').ilike('email', escapeLikePattern(email)).limit(1).maybeSingle(),
    ]);

    if (existingProf?.id || existingHod?.id) {
      return {
        ok: false,
        errorCategory: 'duplicate',
        error: `An institutional account with email "${email}" already exists.`,
      };
    }

    const { data: currentAuth } = await client.auth.getSession();
    if (!isSessionTokenValid(currentAuth.session)) {
      return {
        ok: false,
        errorCategory: 'unauthorized',
        error: 'Your administrator session expired. Please sign in again.',
      };
    }

    try {
      const idempotencyKey = createIdempotencyKey();
      const { data: fnData, error: fnErr } = await invokeEdgeWithResilience(
        (_signal, headers) =>
          client.functions.invoke('admin-hod-manager', {
            headers,
            body: {
              action: 'create_hod',
              name,
              email,
              employeeId,
              branchId,
              groupCode,
              password: input.password,
              accountStatus: input.accountStatus,
              replaceExisting: input.replaceExisting,
              mustChangePassword: input.mustChangePassword,
            },
          }),
        { timeoutMs: 25_000, retryable: false, idempotencyKey, circuitKey: 'admin-hod-manager' }
      );

      const payloadErr = (fnData as { error?: string } | null)?.error;
      if (!fnErr && !payloadErr) {
        return {
          ok: true,
          method: 'edge',
          userId: (fnData as { userId?: string } | null)?.userId,
          hodId: (fnData as { hodId?: string } | null)?.hodId,
        };
      }

      const inspected = await inspectEdgeInvokeFailure(
        fnData,
        fnErr,
        'Unable to provision HOD account.'
      );
      if (inspected.fallbackAllowed) {
        return {
          ok: false,
          errorCategory: 'server',
          error:
            'Server-side HOD provisioning service (admin-hod-manager) is unavailable or not deployed. Contact your administrator.',
        };
      }
      if (inspected.status === 429) {
        return {
          ok: false,
          errorCategory: 'rate_limit',
          error:
            inspected.errorMessage ||
            'Server-side provisioning rate limit reached (HTTP 429). Wait a moment and retry.',
        };
      }
      const classified = classifyProvisioningError(
        { message: inspected.errorMessage, status: inspected.status },
        { entityLabel: 'HOD', email, status: inspected.status, fallback: inspected.errorMessage }
      );
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    } catch (invokeErr) {
      const classified = classifyProvisioningError(invokeErr, { entityLabel: 'HOD', email });
      return {
        ok: false,
        errorCategory: classified.category === 'timeout' ? 'timeout' : 'network',
        error:
          classified.category === 'timeout'
            ? classified.message
            : 'Unable to reach server-side HOD provisioning service (admin-hod-manager). Check your connection and retry.',
      };
    }
  } finally {
    inFlightAdminEmails.delete(email);
  }
}

/**
 * Provisions a general institutional user account from `/admin/users/create` without swapping
 * the active Admin session or leaving unconfirmed Auth logins when mailer autoconfirm is off.
 */
export async function provisionAdminUserAccount(
  input: ProvisionAdminUserInput,
  deps: AdminProvisioningDeps = {}
): Promise<AdminProvisionResult> {
  const client = deps.client ?? supabase;
  const email = input.email.trim().toLowerCase();
  const normalizedRole = input.role.trim().toUpperCase();
  const mustChangePassword = Boolean(input.mustChangePassword);
  const isStaffRole = normalizedRole === 'FACULTY' || normalizedRole === 'LAB_ASSISTANT';
  const entityLabel = normalizedRole === 'LAB_ASSISTANT' ? 'Lab Assistant' : 'User';
  const requestedBranchIds =
    normalizedRole === 'FACULTY'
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

  if (inFlightAdminEmails.has(email)) {
    return {
      ok: false,
      errorCategory: 'duplicate',
      error: `A creation request for "${email}" is already in progress. Please wait for it to finish.`,
    };
  }

  inFlightAdminEmails.add(email);
  try {
    const [{ data: existingProfile }, { data: existingFaculty }] = await Promise.all([
      client.from('profiles').select('id,role').ilike('email', escapeLikePattern(email)).limit(1).maybeSingle(),
      isStaffRole
        ? client.from('faculty').select('id,branch_id').ilike('email', escapeLikePattern(email)).limit(1).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    if (normalizedRole === 'FACULTY' && (existingProfile?.id || existingFaculty?.id)) {
      const resolvedRole = String(existingProfile?.role ?? (existingFaculty?.id ? 'FACULTY' : '')).trim().toUpperCase();
      if (resolvedRole !== 'FACULTY') {
        return {
          ok: false,
          errorCategory: 'duplicate',
          error: `Cannot reuse "${email}": this email already belongs to an existing ${resolvedRole || 'portal'} account.`,
        };
      }

      const existingId = (existingFaculty?.id ?? existingProfile?.id) as string;
      const fbRes = await client
        .from('faculty_branches')
        .select('branch_id,status')
        .eq('faculty_id', existingId);
      const existingSet = new Set<string>(
        [
          ...((fbRes.data ?? [])
            .filter((r: { status?: string | null }) => String(r.status ?? 'ACTIVE').toUpperCase() === 'ACTIVE')
            .map((r: { branch_id?: string | null }) => String(r.branch_id ?? '').trim())),
          existingFaculty?.branch_id ? String(existingFaculty.branch_id).trim() : '',
        ].filter(Boolean)
      );
      const newIds = requestedBranchIds.filter((bid) => !existingSet.has(bid));
      if (newIds.length === 0) {
        return {
          ok: false,
          errorCategory: 'duplicate',
          error: 'Faculty already assigned to this branch.',
        };
      }

      const mergedIds = Array.from(new Set([...Array.from(existingSet), ...requestedBranchIds]));
      const { error: mergeErr } = await client.rpc('admin_assign_faculty_branches', {
        p_faculty_id: existingId,
        p_branch_ids: mergedIds,
        p_primary_branch_id: (existingFaculty?.branch_id as string | null) ?? primaryBranchId ?? mergedIds[0],
      });
      if (!mergeErr) {
        return { ok: true, method: 'rpc', userId: existingId, staffSynced: true };
      }
      return {
        ok: false,
        errorCategory: 'constraint',
        error: sanitizeErrorMessage(mergeErr, 'Unable to assign existing Faculty to the selected branch(es).'),
      };
    }

    if (existingProfile?.id || existingFaculty?.id) {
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
        error: 'Your administrator session has expired. Please sign in again.',
      };
    }

    // Server-side user creation via admin-hod-manager (never falls back to public signUp)
    try {
      const idempotencyKey = createIdempotencyKey();
      const { data: fnData, error: fnErr } = await invokeEdgeWithResilience(
        (_signal, headers) =>
          client.functions.invoke('admin-hod-manager', {
            headers,
            body: {
              action: 'create_user',
              email,
              password: input.password,
              role: normalizedRole,
              mustChangePassword,
              name: input.name?.trim() || undefined,
              department: input.department?.trim() || undefined,
              branchId: primaryBranchId || undefined,
              branchIds: normalizedRole === 'FACULTY' ? requestedBranchIds : undefined,
              academicLevel: input.academicLevel || undefined,
              employeeId: input.employeeId?.trim() || undefined,
            },
          }),
        { timeoutMs: 25_000, retryable: false, idempotencyKey, circuitKey: 'admin-hod-manager' }
      );

      const payloadErr = (fnData as { error?: string } | null)?.error;
      if (!fnErr && !payloadErr) {
        return {
          ok: true,
          method: 'edge',
          userId: (fnData as { userId?: string } | null)?.userId,
          staffSynced: Boolean((fnData as { staffSynced?: boolean } | null)?.staffSynced),
        };
      }

      const inspected = await inspectEdgeInvokeFailure(
        fnData,
        fnErr,
        `Unable to create ${entityLabel} account.`
      );
      if (inspected.fallbackAllowed) {
        return {
          ok: false,
          errorCategory: 'server',
          error: `Server-side ${entityLabel} provisioning service (admin-hod-manager) is unavailable or not deployed. Contact your administrator.`,
        };
      }
      if (inspected.status === 429) {
        return {
          ok: false,
          errorCategory: 'rate_limit',
          error:
            inspected.errorMessage ||
            'Server-side provisioning rate limit reached (HTTP 429). Wait a moment and retry.',
        };
      }
      const classified = classifyProvisioningError(
        { message: inspected.errorMessage, status: inspected.status },
        { entityLabel, email, status: inspected.status, fallback: inspected.errorMessage }
      );
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    } catch (invokeErr) {
      const classified = classifyProvisioningError(invokeErr, { entityLabel, email });
      return {
        ok: false,
        errorCategory: classified.category === 'timeout' ? 'timeout' : 'network',
        error:
          classified.category === 'timeout'
            ? classified.message
            : `Unable to reach server-side ${entityLabel} provisioning service (admin-hod-manager). Check your connection and retry.`,
      };
    }
  } finally {
    inFlightAdminEmails.delete(email);
  }
}
