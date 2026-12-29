// src/lib/complianceHelpers.ts
import { supabase } from './supabaseClient';
import { AcademicLevel } from './adminHelpers';
import { isValidUuid, sanitizeErrorMessage } from './security';

export type DefaulterReasonStatus =
  | 'REASON_PENDING'
  | 'REASON_SUBMITTED'
  | 'REVIEWED_BY_HOD';

export interface PracticalCompletionRow {
  id: string;
  timetable_id: string;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  conducted_by_faculty_id: string;
  original_faculty_id: string;
  adjustment_id: string | null;
  practical_id: string | null;
  completion_status: 'CONDUCTED';
  evidence_note: string | null;
  confirmed_at: string;
}

export interface PracticalComplianceDefaulterRow {
  id: string;
  timetable_id: string;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  responsible_faculty_id: string;
  original_faculty_id: string;
  adjustment_id: string | null;
  branch_id: string | null;
  academic_level: AcademicLevel | null;
  branch: string;
  class_name: string;
  subject_name: string;
  classroom_name: string | null;
  defaulter_status: 'DEFAULTER';
  reason: string | null;
  reason_status: DefaulterReasonStatus;
  reason_submitted_at: string | null;
  hod_review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  responsible_faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
  original_faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
}

export const PRACTICAL_GRACE_MINUTES = 30;
export const COMPLIANCE_TIMEZONE = 'Asia/Kolkata';

export function isComplianceTableMissingError(error: any): boolean {
  if (!error) return false;
  const code = String(error?.code ?? '');
  const msg = String(error?.message ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    ((msg.includes('practical_compliance_defaulters') || msg.includes('practical_lecture_completions')) &&
      (msg.includes('could not find') || msg.includes('does not exist')))
  );
}

const IST_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: COMPLIANCE_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/**
 * Returns current date & minutes-since-midnight in Asia/Kolkata (IST) reliably,
 * independent of the browser/OS local timezone.
 */
export function getNowInIst(now: Date = new Date()): { dateIso: string; minutesSinceMidnight: number } {
  const parts = IST_DATE_TIME_FORMATTER.formatToParts(now);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  const minute = Number(map.minute);
  return {
    dateIso: `${map.year}-${map.month}-${map.day}`,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

export function isSlotPastGraceWindowIst(
  scheduledDate: string,
  endTimeHHMM: string,
  graceMinutes = PRACTICAL_GRACE_MINUTES,
  now: Date = new Date()
): boolean {
  if (!scheduledDate || !endTimeHHMM) return false;
  const ist = getNowInIst(now);
  if (scheduledDate < ist.dateIso) return true;
  if (scheduledDate > ist.dateIso) return false;
  const [eh, em] = endTimeHHMM.slice(0, 5).split(':').map(Number);
  if (Number.isNaN(eh) || Number.isNaN(em)) return false;
  const endWithGrace = eh * 60 + em + Math.max(graceMinutes, PRACTICAL_GRACE_MINUTES);
  return ist.minutesSinceMidnight >= endWithGrace;
}

/**
 * Only timetable slots linked to subjects with subject_type === 'PRACTICAL' are evaluated.
 * BOTH, THEORY, and untagged subjects are explicitly skipped.
 */
export function isPracticalComplianceEligible(subjectType: unknown): boolean {
  return String(subjectType ?? '').trim().toUpperCase() === 'PRACTICAL';
}

export async function fetchPracticalCompletionsSafe(options?: {
  scheduledDate?: string | null;
  facultyId?: string | null;
}): Promise<{ data: PracticalCompletionRow[]; migrationPending: boolean; error: string | null }> {
  let q = supabase
    .from('practical_lecture_completions')
    .select('id,timetable_id,scheduled_date,start_time,end_time,conducted_by_faculty_id,original_faculty_id,adjustment_id,practical_id,completion_status,evidence_note,confirmed_at')
    .order('scheduled_date', { ascending: false });

  if (options?.scheduledDate) q = q.eq('scheduled_date', options.scheduledDate);
  if (options?.facultyId && isValidUuid(options.facultyId)) {
    q = q.or(`conducted_by_faculty_id.eq.${options.facultyId},original_faculty_id.eq.${options.facultyId}`);
  }

  const { data, error } = await q;
  if (error) {
    if (isComplianceTableMissingError(error)) {
      return { data: [], migrationPending: true, error: null };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(error, 'Failed to load practical completion records.'),
    };
  }
  return { data: (data ?? []) as PracticalCompletionRow[], migrationPending: false, error: null };
}

export async function fetchPracticalDefaultersSafe(options?: {
  branchId?: string | null;
  facultyId?: string | null;
}): Promise<{ data: PracticalComplianceDefaulterRow[]; migrationPending: boolean; error: string | null }> {
  let q = supabase
    .from('practical_compliance_defaulters')
    .select(
      'id,timetable_id,scheduled_date,start_time,end_time,responsible_faculty_id,original_faculty_id,adjustment_id,branch_id,academic_level,branch,class_name,subject_name,classroom_name,defaulter_status,reason,reason_status,reason_submitted_at,hod_review_note,reviewed_by,reviewed_at,created_at,responsible_faculty:responsible_faculty_id(id,name),original_faculty:original_faculty_id(id,name)'
    )
    .order('scheduled_date', { ascending: false })
    .order('start_time', { ascending: false });

  if (options?.branchId) q = q.eq('branch_id', options.branchId);
  if (options?.facultyId) q = q.eq('responsible_faculty_id', options.facultyId);

  const { data, error } = await q;
  if (error) {
    if (isComplianceTableMissingError(error)) {
      return { data: [], migrationPending: true, error: null };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(error, 'Failed to load practical defaulter records.'),
    };
  }
  return {
    data: (data ?? []) as PracticalComplianceDefaulterRow[],
    migrationPending: false,
    error: null,
  };
}

export async function confirmPracticalConductedRpc(params: {
  timetableId: string;
  scheduledDate: string;
  practicalId?: string | null;
  evidenceNote?: string | null;
  lat?: number | null;
  lng?: number | null;
}): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await supabase.rpc('confirm_practical_lecture_conducted', {
    p_timetable_id: params.timetableId,
    p_scheduled_date: params.scheduledDate,
    p_practical_id: params.practicalId ?? null,
    p_evidence_note: params.evidenceNote?.trim() || null,
    p_lat: params.lat ?? null,
    p_lng: params.lng ?? null,
  });
  if (error) {
    return { id: null, error: sanitizeErrorMessage(error, 'Failed to confirm practical lecture completion.') };
  }
  return { id: data ? String(data) : null, error: null };
}

export async function evaluateMissedPracticalsRpc(
  dateIso?: string | null,
  graceMinutes = PRACTICAL_GRACE_MINUTES
): Promise<{ created: number; error: string | null }> {
  const { data, error } = await supabase.rpc('evaluate_missed_practical_lectures', {
    p_date: dateIso ?? null,
    p_grace_minutes: Math.max(graceMinutes, PRACTICAL_GRACE_MINUTES),
  });
  if (error) {
    return { created: 0, error: sanitizeErrorMessage(error, 'Failed to evaluate missed practical lectures.') };
  }
  return { created: Number(data ?? 0), error: null };
}

export async function submitDefaulterReasonRpc(
  defaulterId: string,
  reason: string
): Promise<{ ok: boolean; error: string | null }> {
  const clean = reason.trim();
  if (!clean) {
    return { ok: false, error: 'A non-empty reason is mandatory.' };
  }
  const { error } = await supabase.rpc('submit_defaulter_reason', {
    p_defaulter_id: defaulterId,
    p_reason: clean,
  });
  if (error) {
    return { ok: false, error: sanitizeErrorMessage(error, 'Failed to submit defaulter reason.') };
  }
  return { ok: true, error: null };
}

export async function reviewDefaulterReasonRpc(
  defaulterId: string,
  note?: string | null
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.rpc('review_defaulter_reason', {
    p_defaulter_id: defaulterId,
    p_note: note?.trim() || null,
  });
  if (error) {
    return { ok: false, error: sanitizeErrorMessage(error, 'Failed to review defaulter reason.') };
  }
  return { ok: true, error: null };
}
