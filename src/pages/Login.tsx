import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  Shield,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabaseClient';
import { AuthContext, normalizeInstitutionalRole, Role } from '../context/AuthContext';
import PasswordStrengthMeter from '../components/common/PasswordStrengthMeter';
import BrandLogo from '../components/common/BrandLogo';
import {
  BotChallenge,
  clearAuthFailures,
  createBotChallenge,
  formatPostgrestFilterValue,
  getLockoutStatus,
  isSessionTokenValid,
  recordAuthFailure,
  sanitizeErrorMessage,
  sanitizeInternalReturnPath,
  validateEmail,
  validateLoginPassword,
  validateStrongPassword,
  verifyBotChallenge,
} from '../lib/security';
import {
  completeStudentPasswordRecovery,
  signInStudentWithId,
  verifyStudentRecoveryCredential,
} from '../lib/studentProvisioning';

const ROLE_REDIRECTS: Record<Role, string> = {
  ADMIN: '/admin',
  HOD: '/hod',
  FACULTY: '/faculty',
  STUDENT: '/student',
  LAB_ASSISTANT: '/lab-assistant',
  ACTIVITY_COORDINATOR: '/activity-coordinator',
  TIME_TABLE_COORDINATOR: '/timetable-coordinator',
  PARENT: '/dashboard',
};

const MIN_HUMAN_SUBMIT_MS = 700;

const Login: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    session: activeSession,
    role: activeRole,
    mustChangePassword: activeMustChangePassword,
    mfaRequired: activeMfaRequired,
    loading: authLoading,
    refreshAccessState,
  } = React.useContext(AuthContext);

  type AuthLoginMode = 'EMAIL' | 'STUDENT_ID' | 'STUDENT_RECOVERY';
  const [authMode, setAuthMode] = useState<AuthLoginMode>('EMAIL');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState<{
    factorId: string;
    destination: string;
    mustChangePassword: boolean;
  } | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  // Student ID login & original-temp-password recovery state
  const [studentIdInput, setStudentIdInput] = useState('');
  const [recoveryStep, setRecoveryStep] = useState<'VERIFY' | 'RESET'>('VERIFY');
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [showRecoveryPassword, setShowRecoveryPassword] = useState(false);
  const [recoveryToken, setRecoveryToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);

  const [capsLockActive, setCapsLockActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Anti-Bot Signals: Honeypot, Mount Timing, User Interaction & Dynamic Human Challenge
  const [honeypot, setHoneypot] = useState('');
  const [botChallenge, setBotChallenge] = useState<BotChallenge>(() => createBotChallenge());
  const [botAnswer, setBotAnswer] = useState('');
  const mountedAtRef = useRef<number>(Date.now());
  const interactedRef = useRef<boolean>(false);

  const activeLockIdentifier = authMode === 'EMAIL' ? email : studentIdInput;

  // Persistent Progressive Rate Limiting (per-account + high-volume abuse guard)
  const [lockoutState, setLockoutState] = useState<{
    remainingSeconds: number;
    scope: 'none' | 'account' | 'global';
  }>(() => {
    const st = getLockoutStatus();
    return { remainingSeconds: st.remainingSeconds, scope: st.scope };
  });
  const lockoutRemaining = lockoutState.remainingSeconds;

  // Sync lockout when identifier or mode changes (allows switching accounts even if another is locked)
  useEffect(() => {
    const st = getLockoutStatus(activeLockIdentifier);
    setLockoutState({ remainingSeconds: st.remainingSeconds, scope: st.scope });
  }, [activeLockIdentifier]);

  // Countdown timer for lockout
  useEffect(() => {
    if (lockoutRemaining <= 0) return;
    const timer = window.setInterval(() => {
      const st = getLockoutStatus(activeLockIdentifier);
      setLockoutState({ remainingSeconds: st.remainingSeconds, scope: st.scope });
      if (st.remainingSeconds <= 0) {
        window.clearInterval(timer);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [lockoutRemaining, activeLockIdentifier]);

  // Rotate bot challenge periodically before expiration (every 4.5 minutes)
  useEffect(() => {
    const refreshId = window.setInterval(() => {
      setBotChallenge(createBotChallenge());
      setBotAnswer('');
    }, 270000);
    return () => window.clearInterval(refreshId);
  }, []);

  // Redirect already-authenticated active sessions cleanly (prevents SIGNED_IN loading race on /login)
  useEffect(() => {
    if (authLoading || loading) return;
    if (!activeSession || !isSessionTokenValid(activeSession) || !activeRole) return;

    const requestedPath = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname;
    const safeReturnPath = sanitizeInternalReturnPath(requestedPath);
    const destination = safeReturnPath || ROLE_REDIRECTS[activeRole] || '/dashboard';

    if (activeMfaRequired) {
      if (!mfaChallenge) {
        void supabase.auth.mfa.listFactors().then(({ data }) => {
          const verifiedFactor = (data?.totp ?? []).find((f) => f.status === 'verified');
          if (verifiedFactor) {
            setMfaChallenge({
              factorId: verifiedFactor.id,
              destination,
              mustChangePassword: Boolean(activeMustChangePassword),
            });
          }
        });
      }
      return;
    }

    if (activeMustChangePassword) {
      navigate('/change-password', { replace: true });
      return;
    }

    navigate(destination, { replace: true });
  }, [
    authLoading,
    loading,
    activeSession,
    activeRole,
    activeMustChangePassword,
    activeMfaRequired,
    mfaChallenge,
    location.state,
    navigate,
  ]);

  const markHumanInteraction = () => {
    interactedRef.current = true;
  };

  const handleKeyActivity = (e: React.KeyboardEvent<HTMLInputElement>) => {
    markHumanInteraction();
    setCapsLockActive(e.getModifierState('CapsLock'));
  };

  const regenerateChallenge = () => {
    markHumanInteraction();
    setBotChallenge(createBotChallenge());
    setBotAnswer('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!isSupabaseConfigured) {
      setError('Authentication service is not properly configured. Contact your administrator.');
      return;
    }

    const currentLock = getLockoutStatus(email);
    if (currentLock.remainingSeconds > 0) {
      setLockoutState({ remainingSeconds: currentLock.remainingSeconds, scope: currentLock.scope });
      return;
    }

    // 1. Anti-Bot Honeypot Check
    if (honeypot.trim().length > 0) {
      regenerateChallenge();
      setError('Submission blocked. Please try again.');
      return;
    }

    // 2. Anti-Bot Timing & Interaction Verification (never increments password lockout counters)
    const elapsedMs = Date.now() - mountedAtRef.current;
    if (!interactedRef.current || elapsedMs < MIN_HUMAN_SUBMIT_MS) {
      regenerateChallenge();
      setError('Please wait a moment and complete the verification check.');
      return;
    }

    // 3. Input & Password Validation (auto-route Student ID codes seamlessly to Student ID login)
    const cleanedEmail = email
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .trim();
    if (
      !cleanedEmail.includes('@') &&
      /^(?:DIP|DEG)[A-Z0-9-]{3,}$|^[A-Z]{2,6}-?\d{4,}$/i.test(cleanedEmail)
    ) {
      const normalizedId = cleanedEmail.toUpperCase();
      setStudentIdInput(normalizedId);
      setAuthMode('STUDENT_ID');
      await performStudentIdSignIn(normalizedId);
      return;
    }

    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) {
      setError(
        !cleanedEmail.includes('@')
          ? 'Please enter a valid email address (e.g., name@domain.com) or your Student ID (e.g., DIP2610001).'
          : emailCheck.error || 'Please enter a valid email address (e.g., name@domain.com).'
      );
      return;
    }

    const pwCheck = validateLoginPassword(password);
    if (!pwCheck.valid) {
      setError(pwCheck.error || 'Invalid password.');
      return;
    }

    // 4. Interactive Anti-Bot Challenge Check (typos refresh challenge without locking password attempts)
    if (!verifyBotChallenge(botChallenge, botAnswer)) {
      regenerateChallenge();
      setError('Human verification answer is incorrect or expired. Please solve the new prompt.');
      return;
    }

    setLoading(true);

    try {
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email: emailCheck.value,
        password,
      });

      if (authError) {
        regenerateChallenge();
        setPassword('');

        const errLower = authError.message.toLowerCase();
        const isCredentialFailure =
          errLower.includes('invalid login credentials') ||
          errLower.includes('invalid_credentials') ||
          errLower.includes('invalid grant');

        if (isCredentialFailure) {
          const { lockoutSeconds, attemptsRemaining } = recordAuthFailure(emailCheck.value);
          if (lockoutSeconds > 0) {
            setLockoutState({ remainingSeconds: lockoutSeconds, scope: 'account' });
            setError(
              `Multiple failed attempts detected. Sign-in locked for ${lockoutSeconds} seconds.`
            );
          } else {
            const baseMsg = sanitizeErrorMessage(authError, 'Invalid email or password.');
            setError(
              attemptsRemaining > 0
                ? `${baseMsg} (${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} remaining)`
                : baseMsg
            );
          }
        } else {
          setError(sanitizeErrorMessage(authError, 'Unable to sign in. Please try again.'));
        }
        return;
      }

      if (!data.user || !isSessionTokenValid(data.session)) {
        setPassword('');
        regenerateChallenge();
        setError('Session expired. Please sign in again.');
        return;
      }

      // Reset persistent lockout buckets on verified sign-in
      clearAuthFailures(emailCheck.value);
      setPassword('');

      // Query verified institutional role, account status, and first-login password requirement
      const { data: extProfile, error: profileErr } = await supabase
        .from('profiles')
        .select('role,account_status,must_change_password')
        .eq('id', data.user.id)
        .maybeSingle();

      let profile: { role?: string; account_status?: string; must_change_password?: boolean } | null = extProfile;
      let resolvedProfileErr = profileErr;
      if (profileErr && (profileErr.code === '42703' || (profileErr.message ?? '').toLowerCase().includes('column'))) {
        const fb = await supabase.from('profiles').select('role').eq('id', data.user.id).maybeSingle();
        profile = fb.data;
        resolvedProfileErr = fb.error;
      }

      if (resolvedProfileErr) {
        await supabase.auth.signOut().catch(() => { });
        regenerateChallenge();
        setError('Unable to verify your institutional profile. Please try again or contact your system administrator.');
        return;
      }

      const verifiedRole = normalizeInstitutionalRole(profile?.role);
      if (!profile || !verifiedRole) {
        await supabase.auth.signOut().catch(() => { });
        regenerateChallenge();
        setError('Sign-in credentials succeeded, but your institutional profile or role assignment is missing. Please contact your system administrator.');
        return;
      }

      let isDisabled =
        String(profile.account_status ?? 'ACTIVE').trim().toUpperCase() !== 'ACTIVE';

      if (!isDisabled && verifiedRole === 'HOD') {
        const { data: hodRow, error: hodErr } = await supabase
          .from('hods')
          .select('account_status')
          .or(`user_id.eq.${data.user.id},email.ilike.${formatPostgrestFilterValue(emailCheck.value)}`)
          .limit(1)
          .maybeSingle();
        if (
          !hodErr &&
          String(hodRow?.account_status ?? 'ACTIVE').trim().toUpperCase() !== 'ACTIVE'
        ) {
          isDisabled = true;
        }
      }

      if (isDisabled) {
        await supabase.auth.signOut().catch(() => { });
        regenerateChallenge();
        setError('This account has been disabled by the administrator. Please contact your system administrator.');
        return;
      }

      void supabase.rpc('record_my_login').then(undefined, () => { });

      const requestedPath = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname;
      const safeReturnPath = sanitizeInternalReturnPath(requestedPath);
      const destination = safeReturnPath || ROLE_REDIRECTS[verifiedRole] || '/dashboard';

      const { data: aalData } = await supabase.auth.mfa
        .getAuthenticatorAssuranceLevel()
        .catch(() => ({ data: null }));
      if (aalData && aalData.nextLevel === 'aal2' && aalData.currentLevel !== 'aal2') {
        const { data: factorsData } = await supabase.auth.mfa.listFactors();
        const verifiedFactor = (factorsData?.totp ?? []).find((f) => f.status === 'verified');
        if (verifiedFactor) {
          setMfaChallenge({
            factorId: verifiedFactor.id,
            destination,
            mustChangePassword: Boolean(profile.must_change_password),
          });
          setMfaCode('');
          return;
        }
      }

      if (profile.must_change_password) {
        navigate('/change-password', { replace: true });
        return;
      }

      navigate(destination, { replace: true });
    } catch (err: unknown) {
      regenerateChallenge();
      setError(sanitizeErrorMessage(err, 'Authentication service encountered an error.'));
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallenge || loading) return;
    setError(null);

    const cleanCode = mfaCode.replace(/\s+/g, '');
    if (!/^[0-9]{6}$/.test(cleanCode)) {
      setError('Enter the 6-digit numeric code from your authenticator app.');
      return;
    }

    setLoading(true);
    try {
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaChallenge.factorId,
        code: cleanCode,
      });
      if (verifyErr) {
        setMfaCode('');
        setError(sanitizeErrorMessage(verifyErr, 'Invalid or expired authenticator code.'));
        return;
      }
      const nextTarget = mfaChallenge.mustChangePassword
        ? '/change-password'
        : mfaChallenge.destination;
      setMfaChallenge(null);
      setMfaCode('');
      await refreshAccessState();
      navigate(nextTarget, { replace: true });
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Two-factor verification failed.'));
    } finally {
      setLoading(false);
    }
  };

  const handleMfaCancel = async () => {
    await supabase.auth.signOut().catch(() => { });
    setMfaChallenge(null);
    setMfaCode('');
    setError(null);
  };

  const switchAuthMode = (nextMode: AuthLoginMode) => {
    setAuthMode(nextMode);
    setError(null);
    setPassword('');
    setRecoveryPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setRecoveryToken('');
    setRecoveryStep('VERIFY');
    setRecoveryNotice(null);
    setCapsLockActive(false);
    setBotAnswer('');
    setBotChallenge(createBotChallenge());
    mountedAtRef.current = Date.now();
  };

  const verifyBotSignals = (): boolean => {
    if (honeypot.trim() !== '') {
      setError('Automated submission blocked.');
      regenerateChallenge();
      return false;
    }
    if (Date.now() - mountedAtRef.current < MIN_HUMAN_SUBMIT_MS || !interactedRef.current) {
      setError('Verification failed. Please interact with the form and try again.');
      regenerateChallenge();
      return false;
    }
    if (!verifyBotChallenge(botChallenge, botAnswer)) {
      setError('Verification answer is incorrect. Please solve the refreshed challenge.');
      regenerateChallenge();
      return false;
    }
    return true;
  };

  const applyStudentLockoutOnFailure = (cleanId: string, errorMsg: string, lockedSeconds?: number) => {
    const isConfigNotice =
      errorMsg.includes('requires Edge Function') ||
      errorMsg.includes('migration 029') ||
      errorMsg.includes('service is currently unavailable');
    if (lockedSeconds && lockedSeconds > 0) {
      setLockoutState({ remainingSeconds: lockedSeconds, scope: 'account' });
      setError(`Too many failed attempts. Try again in ${lockedSeconds} seconds.`);
      return;
    }
    if (!isConfigNotice) {
      const failStatus = recordAuthFailure(cleanId);
      if (failStatus.lockoutSeconds > 0) {
        const postLock = getLockoutStatus(cleanId);
        setLockoutState({
          remainingSeconds: postLock.remainingSeconds || failStatus.lockoutSeconds,
          scope: postLock.scope === 'none' ? 'account' : postLock.scope,
        });
        setError(`Too many failed attempts. Try again in ${failStatus.lockoutSeconds} seconds.`);
        return;
      }
    }
    setError(errorMsg);
  };

  const performStudentIdSignIn = async (rawStudentId: string) => {
    setError(null);
    setRecoveryNotice(null);

    if (!isSupabaseConfigured) {
      setError('Authentication service is unavailable. Contact your administrator.');
      return;
    }

    const cleanStudentId = rawStudentId.trim().toUpperCase();
    const currentLock = getLockoutStatus(cleanStudentId);
    if (currentLock.remainingSeconds > 0) {
      setLockoutState({ remainingSeconds: currentLock.remainingSeconds, scope: currentLock.scope });
      setError(`Too many failed attempts. Try again in ${currentLock.remainingSeconds} seconds.`);
      return;
    }

    if (!cleanStudentId || cleanStudentId.length < 4 || !/^[A-Z0-9-]+$/.test(cleanStudentId)) {
      setError('Please enter a valid Student ID (e.g. DIP2610001).');
      return;
    }

    const pwCheck = validateLoginPassword(password);
    if (!pwCheck.valid) {
      setError(pwCheck.error || 'Please enter your password.');
      return;
    }

    if (!verifyBotSignals()) return;

    setLoading(true);
    try {
      const result = await signInStudentWithId(cleanStudentId, password);
      setPassword('');
      regenerateChallenge();

      if (!result.ok) {
        applyStudentLockoutOnFailure(
          cleanStudentId,
          result.error || 'Invalid Student ID or password.',
          result.lockedSeconds
        );
        return;
      }

      clearAuthFailures(cleanStudentId);

      const {
        data: { user },
      } = await supabase.auth.getUser();
      let mustChange = Boolean(result.mustChangePassword);

      if (user) {
        const { data: prof } = await supabase
          .from('profiles')
          .select('role,account_status,must_change_password')
          .eq('id', user.id)
          .maybeSingle();

        const profRow = prof as { role?: string; account_status?: string; must_change_password?: boolean } | null;
        if (profRow?.account_status && String(profRow.account_status).trim().toUpperCase() !== 'ACTIVE') {
          await supabase.auth.signOut();
          setError('This student account is currently suspended. Please contact your HOD or Administration.');
          return;
        }
        const normalizedRole = profRow?.role ? normalizeInstitutionalRole(profRow.role) : null;
        if (normalizedRole && normalizedRole !== 'STUDENT') {
          await supabase.auth.signOut();
          setError('Account role mismatch. Please sign in using Staff / Email Login.');
          return;
        }
        if (typeof profRow?.must_change_password === 'boolean') {
          mustChange = mustChange || profRow.must_change_password;
        }
      }

      try {
        await supabase.rpc('record_my_login');
      } catch {
        // Non-blocking audit stamp
      }

      if (mustChange) {
        navigate('/change-password', { replace: true });
      } else {
        navigate('/student', { replace: true });
      }
    } catch (err) {
      setPassword('');
      setError(sanitizeErrorMessage(err, 'Student authentication service encountered an error.'));
    } finally {
      setLoading(false);
    }
  };

  const handleStudentIdSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await performStudentIdSignIn(studentIdInput);
  };

  const handleStudentRecoveryVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setRecoveryNotice(null);

    if (!isSupabaseConfigured) {
      setError('Authentication service is unavailable. Contact your administrator.');
      return;
    }

    const cleanStudentId = studentIdInput.trim().toUpperCase();
    const currentLock = getLockoutStatus(cleanStudentId);
    if (currentLock.remainingSeconds > 0) {
      setLockoutState({ remainingSeconds: currentLock.remainingSeconds, scope: currentLock.scope });
      setError(`Too many failed attempts. Try again in ${currentLock.remainingSeconds} seconds.`);
      return;
    }

    if (!cleanStudentId || cleanStudentId.length < 4 || !/^[A-Z0-9-]+$/.test(cleanStudentId)) {
      setError('Please enter a valid Student ID.');
      return;
    }
    if (!recoveryPassword.trim()) {
      setError('Please enter your initial temporary password.');
      return;
    }
    if (!verifyBotSignals()) return;

    setLoading(true);
    try {
      const result = await verifyStudentRecoveryCredential(cleanStudentId, recoveryPassword);
      setRecoveryPassword('');
      regenerateChallenge();

      if (!result.ok || !result.recoveryToken) {
        applyStudentLockoutOnFailure(
          cleanStudentId,
          result.error || 'Invalid Student ID or recovery credential.',
          result.lockedSeconds
        );
        return;
      }

      clearAuthFailures(cleanStudentId);
      setRecoveryToken(result.recoveryToken);
      setRecoveryStep('RESET');
      setRecoveryNotice('Initial temporary credential verified. Create your new personal password below.');
    } catch (err) {
      setRecoveryPassword('');
      setError(sanitizeErrorMessage(err, 'Unable to verify recovery credential.'));
    } finally {
      setLoading(false);
    }
  };

  const handleStudentRecoveryComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanStudentId = studentIdInput.trim().toUpperCase();
    if (!cleanStudentId || !recoveryToken) {
      setRecoveryStep('VERIFY');
      setError('Recovery session expired. Please verify your initial temporary password again.');
      return;
    }

    const strength = validateStrongPassword(newPassword, cleanStudentId);
    if (!strength.valid) {
      setError(strength.error || 'Password does not meet complexity requirements.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setLoading(true);
    try {
      const result = await completeStudentPasswordRecovery(cleanStudentId, recoveryToken, newPassword);
      if (!result.ok) {
        const msg = result.error || 'Unable to update password.';
        if (msg.toLowerCase().includes('updated')) {
          setNewPassword('');
          setConfirmPassword('');
          setRecoveryToken('');
          setRecoveryStep('VERIFY');
          setAuthMode('STUDENT_ID');
          setRecoveryNotice(msg);
          return;
        }
        if (msg.toLowerCase().includes('expired') || msg.toLowerCase().includes('token')) {
          setRecoveryToken('');
          setRecoveryStep('VERIFY');
        }
        setError(msg);
        return;
      }

      clearAuthFailures(cleanStudentId);
      setNewPassword('');
      setConfirmPassword('');
      setRecoveryToken('');
      try {
        await supabase.rpc('record_my_login');
      } catch {
        // Non-blocking audit stamp
      }
      navigate('/student', { replace: true });
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Unable to complete password recovery.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-[calc(100dvh-9rem)] items-center justify-center px-2 py-6 sm:px-4">
      <div className="card-fintech w-full max-w-md p-6 sm:p-8">
        {/* Header Branding */}
        <div className="mb-5 text-center">
          <BrandLogo size="lg" highRes priority className="mx-auto mb-3" />
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0B122C] dark:text-[#F4F7FF]">
            {authMode === 'STUDENT_RECOVERY'
              ? 'Student Account Recovery'
              : authMode === 'STUDENT_ID'
                ? 'Student Portal Sign In'
                : 'Institutional Sign In'}
          </h1>
          {authMode === 'STUDENT_RECOVERY' && (
            <p className="mt-1 text-xs font-medium text-[#475569] dark:text-[#B8C7E8]">
              Recover access with initial temporary password
            </p>
          )}
        </div>

        {mfaChallenge ? (
          <form onSubmit={handleMfaVerifySubmit} className="space-y-4" noValidate>
            <div className="rounded-xl border border-[#93C5FD] bg-[#EFF6FF] p-3.5 text-xs text-[#1E3A8A] dark:border-[#00E5FF]/35 dark:bg-[#111B40] dark:text-[#D5E7FF]">
              <div className="flex items-center gap-2 font-bold">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
                <span>Two-Factor Authentication</span>
              </div>
              <p className="mt-1">
                Enter the 6-digit code from your authenticator app.
              </p>
            </div>
            <div>
              <label htmlFor="mfa_totp_code" className="form-label">
                Authenticator Code <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <input
                id="mfa_totp_code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoComplete="one-time-code"
                placeholder="000000"
                className="w-full text-center font-mono text-lg font-bold tracking-[0.4em]"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
              />
            </div>
            <div className="space-y-2">
              <button type="submit" disabled={loading} className="btn-fintech w-full py-2.5">
                {loading ? 'Verifying Code…' : 'Verify & Continue'}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleMfaCancel()}
                className="btn-fintech-secondary w-full py-2 text-xs"
              >
                Cancel &amp; Sign Out
              </button>
            </div>
          </form>
        ) : (
          <>
            {/* Login Role Mode Tabs */}
            <div
              role="group"
              aria-label="Sign-in method"
              className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-1 dark:border-[#3B82F6]/25 dark:bg-[#080D24]"
            >
              <button
                type="button"
                onClick={() => switchAuthMode('EMAIL')}
                aria-pressed={authMode === 'EMAIL'}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all ${authMode === 'EMAIL'
                  ? 'bg-white text-[#2563EB] shadow-sm dark:bg-[#111B40] dark:text-[#00E5FF] dark:ring-1 dark:ring-[#00E5FF]/35'
                  : 'text-[#475569] hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:text-[#F4F7FF]'
                  }`}
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Staff / Email</span>
              </button>
              <button
                type="button"
                onClick={() => switchAuthMode('STUDENT_ID')}
                aria-pressed={authMode !== 'EMAIL'}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-all ${authMode !== 'EMAIL'
                  ? 'bg-white text-[#2563EB] shadow-sm dark:bg-[#111B40] dark:text-[#00E5FF] dark:ring-1 dark:ring-[#00E5FF]/35'
                  : 'text-[#475569] hover:text-[#0B122C] dark:text-[#B8C7E8] dark:hover:text-[#F4F7FF]'
                  }`}
              >
                <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Student ID</span>
              </button>
            </div>

            {/* Lockout Banner */}
            {lockoutRemaining > 0 && (
              <div role="alert" className="mb-5 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-200">
                <Shield className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                <div className="space-y-1">
                  <div className="font-semibold">Security Lockout Active</div>
                  <div>
                    Too many failed attempts. Try again in {lockoutRemaining} second
                    {lockoutRemaining === 1 ? '' : 's'}.
                  </div>
                  {lockoutState.scope === 'account' && activeLockIdentifier.trim() !== '' && (
                    <button
                      type="button"
                      onClick={() => {
                        if (authMode === 'EMAIL') {
                          setEmail('');
                        } else {
                          setStudentIdInput('');
                        }
                        setPassword('');
                        setRecoveryPassword('');
                        setError(null);
                      }}
                      className="inline-flex min-h-[44px] items-center text-left font-semibold text-rose-900 underline hover:text-rose-700 dark:text-rose-100 dark:hover:text-white"
                    >
                      {authMode === 'EMAIL' ? 'Use a different email address' : 'Use a different Student ID'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Positive Notice Banner */}
            {recoveryNotice && (
              <div role="status" className="alert-success mb-4 flex items-start gap-2 text-xs">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{recoveryNotice}</span>
              </div>
            )}

            {/* Sanitized Error Notification */}
            {error && lockoutRemaining <= 0 && (
              <div role="alert" className="alert-error mb-5 flex items-start gap-2 text-xs">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {authMode === 'EMAIL' && (
              <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                {/* Invisible Honeypot Trap against automated DOM form-filling bots */}
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '-9999px',
                    width: '1px',
                    height: '1px',
                    overflow: 'hidden',
                    opacity: 0,
                    pointerEvents: 'none',
                  }}
                >
                  <label htmlFor="org_website">Organization Website</label>
                  <input
                    id="org_website"
                    name="org_website"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={honeypot}
                    onChange={(e) => setHoneypot(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="email" className="form-label">
                    Email Address or Student ID <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id="email"
                      name="email"
                      type="text"
                      inputMode="email"
                      required
                      maxLength={254}
                      autoComplete="username"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="next"
                      placeholder="name@domain.com or DIP2610001"
                      className="w-full !pl-10"
                      value={email}
                      onFocus={markHumanInteraction}
                      onChange={(e) => {
                        markHumanInteraction();
                        setEmail(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label htmlFor="password" className="form-label !mb-0">
                      Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                    </label>
                    {capsLockActive && (
                      <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                        Caps Lock is ON
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id="password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      maxLength={128}
                      disabled={lockoutRemaining > 0}
                      autoComplete="current-password"
                      enterKeyHint="next"
                      placeholder="Enter your password"
                      className="w-full !pl-10 !pr-12"
                      value={password}
                      onFocus={markHumanInteraction}
                      onChange={(e) => {
                        markHumanInteraction();
                        setPassword(e.target.value);
                      }}
                      onKeyDown={handleKeyActivity}
                      onKeyUp={handleKeyActivity}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-pressed={showPassword}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute inset-y-0 right-0 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#64748B] transition hover:text-[#2563EB] dark:text-[#8294BC] dark:hover:text-[#00E5FF]"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Interactive Anti-Bot Human Verification */}
                <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#1D4ED8] dark:text-[#00E5FF]">
                      Verification Check
                    </span>
                    <button
                      type="button"
                      onClick={regenerateChallenge}
                      disabled={lockoutRemaining > 0}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      <span>Refresh</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-[auto_1fr] items-center gap-3">
                    <div className="shrink-0 select-none rounded-lg border border-[#93C5FD] bg-white px-3.5 py-2 text-sm font-bold tracking-wider text-[#0B122C] shadow-glass-sm dark:border-[#00E5FF]/35 dark:bg-[#080D24] dark:text-[#00E5FF]">
                      {botChallenge.question} = ?
                    </div>
                    <input
                      id="bot_answer"
                      name="bot_answer"
                      type="text"
                      inputMode="numeric"
                      enterKeyHint="done"
                      required
                      disabled={lockoutRemaining > 0}
                      autoComplete="off"
                      placeholder="Answer"
                      aria-label={`Solve ${botChallenge.question}`}
                      className="w-full min-w-0 font-semibold"
                      value={botAnswer}
                      onFocus={markHumanInteraction}
                      onChange={(e) => {
                        markHumanInteraction();
                        setBotAnswer(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || lockoutRemaining > 0}
                  className="btn-fintech mt-2 w-full py-2.5"
                >
                  {loading
                    ? 'Verifying & Signing In…'
                    : lockoutRemaining > 0
                      ? `Locked (${lockoutRemaining}s)`
                      : 'Secure Sign In'}
                </button>
              </form>
            )}
          </>
        )}

        {!mfaChallenge && authMode === 'STUDENT_ID' && (
          <form onSubmit={handleStudentIdSubmit} className="space-y-4" noValidate>
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: '-9999px',
                width: '1px',
                height: '1px',
                overflow: 'hidden',
                opacity: 0,
                pointerEvents: 'none',
              }}
            >
              <label htmlFor="org_website_student">Organization Website</label>
              <input
                id="org_website_student"
                name="org_website_student"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="student_id" className="form-label">
                Student ID <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
              </label>
              <div className="relative">
                <UserCheck
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <input
                  id="student_id"
                  name="student_id"
                  type="text"
                  required
                  autoComplete="username"
                  placeholder="e.g. DIP2610001 or DEG2610001"
                  className="w-full pl-10 font-mono uppercase"
                  value={studentIdInput}
                  onFocus={markHumanInteraction}
                  onChange={(e) => {
                    markHumanInteraction();
                    setStudentIdInput(e.target.value.toUpperCase());
                  }}
                />
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="student_password" className="form-label !mb-0">
                  Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                </label>
                {capsLockActive && (
                  <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                    Caps Lock is on
                  </span>
                )}
              </div>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <input
                  id="student_password"
                  name="student_password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  placeholder="Temporary or personal password"
                  className="w-full pl-10 !pr-12"
                  value={password}
                  onKeyUp={handleKeyActivity}
                  onFocus={markHumanInteraction}
                  onChange={(e) => {
                    markHumanInteraction();
                    setPassword(e.target.value);
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-pressed={showPassword}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#8294BC] dark:hover:bg-[#2979FF]/20 dark:hover:text-[#00E5FF]"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#3C2D54] dark:text-[#E7DAF8]">
                  Verification Check
                </span>
                <button
                  type="button"
                  onClick={regenerateChallenge}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                  aria-label="Refresh verification question"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>Refresh</span>
                </button>
              </div>
              <div className="grid grid-cols-[auto_1fr] items-center gap-3">
                <label
                  htmlFor="student_bot_answer"
                  className="rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-bold tabular-nums text-[#0B122C] dark:border-[#00E5FF]/30 dark:bg-[#080D24] dark:text-[#00E5FF]"
                >
                  {botChallenge.question} = ?
                </label>
                <input
                  id="student_bot_answer"
                  name="student_bot_answer"
                  type="text"
                  inputMode="numeric"
                  required
                  autoComplete="off"
                  placeholder="Answer"
                  aria-label={`Solve ${botChallenge.question}`}
                  className="w-full font-semibold"
                  value={botAnswer}
                  onFocus={markHumanInteraction}
                  onChange={(e) => {
                    markHumanInteraction();
                    setBotAnswer(e.target.value);
                  }}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || lockoutRemaining > 0}
              className="btn-fintech mt-2 w-full py-2.5"
            >
              {loading
                ? 'Verifying Student ID…'
                : lockoutRemaining > 0
                  ? `Locked (${lockoutRemaining}s)`
                  : 'Student Sign In'}
            </button>

            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('STUDENT_RECOVERY');
                  setRecoveryStep('VERIFY');
                  setError(null);
                  setPassword('');
                  setRecoveryPassword('');
                  setRecoveryNotice(null);
                  regenerateChallenge();
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 px-2 text-xs font-semibold text-[#2563EB] hover:underline dark:text-[#00E5FF]"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Forgot password? Recover with initial password</span>
              </button>
            </div>
          </form>
        )}

        {!mfaChallenge && authMode === 'STUDENT_RECOVERY' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3 text-xs text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80 dark:text-[#B8C7E8]">
              Enter your <strong>Student ID</strong> and <strong>initial temporary password</strong> to set a new password.
            </div>

            {recoveryStep === 'VERIFY' ? (
              <form onSubmit={handleStudentRecoveryVerify} className="space-y-4" noValidate>
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '-9999px',
                    width: '1px',
                    height: '1px',
                    overflow: 'hidden',
                    opacity: 0,
                    pointerEvents: 'none',
                  }}
                >
                  <label htmlFor="org_website_recovery">Organization Website</label>
                  <input
                    id="org_website_recovery"
                    name="org_website_recovery"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={honeypot}
                    onChange={(e) => setHoneypot(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="recovery_student_id" className="form-label">
                    Student ID <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <UserCheck
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id="recovery_student_id"
                      name="recovery_student_id"
                      type="text"
                      required
                      autoComplete="username"
                      placeholder="e.g. DIP2610001"
                      className="w-full pl-10 font-mono uppercase"
                      value={studentIdInput}
                      onFocus={markHumanInteraction}
                      onChange={(e) => {
                        markHumanInteraction();
                        setStudentIdInput(e.target.value.toUpperCase());
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="recovery_temp_password" className="form-label !mb-0">
                      Initial Temporary Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                    </label>
                    {capsLockActive && (
                      <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                        Caps Lock is on
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <KeyRound
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id="recovery_temp_password"
                      name="recovery_temp_password"
                      type={showRecoveryPassword ? 'text' : 'password'}
                      required
                      autoComplete="off"
                      placeholder="Original issued temporary password"
                      className="w-full pl-10 !pr-12"
                      value={recoveryPassword}
                      onKeyUp={handleKeyActivity}
                      onFocus={markHumanInteraction}
                      onChange={(e) => {
                        markHumanInteraction();
                        setRecoveryPassword(e.target.value);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setShowRecoveryPassword((v) => !v)}
                      aria-pressed={showRecoveryPassword}
                      aria-label={showRecoveryPassword ? 'Hide temporary password' : 'Show temporary password'}
                      className="absolute inset-y-0 right-0 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#8294BC] dark:hover:bg-[#2979FF]/20 dark:hover:text-[#00E5FF]"
                    >
                      {showRecoveryPassword ? (
                        <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#3C2D54] dark:text-[#E7DAF8]">
                      Verification Check
                    </span>
                    <button
                      type="button"
                      onClick={regenerateChallenge}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#111B40]"
                      aria-label="Refresh verification question"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      <span>Refresh</span>
                    </button>
                  </div>
                  <div className="grid grid-cols-[auto_1fr] items-center gap-3">
                    <label
                      htmlFor="recovery_bot_answer"
                      className="rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-bold tabular-nums text-[#0B122C] dark:border-[#00E5FF]/30 dark:bg-[#080D24] dark:text-[#00E5FF]"
                    >
                      {botChallenge.question} = ?
                    </label>
                    <input
                      id="recovery_bot_answer"
                      name="recovery_bot_answer"
                      type="text"
                      inputMode="numeric"
                      required
                      autoComplete="off"
                      placeholder="Answer"
                      aria-label={`Solve ${botChallenge.question}`}
                      className="w-full font-semibold"
                      value={botAnswer}
                      onFocus={markHumanInteraction}
                      onChange={(e) => {
                        markHumanInteraction();
                        setBotAnswer(e.target.value);
                      }}
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading || lockoutRemaining > 0}
                  className="btn-fintech w-full py-2.5"
                >
                  {loading
                    ? 'Verifying Recovery Credential…'
                    : lockoutRemaining > 0
                      ? `Locked (${lockoutRemaining}s)`
                      : 'Verify Temporary Password'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleStudentRecoveryComplete} className="space-y-4" noValidate>
                <div className="rounded-lg bg-[#F5EFFC] px-3 py-2 text-xs font-medium text-[#3C2D54] dark:bg-[#241938] dark:text-[#E7DAF8]">
                  Verified Student ID: <span className="font-mono font-bold">{studentIdInput.trim().toUpperCase()}</span>
                </div>

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <label htmlFor="recovery_new_password" className="form-label !mb-0">
                      New Personal Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                    </label>
                    {capsLockActive && (
                      <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                        Caps Lock is on
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id="recovery_new_password"
                      name="recovery_new_password"
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      placeholder="Enter new strong password"
                      className="w-full pl-10 !pr-12"
                      value={newPassword}
                      onKeyUp={handleKeyActivity}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((v) => !v)}
                      aria-pressed={showNewPassword}
                      aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                      className="absolute inset-y-0 right-0 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#64748B] transition-colors hover:bg-[#EFF6FF] hover:text-[#2563EB] dark:text-[#8294BC] dark:hover:bg-[#2979FF]/20 dark:hover:text-[#00E5FF]"
                    >
                      {showNewPassword ? (
                        <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <div className="mt-2">
                    <PasswordStrengthMeter password={newPassword} email={studentIdInput} />
                  </div>
                </div>

                <div>
                  <label htmlFor="recovery_confirm_password" className="form-label">
                    Confirm New Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <input
                      id="recovery_confirm_password"
                      name="recovery_confirm_password"
                      type={showNewPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      placeholder="Re-enter new password"
                      className="w-full pl-10"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="btn-fintech w-full py-2.5"
                >
                  {loading ? 'Updating Password & Signing In…' : 'Save New Password & Sign In'}
                </button>
              </form>
            )}

            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => switchAuthMode('STUDENT_ID')}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 px-2 text-xs font-semibold text-[#475569] hover:text-[#2563EB] hover:underline dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Back to Student ID Sign In</span>
              </button>
            </div>
          </div>
        )}

        <div className="mt-6 border-t border-[#E2E8F0] pt-4 text-center dark:border-[#3B82F6]/20">
          <Link
            to="/privacy"
            className="inline-flex min-h-[44px] items-center justify-center px-3 text-xs font-semibold text-[#2563EB] hover:underline dark:text-[#00E5FF]"
          >
            Privacy &amp; Data Safety Policy
          </Link>
        </div>
      </div>
    </div>
  );
};

export default Login;
