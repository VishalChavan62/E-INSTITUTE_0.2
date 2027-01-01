// src/context/FeedbackContext.tsx
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import ConfirmDialog from '../components/ui/ConfirmDialog';

export type ToastVariant = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: number;
  variant: ToastVariant;
  message: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'primary';
}

interface FeedbackContextValue {
  notify: (message: string, variant?: ToastVariant) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  warning: (message: string) => void;
  info: (message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const FeedbackContext = createContext<FeedbackContextValue | null>(null);

const TOAST_STYLES: Record<ToastVariant, string> = {
  success:
    'border-emerald-200 bg-emerald-50/95 text-emerald-900 dark:border-emerald-500/35 dark:bg-emerald-950/90 dark:text-emerald-100',
  error:
    'border-rose-200 bg-rose-50/95 text-rose-900 dark:border-rose-500/35 dark:bg-rose-950/90 dark:text-rose-100',
  warning:
    'border-amber-200 bg-amber-50/95 text-amber-900 dark:border-amber-500/35 dark:bg-amber-950/90 dark:text-amber-100',
  info:
    'border-[#CBD5E1] bg-white/95 text-[#0B132B] dark:border-[#3B82F6]/35 dark:bg-[#0B122C]/95 dark:text-[#F4F7FF]',
};

const TOAST_ICON: Record<ToastVariant, React.FC<{ className?: string }>> = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
};

const TOAST_TTL_MS = 4500;
const MAX_TOASTS = 4;

export const FeedbackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<(ConfirmOptions & { open: boolean }) | null>(null);
  const nextIdRef = useRef(1);
  const toastsRef = useRef<ToastItem[]>([]);
  const timersRef = useRef<Map<number, number>>(new Map());
  const resolverRef = useRef<((value: boolean) => void) | null>(null);

  const dismissToast = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    const next = toastsRef.current.filter((item) => item.id !== id);
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const notify = useCallback(
    (message: string, variant: ToastVariant = 'info') => {
      const text = String(message ?? '').trim();
      if (!text) return;

      if (toastsRef.current.some((t) => t.variant === variant && t.message === text)) {
        return;
      }
      const id = nextIdRef.current++;
      const combined = [...toastsRef.current, { id, variant, message: text }];
      const evicted = combined.slice(0, Math.max(0, combined.length - MAX_TOASTS));
      evicted.forEach((old) => {
        const oldTimer = timersRef.current.get(old.id);
        if (oldTimer !== undefined) {
          window.clearTimeout(oldTimer);
          timersRef.current.delete(old.id);
        }
      });
      const next = combined.slice(-MAX_TOASTS);
      toastsRef.current = next;
      const timer = window.setTimeout(() => dismissToast(id), TOAST_TTL_MS);
      timersRef.current.set(id, timer);
      setToasts(next);
    },
    [dismissToast]
  );

  const confirm = useCallback((options: ConfirmOptions): Promise<boolean> => {
    if (resolverRef.current) {
      resolverRef.current(false);
      resolverRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setConfirmState({ ...options, open: true });
    });
  }, []);

  const closeConfirm = useCallback((accepted: boolean) => {
    setConfirmState((prev) => (prev ? { ...prev, open: false } : null));
    const resolve = resolverRef.current;
    resolverRef.current = null;
    if (resolve) resolve(accepted);
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      if (resolverRef.current) {
        resolverRef.current(false);
        resolverRef.current = null;
      }
    };
  }, []);

  const value = useMemo<FeedbackContextValue>(
    () => ({
      notify,
      success: (msg) => notify(msg, 'success'),
      error: (msg) => notify(msg, 'error'),
      warning: (msg) => notify(msg, 'warning'),
      info: (msg) => notify(msg, 'info'),
      confirm,
    }),
    [notify, confirm]
  );

  return (
    <FeedbackContext.Provider value={value}>
      {children}

      {toasts.length > 0 && (
        <div
          aria-live="polite"
          aria-atomic="false"
          className="print:hidden pointer-events-none fixed right-3 bottom-20 z-50 flex w-[calc(100%-1.5rem)] max-w-sm flex-col gap-2 sm:right-5 sm:bottom-5 lg:bottom-5"
        >
          {toasts.map((toast) => {
            const Icon = TOAST_ICON[toast.variant];
            return (
              <div
                key={toast.id}
                role={toast.variant === 'error' ? 'alert' : 'status'}
                className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-lg backdrop-blur-md ${TOAST_STYLES[toast.variant]}`}
              >
                <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <p className="min-w-0 flex-1 text-xs sm:text-sm font-medium leading-snug break-words">
                  {toast.message}
                </p>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Dismiss notification"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg opacity-75 transition hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          open={confirmState.open}
          onClose={() => closeConfirm(false)}
          onConfirm={() => closeConfirm(true)}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel ?? 'Confirm'}
          cancelLabel={confirmState.cancelLabel ?? 'Cancel'}
          variant={confirmState.variant ?? 'danger'}
        />
      )}
    </FeedbackContext.Provider>
  );
};

export function useFeedback(): FeedbackContextValue {
  const ctx = useContext(FeedbackContext);
  if (!ctx) {
    throw new Error('useFeedback must be used within FeedbackProvider');
  }
  return ctx;
}
