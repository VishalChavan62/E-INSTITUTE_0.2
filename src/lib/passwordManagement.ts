import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';
import { inspectEdgeInvokeFailure, invokeEdgeWithResilience } from './edgeInvokeHelper';
import {
  isSessionTokenValid,
  isValidUuid,
  sanitizeErrorMessage,
  validateStrongPassword,
} from './security';

export interface PasswordResetTarget {
  /** For HOD targets: `hods.id`; for Staff targets: `faculty.id` (`profiles.id`). */
  id: string;
  userId?: string | null;
  name: string;
  email: string;
  role: 'HOD' | 'FACULTY' | 'LAB_ASSISTANT';
  branchLabel?: string | null;
}

export interface PasswordResetResult {
  ok: boolean;
  method?: 'edge' | 'rpc';
  email?: string;
  userId?: string;
  mustChangePassword?: boolean;
  error?: string;
}

export interface PasswordResetAuditRow {
  id: string;
  actor_email: string | null;
  actor_role: string;
  target_email: string | null;
  target_role: string;
  department: string | null;
  reset_via: string;
  must_change_password: boolean;
  status: 'SUCCESS' | 'DENIED' | 'FAILED';
  failure_reason: string | null;
  created_at: string;
}

export interface PasswordManagementDeps {
  client?: SupabaseClient;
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
 * Resets an HOD's password securely via `admin-hod-manager` Edge Function,
 * falling back to `admin_reset_hod_password_rpc` (migration 030) only when
 * the Edge service is undeployed/unreachable. Sets `must_change_password = true`.
 */
export async function resetHodPassword(
  params: {
    hodId: string;
    targetEmail?: string;
    newPassword: string;
    mustChangePassword?: boolean;
  },
  deps: PasswordManagementDeps = {}
): Promise<PasswordResetResult> {
  const client = deps.client ?? supabase;
  const mustChangePassword = params.mustChangePassword !== false;

  if (!isValidUuid(params.hodId)) {
    return { ok: false, error: 'Invalid HOD account identifier.' };
  }

  const pwCheck = validateStrongPassword(params.newPassword, params.targetEmail);
  if (!pwCheck.valid) {
    return { ok: false, error: pwCheck.error || 'Temporary password does not meet security policy.' };
  }

  const { data: sessionData } = await client.auth.getSession();
  if (!isSessionTokenValid(sessionData.session)) {
    return { ok: false, error: 'Your administrator session expired. Please sign in again.' };
  }

  try {
    const { data: fnData, error: fnErr } = await invokeEdgeWithResilience(
      () =>
        client.functions.invoke('admin-hod-manager', {
          body: {
            action: 'reset_hod_password',
            hodId: params.hodId,
            password: params.newPassword,
            mustChangePassword,
          },
        }),
      { timeoutMs: 15_000, retryable: false, circuitKey: 'admin-hod-manager' }
    );

    const payloadErr = (fnData as { error?: string } | null)?.error;
    if (!fnErr && !payloadErr && (fnData as { success?: boolean } | null)?.success) {
      return {
        ok: true,
        method: 'edge',
        email: (fnData as { email?: string } | null)?.email ?? params.targetEmail,
        userId: (fnData as { userId?: string } | null)?.userId,
        mustChangePassword: Boolean(
          (fnData as { mustChangePassword?: boolean } | null)?.mustChangePassword ?? mustChangePassword
        ),
      };
    }

    const inspected = await inspectEdgeInvokeFailure(
      fnData,
      fnErr,
      'Unable to reset HOD password.'
    );
    if (!inspected.fallbackAllowed) {
      return { ok: false, error: inspected.errorMessage };
    }
  } catch {
    // Edge Function unavailable -> try atomic PostgreSQL 030 RPC fallback
  }

  const { data: rpcData, error: rpcErr } = await client.rpc('admin_reset_hod_password_rpc', {
    p_hod_id: params.hodId,
    p_new_password: params.newPassword,
    p_force_change: mustChangePassword,
  });

  if (rpcErr) {
    if (isRpcMissingError(rpcErr, 'admin_reset_hod_password_rpc')) {
      return {
        ok: false,
        error:
          'Password reset backend service is not active yet. Deploy `admin-hod-manager` or run migration 030 in Supabase SQL Editor.',
      };
    }
    return { ok: false, error: sanitizeErrorMessage(rpcErr, 'Failed to reset HOD password.') };
  }

  return {
    ok: true,
    method: 'rpc',
    email: (rpcData as { email?: string } | null)?.email ?? params.targetEmail,
    userId: (rpcData as { userId?: string } | null)?.userId,
    mustChangePassword: Boolean(
      (rpcData as { mustChangePassword?: boolean } | null)?.mustChangePassword ?? mustChangePassword
    ),
  };
}

/**
 * Resets a Faculty or Lab Assistant password securely via `hod-staff-manager`,
 * enforcing HOD branch ownership purely server-side from verified JWT/HOD DB records.
 */
export async function resetStaffPassword(
  params: {
    staffId: string;
    targetEmail?: string;
    newPassword: string;
    mustChangePassword?: boolean;
  },
  deps: PasswordManagementDeps = {}
): Promise<PasswordResetResult> {
  const client = deps.client ?? supabase;
  const mustChangePassword = params.mustChangePassword !== false;

  if (!isValidUuid(params.staffId)) {
    return { ok: false, error: 'Invalid faculty account identifier.' };
  }

  const pwCheck = validateStrongPassword(params.newPassword, params.targetEmail);
  if (!pwCheck.valid) {
    return { ok: false, error: pwCheck.error || 'Temporary password does not meet security policy.' };
  }

  const { data: sessionData } = await client.auth.getSession();
  if (!isSessionTokenValid(sessionData.session)) {
    return { ok: false, error: 'Your session expired. Please sign in again.' };
  }

  try {
    const { data: fnData, error: fnErr } = await invokeEdgeWithResilience(
      () =>
        client.functions.invoke('hod-staff-manager', {
          body: {
            action: 'reset_staff_password',
            staffId: params.staffId,
            password: params.newPassword,
            mustChangePassword,
          },
        }),
      { timeoutMs: 15_000, retryable: false, circuitKey: 'hod-staff-manager' }
    );

    const payloadErr = (fnData as { error?: string } | null)?.error;
    if (!fnErr && !payloadErr && (fnData as { success?: boolean } | null)?.success) {
      return {
        ok: true,
        method: 'edge',
        email: (fnData as { email?: string } | null)?.email ?? params.targetEmail,
        userId: (fnData as { userId?: string } | null)?.userId,
        mustChangePassword: Boolean(
          (fnData as { mustChangePassword?: boolean } | null)?.mustChangePassword ?? mustChangePassword
        ),
      };
    }

    const inspected = await inspectEdgeInvokeFailure(
      fnData,
      fnErr,
      'Unable to reset faculty password.'
    );
    if (!inspected.fallbackAllowed) {
      return { ok: false, error: inspected.errorMessage };
    }
  } catch {
    // Edge Function unavailable -> try atomic PostgreSQL 030 RPC fallback
  }

  const { data: rpcData, error: rpcErr } = await client.rpc('hod_reset_staff_password_rpc', {
    p_staff_id: params.staffId,
    p_new_password: params.newPassword,
    p_force_change: mustChangePassword,
  });

  if (rpcErr) {
    if (isRpcMissingError(rpcErr, 'hod_reset_staff_password_rpc')) {
      return {
        ok: false,
        error:
          'Password reset backend service is not active yet. Deploy `hod-staff-manager` or run migration 030 in Supabase SQL Editor.',
      };
    }
    return { ok: false, error: sanitizeErrorMessage(rpcErr, 'Failed to reset faculty password.') };
  }

  return {
    ok: true,
    method: 'rpc',
    email: (rpcData as { email?: string } | null)?.email ?? params.targetEmail,
    userId: (rpcData as { userId?: string } | null)?.userId,
    mustChangePassword: Boolean(
      (rpcData as { mustChangePassword?: boolean } | null)?.mustChangePassword ?? mustChangePassword
    ),
  };
}

export async function fetchPasswordResetAuditLogs(
  limit = 15,
  deps: PasswordManagementDeps = {}
): Promise<{ data: PasswordResetAuditRow[]; migrationPending: boolean; error?: string }> {
  const client = deps.client ?? supabase;
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const { data, error } = await client
    .from('password_reset_audit_logs')
    .select(
      'id,actor_email,actor_role,target_email,target_role,department,reset_via,must_change_password,status,failure_reason,created_at'
    )
    .order('created_at', { ascending: false })
    .range(0, safeLimit - 1);

  if (error) {
    const msg = String(error.message ?? '').toLowerCase();
    if (
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      msg.includes('password_reset_audit_logs')
    ) {
      return { data: [], migrationPending: true };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(error, 'Unable to load password reset audit history.'),
    };
  }

  return {
    data: (data ?? []) as PasswordResetAuditRow[],
    migrationPending: false,
  };
}
