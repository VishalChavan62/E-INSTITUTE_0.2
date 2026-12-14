// src/pages/ChangePasswordPage.tsx
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { AuthContext, Role } from '../context/AuthContext';
import { executePersonalPasswordChange } from '../lib/passwordChange';
import { sanitizeErrorMessage, validateStrongPassword } from '../lib/security';
import PasswordStrengthMeter from '../components/common/PasswordStrengthMeter';
import BrandLogo from '../components/common/BrandLogo';

const ROLE_DESTINATIONS: Record<Role, string> = {
  ADMIN: '/admin',
  HOD: '/hod',
  FACULTY: '/faculty',
  STUDENT: '/student',
  LAB_ASSISTANT: '/lab-assistant',
  ACTIVITY_COORDINATOR: '/activity-coordinator',
  TIME_TABLE_COORDINATOR: '/timetable-coordinator',
  PARENT: '/dashboard',
};

const ChangePasswordPage: React.FC = () => {
  const {
    user,
    role,
    mustChangePassword,
    clearMustChangePasswordNotice,
    refreshAccessState,
    signOutSecurely,
  } = React.useContext(AuthContext);
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    const pwCheck = validateStrongPassword(newPassword, user?.email);
    if (!pwCheck.valid) {
      setError(pwCheck.error || 'Please choose a stronger password.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Confirmation password does not match.');
      return;
    }

    setSaving(true);
    try {
      const res = await executePersonalPasswordChange(newPassword, {
        userId: user?.id,
        currentRole: role,
        refreshAccessState,
        clearMustChangePasswordNotice,
      });

      if (!res.ok) {
        setError(res.error || 'Unable to update your password.');
        return;
      }

      setNewPassword('');
      setConfirmPassword('');

      const activeRole = (res.nextRole as Role | null | undefined) ?? role;
      const dest = activeRole ? ROLE_DESTINATIONS[activeRole] || '/dashboard' : '/dashboard';
      navigate(dest, { replace: true });
    } catch (err: unknown) {
      setError(sanitizeErrorMessage(err, 'Password update failed.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-[calc(100dvh-9rem)] items-center justify-center px-2 py-6 sm:px-4">
      <div className="card-fintech max-w-md w-full space-y-5 p-6 sm:p-8">
        <div className="flex items-center gap-3">
          <BrandLogo size="md" />
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-[#0B122C] dark:text-[#F4F7FF]">
              Set Personal Password
            </h1>
            <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
              {mustChangePassword
                ? 'First-login security requirement: replace your temporary administrator password.'
                : 'Update your account password securely.'}
            </p>
          </div>
        </div>

        {error && (
          <div role="alert" className="alert-error text-xs">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="first-login-pw" className="form-label">
              New Strong Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <div className="relative">
              <input
                id="first-login-pw"
                name="newPassword"
                type={showNew ? 'text' : 'password'}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                placeholder="Enter a new strong password"
                className="w-full !pr-11"
              />
              <button
                type="button"
                onClick={() => setShowNew((s) => !s)}
                aria-pressed={showNew}
                aria-label={showNew ? 'Hide password' : 'Show password'}
                className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-[#64748B] hover:text-[#2563EB] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]"
              >
                {showNew ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
            <PasswordStrengthMeter password={newPassword} email={user?.email} />
          </div>

          <div>
            <label htmlFor="first-login-confirm" className="form-label">
              Confirm New Password <span className="text-rose-600 dark:text-rose-400" aria-hidden="true">*</span>
            </label>
            <input
              id="first-login-confirm"
              name="confirmPassword"
              type={showNew ? 'text' : 'password'}
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="Re-enter your new password"
              className="w-full"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
            <button type="submit" disabled={saving} className="btn-fintech w-full sm:w-auto">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Updating Password…' : 'Save & Continue'}</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                await signOutSecurely();
                navigate('/login', { replace: true });
              }}
              className="btn-fintech-secondary text-xs w-full sm:w-auto"
            >
              Sign Out
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ChangePasswordPage;
