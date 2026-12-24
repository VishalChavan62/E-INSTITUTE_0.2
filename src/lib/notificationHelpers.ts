// src/lib/notificationHelpers.ts
import { supabase } from './supabaseClient';
import { sanitizeErrorMessage } from './security';

export type AppNotificationCategory =
  | 'ADJ_REQUESTED'
  | 'ADJ_ACCEPTED'
  | 'ADJ_REJECTED'
  | 'ADJ_CANCELLED'
  | 'DEFAULTER_REASON_SUBMITTED'
  | 'DEFAULTER_REASON_REVIEWED';

export interface AppNotificationRow {
  id: string;
  recipient_user_id: string;
  category: AppNotificationCategory;
  title: string;
  body: string;
  entity_type: string | null;
  entity_id: string | null;
  action_url: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export function isNotificationsTableMissingError(error: any): boolean {
  if (!error) return false;
  const code = String(error?.code ?? '');
  const msg = String(error?.message ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    (msg.includes('notifications') && (msg.includes('could not find') || msg.includes('does not exist')))
  );
}

export async function fetchMyNotificationsSafe(
  limit = 25
): Promise<{ data: AppNotificationRow[]; migrationPending: boolean; error: string | null }> {
  const { data, error } = await supabase
    .from('notifications')
    .select('id,recipient_user_id,category,title,body,entity_type,entity_id,action_url,is_read,read_at,created_at')
    .order('created_at', { ascending: false })
    .limit(Math.max(1, Math.min(100, limit)));

  if (error) {
    if (isNotificationsTableMissingError(error)) {
      return { data: [], migrationPending: true, error: null };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(error, 'Failed to load notifications.'),
    };
  }

  return { data: (data ?? []) as AppNotificationRow[], migrationPending: false, error: null };
}

export async function markNotificationReadRpc(
  notificationId: string
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.rpc('mark_notification_read', {
    p_notification_id: notificationId,
  });
  if (error) {
    return { ok: false, error: sanitizeErrorMessage(error, 'Failed to mark notification as read.') };
  }
  return { ok: true, error: null };
}

export async function markAllNotificationsReadRpc(): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.rpc('mark_all_notifications_read');
  if (error) {
    return { ok: false, error: sanitizeErrorMessage(error, 'Failed to mark all notifications as read.') };
  }
  return { ok: true, error: null };
}
