import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import ModalDialog from '../ui/ModalDialog';
import PasswordStrengthMeter from './PasswordStrengthMeter';
import {
  PasswordResetResult,
  PasswordResetTarget,
  resetHodPassword,
  resetStaffPassword,
} from '../../lib/passwordManagement';
import { generateSecureTemporaryPassword, validateStrongPassword } from '../../lib/security';

interface PasswordResetModalProps {
  target: PasswordResetTarget | null;
  onClose: () => void;
  onSuccess?: (target: PasswordResetTarget, res: PasswordResetResult) => void | Promise<void>;
}

const ROLE_DISPLAY: Record<PasswordResetTarget['role'], string> = {
  HOD: 'Head of Department (HOD)',
  FACULTY: 'Faculty / Lecturer',
  LAB_ASSISTANT: 'Lab Assistant',
};

const PasswordResetModal: React.FC<PasswordResetModalProps> = ({
  target,
  onClose,
  onSuccess,
}) => {
  const [tempPassword, setTempPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [confirmedIntent, setConfirmedIntent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState<{
    password: string;
    method: 'edge' | 'rpc';
    mustChangePassword: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  useEffect(() => {
    clearCopyTimer();
    setTempPassword('');
    setShowPassword(false);
    setConfirmedIntent(false);
    setSubmitting(false);
    setError(null);
    setCompleted(null);
    setCopied(false);
    return () => clearCopyTimer();
  }, [target?.id]);

  const handleClose = () => {
    if (submitting) return;
    clearCopyTimer();
    setTempPassword('');
    setCompleted(null);
    setError(null);
    setCopied(false);
    onClose();
  };

  const handleGenerate = () => {
    if (!target || submitting) return;
    setError(null);
    const next = generateSecureTemporaryPassword(target.email, 12);
    setTempPassword(next);
    setShowPassword(true);
  };

  const handleCopy = async (valueToCopy: string) => {
    if (!valueToCopy || !target) return;
    const text = `${ROLE_DISPLAY[target.role]}\nName: ${target.name}\nEmail: ${target.email}${target.branchLabel ? `\nBranch: ${target.branchLabel}` : ''}\nTemporary Password: ${valueToCopy}\nNote: Personal password change is required on next login.`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2200);
      // Security hygiene: auto-clear copied temporary password from system clipboard after 45s
      window.setTimeout(() => {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText('').catch(() => { });
        }
      }, 45_000);
    } catch {
      setError('Clipboard access is blocked by the browser. Copy the temporary password manually.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target || submitting) return;
    setError(null);

    const pwCheck = validateStrongPassword(tempPassword, target.email);
    if (!pwCheck.valid) {
      setError(pwCheck.error || 'Please generate or enter a strong temporary password.');
      return;
    }

    if (!confirmedIntent) {
      setError('Please confirm that you want to replace this user’s login password.');
      return;
    }

    setSubmitting(true);
    const submittedPw = tempPassword;

    const res =
      target.role === 'HOD'
        ? await resetHodPassword({
            hodId: target.id,
            targetEmail: target.email,
            newPassword: submittedPw,
            mustChangePassword: true,
          })
        : await resetStaffPassword({
            staffId: target.id,
            targetEmail: target.email,
            newPassword: submittedPw,
            mustChangePassword: true,
          });

    setSubmitting(false);

    if (!res.ok) {
      setError(res.error || 'Unable to reset user password.');
      return;
    }

    setCompleted({
      password: submittedPw,
      method: res.method ?? 'edge',
      mustChangePassword: res.mustChangePassword !== false,
    });
    setTempPassword('');
    setShowPassword(false);
    await onSuccess?.(target, res);
  };

  return (
    <ModalDialog
      open={Boolean(target)}
      onClose={handleClose}
      preventClose={submitting}
      title={target ? `Password Management — ${target.name}` : 'Password Management'}
      subtitle="Set a temporary password. Existing passwords cannot be viewed."
      maxWidthClass="max-w-lg"
    >
      {target && (
        <div className="space-y-4 text-xs sm:text-sm">
          {/* Selected Account Summary */}
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF]">{target.name}</div>
              <span className="badge-amethyst text-[11px]">{ROLE_DISPLAY[target.role]}</span>
            </div>
            <div className="mt-1 space-y-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
              <div>
                <span className="font-semibold">Email / ID:</span>{' '}
                <span className="font-mono break-all">{target.email}</span>
              </div>
              <div>
                <span className="font-semibold">Branch:</span>{' '}
                <span>{target.branchLabel || 'Unassigned'}</span>
              </div>
            </div>
          </div>

          {error && (
            <div role="alert" className="alert-error text-xs">
              {error}
            </div>
          )}

          {!completed ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  Resets the user’s password immediately.
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="pw-mgmt-temp-input" className="form-label !mb-0">
                    New Temporary Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleGenerate}
                    disabled={submitting}
                    className="btn-inline-action px-2.5 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Generate Temporary Password</span>
                  </button>
                </div>

                <div className="relative">
                  <input
                    id="pw-mgmt-temp-input"
                    type={showPassword ? 'text' : 'password'}
                    required
                    disabled={submitting}
                    value={tempPassword}
                    onChange={(e) => setTempPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="Generate or enter strong temporary password"
                    className="w-full !pr-20 font-mono text-sm"
                  />
                  <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => handleCopy(tempPassword)}
                      disabled={!tempPassword || submitting}
                      aria-label="Copy temporary password"
                      title="Copy temporary password"
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-[#64748B] hover:text-[#2563EB] disabled:opacity-40 dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]"
                    >
                      {copied ? (
                        <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                      ) : (
                        <Copy className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-pressed={showPassword}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="flex h-9 w-9 items-center justify-center rounded-lg text-[#64748B] hover:text-[#2563EB] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <PasswordStrengthMeter password={tempPassword} email={target.email} />
              </div>

              <label className="flex items-start gap-2.5 rounded-xl border border-[#CBD5E1] bg-white p-3 text-xs text-[#3E4C6E] cursor-pointer dark:border-[#1E3A8A] dark:bg-[#0D1536] dark:text-[#C7D2FE]">
                <input
                  type="checkbox"
                  checked={confirmedIntent}
                  disabled={submitting}
                  onChange={(e) => setConfirmedIntent(e.target.checked)}
                  className="mt-0.5 shrink-0"
                />
                <span>
                  Confirm password reset for <strong>{target.name}</strong> ({target.email}) and
                  require setting a new personal password on next sign-in.
                </span>
              </label>

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={submitting}
                  className="btn-fintech-secondary text-xs sm:text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !tempPassword}
                  className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
                >
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  <span>{submitting ? 'Resetting Password…' : 'Confirm Reset Password'}</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/90 p-3.5 text-xs text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-950/35 dark:text-emerald-200">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <div>
                  <div className="font-bold">Password Reset Completed</div>
                  <p className="mt-0.5">
                    Password reset complete. User must set a personal password on next sign-in.
                  </p>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-[#CBD5E1] bg-white p-3.5 dark:border-[#3B82F6]/30 dark:bg-[#0B112B]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#475569] dark:text-[#93C5FD]">
                  <span>One-Time Temporary Password</span>
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="inline-flex min-h-[44px] items-center px-2 text-[#2563EB] hover:underline dark:text-[#00E5FF]"
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 dark:border-[#1E3A8A] dark:bg-[#111B40]">
                  <span className="font-mono text-sm font-bold text-[#0B122C] dark:text-[#00E5FF] select-all break-all">
                    {showPassword ? completed.password : '••••••••••••'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(completed.password)}
                    className="btn-inline-action px-2.5 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Copy Password</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                  Share this temporary password securely. Once the user sets a new personal password on login, this temporary password is permanently invalidated and cannot be recovered or viewed again.
                </p>
              </div>

              <div className="flex justify-end">
                <button type="button" onClick={handleClose} className="btn-fintech text-xs sm:text-sm">
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </ModalDialog>
  );
};

export default PasswordResetModal;
