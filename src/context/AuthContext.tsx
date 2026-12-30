// src/context/AuthContext.tsx
import React, { createContext, useCallback, useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient';
import { Session, User } from '@supabase/supabase-js';
import { clearTransientAuthStorage, escapeLikePattern, isSessionTokenValid } from '../lib/security';
import { invalidateAllReferenceCaches } from '../lib/referenceCache';

export type Role =
  | 'ADMIN'
  | 'HOD'
  | 'FACULTY'
  | 'LAB_ASSISTANT'
  | 'STUDENT'
  | 'ACTIVITY_COORDINATOR'
  | 'TIME_TABLE_COORDINATOR'
  | 'PARENT';

interface AuthState {
  session: Session | null;
  user: User | null;
  role: Role | null;
  mustChangePassword: boolean;
  mfaRequired: boolean;
  loading: boolean;
}

export interface UserAccessState {
  role: Role | null;
  disabled: boolean;
  mustChangePassword: boolean;
  mfaRequired: boolean;
}

interface AuthContextProps extends AuthState {
  setSession: (session: Session | null) => void;
  signOutSecurely: () => Promise<void>;
  clearMustChangePasswordNotice: () => void;
  refreshAccessState: () => Promise<UserAccessState | null>;
}

export const AuthContext = createContext<AuthContextProps>({
  session: null,
  user: null,
  role: null,
  mustChangePassword: false,
  mfaRequired: false,
  loading: true,
  setSession: () => { },
  signOutSecurely: async () => { },
  clearMustChangePasswordNotice: () => { },
  refreshAccessState: async () => null,
});

const VALID_ROLE_SET = new Set<Role>([
  'ADMIN',
  'HOD',
  'FACULTY',
  'LAB_ASSISTANT',
  'STUDENT',
  'ACTIVITY_COORDINATOR',
  'TIME_TABLE_COORDINATOR',
  'PARENT',
]);

export const normalizeInstitutionalRole = (rawRole: unknown): Role | null => {
  const clean = String(rawRole ?? '').trim().toUpperCase() as Role;
  return VALID_ROLE_SET.has(clean) ? clean : null;
};

const fetchUserAccessState = async (userId: string): Promise<UserAccessState> => {
  // Fast single-round-trip RPC path (enabled by migration 038) overlapped with local JWT AAL check
  try {
    const [rpcRes, aalRes] = await Promise.all([
      supabase.rpc('get_my_access_state'),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel().catch(() => ({ data: null })),
    ]);
    const { data: rpcData, error: rpcErr } = rpcRes;
    if (!rpcErr && rpcData && typeof rpcData === 'object') {
      const row = rpcData as {
        role?: string;
        disabled?: boolean;
        must_change_password?: boolean;
      };
      const parsedRpcRole = normalizeInstitutionalRole(row.role);
      if (parsedRpcRole) {
        const aalData = aalRes?.data ?? null;
        const mfaRequired =
          !row.disabled &&
          Boolean(aalData && aalData.nextLevel === 'aal2' && aalData.currentLevel !== 'aal2');
        return {
          role: parsedRpcRole,
          disabled: Boolean(row.disabled),
          mustChangePassword: Boolean(row.must_change_password),
          mfaRequired,
        };
      }
    }
  } catch {
    // Fall back to direct table hydration prior to migration 038
  }

  const { data: extProfile, error: extErr } = await supabase
    .from('profiles')
    .select('role,account_status,must_change_password,email')
    .eq('id', userId)
    .maybeSingle();

  let profile: {
    role?: string;
    account_status?: string;
    must_change_password?: boolean;
    email?: string;
  } | null = extProfile;

  if (extErr && (extErr.code === '42703' || (extErr.message ?? '').toLowerCase().includes('column'))) {
    const fb = await supabase.from('profiles').select('role,email').eq('id', userId).maybeSingle();
    profile = fb.data;
  }

  const parsedRole = normalizeInstitutionalRole(profile?.role);
  if (!parsedRole || !profile) {
    return { role: null, disabled: false, mustChangePassword: false, mfaRequired: false };
  }

  let disabled = ['DISABLED', 'INACTIVE', 'SUSPENDED'].includes(
    String(profile.account_status ?? 'ACTIVE').trim().toUpperCase()
  );

  if (!disabled && parsedRole === 'HOD') {
    const uidRes = await supabase
      .from('hods')
      .select('account_status,user_id')
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle();
    let hodRow = !uidRes.error ? uidRes.data : null;
    if (!hodRow && !uidRes.error && profile.email) {
      const emailRes = await supabase
        .from('hods')
        .select('account_status,user_id')
        .is('user_id', null)
        .ilike('email', escapeLikePattern(profile.email.trim().toLowerCase()))
        .limit(1)
        .maybeSingle();
      if (!emailRes.error) hodRow = emailRes.data;
    }

    if (
      hodRow &&
      ['DISABLED', 'INACTIVE', 'SUSPENDED'].includes(String(hodRow.account_status ?? 'ACTIVE').trim().toUpperCase())
    ) {
      disabled = true;
    }
  } else if (!disabled && (parsedRole === 'FACULTY' || parsedRole === 'LAB_ASSISTANT')) {
    const idRes = await supabase
      .from('faculty')
      .select('account_status,id')
      .eq('id', userId)
      .limit(1)
      .maybeSingle();
    let matchedFac = !idRes.error ? idRes.data : null;
    if (!matchedFac && !idRes.error && profile.email) {
      const emailRes = await supabase
        .from('faculty')
        .select('account_status,id')
        .ilike('email', escapeLikePattern(profile.email.trim().toLowerCase()))
        .limit(1)
        .maybeSingle();
      if (!emailRes.error) matchedFac = emailRes.data;
    }

    if (
      matchedFac &&
      ['DISABLED', 'INACTIVE', 'SUSPENDED'].includes(String(matchedFac.account_status ?? 'ACTIVE').trim().toUpperCase())
    ) {
      disabled = true;
    }
  } else if (!disabled && parsedRole === 'STUDENT') {
    const uidRes = await supabase
      .from('students')
      .select('status,user_id')
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle();
    let matchedStu = !uidRes.error ? uidRes.data : null;
    if (!matchedStu && !uidRes.error && profile.email) {
      const emailRes = await supabase
        .from('students')
        .select('status,user_id')
        .is('user_id', null)
        .ilike('email', escapeLikePattern(profile.email.trim().toLowerCase()))
        .limit(1)
        .maybeSingle();
      if (!emailRes.error) matchedStu = emailRes.data;
    }

    if (
      matchedStu &&
      ['DISABLED', 'INACTIVE', 'SUSPENDED'].includes(String(matchedStu.status ?? 'ACTIVE').trim().toUpperCase())
    ) {
      disabled = true;
    }
  }

  let mfaRequired = false;
  if (!disabled) {
    try {
      const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData && aalData.nextLevel === 'aal2' && aalData.currentLevel !== 'aal2') {
        mfaRequired = true;
      }
    } catch {
      mfaRequired = false;
    }
  }

  return {
    role: parsedRole,
    disabled,
    mustChangePassword: Boolean(profile.must_change_password),
    mfaRequired,
  };
};

const isAuthRejectionError = (err: { message?: string; status?: number } | null): boolean => {
  if (!err) return false;
  if (err.status === 401 || err.status === 403) return true;
  const msg = (err.message ?? '').toLowerCase();
  return (
    msg.includes('jwt') ||
    msg.includes('token') ||
    msg.includes('session_not_found') ||
    msg.includes('user not found') ||
    msg.includes('invalid claim') ||
    msg.includes('sub claim')
  );
};

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState<boolean>(false);
  const [mfaRequired, setMfaRequired] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const mountedRef = useRef<boolean>(true);
  const accessSeqRef = useRef<number>(0);
  const userIdRef = useRef<string | null>(null);
  const roleRef = useRef<Role | null>(null);
  const lastVerifiedAtRef = useRef<number>(0);
  const lastVerifiedUserRef = useRef<string | null>(null);
  const pendingAccessRef = useRef<{ userId: string; promise: Promise<UserAccessState | null> } | null>(null);

  const applyAccessState = useCallback(
    (activeSession: Session, options: { force?: boolean } = {}): Promise<UserAccessState | null> => {
      const uid = activeSession.user.id;
      if (!options.force && pendingAccessRef.current?.userId === uid) {
        return pendingAccessRef.current.promise;
      }

      const reqSeq = ++accessSeqRef.current;
      const promise = (async () => {
        const access = await fetchUserAccessState(uid);
        if (!mountedRef.current || reqSeq !== accessSeqRef.current) {
          return null;
        }
        if (access.disabled) {
          await supabase.auth.signOut().catch(() => { });
          clearTransientAuthStorage();
          invalidateAllReferenceCaches();
          if (mountedRef.current && reqSeq === accessSeqRef.current) {
            userIdRef.current = null;
            roleRef.current = null;
            setSession(null);
            setUser(null);
            setRole(null);
            setMustChangePassword(false);
            setMfaRequired(false);
          }
          return access;
        }
        userIdRef.current = uid;
        roleRef.current = access.role;
        lastVerifiedUserRef.current = uid;
        lastVerifiedAtRef.current = Date.now();
        setSession(activeSession);
        setUser(activeSession.user);
        setRole(access.role);
        setMustChangePassword(access.mustChangePassword);
        setMfaRequired(access.mfaRequired);
        return access;
      })().finally(() => {
        if (pendingAccessRef.current?.promise === promise) {
          pendingAccessRef.current = null;
        }
      });

      pendingAccessRef.current = { userId: uid, promise };
      return promise;
    },
    []
  );

  const clearMustChangePasswordNotice = useCallback(() => {
    accessSeqRef.current += 1;
    pendingAccessRef.current = null;
    setMustChangePassword(false);
  }, []);

  const refreshAccessState = useCallback(async (): Promise<UserAccessState | null> => {
    if (!isSupabaseConfigured) {
      return null;
    }
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session || !isSessionTokenValid(data.session)) {
      return null;
    }
    return applyAccessState(data.session, { force: true });
  }, [applyAccessState]);

  const signOutSecurely = useCallback(async () => {
    accessSeqRef.current += 1;
    pendingAccessRef.current = null;
    try {
      await supabase.auth.signOut();
    } finally {
      clearTransientAuthStorage();
      invalidateAllReferenceCaches();
      userIdRef.current = null;
      roleRef.current = null;
      lastVerifiedUserRef.current = null;
      lastVerifiedAtRef.current = 0;
      setSession(null);
      setUser(null);
      setRole(null);
      setMustChangePassword(false);
      setMfaRequired(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    const loadInitial = async () => {
      if (!isSupabaseConfigured) {
        if (mountedRef.current) {
          setSession(null);
          setUser(null);
          setRole(null);
          setMustChangePassword(false);
          setMfaRequired(false);
          setLoading(false);
        }
        return;
      }

      try {
        const { data, error } = await supabase.auth.getSession();
        if (!mountedRef.current) return;

        let activeSession = !error ? data.session : null;

        // If local token exists but is structurally invalid/expired, attempt one clean refresh.
        if (activeSession && !isSessionTokenValid(activeSession)) {
          const { data: refreshed, error: refErr } = await supabase.auth.refreshSession();
          if (!mountedRef.current) return;
          if (!refErr && refreshed.session && isSessionTokenValid(refreshed.session)) {
            activeSession = refreshed.session;
          } else {
            await supabase.auth.signOut().catch(() => { });
            clearTransientAuthStorage();
            invalidateAllReferenceCaches();
            activeSession = null;
          }
        }

        // Server-side cryptographic user/JWT check so revoked or forged local tokens are rejected.
        if (activeSession) {
          const { data: userData, error: userErr } = await supabase.auth.getUser();
          if (!mountedRef.current) return;
          if (userErr && isAuthRejectionError(userErr)) {
            await supabase.auth.signOut().catch(() => { });
            clearTransientAuthStorage();
            invalidateAllReferenceCaches();
            activeSession = null;
          } else if (userData?.user) {
            setUser(userData.user);
          }
        }

        if (activeSession?.user) {
          await applyAccessState(activeSession);
        } else {
          setSession(null);
          setUser(null);
          setRole(null);
          setMustChangePassword(false);
          setMfaRequired(false);
        }
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    };

    loadInitial();

    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mountedRef.current) return;

      if (event === 'SIGNED_OUT' || !nextSession) {
        accessSeqRef.current += 1;
        pendingAccessRef.current = null;
        clearTransientAuthStorage();
        invalidateAllReferenceCaches();
        userIdRef.current = null;
        roleRef.current = null;
        lastVerifiedUserRef.current = null;
        lastVerifiedAtRef.current = 0;
        setSession(null);
        setUser(null);
        setRole(null);
        setMustChangePassword(false);
        setMfaRequired(false);
        setLoading(false);
        return;
      }

      if (!isSessionTokenValid(nextSession)) {
        accessSeqRef.current += 1;
        pendingAccessRef.current = null;
        invalidateAllReferenceCaches();
        userIdRef.current = null;
        roleRef.current = null;
        lastVerifiedUserRef.current = null;
        lastVerifiedAtRef.current = 0;
        setSession(null);
        setUser(null);
        setRole(null);
        setMustChangePassword(false);
        setMfaRequired(false);
        setLoading(false);
        return;
      }

      // Skip duplicate INITIAL_SESSION lookup while loadInitial hydrates the same user
      if (event === 'INITIAL_SESSION' && (pendingAccessRef.current?.userId === nextSession.user?.id || lastVerifiedUserRef.current === nextSession.user?.id)) {
        return;
      }

      // Skip redundant profile/role re-queries on frequent silent TOKEN_REFRESHED within 2 min window
      if (event === 'TOKEN_REFRESHED') {
        const withinFreshWindow =
          lastVerifiedUserRef.current === nextSession.user?.id &&
          roleRef.current !== null &&
          Date.now() - lastVerifiedAtRef.current < 120_000;
        setSession(nextSession);
        if (!withinFreshWindow) {
          applyAccessState(nextSession);
        }
        return;
      }

      if (event === 'USER_UPDATED') {
        applyAccessState(nextSession, { force: true });
        return;
      }

      const sameActiveUser = Boolean(userIdRef.current && nextSession.user?.id === userIdRef.current && roleRef.current);
      if (sameActiveUser) {
        const withinFreshWindow =
          event === 'SIGNED_IN' &&
          lastVerifiedUserRef.current === nextSession.user?.id &&
          Date.now() - lastVerifiedAtRef.current < 30_000;
        setSession(nextSession);
        if (!withinFreshWindow) {
          applyAccessState(nextSession);
        }
        return;
      }

      if (userIdRef.current && nextSession.user?.id !== userIdRef.current) {
        invalidateAllReferenceCaches();
      }
      setLoading(true);
      applyAccessState(nextSession).finally(() => {
        if (mountedRef.current) setLoading(false);
      });
    });

    // Multi-tab logout, token eviction & cross-tab account-switch sync
    const handleStorageSync = (e: StorageEvent) => {
      if (!e.key || !e.key.includes('auth-token')) return;
      if (e.newValue === null) {
        accessSeqRef.current += 1;
        pendingAccessRef.current = null;
        clearTransientAuthStorage();
        invalidateAllReferenceCaches();
        userIdRef.current = null;
        roleRef.current = null;
        lastVerifiedUserRef.current = null;
        lastVerifiedAtRef.current = 0;
        setSession(null);
        setUser(null);
        setRole(null);
        setMustChangePassword(false);
        setMfaRequired(false);
        return;
      }
      try {
        const parsed = JSON.parse(e.newValue) as { user?: { id?: string } };
        const nextUid = parsed?.user?.id ?? null;
        if (nextUid && userIdRef.current && nextUid !== userIdRef.current) {
          accessSeqRef.current += 1;
          pendingAccessRef.current = null;
          invalidateAllReferenceCaches();
          roleRef.current = null;
          lastVerifiedUserRef.current = null;
          lastVerifiedAtRef.current = 0;
          void supabase.auth.getSession().then(({ data }) => {
            if (!mountedRef.current) return;
            if (data.session?.user?.id === nextUid) {
              setLoading(true);
              applyAccessState(data.session, { force: true }).finally(() => {
                if (mountedRef.current) setLoading(false);
              });
            }
          });
        }
      } catch {
        // Ignore malformed non-JSON storage updates
      }
    };
    window.addEventListener('storage', handleStorageSync);

    return () => {
      mountedRef.current = false;
      listener?.subscription.unsubscribe();
      window.removeEventListener('storage', handleStorageSync);
    };
  }, [applyAccessState]);

  // Proactive Token Expiry Refresh Watchdog (refreshes 90s prior to access_token expiration)
  useEffect(() => {
    if (!session?.expires_at) return;

    const msUntilRefresh = session.expires_at * 1000 - Date.now() - 90 * 1000;
    const delay = Math.max(msUntilRefresh, 5000);

    const refreshTimer = window.setTimeout(async () => {
      const { data, error } = await supabase.auth.refreshSession();
      if (error || !data.session || !isSessionTokenValid(data.session)) {
        await signOutSecurely();
      }
    }, delay);

    return () => {
      window.clearTimeout(refreshTimer);
    };
  }, [session?.expires_at, signOutSecurely]);

  // High-Level Security: Inactivity Session Auto-Logout (30 minutes, wall-clock safe when mobile sleeps)
  useEffect(() => {
    if (!session) return;

    const INACTIVITY_LIMIT_MS = 30 * 60 * 1000;
    let timeoutId: ReturnType<typeof window.setTimeout>;
    let lastActiveAt = Date.now();

    const checkAndReset = () => {
      if (Date.now() - lastActiveAt >= INACTIVITY_LIMIT_MS) {
        void signOutSecurely();
        return;
      }
      lastActiveAt = Date.now();
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => {
        void signOutSecurely();
      }, INACTIVITY_LIMIT_MS);
    };

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastActiveAt >= INACTIVITY_LIMIT_MS) {
        void signOutSecurely();
      } else {
        window.clearTimeout(timeoutId);
        timeoutId = window.setTimeout(() => {
          void signOutSecurely();
        }, Math.max(1000, INACTIVITY_LIMIT_MS - (Date.now() - lastActiveAt)));
      }
    };

    const events = ['mousemove', 'keydown', 'mousedown', 'touchstart', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, checkAndReset, { passive: true }));
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    checkAndReset();

    return () => {
      window.clearTimeout(timeoutId);
      events.forEach((ev) => window.removeEventListener(ev, checkAndReset));
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [session, signOutSecurely]);

  const contextValue = useMemo<AuthContextProps>(
    () => ({
      session,
      user,
      role,
      mustChangePassword,
      mfaRequired,
      loading,
      setSession,
      signOutSecurely,
      clearMustChangePasswordNotice,
      refreshAccessState,
    }),
    [session, user, role, mustChangePassword, mfaRequired, loading, signOutSecurely, clearMustChangePasswordNotice, refreshAccessState]
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};
