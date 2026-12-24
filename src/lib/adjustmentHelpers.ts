// src/lib/adjustmentHelpers.ts
import { supabase } from './supabaseClient';
import {
  AcademicLevel,
  AdminFacultyRow,
  BranchRow,
  facultyMatchesBranch,
  fetchAllPages,
  isSameCourseBranch,
} from './adminHelpers';
import { sanitizeErrorMessage } from './security';

export interface TimetableLectureRow {
  id: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  subject_id?: string | null;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  semester: string;
  class_name: string;
  faculty_id: string | null;
  classroom_id?: string | null;
  faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
  classroom?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
  adjusted_at?: string | null;
  original_faculty_id?: string | null;
}

export type FacultyAdjustmentStatus = 'ACTIVE' | 'CANCELLED';

export interface FacultyAdjustmentRow {
  id: string;
  timetable_id: string;
  adjustment_date: string;
  original_faculty_id: string;
  replacement_faculty_id: string;
  reason: string | null;
  status: FacultyAdjustmentStatus;
  branch_id: string | null;
  academic_level: AcademicLevel | null;
  created_by?: string | null;
  created_at?: string;
  cancelled_by?: string | null;
  cancelled_at?: string | null;
  timetable?: TimetableLectureRow | TimetableLectureRow[] | null;
  original_faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
  replacement_faculty?: { id?: string; name?: string } | { id?: string; name?: string }[] | null;
}

export interface ReplacementAvailabilityOption {
  faculty: AdminFacultyRow;
  available: boolean;
  conflictLabel: string | null;
}

export interface EffectiveDailyScheduleSlot {
  key: string;
  timetableId: string;
  adjustmentId: string | null;
  day_of_week: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  year: string;
  branch: string;
  branch_id: string | null;
  academic_level: AcademicLevel | null;
  semester: string;
  class_name: string;
  classroomName: string | null;
  kind: 'REGULAR' | 'SUBSTITUTE' | 'ADJUSTED_OUT';
  otherFacultyName: string | null;
  reason: string | null;
}

export function getSingleRel<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

export function getLocalIsoToday(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalIsoDate(isoDate: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate ?? '').trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(year, month - 1, day);
  if (
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export function getWeekdayFromIsoDate(isoDate: string): string | null {
  const dt = parseLocalIsoDate(isoDate);
  if (!dt) return null;
  return WEEKDAY_NAMES[dt.getDay()];
}

export function isSundayIsoDate(isoDate: string): boolean {
  return getWeekdayFromIsoDate(isoDate) === 'Sunday';
}

export function timesOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  const a1 = String(s1 ?? '').slice(0, 5);
  const b1 = String(e1 ?? '').slice(0, 5);
  const a2 = String(s2 ?? '').slice(0, 5);
  const b2 = String(e2 ?? '').slice(0, 5);
  if (!a1 || !b1 || !a2 || !b2) return false;
  return a1 < b2 && a2 < b1;
}

export function isAdjustmentTableMissingError(error: any): boolean {
  if (!error) return false;
  const code = String(error?.code ?? '');
  const msg = String(error?.message ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('faculty_adjustments') && (msg.includes('could not find') || msg.includes('does not exist'))
  );
}

/**
 * Computes eligible same-branch replacement faculty for a lecture on a specific date.
 * NEVER falls back to unrelated branches.
 */
export function computeReplacementAvailability(params: {
  lecture: TimetableLectureRow;
  adjustmentDate: string;
  allLectures: TimetableLectureRow[];
  activeAdjustmentsForDate: FacultyAdjustmentRow[];
  allFaculty: AdminFacultyRow[];
  facultyBranchesMap: Map<string, BranchRow[]>;
  branches: BranchRow[];
}): ReplacementAvailabilityOption[] {
  const {
    lecture,
    adjustmentDate,
    allLectures,
    activeAdjustmentsForDate,
    allFaculty,
    facultyBranchesMap,
    branches,
  } = params;

  const weekday = getWeekdayFromIsoDate(adjustmentDate);
  if (!weekday || weekday === 'Sunday') return [];

  const lectureBranch =
    branches.find((b) =>
      lecture.branch_id
        ? b.id === lecture.branch_id
        : isSameCourseBranch(
            {
              branch_id: lecture.branch_id,
              academic_level: lecture.academic_level,
              branchName: lecture.branch,
            },
            {
              branch_id: b.id,
              academic_level: b.academic_level,
              branchName: b.branch_name,
            },
            branches
          )
    ) ?? null;

  // Fail closed: if branch cannot be resolved uniquely, do not guess across Diploma/Degree
  if (!lectureBranch) return [];

  const lectureById = new Map(allLectures.map((l) => [l.id, l]));
  const activeOnly = activeAdjustmentsForDate.filter(
    (a) => a.adjustment_date === adjustmentDate && a.status === 'ACTIVE'
  );

  // Slots where a faculty member is already substituted out on adjustmentDate (so they are free!)
  const outgoingReplacedSet = new Set(
    activeOnly.map((a) => `${a.original_faculty_id}|${a.timetable_id}`)
  );

  const eligible = allFaculty.filter((f) => {
    if (f.id === lecture.faculty_id) return false;
    return facultyMatchesBranch(f, lectureBranch, facultyBranchesMap, branches);
  });

  return eligible
    .map((f) => {
      // Conflict 1: regular timetable lecture on that weekday (unless already adjusted out)
      const regularClash = allLectures.find(
        (other) =>
          other.id !== lecture.id &&
          other.faculty_id === f.id &&
          String(other.day_of_week).trim() === weekday &&
          timesOverlap(lecture.start_time, lecture.end_time, other.start_time, other.end_time) &&
          !outgoingReplacedSet.has(`${f.id}|${other.id}`)
      );

      if (regularClash) {
        return {
          faculty: f,
          available: false,
          conflictLabel: `Busy ${regularClash.start_time.slice(0, 5)}–${regularClash.end_time.slice(0, 5)} (${regularClash.subject_name} · ${regularClash.class_name})`,
        };
      }

      // Conflict 2: already substituting another overlapping lecture on adjustmentDate
      const subClash = activeOnly.find((adj) => {
        if (adj.replacement_faculty_id !== f.id) return false;
        const joinedTt = getSingleRel(adj.timetable) ?? lectureById.get(adj.timetable_id);
        if (!joinedTt) return false;
        return timesOverlap(lecture.start_time, lecture.end_time, joinedTt.start_time, joinedTt.end_time);
      });

      if (subClash) {
        const subTt = getSingleRel(subClash.timetable) ?? lectureById.get(subClash.timetable_id);
        const slotDesc = subTt
          ? `${subTt.start_time.slice(0, 5)}–${subTt.end_time.slice(0, 5)} (${subTt.subject_name})`
          : 'overlapping time slot';
        return {
          faculty: f,
          available: false,
          conflictLabel: `Already substituting ${slotDesc}`,
        };
      }

      return { faculty: f, available: true, conflictLabel: null };
    })
    .sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.faculty.name.localeCompare(b.faculty.name);
    });
}

/**
 * Merges permanent weekly timetable rows with ACTIVE date-wise adjustments for a specific date.
 * Cancelled adjustments are ignored so the original faculty's schedule is restored automatically.
 */
export function buildDailyEffectiveSchedule(params: {
  selectedDate: string;
  facultyId: string;
  weeklyTimetable: TimetableLectureRow[];
  adjustments: FacultyAdjustmentRow[];
}): {
  weekday: string | null;
  effectiveSlots: EffectiveDailyScheduleSlot[];
  adjustedOutSlots: EffectiveDailyScheduleSlot[];
} {
  const { selectedDate, facultyId, weeklyTimetable, adjustments } = params;
  const weekday = getWeekdayFromIsoDate(selectedDate);
  if (!weekday || weekday === 'Sunday') {
    return { weekday, effectiveSlots: [], adjustedOutSlots: [] };
  }

  const activeForDate = adjustments.filter(
    (a) => a.adjustment_date === selectedDate && a.status === 'ACTIVE'
  );
  const outgoingByTimetableId = new Map<string, FacultyAdjustmentRow>();
  const incomingForFaculty: FacultyAdjustmentRow[] = [];

  for (const adj of activeForDate) {
    if (adj.original_faculty_id === facultyId) {
      outgoingByTimetableId.set(adj.timetable_id, adj);
    }
    if (adj.replacement_faculty_id === facultyId) {
      incomingForFaculty.push(adj);
    }
  }

  const effectiveSlots: EffectiveDailyScheduleSlot[] = [];
  const adjustedOutSlots: EffectiveDailyScheduleSlot[] = [];

  for (const tt of weeklyTimetable) {
    if (String(tt.day_of_week).trim() !== weekday) continue;
    const room = getSingleRel(tt.classroom)?.name ?? null;
    const outgoing = outgoingByTimetableId.get(tt.id);

    if (outgoing) {
      adjustedOutSlots.push({
        key: `out-${outgoing.id}`,
        timetableId: tt.id,
        adjustmentId: outgoing.id,
        day_of_week: tt.day_of_week,
        start_time: tt.start_time,
        end_time: tt.end_time,
        subject_name: tt.subject_name,
        year: tt.year,
        branch: tt.branch,
        branch_id: tt.branch_id ?? null,
        academic_level: tt.academic_level ?? null,
        semester: tt.semester,
        class_name: tt.class_name,
        classroomName: room,
        kind: 'ADJUSTED_OUT',
        otherFacultyName: getSingleRel(outgoing.replacement_faculty)?.name ?? null,
        reason: outgoing.reason,
      });
    } else {
      effectiveSlots.push({
        key: `reg-${tt.id}`,
        timetableId: tt.id,
        adjustmentId: null,
        day_of_week: tt.day_of_week,
        start_time: tt.start_time,
        end_time: tt.end_time,
        subject_name: tt.subject_name,
        year: tt.year,
        branch: tt.branch,
        branch_id: tt.branch_id ?? null,
        academic_level: tt.academic_level ?? null,
        semester: tt.semester,
        class_name: tt.class_name,
        classroomName: room,
        kind: 'REGULAR',
        otherFacultyName: null,
        reason: null,
      });
    }
  }

  for (const adj of incomingForFaculty) {
    const tt = getSingleRel(adj.timetable);
    if (!tt) continue;
    // Deduplicate if same timetable somehow appears twice
    if (effectiveSlots.some((s) => s.kind === 'SUBSTITUTE' && s.timetableId === tt.id)) continue;
    effectiveSlots.push({
      key: `sub-${adj.id}`,
      timetableId: tt.id,
      adjustmentId: adj.id,
      day_of_week: tt.day_of_week,
      start_time: tt.start_time,
      end_time: tt.end_time,
      subject_name: tt.subject_name,
      year: tt.year,
      branch: tt.branch,
      branch_id: adj.branch_id ?? tt.branch_id ?? null,
      academic_level: adj.academic_level ?? tt.academic_level ?? null,
      semester: tt.semester,
      class_name: tt.class_name,
      classroomName: getSingleRel(tt.classroom)?.name ?? null,
      kind: 'SUBSTITUTE',
      otherFacultyName: getSingleRel(adj.original_faculty)?.name ?? null,
      reason: adj.reason,
    });
  }

  const sortByTime = (a: EffectiveDailyScheduleSlot, b: EffectiveDailyScheduleSlot) =>
    String(a.start_time ?? '').localeCompare(String(b.start_time ?? ''));

  return {
    weekday,
    effectiveSlots: effectiveSlots.sort(sortByTime),
    adjustedOutSlots: adjustedOutSlots.sort(sortByTime),
  };
}

export async function fetchFacultyAdjustmentsSafe(options?: {
  adjustmentDate?: string | null;
  branchId?: string | null;
  facultyId?: string | null;
  adjustmentId?: string | null;
  includeCancelled?: boolean;
}): Promise<{ data: FacultyAdjustmentRow[]; migrationPending: boolean; error: string | null }> {
  const selectCols =
    'id,timetable_id,adjustment_date,original_faculty_id,replacement_faculty_id,reason,status,branch_id,academic_level,created_by,created_at,cancelled_by,cancelled_at,timetable:timetable_id(id,day_of_week,start_time,end_time,subject_name,subject_id,year,branch,branch_id,academic_level,semester,class_name,faculty_id,classroom_id,classroom:classroom_id(id,name)),original_faculty:original_faculty_id(id,name),replacement_faculty:replacement_faculty_id(id,name)';

  const { data, error } = await fetchAllPages<FacultyAdjustmentRow>((from, to) => {
    let q = supabase
      .from('faculty_adjustments')
      .select(selectCols)
      .order('adjustment_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id')
      .range(from, to);

    if (options?.adjustmentId) q = q.eq('id', options.adjustmentId);
    if (options?.adjustmentDate) q = q.eq('adjustment_date', options.adjustmentDate);
    if (options?.branchId) q = q.eq('branch_id', options.branchId);
    if (!options?.includeCancelled) q = q.eq('status', 'ACTIVE');
    if (options?.facultyId) {
      q = q.or(`original_faculty_id.eq.${options.facultyId},replacement_faculty_id.eq.${options.facultyId}`);
    }
    return q;
  });

  if (error) {
    if (isAdjustmentTableMissingError(error)) {
      return { data: [], migrationPending: true, error: null };
    }
    return {
      data: [],
      migrationPending: false,
      error: sanitizeErrorMessage(error, 'Failed to load faculty adjustments.'),
    };
  }

  return { data: data ?? [], migrationPending: false, error: null };
}

export async function createFacultyAdjustmentRpc(params: {
  timetableId: string;
  adjustmentDate: string;
  replacementFacultyId: string;
  reason?: string | null;
}): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await supabase.rpc('create_faculty_adjustment', {
    p_timetable_id: params.timetableId,
    p_adjustment_date: params.adjustmentDate,
    p_replacement_faculty_id: params.replacementFacultyId,
    p_reason: params.reason?.trim() || null,
  });

  if (error) {
    return {
      id: null,
      error: sanitizeErrorMessage(error, 'Failed to create faculty adjustment.'),
    };
  }
  return { id: data ? String(data) : null, error: null };
}

export async function cancelFacultyAdjustmentRpc(
  adjustmentId: string
): Promise<{ ok: boolean; error: string | null }> {
  const { error } = await supabase.rpc('cancel_faculty_adjustment', {
    p_adjustment_id: adjustmentId,
  });

  if (error) {
    return {
      ok: false,
      error: sanitizeErrorMessage(error, 'Failed to cancel faculty adjustment.'),
    };
  }
  return { ok: true, error: null };
}
