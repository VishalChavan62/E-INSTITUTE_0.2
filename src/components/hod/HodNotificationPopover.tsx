// src/components/hod/HodNotificationPopover.tsx
import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Bell, CalendarClock, ClipboardCheck, FlaskConical, X } from 'lucide-react';

export interface HodNotificationItem {
  id: string;
  category: 'APPROVAL' | 'ATTENDANCE' | 'LAB' | 'DEFAULTER';
  title: string;
  detail: string;
  to?: string;
  onAction?: () => void;
}

interface HodNotificationPopoverProps {
  items: HodNotificationItem[];
}

export const HodNotificationPopover: React.FC<HodNotificationPopoverProps> = ({ items }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  const count = items.length;

  const getIcon = (cat: HodNotificationItem['category']) => {
    switch (cat) {
      case 'APPROVAL':
        return <ClipboardCheck className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" strokeWidth={1.75} />;
      case 'ATTENDANCE':
        return <CalendarClock className="h-4 w-4 text-amber-600 dark:text-amber-400" strokeWidth={1.75} />;
      case 'LAB':
        return <FlaskConical className="h-4 w-4 text-rose-600 dark:text-rose-400" strokeWidth={1.75} />;
      case 'DEFAULTER':
        return <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" strokeWidth={1.75} />;
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Department notifications (${count} actionable)`}
        className="relative inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-semibold text-[#1D4ED8] shadow-glass-sm transition hover:border-[#2563EB] hover:bg-[#EFF6FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:text-[#EFF6FF] dark:hover:border-[#00E5FF]"
      >
        <Bell className="h-4 w-4" strokeWidth={1.75} />
        <span className="hidden sm:inline">Notifications</span>
        <span
          className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-md px-1.5 text-xs font-bold tabular-nums ${
            count > 0
              ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
              : 'bg-[#EFF6FF] text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF]'
          }`}
        >
          {count}
        </span>
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label="Actionable notifications"
          className="fixed inset-x-4 top-20 z-50 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96 rounded-xl border border-[#CBD5E1] bg-white p-3.5 shadow-xl dark:border-[#1E3A8A] dark:bg-[#0B122C]"
        >
          <div className="flex items-center justify-between border-b border-[#CBD5E1] pb-2.5 dark:border-[#1E3A8A]">
            <div>
              <h2 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                Actionable Alerts
              </h2>
              <p className="text-xs text-[#64748B] dark:text-[#B8C7E8]">
                Real-time items from department records
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close notifications"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] dark:text-[#B8C7E8] dark:hover:bg-[#172554] dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-2.5 max-h-72 space-y-2 overflow-y-auto pr-0.5">
            {items.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#475569] dark:text-[#B8C7E8]">
                No pending approvals, missing lecture logs, or lab alerts right now.
              </p>
            ) : (
              items.map((item) => {
                const body = (
                  <div className="flex items-start gap-2.5 rounded-xl border border-[#CBD5E1] bg-[#F4F7FC] p-2.5 text-left transition hover:border-[#2563EB] hover:bg-[#EFF6FF] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:hover:border-[#00E5FF]">
                    <span className="mt-0.5 shrink-0">{getIcon(item.category)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                        {item.title}
                      </div>
                      <div className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8] leading-snug">
                        {item.detail}
                      </div>
                    </div>
                  </div>
                );

                if (item.onAction) {
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        item.onAction?.();
                      }}
                      className="block w-full"
                    >
                      {body}
                    </button>
                  );
                }

                return (
                  <Link
                    key={item.id}
                    to={item.to ?? '/hod'}
                    onClick={() => setOpen(false)}
                    className="block"
                  >
                    {body}
                  </Link>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default HodNotificationPopover;
