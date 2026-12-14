import type { SupabaseClient } from '@supabase/supabase-js';
import { createEphemeralAuthClient, supabase } from './supabaseClient';
import { isSessionTokenValid, isValidUuid, sanitizeErrorMessage } from './security';
import { inspectEdgeInvokeFailure } from './edgeInvokeHelper';
import { AcademicLevel, isMissingColumnError } from './adminHelpers';

export type ProvisionableStaffRole = 'FACULTY' | 'LAB_ASSISTANT';

export interface ProvisionStaffInput {
  name: string;
  email: string;
  password: string;
  staffRole: ProvisionableStaffRole;
  department: string;
  branchId?: string | null;
  academicLevel?: AcademicLevel | null;
  mobile?: string;
}

export interface ProvisionStaffResult {
  ok: boolean;
  method?: 'edge' | 'rpc' | 'autoconfirm';
  userId?: string;
  error?: string;
  clearPasswords?: boolean;
}

export interface StaffProvisioningDeps {
  client?: SupabaseClient;
  createEphemeralClient?: () => SupabaseClient;
}

/**
 * Provisions a Faculty or Lab Assistant authentication & database account cleanly:
 * 1. Verifies non-duplication in profiles/faculty and valid active HOD/Admin session.
 * 2. Tries server-side Edge Function `hod-staff-manager` (service role `email_confirm: true`).
 * 3. When Edge Function is undeployed (404 / FunctionsFetchError / RelayError), falls back to an
 *    isolated non-persisted `signUp()` client + `hod_finalize_staff_account` RPC so the HOD's own
 *    session is never swapped and the new staff account is immediately login-ready.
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

  const [{ data: existingFac }, { data: existingProf }] = await Promise.all([
    client.from('faculty').select('id').ilike('email', email).limit(1).maybeSingle(),
    client.from('profiles').select('id').ilike('email', email).limit(1).maybeSingle(),
  ]);

  if (existingFac?.id || existingProf?.id) {
    return {
      ok: false,
      error: `A staff or user account with email "${email}" already exists.`,
    };
  }

  const { data: currentAuth } = await client.auth.getSession();
  if (!isSessionTokenValid(currentAuth.session)) {
    return {
      ok: false,
      error: 'Your HOD session has expired. Please sign in again.',
    };
  }

  // Primary path: privileged Edge Function
  try {
    const { data: fnData, error: fnErr } = await client.functions.invoke('hod-staff-manager', {
      body: {
        action: 'create_staff',
        name,
        email,
        password: input.password,
        staffRole: input.staffRole,
        department,
        mobile,
      },
    });

    const payloadErr = (fnData as { error?: string } | null)?.error;
    if (!fnErr && !payloadErr) {
      const uid = (fnData as { userId?: string } | null)?.userId;
      if (uid && (input.branchId || input.academicLevel)) {
        const scopePatch: Record<string, any> = {};
        if (input.branchId) scopePatch.branch_id = input.branchId;
        if (input.academicLevel) scopePatch.academic_level = input.academicLevel;
        const { error: scopeErr } = await client.from('faculty').update(scopePatch).eq('id', uid);
        if (scopeErr && !isMissingColumnError(scopeErr)) {
          // Non-fatal if branch_id/academic_level already set cleanly
        }
      }
      return {
        ok: true,
        method: 'edge',
        userId: uid,
      };
    }

    const inspected = await inspectEdgeInvokeFailure(fnData, fnErr);
    if (!inspected.fallbackAllowed) {
      return { ok: false, error: inspected.errorMessage };
    }
  } catch {
    // Network/relay failure invoking Edge Function -> proceed with isolated fallback
  }

  // Fallback path: isolated non-persisted signUp (preserves caller's active browser session)
  const ephemeralAuth = makeEphemeral();
  const { data: signUpData, error: signUpError } = await ephemeralAuth.auth.signUp({
    email,
    password: input.password,
    options: {
      data: {
        name,
        role: input.staffRole,
        department,
        mobile,
      },
    },
  });

  if (signUpError) {
    return {
      ok: false,
      error: sanitizeErrorMessage(signUpError, 'Unable to create staff account.'),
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

  // Finalize email confirmation & atomic profiles + faculty upsert using HOD session
  const { data: rpcData, error: rpcErr } = await client.rpc('hod_finalize_staff_account', {
    p_user_id: newUserId,
    p_name: name,
    p_email: email,
    p_role: input.staffRole,
    p_department: department,
  });

  const rpcMissing =
    Boolean(rpcErr) &&
    (rpcErr?.code === 'PGRST202' ||
      String(rpcErr?.message ?? '').toLowerCase().includes('hod_finalize_staff_account') ||
      String(rpcErr?.message ?? '').toLowerCase().includes('could not find the function'));

  if (rpcErr && !rpcMissing) {
    return {
      ok: false,
      error: sanitizeErrorMessage(rpcErr, 'Auth user created, but staff provisioning failed.'),
    };
  }

  if (rpcMissing) {
    const { error: profErr } = await client
      .from('profiles')
      .upsert(
        { id: newUserId, email, role: input.staffRole },
        { onConflict: 'id' }
      );
    if (profErr) {
      return {
        ok: false,
        error: sanitizeErrorMessage(profErr, 'Failed to assign staff account role.'),
      };
    }

    const { error: facErr } = await client
      .from('faculty')
      .upsert(
        {
          id: newUserId,
          name,
          email,
          department: department || null,
        },
        { onConflict: 'id' }
      );
    if (facErr) {
      return {
        ok: false,
        error: sanitizeErrorMessage(facErr, 'Failed to save staff department profile.'),
      };
    }

    if (!signUpData.user?.email_confirmed_at) {
      return {
        ok: false,
        clearPasswords: true,
        error:
          'Staff account created, but email confirmation is pending because the institutional provisioning service is not active yet. Confirm the user email or contact your Administrator before immediate login.',
      };
    }

    return { ok: true, method: 'autoconfirm', userId: newUserId };
  }

  const confirmed = Boolean((rpcData as { confirmed?: boolean } | null)?.confirmed);
  if (!confirmed && !signUpData.user?.email_confirmed_at) {
    return {
      ok: false,
      clearPasswords: true,
      error: 'Staff account created, but email confirmation could not be verified.',
    };
  }

  if (input.branchId || input.academicLevel) {
    const scopePatch: Record<string, any> = {};
    if (input.branchId) scopePatch.branch_id = input.branchId;
    if (input.academicLevel) scopePatch.academic_level = input.academicLevel;
    await client.from('faculty').update(scopePatch).eq('id', newUserId);
  }

  return { ok: true, method: 'rpc', userId: newUserId };
}
