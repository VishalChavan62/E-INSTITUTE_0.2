import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';

interface MfaFactorItem {
  id: string;
  friendly_name?: string;
  factor_type: string;
  status: string;
  created_at?: string;
}

const MfaEnrollmentPanel: React.FC = () => {
  const [factors, setFactors] = useState<MfaFactorItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [enrolling, setEnrolling] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [pendingFactorId, setPendingFactorId] = useState<string | null>(null);
  const [qrCodeSvgUrl, setQrCodeSvgUrl] = useState<string>('');
  const [manualSecret, setManualSecret] = useState<string>('');
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadFactors = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data, error: listErr } = await supabase.auth.mfa.listFactors();
      if (listErr) {
        setError(sanitizeErrorMessage(listErr, 'Unable to load two-factor authentication status.'));
        setFactors([]);
        return;
      }
      const totpList = (data?.totp ?? []) as MfaFactorItem[];
      setFactors(totpList.filter((f) => f.status === 'verified'));
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Unable to inspect two-factor authentication status.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFactors();
  }, [loadFactors]);

  const handleStartEnroll = async () => {
    if (enrolling || verifying) return;
    setError(null);
    setNotice(null);
    setEnrolling(true);
    try {
      // Clean up any stale unverified factor before starting fresh TOTP enrollment
      const { data: existing } = await supabase.auth.mfa.listFactors();
      const stale = (existing?.all ?? []).filter(
        (f) => f.factor_type === 'totp' && f.status === 'unverified'
      );
      for (const f of stale) {
        await supabase.auth.mfa.unenroll({ factorId: f.id }).catch(() => { });
      }

      const { data, error: enrollErr } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: 'E-Institute Authenticator',
      });
      if (enrollErr || !data?.id) {
        setError(sanitizeErrorMessage(enrollErr, 'Unable to start authenticator setup.'));
        return;
      }
      setPendingFactorId(data.id);
      setQrCodeSvgUrl(data.totp?.qr_code ?? '');
      setManualSecret(data.totp?.secret ?? '');
      setTotpCode('');
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Unable to start authenticator setup.'));
    } finally {
      setEnrolling(false);
    }
  };

  const handleVerifyEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingFactorId || verifying) return;
    const cleanCode = totpCode.replace(/\s+/g, '');
    if (!/^[0-9]{6}$/.test(cleanCode)) {
      setError('Enter the 6-digit numeric code from your authenticator app.');
      return;
    }

    setVerifying(true);
    setError(null);
    try {
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId: pendingFactorId,
        code: cleanCode,
      });
      if (verifyErr) {
        setError(sanitizeErrorMessage(verifyErr, 'Verification code is invalid or expired.'));
        return;
      }
      setPendingFactorId(null);
      setQrCodeSvgUrl('');
      setManualSecret('');
      setTotpCode('');
      setNotice('Two-factor authentication is now active.');
      await loadFactors();
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Failed to verify authenticator code.'));
    } finally {
      setVerifying(false);
    }
  };

  const handleUnenroll = async (factorId: string) => {
    if (removingId) return;
    setRemovingId(factorId);
    setError(null);
    setNotice(null);
    try {
      const { error: unenrollErr } = await supabase.auth.mfa.unenroll({ factorId });
      if (unenrollErr) {
        setError(sanitizeErrorMessage(unenrollErr, 'Unable to remove authenticator factor.'));
        return;
      }
      setNotice('Two-factor authentication has been removed from your account.');
      await loadFactors();
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Unable to remove authenticator factor.'));
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <section className="card-fintech space-y-3" aria-label="Account Security and Two-Factor Authentication">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="section-title flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
            <span>Two-Factor Auth (MFA)</span>
          </h2>
          <p className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
            Protect your account sign-in with an authenticator app.
          </p>
        </div>
        {factors.length > 0 && (
          <span className="badge-green shrink-0">Enabled</span>
        )}
      </div>

      {error && (
        <div role="alert" className="alert-error text-xs">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="alert-success flex items-center gap-1.5 text-xs">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="h-10 animate-pulse rounded-lg bg-[#E2E8F0] dark:bg-[#111B40]" />
      ) : pendingFactorId ? (
        <form onSubmit={handleVerifyEnroll} className="space-y-3 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/30 dark:bg-[#111B40]">
          <p className="text-xs font-medium text-[#0B122C] dark:text-[#F4F7FF]">
            Scan this authenticator code in Google Authenticator, Authy, or 1Password, then enter the 6-digit code below.
          </p>
          {qrCodeSvgUrl && (
            <div className="flex justify-center rounded-lg bg-white p-2.5">
              <img
                src={qrCodeSvgUrl}
                alt="Authenticator Setup QR Code"
                width={144}
                height={144}
                loading="lazy"
                decoding="async"
                className="h-36 w-36 object-contain"
              />
            </div>
          )}
          {manualSecret && (
            <div className="rounded-lg border border-[#CBD5E1] bg-white p-2 text-[11px] dark:border-[#3B82F6]/25 dark:bg-[#080D24]">
              <span className="block font-semibold text-[#64748B] dark:text-[#8294BC]">Manual setup secret:</span>
              <code className="break-all font-mono font-bold text-[#0B122C] dark:text-[#00E5FF]">
                {manualSecret}
              </code>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              autoComplete="one-time-code"
              placeholder="6-digit OTP"
              aria-label="Authenticator 6-digit code"
              className="w-36 font-mono text-sm font-bold tracking-widest"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
            />
            <button type="submit" disabled={verifying} className="btn-fintech text-xs">
              {verifying ? 'Verifying…' : 'Confirm & Enable'}
            </button>
            <button
              type="button"
              disabled={verifying}
              onClick={() => {
                setPendingFactorId(null);
                setQrCodeSvgUrl('');
                setManualSecret('');
                setTotpCode('');
              }}
              className="btn-fintech-secondary text-xs"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : factors.length > 0 ? (
        <div className="space-y-2">
          {factors.map((f) => (
            <div
              key={f.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-xs dark:border-[#3B82F6]/25 dark:bg-[#111B40]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <span className="truncate font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                  {f.friendly_name || 'Authenticator App'}
                </span>
              </div>
              <button
                type="button"
                disabled={removingId === f.id}
                onClick={() => void handleUnenroll(f.id)}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{removingId === f.id ? 'Removing…' : 'Remove'}</span>
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-xs sm:flex-row sm:items-center sm:justify-between dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="flex min-w-0 items-center gap-2 text-[#475569] dark:text-[#B8C7E8]">
            <ShieldOff className="h-4 w-4 shrink-0 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
            <span>Authenticator app not configured yet.</span>
          </div>
          <button
            type="button"
            disabled={enrolling}
            onClick={() => void handleStartEnroll()}
            className="btn-fintech shrink-0 text-xs"
          >
            {enrolling ? 'Preparing…' : 'Enable Authenticator'}
          </button>
        </div>
      )}
    </section>
  );
};

export default MfaEnrollmentPanel;
