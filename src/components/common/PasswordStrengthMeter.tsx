// src/components/common/PasswordStrengthMeter.tsx
import React from 'react';
import { Check, X } from 'lucide-react';
import { validateStrongPassword } from '../../lib/security';

interface PasswordStrengthMeterProps {
  password: string;
  email?: string;
}

const PasswordStrengthMeter: React.FC<PasswordStrengthMeterProps> = ({
  password,
  email,
}) => {
  if (!password) return null;

  const strength = validateStrongPassword(password, email);
  const pct = Math.round((strength.score / strength.maxScore) * 100);

  const barColor =
    strength.score >= 6
      ? 'bg-emerald-500'
      : strength.score >= 4
      ? 'bg-[#2563EB]'
      : strength.score >= 3
      ? 'bg-amber-500'
      : 'bg-rose-500';

  const labelColor =
    strength.score >= 6
      ? 'text-emerald-700 dark:text-emerald-400'
      : strength.score >= 4
      ? 'text-[#2563EB] dark:text-[#00E5FF]'
      : strength.score >= 3
      ? 'text-amber-700 dark:text-amber-400'
      : 'text-rose-700 dark:text-rose-400';

  return (
    <div className="mt-2.5 space-y-2 rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-3 text-xs dark:border-[#3B82F6]/20 dark:bg-[#111B40]">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-[#475569] dark:text-[#B8C7E8]">
          Password Strength
        </span>
        <span className={`font-bold ${labelColor}`}>{strength.label}</span>
      </div>

      <div
        role="progressbar"
        aria-label="Password strength"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 w-full overflow-hidden rounded-full bg-[#CBD5E1] dark:bg-[#172554]"
      >
        <div
          className={`h-full transition-all duration-300 ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <ul className="grid grid-cols-1 gap-1 pt-1 sm:grid-cols-2">
        {strength.checks.map((item) => (
          <li
            key={item.key}
            className={`flex items-center gap-1.5 text-[11px] ${
              item.passed
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-[#64748B] dark:text-[#8294BC]'
            }`}
          >
            {item.passed ? (
              <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <X className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

export default PasswordStrengthMeter;
