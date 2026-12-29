// src/components/common/NotificationBell.tsx
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  CalendarCheck2,
  CalendarClock,
  CalendarX2,
  CheckCheck,
  ClipboardCheck,
  X,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import {
  AppNotificationCategory,
  AppNotificationRow,
  fetchMyNotificationsSafe,
  markAllNotificationsReadRpc,
  markNotificationReadRpc,
} from '../../lib/notificationHelpers';
import { createUserScopedResource } from '../../lib/referenceCache';

const ALLOWED_ROLES = new Set(['FACULTY', 'HOD', 'TIME_TABLE_COORDINATOR']);
const notificationsCache = createUserScopedResource<{
  data: AppNotificationRow[];
  migrationPending: boolean;
  error: string | null;
}>(20_000, 10);

function formatTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function getCategoryIcon(category: AppNotificationCategory) {
  switch (category) {
    case 'ADJ_REQUESTED':
      return <CalendarClock className="h-4 w-4 text-amber-600 dark:text-amber-400" strokeWidth={1.75} aria-hidden="true" />;
    case 'ADJ_ACCEPTED':
      return <CalendarCheck2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" strokeWidth={1.75} aria-hidden="true" />;
    case 'ADJ_REJECTED':
    case 'ADJ_CANCELLED':
      return <CalendarX2 className="h-4 w-4 text-rose-600 dark:text-rose-400" strokeWidth={1.75} aria-hidden="true" />;
    case 'DEFAULTER_REASON_SUBMITTED':
      return <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" strokeWidth={1.75} aria-hidden="true" />;
    case 'DEFAULTER_REASON_REVIEWED':
      return <ClipboardCheck className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" strokeWidth={1.75} aria-hidden="true" />;
  }
}

function isSafeInternalPath(path: string | null): path is string {
  return Boolean(path && path.startsWith('/') && !path.startsWith('//'));
}

const NotificationBell: React.FC = () => {
  const { session, user, role } = React.useContext(AuthContext);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotificationRow[]>([]);
  const [migrationPending, setMigrationPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAll, setBusyAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  const userKey = user?.id ?? '';
  const enabled = Boolean(session && userKey && role && ALLOWED_ROLES.has(role));

  const loadNotifications = useCallback(async (force = false) => {
    if (!enabled) return;
    setLoading(true);
    const res = await notificationsCache.get(
      userKey,
      () => fetchMyNotificationsSafe(30),
      {
        force,
        swr: true,
        shouldCache: (val) => !val.error,
      }
    );
    setMigrationPending(res.migrationPending);
    if (res.error) {
      setError(res.error);
    } else {
      setError(null);
      setItems(res.data);
    }
    setLoading(false);
  }, [enabled, userKey]);

  useEffect(() => {
    if (!enabled) {
      setItems([]);
      setOpen(false);
      return;
    }
    loadNotifications(false);
    const onFocus = () => loadNotifications(false);
    const onCustomUpdate = () => loadNotifications(true);
    window.addEventListener('focus', onFocus);
    window.addEventListener('e-institute:notifications-updated', onCustomUpdate);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('e-institute:notifications-updated', onCustomUpdate);
    };
  }, [enabled, loadNotifications]);

  useEffect(() => {
    if (!open) return;
    loadNotifications(false);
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
  }, [open, loadNotifications]);

  if (!enabled) return null;

  const unreadCount = items.filter((n) => !n.is_read).length;

  const handleOpenItem = async (item: AppNotificationRow) => {
    if (!item.is_read) {
      const res = await markNotificationReadRpc(item.id);
      if (res.ok) {
        notificationsCache.invalidate(userKey);
        setItems((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? { ...row, is_read: true, read_at: row.read_at ?? new Date().toISOString() }
              : row
          )
        );
      } else if (res.error) {
        setError(res.error);
      }
    }
    setOpen(false);
    if (isSafeInternalPath(item.action_url)) {
      navigate(item.action_url);
    }
  };

  const handleMarkAllRead = async () => {
    if (busyAll || unreadCount === 0) return;
    setBusyAll(true);
    const res = await markAllNotificationsReadRpc();
    setBusyAll(false);
    if (res.ok) {
      notificationsCache.invalidate(userKey);
      const stamp = new Date().toISOString();
      setItems((prev) =>
        prev.map((row) => (row.is_read ? row : { ...row, is_read: true, read_at: stamp }))
      );
      setError(null);
    } else if (res.error) {
      setError(res.error);
    }
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Notifications (${unreadCount} unread)`}
        className="relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-2 text-xs font-semibold text-[#0B122C] shadow-glass-sm transition hover:border-[#2563EB] hover:bg-[#EFF6FF] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#F4F7FF] dark:hover:border-[#00E5FF]/50 dark:hover:bg-[#172554]"
      >
        <Bell className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" strokeWidth={1.9} aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-md bg-rose-600 px-1 text-[11px] font-bold tabular-nums text-white dark:bg-rose-500">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          id={panelId}
          role="region"
          aria-label="In-app notifications"
          className="fixed inset-x-3 top-[4.5rem] z-50 rounded-xl border border-[#CBD5E1] bg-white p-3.5 shadow-2xl dark:border-[#1E3A8A] dark:bg-[#0B122C] sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2.5 dark:border-[#1E3A8A]">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                Notifications
              </h2>
              {unreadCount > 0 && (
                <span className="badge-rose tabular-nums">{unreadCount} unread</span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {unreadCount > 0 && !migrationPending && (
                <button
                  type="button"
                  disabled={busyAll}
                  onClick={handleMarkAllRead}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF] disabled:opacity-50 dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                >
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close notifications"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] dark:text-[#B8C7E8] dark:hover:bg-[#172554] dark:hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </p>
          )}

          <div className="mt-2.5 max-h-80 space-y-2 overflow-y-auto pr-0.5">
            {migrationPending ? (
              <p className="py-6 text-center text-xs text-amber-700 dark:text-amber-300">
                Persistent notifications require Migration 043.
              </p>
            ) : loading && items.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#475569] dark:text-[#B8C7E8]">
                Loading notifications...
              </p>
            ) : items.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#475569] dark:text-[#B8C7E8]">
                No notifications yet.
              </p>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleOpenItem(item)}
                  className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition ${
                    item.is_read
                      ? 'border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#93C5FD] dark:border-[#1E3A8A]/70 dark:bg-[#0D1633] dark:hover:border-[#00E5FF]/50'
                      : 'border-[#93C5FD] bg-[#EFF6FF] hover:border-[#2563EB] dark:border-[#00E5FF]/45 dark:bg-[#172554]/80 dark:hover:border-[#00E5FF]'
                  }`}
                >
                  <span className="mt-0.5 shrink-0">{getCategoryIcon(item.category)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0B122C] dark:text-[#F4F7FF] leading-snug">
                        {item.title}
                      </span>
                      {!item.is_read && (
                        <span
                          aria-label="Unread"
                          className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#2563EB] dark:bg-[#00E5FF]"
                        />
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8] leading-snug break-words">
                      {item.body}
                    </p>
                    <p className="mt-1 text-[11px] font-medium tabular-nums text-[#64748B] dark:text-[#8294BC]">
                      {formatTimestamp(item.created_at)} IST
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default NotificationBell;
