import type { SupabaseClient } from '@supabase/supabase-js';
import { createEphemeralAuthClient, supabase } from './supabaseClient';
import {
  classifyProvisioningError,
  isSessionTokenValid,
  isValidUuid,
  ProvisioningErrorCategory,
  sanitizeErrorMessage,
} from './security';
import { inspectEdgeInvokeFailure } from './edgeInvokeHelper';

export interface ProvisionAdminHodInput {
  name: string;
  email: string;
  password: string;
  employeeId?: string | null;
  branchId?: string | null;
  branchName?: string | null;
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

function isRpcMissingError(err: { code?: string; message?: string } | null, fnName: string): boolean {
  if (!err) return false;
  const msg = String(err.message ?? '').toLowerCase();
  return (
    err.code === 'PGRST202' ||
    msg.includes(fnName.toLowerCase()) ||
    msg.includes('could not find the function')
  );
}

/**
 * Provisions an HOD authentication + profile + `public.hods` + branch assignment record:
 * 1. Guards against duplicate emails in `profiles` and `hods` and verifies active Admin session.
 * 2. Tries `admin-hod-manager` Edge Function (`email_confirm: true` server-side).
 * 3. Falls back only when the Edge Function is unavailable (`404`/fetch/relay) using an isolated
 *    non-persisted `signUp()` client (`createEphemeralAuthClient`), checks `identities.length > 0`,
 *    calls `admin_register_hod_profile` RPC, and confirms immediate login readiness via
 *    `admin_confirm_provisioned_user` RPC (`025_admin_hod_auth_provisioning.sql`).
 */
export async function provisionAdminHodAccount(
  input: ProvisionAdminHodInput,
  deps: AdminProvisioningDeps = {}
): Promise<AdminProvisionResult> {
  const client = deps.client ?? supabase;
  const makeEphemeral = deps.createEphemeralClient ?? createEphemeralAuthClient;
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const employeeId = input.employeeId?.trim() || null;
  const branchId = input.branchId || null;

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
      client.from('profiles').select('id').ilike('email', email).limit(1).maybeSingle(),
      client.from('hods').select('id').ilike('email', email).limit(1).maybeSingle(),
    ]);

    if (existingProf?.id || existingHod?.id) {
      return {
        ok: false,
        error: `An institutional account with email "${email}" already exists.`,
      };
    }

    const { data: currentAuth } = await client.auth.getSession();
    if (!isSessionTokenValid(currentAuth.session)) {
      return {
        ok: false,
        error: 'Your administrator session expired. Please sign in again.',
      };
    }

    // Primary Path: Privileged Edge Function
    try {
      const { data: fnData, error: fnErr } = await client.functions.invoke('admin-hod-manager', {
        body: {
          action: 'create_hod',
          name,
          email,
          employeeId,
          branchId,
          password: input.password,
          accountStatus: input.accountStatus,
          replaceExisting: input.replaceExisting,
          mustChangePassword: input.mustChangePassword,
        },
      });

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
      if (!inspected.fallbackAllowed) {
        return { ok: false, error: inspected.errorMessage };
      }
    } catch {
      // Edge Function unavailable -> continue with isolated ephemeral client + SQL RPC
    }

    // Fallback Path: Isolated non-persisted Auth signUp (preserves Admin's browser session)
    const ephemeralAuth = makeEphemeral();
    const { data: signUpData, error: signUpErr } = await ephemeralAuth.auth.signUp({
      email,
      password: input.password,
      options: {
        data: {
          role: 'HOD',
          name,
          department: input.branchName ?? undefined,
          must_change_password: input.mustChangePassword,
        },
      },
    });

    if (signUpErr) {
      return {
        ok: false,
        error: sanitizeErrorMessage(signUpErr, 'Unable to create HOD authentication account.'),
      };
    }

    const newUserId = signUpData?.user?.id;
    const hasIdentities =
      Array.isArray(signUpData?.user?.identities) && signUpData.user.identities.length > 0;

    if (!isValidUuid(newUserId) || !hasIdentities) {
      return {
        ok: false,
        error: `An authentication account with email "${email}" already exists. Use a unique institutional email.`,
      };
    }

    const { data: registeredHodId, error: regErr } = await client.rpc('admin_register_hod_profile', {
      p_user_id: newUserId,
      p_name: name,
      p_email: email,
      p_employee_id: employeeId,
      p_branch_id: branchId,
      p_status: input.accountStatus,
      p_replace_existing: input.replaceExisting,
      p_must_change_password: input.mustChangePassword,
    });

    if (regErr) {
      return {
        ok: false,
        error: sanitizeErrorMessage(regErr, 'Auth user created, but HOD profile/branch assignment failed.'),
      };
    }

    // Confirm email confirmation status cleanly via migration 025 RPC
    const { data: confirmData, error: confirmErr } = await client.rpc(
      'admin_confirm_provisioned_user',
      { p_user_id: newUserId, p_email: email }
    );

    const confirmRpcMissing = isRpcMissingError(confirmErr, 'admin_confirm_provisioned_user');
    if (confirmErr && !confirmRpcMissing) {
      return {
        ok: false,
        error: sanitizeErrorMessage(
          confirmErr,
          'HOD profile created, but email confirmation check failed.'
        ),
      };
    }

    if (confirmRpcMissing) {
      if (signUpData.user?.email_confirmed_at) {
        return {
          ok: true,
          method: 'autoconfirm',
          userId: newUserId,
          hodId: typeof registeredHodId === 'string' ? registeredHodId : undefined,
        };
      }
      return {
        ok: false,
        clearPasswords: true,
        error:
          'HOD record created, but email confirmation is pending because the administrative provisioning service has not been activated yet. Contact your system administrator before HOD sign-in.',
      };
    }

    const confirmed = Boolean((confirmData as { confirmed?: boolean } | null)?.confirmed);
    if (!confirmed && !signUpData.user?.email_confirmed_at) {
      return {
        ok: false,
        clearPasswords: true,
        error: 'HOD account created, but email confirmation could not be verified.',
      };
    }

    return {
      ok: true,
      method: 'rpc',
      userId: newUserId,
      hodId: typeof registeredHodId === 'string' ? registeredHodId : undefined,
    };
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
  const makeEphemeral = deps.createEphemeralClient ?? createEphemeralAuthClient;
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
      client.from('profiles').select('id,role').ilike('email', email).limit(1).maybeSingle(),
      isStaffRole
        ? client.from('faculty').select('id,branch_id').ilike('email', email).limit(1).maybeSingle()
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
        error: mergeErr.message || 'Unable to assign existing Faculty to the selected branch(es).',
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

    // Primary Path: Edge Function server-side user creation (atomic profiles + faculty for staff roles)
    try {
      const { data: fnData, error: fnErr } = await client.functions.invoke('admin-hod-manager', {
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
      });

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
        return { ok: false, errorCategory: 'timeout', error: classified.message };
      }
      // Fall through to isolated ephemeral client + SQL finalization
    }

    // Fallback Path: Isolated ephemeral signUp
    const ephemeralAuth = makeEphemeral();
    let signUpData: any;
    let signUpErr: any;
    try {
      const res = await ephemeralAuth.auth.signUp({
        email,
        password: input.password,
        options: {
          data: {
            role: normalizedRole,
            name: input.name?.trim() || undefined,
            department: input.department?.trim() || undefined,
            must_change_password: mustChangePassword,
          },
        },
      });
      signUpData = res.data;
      signUpErr = res.error;
    } catch (netErr) {
      const classified = classifyProvisioningError(netErr, { entityLabel, email });
      return { ok: false, errorCategory: classified.category, error: classified.message };
    }

    if (signUpErr) {
      const classified = classifyProvisioningError(signUpErr, {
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

    // Atomic RPC (032) when creating FACULTY / LAB_ASSISTANT with directory details
    if (normalizedRole === 'FACULTY' && requestedBranchIds.length > 1) {
      const probe = await client.from('faculty_branches').select('id').limit(1);
      if (probe.error && (probe.error.code === '42P01' || probe.error.code === 'PGRST205')) {
        return {
          ok: false,
          errorCategory: 'server',
          error:
            'Multi-branch Faculty creation requires applying supabase/migrations/033_faculty_multi_branch.sql in Supabase SQL Editor first.',
        };
      }
    }

    if (isStaffRole && input.name?.trim() && input.department?.trim()) {
      const atomicRes = await client.rpc('provision_finalize_staff_atomic', {
        p_user_id: newUserId,
        p_name: input.name.trim(),
        p_email: email,
        p_role: normalizedRole,
        p_department: input.department.trim(),
        p_branch_id: primaryBranchId,
        p_academic_level: input.academicLevel ?? null,
        p_employee_id: input.employeeId?.trim() || null,
        p_account_status: 'ACTIVE',
        p_must_change_password: mustChangePassword,
      });

      if (!atomicRes.error) {
        if (normalizedRole === 'FACULTY' && requestedBranchIds.length > 0) {
          const { error: mbErr } = await client.rpc('admin_assign_faculty_branches', {
            p_faculty_id: newUserId,
            p_branch_ids: requestedBranchIds,
            p_primary_branch_id: primaryBranchId,
          });
          if (mbErr && !isRpcMissingError(mbErr, 'admin_assign_faculty_branches')) {
            return {
              ok: false,
              errorCategory: 'constraint',
              error: mbErr.message || 'User created, but multi-branch assignment failed.',
            };
          }
          if (mbErr && requestedBranchIds.length > 1) {
            return {
              ok: false,
              errorCategory: 'server',
              error:
                'Multi-branch Faculty assignment requires applying supabase/migrations/033_faculty_multi_branch.sql first.',
            };
          }
        }
        return { ok: true, method: 'rpc', userId: newUserId, staffSynced: true };
      }
      if (!isRpcMissingError(atomicRes.error, 'provision_finalize_staff_atomic')) {
        const classified = classifyProvisioningError(atomicRes.error, {
          entityLabel,
          email,
          fallback: 'Auth user created, but staff directory creation failed.',
        });
        return { ok: false, errorCategory: classified.category, error: classified.message };
      }
    }

    const { data: finalizeData, error: finalizeErr } = await client.rpc(
      'admin_finalize_user_account',
      {
        p_user_id: newUserId,
        p_email: email,
        p_role: normalizedRole,
        p_must_change_password: mustChangePassword,
      }
    );

    const finalizeMissing = isRpcMissingError(finalizeErr, 'admin_finalize_user_account');
    if (finalizeErr && !finalizeMissing) {
      const classified = classifyProvisioningError(finalizeErr, {
        entityLabel,
        email,
        fallback: 'Auth user created, but role profile creation failed.',
      });
      return {
        ok: false,
        errorCategory: classified.category,
        error: classified.message,
      };
    }

    if (finalizeMissing) {
      const { error: profileError } = await client
        .from('profiles')
        .upsert(
          { id: newUserId, email, role: normalizedRole },
          { onConflict: 'id' }
        );
      if (profileError) {
        const classified = classifyProvisioningError(profileError, {
          entityLabel,
          email,
          fallback: 'Unable to assign role profile.',
        });
        return {
          ok: false,
          errorCategory: classified.category,
          error: classified.message,
        };
      }

      if (signUpData.user?.email_confirmed_at) {
        return { ok: true, method: 'autoconfirm', userId: newUserId };
      }
      return {
        ok: false,
        errorCategory: 'server',
        clearPasswords: true,
        error:
          'User account created, but email confirmation is pending because the administrative provisioning service is not active yet.',
      };
    }

    const confirmed = Boolean((finalizeData as { confirmed?: boolean } | null)?.confirmed);
    if (!confirmed && !signUpData.user?.email_confirmed_at) {
      return {
        ok: false,
        errorCategory: 'server',
        clearPasswords: true,
        error: 'User account created, but email confirmation could not be verified.',
      };
    }

    return { ok: true, method: 'rpc', userId: newUserId };
  } finally {
    inFlightAdminEmails.delete(email);
  }
}
