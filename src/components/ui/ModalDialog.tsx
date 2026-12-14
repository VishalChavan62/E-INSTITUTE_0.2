// src/components/ui/ModalDialog.tsx
import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  preventClose?: boolean;
  children: React.ReactNode;
}

/**
 * Accessible native <dialog> modal adhering to top-layer showModal(), Esc close,
 * overscroll containment, and pointerdown/pointerup outside dismissal.
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open,
  onClose,
  title,
  subtitle,
  maxWidthClass = 'max-w-4xl',
  preventClose = false,
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleCancel = (e: Event) => {
      e.preventDefault();
      if (!preventClose) onClose();
    };

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    const handlePointerDown = (e: PointerEvent) => {
      pressedOutsideRef.current = isOutside(e);
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (!preventClose && pressedOutsideRef.current && isOutside(e)) {
        onClose();
      }
      pressedOutsideRef.current = false;
    };

    const handlePopClose = () => {
      if (!preventClose && dialog.open) onClose();
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('e-institute:hardware-back', handlePopClose as EventListener);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('e-institute:hardware-back', handlePopClose as EventListener);
    };
  }, [onClose, preventClose]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={`ui-modal m-auto w-[calc(100%-1.5rem)] sm:w-[calc(100%-2rem)] ${maxWidthClass} max-h-[88dvh] rounded-2xl border border-[#D4E0F4] bg-white p-0 text-[#0B132B] shadow-2xl backdrop:bg-[#040715]/75 backdrop:backdrop-blur-sm dark:border-[#3B82F6]/30 dark:bg-[#0B122C] dark:text-[#F4F7FF]`}
    >
      <div className="flex max-h-[88dvh] flex-col">
        <div className="flex items-start justify-between gap-4 border-b border-[#D4E0F4] px-5 py-4 sm:px-6 dark:border-[#3B82F6]/20">
          <div className="min-w-0">
            <h1 id={titleId} className="text-base sm:text-lg font-bold tracking-tight text-[#0B132B] dark:text-[#F4F7FF]">
              {title}
            </h1>
            {subtitle && (
              <p className="mt-0.5 text-xs text-[#3E4C6E] dark:text-[#B8C7E8]">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={preventClose}
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#D4E0F4] bg-[#F2F6FC] text-[#1E3A8A] transition hover:bg-[#EFF6FF] disabled:opacity-40 dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
          >
            <X className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        <div className="overflow-y-auto overscroll-contain p-5 sm:p-6 space-y-5">{children}</div>
      </div>
    </dialog>
  );
};

export default ModalDialog;
