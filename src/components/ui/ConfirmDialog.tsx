// src/components/ui/ConfirmDialog.tsx
import React from 'react';
import { AlertTriangle } from 'lucide-react';
import ModalDialog from './ModalDialog';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'primary';
  loading?: boolean;
  confirmDisabled?: boolean;
  error?: string | null;
  children?: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'danger',
  loading = false,
  confirmDisabled = false,
  error = null,
  children,
}) => {
  const confirmButtonClass =
    variant === 'danger'
      ? 'btn-danger text-xs sm:text-sm'
      : variant === 'warning'
      ? 'inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-amber-600 bg-amber-600 px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-glass-sm transition hover:bg-amber-700 disabled:opacity-50'
      : 'btn-fintech text-xs sm:text-sm';

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={title}
      maxWidthClass="max-w-md"
      preventClose={loading}
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] p-3.5 text-sm text-[#0B132B] dark:border-[#3B82F6]/20 dark:bg-[#111B40] dark:text-[#F4F7FF]">
          <AlertTriangle
            className={`mt-0.5 h-5 w-5 shrink-0 ${
              variant === 'danger'
                ? 'text-rose-600 dark:text-rose-400'
                : variant === 'warning'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-[#2563EB] dark:text-[#00E5FF]'
            }`}
            aria-hidden="true"
          />
          <p className="text-xs sm:text-sm leading-relaxed text-[#3E4C6E] dark:text-[#B8C7E8]">
            {message}
          </p>
        </div>

        {children}

        {error && (
          <div role="alert" className="alert-error text-xs">
            {error}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2.5 pt-1">
          <button
            type="button"
            autoFocus={variant === 'danger'}
            disabled={loading}
            onClick={onClose}
            className="btn-fintech-secondary text-xs sm:text-sm"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading || confirmDisabled}
            onClick={onConfirm}
            className={confirmButtonClass}
          >
            {loading ? 'Processing…' : confirmLabel}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
};

export default ConfirmDialog;
