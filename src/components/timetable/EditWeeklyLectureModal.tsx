// src/components/timetable/EditWeeklyLectureModal.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import {
  AcademicLevel,
  BranchRow,
  isSameCourseBranch,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import { mutateWithOptionalFields } from '../../lib/subjectHelpers';
import {
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  SemesterRow,
} from '../../lib/semesterHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import ModalDialog from '../ui/ModalDialog';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export interface EditableTimetableEntry {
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
  faculty_id?: string | null;
  classroom_id?: string | null;
  original_faculty_id?: string | null;
  adjusted_at?: string | null;
  faculty?: { name?: string } | { name?: string }[] | null;
  classroom?: { name?: string } | { name?: string }[] | null;
}

export interface EditWeeklyLectureDraft {
  day_of_week: string;
  start_time: string;
  end_time: string;
  subject_name: string;
  faculty_id: string;
  classroom_id: string;
}

function normKey(v?: string | null): string {
  return String(v ?? '').trim().toLowerCase();
}

function getRelName(rel: { name?: string } | { name?: string }[] | null | undefined): string | null {
  if (!rel) return null;
  return Array.isArray(rel) ? rel[0]?.name ?? null : rel.name ?? null;
}

function timesOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  const a1 = String(s1 ?? '').slice(0, 5);
  const b1 = String(e1 ?? '').slice(0, 5);
  const a2 = String(s2 ?? '').slice(0, 5);
  const b2 = String(e2 ?? '').slice(0, 5);
  return Boolean(a1 && b1 && a2 && b2 && a1 < b2 && a2 < b1);
}

/**
 * Pure conflict validator for editing an existing permanent weekly lecture.
 * Always excludes `entry.id` so a row never conflicts with itself.
 */
export function validateWeeklyLectureEdit(params: {
  entry: EditableTimetableEntry;
  draft: EditWeeklyLectureDraft;
  allEntries: EditableTimetableEntry[];
  classEntries?: EditableTimetableEntry[];
  branches: BranchRow[];
  semesters: SemesterRow[];
}): string | null {
  const { entry, draft, allEntries, classEntries, branches, semesters } = params;
  const start = String(draft.start_time ?? '').slice(0, 5);
  const end = String(draft.end_time ?? '').slice(0, 5);

  if (!DAYS.includes(draft.day_of_week as (typeof DAYS)[number])) {
    return 'Day of week must be Monday through Saturday.';
  }
  if (!start || !end || end <= start) {
    return 'Lecture End Time must be after Start Time.';
  }
  if (!draft.subject_name.trim()) {
    return 'Subject is required.';
  }
  if (!draft.faculty_id) {
    return 'Faculty is required.';
  }
  if (!draft.classroom_id) {
    return 'Classroom is required.';
  }

  const othersGlobal = allEntries.filter(
    (item) => item.id !== entry.id && item.day_of_week === draft.day_of_week
  );
  const overlappingGlobal = othersGlobal.filter((item) =>
    timesOverlap(start, end, item.start_time, item.end_time)
  );

  const roomConflict = overlappingGlobal.find((item) => item.classroom_id === draft.classroom_id);
  if (roomConflict) {
    return `Classroom conflict: ${getRelName(roomConflict.classroom) ?? 'Selected classroom'} is already booked on ${draft.day_of_week} (${roomConflict.start_time.slice(0, 5)} - ${roomConflict.end_time.slice(0, 5)}${roomConflict.branch ? ` · ${roomConflict.branch}` : ''}).`;
  }

  const facConflict = overlappingGlobal.find((item) => item.faculty_id === draft.faculty_id);
  if (facConflict) {
    return `Faculty conflict: ${getRelName(facConflict.faculty) ?? 'Selected faculty'} already has a lecture on ${draft.day_of_week} (${facConflict.start_time.slice(0, 5)} - ${facConflict.end_time.slice(0, 5)}${facConflict.branch ? ` · ${facConflict.branch}` : ''}).`;
  }

  const classPool = (classEntries ?? allEntries).filter(
    (item) => item.id !== entry.id && item.day_of_week === draft.day_of_week
  );
  const classConflict = classPool.find(
    (item) =>
      timesOverlap(start, end, item.start_time, item.end_time) &&
      matchesYearFilter(item.year, entry.year) &&
      isSameCourseBranch(
        { branch_id: item.branch_id, academic_level: item.academic_level, branchName: item.branch },
        { branch_id: entry.branch_id ?? null, academic_level: entry.academic_level ?? null, branchName: entry.branch },
        branches
      ) &&
      matchesSemesterFilter(item.semester, entry.semester) &&
      normKey(item.class_name) === normKey(entry.class_name)
  );
  if (classConflict) {
    return `Class timetable conflict: ${entry.year} ${entry.branch} ${formatSemesterLabel(entry.semester, semesters, 'short')} ${entry.class_name} already has ${classConflict.subject_name} on ${draft.day_of_week} (${classConflict.start_time.slice(0, 5)} - ${classConflict.end_time.slice(0, 5)}).`;
  }

  return null;
}

interface EditWeeklyLectureModalProps {
  open: boolean;
  entry: EditableTimetableEntry | null;
  allEntries: EditableTimetableEntry[];
  classEntries?: EditableTimetableEntry[];
  subjectAllocs: any[];
  classroomOpts: { id: string; name: string; department?: string | null; branch_id?: string | null; academic_level?: string | null }[];
  branches: BranchRow[];
  semesters: SemesterRow[];
  onClose: () => void;
  onSaved: (message: string) => Promise<void> | void;
}

const EditWeeklyLectureModal: React.FC<EditWeeklyLectureModalProps> = ({
  open,
  entry,
  allEntries,
  classEntries,
  subjectAllocs,
  classroomOpts,
  branches,
  semesters,
  onClose,
  onSaved,
}) => {
  const [draft, setDraft] = useState<EditWeeklyLectureDraft>({
    day_of_week: 'Monday',
    start_time: '',
    end_time: '',
    subject_name: '',
    faculty_id: '',
    classroom_id: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lockRef = useRef(false);

  useEffect(() => {
    if (!open || !entry) return;
    setDraft({
      day_of_week: entry.day_of_week || 'Monday',
      start_time: String(entry.start_time ?? '').slice(0, 5),
      end_time: String(entry.end_time ?? '').slice(0, 5),
      subject_name: entry.subject_name ?? '',
      faculty_id: entry.faculty_id ?? '',
      classroom_id: entry.classroom_id ?? '',
    });
    setError(null);
  }, [open, entry]);

  const scopeAllocs = useMemo(() => {
    if (!entry) return [];
    return subjectAllocs.filter((a) => {
      const sameBranch = isSameCourseBranch(
        { branch_id: a.branch_id, academic_level: a.academic_level, branchName: a.branch },
        { branch_id: entry.branch_id ?? null, academic_level: entry.academic_level ?? null, branchName: entry.branch },
        branches
      );
      if (!sameBranch) return false;
      if (entry.year && a.year && !matchesYearFilter(a.year, entry.year)) return false;
      if (entry.semester && a.semester && !matchesSemesterFilter(a.semester, entry.semester)) return false;
      if (entry.class_name && a.class_name && normKey(a.class_name) !== normKey(entry.class_name)) return false;
      return true;
    });
  }, [entry, subjectAllocs, branches]);

  const subjectOptions = useMemo(() => {
    if (!entry) return [];
    const map = new Map<string, string>();
    scopeAllocs.forEach((a) => {
      if (!map.has(a.subject_name)) {
        map.set(a.subject_name, a.subject_code ? `${a.subject_name} (${a.subject_code})` : a.subject_name);
      }
    });
    if (entry.subject_name && !map.has(entry.subject_name)) {
      map.set(entry.subject_name, `${entry.subject_name} (Current)`);
    }
    return Array.from(map.entries())
      .map(([name, label]) => ({ name, label }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [entry, scopeAllocs]);

  const facultyOptions = useMemo(() => {
    if (!entry) return [];
    const map = new Map<string, string>();
    scopeAllocs
      .filter((a) => !draft.subject_name || a.subject_name === draft.subject_name)
      .forEach((a) => {
        if (a.faculty_id) {
          const nm = Array.isArray(a.faculty) ? a.faculty[0]?.name : a.faculty?.name;
          map.set(a.faculty_id, nm ?? 'Assigned Faculty');
        }
      });
    if (
      entry.faculty_id &&
      draft.subject_name === entry.subject_name &&
      !map.has(entry.faculty_id)
    ) {
      map.set(entry.faculty_id, `${getRelName(entry.faculty) ?? 'Assigned Faculty'} (Current)`);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [entry, scopeAllocs, draft.subject_name]);

  const scopedClassrooms = useMemo(() => {
    if (!entry) return classroomOpts;
    const matched = classroomOpts.filter((c) => {
      if (entry.branch_id && c.branch_id) return c.branch_id === entry.branch_id;
      const resolved = resolveRecordBranch(
        { branch_id: c.branch_id, academic_level: c.academic_level, branchName: c.department },
        branches
      );
      if (entry.branch_id && resolved) return resolved.id === entry.branch_id;
      if (entry.academic_level && resolved && resolved.academic_level !== entry.academic_level) return false;
      if (entry.branch && c.department) return normKey(c.department) === normKey(entry.branch);
      return !c.department && !c.branch_id;
    });
    if (entry.classroom_id && !matched.some((c) => c.id === entry.classroom_id)) {
      const existing = classroomOpts.find((c) => c.id === entry.classroom_id);
      if (existing) return [existing, ...matched];
    }
    return matched.length > 0 ? matched : classroomOpts;
  }, [entry, classroomOpts, branches]);

  if (!entry) return null;

  const hasLegacyMarker = Boolean(entry.original_faculty_id || entry.adjusted_at);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockRef.current || saving) return;
    setError(null);

    const validationErr = validateWeeklyLectureEdit({
      entry,
      draft,
      allEntries,
      classEntries,
      branches,
      semesters,
    });
    if (validationErr) {
      setError(validationErr);
      return;
    }

    const matchedAlloc = scopeAllocs.find((a) => a.subject_name === draft.subject_name.trim());
    const nextSubjectId =
      matchedAlloc?.subject_id !== undefined
        ? matchedAlloc.subject_id
        : draft.subject_name.trim() === entry.subject_name
          ? entry.subject_id ?? null
          : null;

    lockRef.current = true;
    setSaving(true);
    try {
      // Explicit column whitelist preserves timetable id, cohort scope, faculty_adjustments FK, and legacy 007 columns untouched.
      const basePayload = {
        day_of_week: draft.day_of_week,
        start_time: draft.start_time,
        end_time: draft.end_time,
        subject_name: draft.subject_name.trim(),
        faculty_id: draft.faculty_id,
        classroom_id: draft.classroom_id,
      };
      const res = await mutateWithOptionalFields(
        basePayload,
        { subject_id: nextSubjectId },
        async (withSubPayload) =>
          await supabase
            .from('timetables')
            .update(withSubPayload)
            .eq('id', entry.id)
            .select('id')
            .maybeSingle()
      );

      if (res.error) {
        setError(sanitizeErrorMessage(res.error, 'Failed to update weekly timetable lecture.'));
        return;
      }
      if (!res.data) {
        setError('Unable to update timetable lecture (record missing or permission denied).');
        return;
      }

      await onSaved('Weekly timetable lecture updated (existing ID and adjustment history preserved).');
      onClose();
    } finally {
      lockRef.current = false;
      setSaving(false);
    }
  };

  const resolvedBranch = resolveRecordBranch(
    { branch_id: entry.branch_id, academic_level: entry.academic_level, branchName: entry.branch },
    branches
  );
  const levelText = entry.academic_level ?? resolvedBranch?.academic_level ?? '';

  return (
    <ModalDialog
      open={open}
      onClose={() => {
        if (!saving) onClose();
      }}
      title="Edit Weekly Lecture"
      subtitle="Modifies permanent recurring Mon–Sat slot in place (preserves timetable ID and adjustment history)."
      maxWidthClass="max-w-2xl"
      preventClose={saving}
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-xs text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80 dark:text-[#B8C7E8]">
          <div className="flex flex-wrap items-center gap-2 font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
            <Lock className="h-3.5 w-3.5 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
            <span>
              {`${levelText ? `${levelText} · ` : ''}${entry.branch} / ${formatAcademicYearLabel(entry.year, 'short')} / ${formatSemesterLabel(entry.semester, semesters, 'short')} / ${entry.class_name}`}
            </span>
          </div>
          <p className="mt-1 text-[11px]">
            Cohort scope is locked to preserve foreign-key links with date-specific adjustments and attendance records.
          </p>
        </div>

        {hasLegacyMarker && (
          <p role="status" className="alert-warn text-xs">
            Legacy Pre-042 Override marker exists on this slot. Updating schedule fields will not delete or alter the legacy marker.
          </p>
        )}

        {error && <p role="alert" className="alert-error text-xs">{error}</p>}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="edit-tt-day" className="form-label">Day of Week *</label>
            <select
              id="edit-tt-day"
              required
              value={draft.day_of_week}
              onChange={(e) => setDraft({ ...draft, day_of_week: e.target.value })}
              className="w-full"
            >
              {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="edit-tt-room" className="form-label">Classroom *</label>
            <select
              id="edit-tt-room"
              required
              value={draft.classroom_id}
              onChange={(e) => setDraft({ ...draft, classroom_id: e.target.value })}
              className="w-full"
            >
              <option value="">Select Classroom</option>
              {scopedClassrooms.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}{c.department ? ` (${c.department})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="edit-tt-start" className="form-label">Start Time *</label>
            <input
              id="edit-tt-start"
              type="time"
              required
              value={draft.start_time}
              onChange={(e) => setDraft({ ...draft, start_time: e.target.value })}
              className="w-full"
            />
          </div>

          <div>
            <label htmlFor="edit-tt-end" className="form-label">End Time *</label>
            <input
              id="edit-tt-end"
              type="time"
              required
              value={draft.end_time}
              onChange={(e) => setDraft({ ...draft, end_time: e.target.value })}
              className="w-full"
            />
          </div>

          <div>
            <label htmlFor="edit-tt-subject" className="form-label">Subject *</label>
            <select
              id="edit-tt-subject"
              required
              value={draft.subject_name}
              onChange={(e) => {
                const subj = e.target.value;
                const matched = scopeAllocs.find((a) => a.subject_name === subj);
                setDraft({
                  ...draft,
                  subject_name: subj,
                  faculty_id: matched?.faculty_id ?? (subj === entry.subject_name ? entry.faculty_id ?? '' : ''),
                });
              }}
              className="w-full"
            >
              <option value="">Select Subject</option>
              {subjectOptions.map((s) => (
                <option key={s.name} value={s.name}>{s.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="edit-tt-faculty" className="form-label">Allocated Faculty *</label>
            <select
              id="edit-tt-faculty"
              required
              value={draft.faculty_id}
              onChange={(e) => setDraft({ ...draft, faculty_id: e.target.value })}
              className="w-full"
            >
              <option value="">Select Faculty</option>
              {facultyOptions.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-[#E2E8F0] pt-3 dark:border-[#3B82F6]/20">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="btn-fintech-secondary text-xs"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="btn-fintech text-xs disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Weekly Changes'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
};

export default EditWeeklyLectureModal;
