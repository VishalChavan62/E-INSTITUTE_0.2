import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';
import { sanitizeErrorMessage } from './security';

export interface PasswordChangeDeps {
  client?: SupabaseClient;
  userId?: string;
  currentRole?: string | null;
  refreshAccessState?: () => Promise<{ role?: string | null; mustChangePassword?: boolean } | null>;
  clearMustChangePasswordNotice?: () => void;
}

export interface PasswordChangeResult {
  ok: boolean;
  nextRole?: string | null;
  error?: string;
}

/**
 * Updates the user's Supabase Auth password, clears `profiles.must_change_password`
 * via the privileged `clear_must_change_password` RPC, verifies DB persistence via
 * readback, and refreshes AuthContext monotonically so pre-RPC `USER_UPDATED` reads
 * cannot reinstate the forced-password screen.
 */
export async function executePersonalPasswordChange(
  newPassword: string,
  deps: PasswordChangeDeps = {}
): Promise<PasswordChangeResult> {
  const client = deps.client ?? supabase;

  if (typeof client.rpc === 'function') {
    try {
      const { data: sameAsCurrent, error: sameCheckErr } = await client.rpc(
        'is_same_as_current_password',
        { p_candidate: newPassword }
      );
      if (!sameCheckErr && sameAsCurrent === true) {
        return {
          ok: false,
          error: 'Your new personal password must be different from your current temporary password.',
        };
      }
    } catch {
      // Optional 030 pre-check; GoTrue also enforces password non-reuse when enabled
    }
  }

  const { data: updatedAuth, error: updErr } = await client.auth.updateUser({
    password: newPassword,
    data: { must_change_password: false },
  });

  if (updErr) {
    return {
      ok: false,
      error: sanitizeErrorMessage(updErr, 'Unable to update your password.'),
    };
  }

  const { error: rpcErr } = await client.rpc('clear_must_change_password');
  if (rpcErr) {
    return {
      ok: false,
      error: sanitizeErrorMessage(
        rpcErr,
        'Password updated, but profile status update failed.'
      ),
    };
  }

  const targetUid = updatedAuth?.user?.id ?? deps.userId;
  if (targetUid) {
    const { data: verifyProf, error: verifyErr } = await client
      .from('profiles')
      .select('must_change_password')
      .eq('id', targetUid)
      .maybeSingle();

    if (verifyErr || verifyProf?.must_change_password !== false) {
      return {
        ok: false,
        error:
          'Password updated, but the first-login password requirement flag did not clear in the database. Please try again or contact your administrator.',
      };
    }
  }

  const refreshed = deps.refreshAccessState ? await deps.refreshAccessState() : null;
  deps.clearMustChangePasswordNotice?.();

  return {
    ok: true,
    nextRole: refreshed?.role ?? deps.currentRole ?? null,
  };
}
