// src/lib/masterTimetableHelpers.ts
import { AcademicLevel, BranchRow, resolveRecordBranch } from './adminHelpers';
import { getNowInIst, PracticalComplianceDefaulterRow, PracticalCompletionRow } from './complianceHelpers';
import { isSemesterValidForCourse } from './semesterHelpers';

export type LectureExecutionStatus =
  | 'CONDUCTED'
  | 'NOT_CONDUCTED'
  | 'PENDING'
  | 'UNKNOWN';

export interface MasterTimetableSlotRow {
  id: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  semester: string;
  class_name: string;
  faculty_id?: string | null;
  classroom_id?: string | null;
  faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
  classroom?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
}

export interface TheorySessionStatusRef {
  id: string;
  lecture_date: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: string | null;
  class_name: string;
}

export interface LectureStatusResult {
  status: LectureExecutionStatus;
  sourceLabel: string;
}

export const MASTER_WEEK_DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const STATUS_LEGEND_TEXT =
  'Status Legend: GREEN = CONDUCTED (verified by Theory Attendance or Practical Confirmation) | RED = NOT CONDUCTED (verified Practical Defaulter record) | YELLOW = PENDING (scheduled time not yet started in Asia/Kolkata) | GREY = UNKNOWN (no authoritative completion or missed-lecture record found). Missing attendance is never assumed NOT CONDUCTED.';

export function getMasterTimetableStatusMeta(status: LectureExecutionStatus): {
  label: string;
  badgeClass: string;
  cellClass: string;
} {
  switch (status) {
    case 'CONDUCTED':
      return {
        label: 'CONDUCTED',
        badgeClass:
          'inline-flex items-center rounded-md border border-emerald-300 bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-950/60 dark:text-emerald-300',
        cellClass:
          'border-emerald-300 bg-emerald-50/80 dark:border-emerald-500/35 dark:bg-emerald-950/30',
      };
    case 'NOT_CONDUCTED':
      return {
        label: 'NOT CONDUCTED',
        badgeClass:
          'inline-flex items-center rounded-md border border-rose-300 bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-300',
        cellClass:
          'border-rose-300 bg-rose-50/80 dark:border-rose-500/35 dark:bg-rose-950/30',
      };
    case 'PENDING':
      return {
        label: 'PENDING',
        badgeClass:
          'inline-flex items-center rounded-md border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/60 dark:text-amber-300',
        cellClass:
          'border-amber-300 bg-amber-50/80 dark:border-amber-500/35 dark:bg-amber-950/30',
      };
    default:
      return {
        label: 'UNKNOWN',
        badgeClass:
          'inline-flex items-center rounded-md border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-700 dark:border-slate-500/40 dark:bg-slate-800/70 dark:text-slate-300',
        cellClass:
          'border-slate-300 bg-slate-50/80 dark:border-slate-600/40 dark:bg-slate-900/40',
      };
  }
}

function norm(v?: string | null): string {
  return String(v ?? '').trim().toLowerCase();
}

function timesOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  const a1 = String(s1 ?? '').slice(0, 5);
  const b1 = String(e1 ?? '').slice(0, 5);
  const a2 = String(s2 ?? '').slice(0, 5);
  const b2 = String(e2 ?? '').slice(0, 5);
  if (!a1 || !b1 || !a2 || !b2) return false;
  return a1 < b2 && a2 < b1;
}

/**
 * Computes Monday..Saturday ISO dates (YYYY-MM-DD) for the week containing anchorIsoDate.
 * Pure calendar arithmetic avoids browser timezone shifts.
 */
export function getWeekDatesFromAnchor(anchorIsoDate: string): {
  monday: string;
  saturday: string;
  byDay: Record<(typeof MASTER_WEEK_DAYS)[number], string>;
} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(anchorIsoDate ?? '').trim());
  const istToday = getNowInIst().dateIso;
  const fallback = /^(\d{4})-(\d{2})-(\d{2})$/.exec(istToday)!;
  const year = Number(m ? m[1] : fallback[1]);
  const month = Number(m ? m[2] : fallback[2]);
  const day = Number(m ? m[3] : fallback[3]);

  const dt = new Date(Date.UTC(year, month - 1, day));
  const dow = dt.getUTCDay(); // 0=Sun, 1=Mon...6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);

  const fmt = (d: Date) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

  const byDay = {} as Record<(typeof MASTER_WEEK_DAYS)[number], string>;
  MASTER_WEEK_DAYS.forEach((dayName, idx) => {
    const cur = new Date(dt);
    cur.setUTCDate(dt.getUTCDate() + idx);
    byDay[dayName] = fmt(cur);
  });

  return {
    monday: byDay.Monday,
    saturday: byDay.Saturday,
    byDay,
  };
}

/**
 * Authoritative lecture status resolver.
 * Never infers NOT_CONDUCTED merely from missing attendance.
 */
export function resolveLectureExecutionStatus(params: {
  slot: MasterTimetableSlotRow;
  slotDate: string;
  theorySessions: TheorySessionStatusRef[];
  practicalCompletions: PracticalCompletionRow[];
  practicalDefaulters: PracticalComplianceDefaulterRow[];
  branches: BranchRow[];
  now?: Date;
}): LectureStatusResult {
  const {
    slot,
    slotDate,
    theorySessions,
    practicalCompletions,
    practicalDefaulters,
    branches,
    now = new Date(),
  } = params;

  const slotBranch = resolveRecordBranch(
    { branch_id: slot.branch_id, academic_level: slot.academic_level, branchName: slot.branch },
    branches
  );
  const slotBranchId = slot.branch_id ?? slotBranch?.id ?? null;
  const slotLevel = String(slot.academic_level ?? slotBranch?.academic_level ?? '').toUpperCase();

  // 1. Authoritative CONDUCTED: theory_attendance_sessions match
  const hasTheorySession = theorySessions.some((ts) => {
    if (ts.lecture_date !== slotDate) return false;
    if (!timesOverlap(ts.start_time, ts.end_time, slot.start_time, slot.end_time)) return false;
    if (norm(ts.class_name) !== norm(slot.class_name)) return false;
    if (norm(ts.subject_name) !== norm(slot.subject_name)) return false;
    if (slotBranchId && ts.branch_id) return ts.branch_id === slotBranchId;
    if (slotLevel && ts.academic_level && String(ts.academic_level).toUpperCase() !== slotLevel) return false;
    return norm(ts.branch) === norm(slot.branch);
  });
  if (hasTheorySession) {
    return { status: 'CONDUCTED', sourceLabel: 'Theory Attendance' };
  }

  // 2. Authoritative CONDUCTED: explicit practical_lecture_completions confirmation (NOT session_status default!)
  const hasPracticalCompletion = practicalCompletions.some(
    (pc) => pc.timetable_id === slot.id && pc.scheduled_date === slotDate
  );
  if (hasPracticalCompletion) {
    return { status: 'CONDUCTED', sourceLabel: 'Practical Confirmation' };
  }

  // 3. Authoritative NOT CONDUCTED: evaluated practical_compliance_defaulters record
  const hasPracticalDefaulter = practicalDefaulters.some(
    (pd) => pd.timetable_id === slot.id && pd.scheduled_date === slotDate
  );
  if (hasPracticalDefaulter) {
    return { status: 'NOT_CONDUCTED', sourceLabel: 'Practical Defaulter' };
  }

  // 4. Future / not-yet-started lecture in Asia/Kolkata => PENDING
  const ist = getNowInIst(now);
  if (slotDate > ist.dateIso) {
    return { status: 'PENDING', sourceLabel: 'Upcoming' };
  }
  if (slotDate === ist.dateIso) {
    const [sh, sm] = String(slot.start_time ?? '').slice(0, 5).split(':').map(Number);
    if (!Number.isNaN(sh) && !Number.isNaN(sm) && ist.minutesSinceMidnight < sh * 60 + sm) {
      return { status: 'PENDING', sourceLabel: 'Upcoming Today' };
    }
  }

  // 5. Missing authoritative record on a started/past slot => UNKNOWN (never guess NOT CONDUCTED!)
  return { status: 'UNKNOWN', sourceLabel: 'No authoritative record' };
}

export function getAllowedSemesterNumbersForLevel(level: AcademicLevel): number[] {
  return level === 'DEGREE' ? [1, 2, 3, 4, 5, 6, 7, 8] : [1, 2, 3, 4, 5, 6];
}

export function isSemesterAllowedForLevel(semester: string | number | null | undefined, level: AcademicLevel): boolean {
  return isSemesterValidForCourse(semester, level);
}
