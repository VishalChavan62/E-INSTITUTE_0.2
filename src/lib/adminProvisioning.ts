import type { SupabaseClient } from '@supabase/supabase-js';
import { createEphemeralAuthClient, supabase } from './supabaseClient';
import { isSessionTokenValid, isValidUuid, sanitizeErrorMessage } from './security';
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
}

export interface AdminProvisionResult {
  ok: boolean;
  method?: 'edge' | 'rpc' | 'autoconfirm';
  userId?: string;
  hodId?: string;
  error?: string;
  clearPasswords?: boolean;
}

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

  const { data: existingProfile } = await client
    .from('profiles')
    .select('id')
    .ilike('email', email)
    .limit(1)
    .maybeSingle();

  if (existingProfile?.id) {
    return {
      ok: false,
      error: `An account profile with email "${email}" already exists.`,
    };
  }

  const { data: currentAuth } = await client.auth.getSession();
  if (!isSessionTokenValid(currentAuth.session)) {
    return {
      ok: false,
      error: 'Your administrator session has expired. Please sign in again.',
    };
  }

  // Primary Path: Edge Function server-side user creation
  try {
    const { data: fnData, error: fnErr } = await client.functions.invoke('admin-hod-manager', {
      body: {
        action: 'create_user',
        email,
        password: input.password,
        role: normalizedRole,
        mustChangePassword,
      },
    });

    const payloadErr = (fnData as { error?: string } | null)?.error;
    if (!fnErr && !payloadErr) {
      return {
        ok: true,
        method: 'edge',
        userId: (fnData as { userId?: string } | null)?.userId,
      };
    }

    const inspected = await inspectEdgeInvokeFailure(
      fnData,
      fnErr,
      'Unable to create user account.'
    );
    if (!inspected.fallbackAllowed) {
      return { ok: false, error: inspected.errorMessage };
    }
  } catch {
    // Fall through to isolated ephemeral client + SQL finalization
  }

  // Fallback Path: Isolated ephemeral signUp
  const ephemeralAuth = makeEphemeral();
  const { data: signUpData, error: signUpErr } = await ephemeralAuth.auth.signUp({
    email,
    password: input.password,
    options: {
      data: {
        role: normalizedRole,
        must_change_password: mustChangePassword,
      },
    },
  });

  if (signUpErr) {
    return {
      ok: false,
      error: sanitizeErrorMessage(signUpErr, 'Unable to create user account.'),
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
    return {
      ok: false,
      error: sanitizeErrorMessage(finalizeErr, 'Auth user created, but role profile creation failed.'),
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
      return {
        ok: false,
        error: sanitizeErrorMessage(profileError, 'Unable to assign role profile.'),
      };
    }

    if (signUpData.user?.email_confirmed_at) {
      return { ok: true, method: 'autoconfirm', userId: newUserId };
    }
    return {
      ok: false,
      clearPasswords: true,
      error:
        'User account created, but email confirmation is pending because the administrative provisioning service is not active yet.',
    };
  }

  const confirmed = Boolean((finalizeData as { confirmed?: boolean } | null)?.confirmed);
  if (!confirmed && !signUpData.user?.email_confirmed_at) {
    return {
      ok: false,
      clearPasswords: true,
      error: 'User account created, but email confirmation could not be verified.',
    };
  }

  return { ok: true, method: 'rpc', userId: newUserId };
}
