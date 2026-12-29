// src/pages/timetable/TimetableManagePage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import { AcademicLevel, BranchRow, fetchAllPages, fetchBranchesSafe, isSameCourseBranch, resolveRecordBranch } from '../../lib/adminHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import { fetchActiveSubjectAllocationsSafe, mutateWithOptionalFields } from '../../lib/subjectHelpers';
import { BranchSelect, CourseTypeSelect } from '../../components/common/BranchSubjectSelect';
import MultiBranchTimetableForm from '../../components/timetable/MultiBranchTimetableForm';
import EditWeeklyLectureModal, { EditableTimetableEntry } from '../../components/timetable/EditWeeklyLectureModal';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { SemesterMigrationNotice } from '../../components/common/SemesterSelect';
import {
  buildSemesterFilterOptions,
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  getAcademicYearSortKey,
  getSemestersForAcademicYear,
  isYearValidForCourse,
  matchesSemesterFilter,
  matchesYearFilter,
  normalizeAcademicYear,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

function timesOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  return s1 < e2 && s2 < e1;
}

const TimetableManagePage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [entries, setEntries] = useState<any[]>([]);
  const [classroomOpts, setClassroomOpts] = useState<{ id: string; name: string }[]>([]);
  const [subjectAllocs, setSubjectAllocs] = useState<any[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<EditableTimetableEntry | null>(null);
  const [createMode, setCreateMode] = useState<'SINGLE' | 'MULTI'>('SINGLE');

  // Independent read-only display & PDF filters (never coupled to creation form state)
  const [displayFilters, setDisplayFilters] = useState({
    academic_level: 'ALL' as 'ALL' | AcademicLevel,
    branch_id: '',
    year: '',
    semester: '',
    class_name: '',
    faculty_id: '',
    subject_name: '',
    day_of_week: '',
  });

  const [form, setForm] = useState({
    academic_level: '' as '' | AcademicLevel,
    branch_id: '',
    year: '',
    branch: '',
    semester: '',
    class_name: '',
    subject_name: '',
    faculty_id: '',
    classroom_id: '',
    day_of_week: 'Monday',
    start_time: '',
    end_time: '',
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, ttRes, clsRes, saRes, semRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchAllPages<any>((from, to) =>
        supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,subject_id,year,branch,branch_id,academic_level,semester,class_name,faculty_id,classroom_id,original_faculty_id,adjusted_at,faculty:faculty_id(name),classroom:classroom_id(name)')
          .order('branch')
          .order('semester')
          .order('class_name')
          .order('day_of_week')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
      supabase.from('classrooms').select('id,name,department,branch_id,academic_level').order('name'),
      fetchActiveSubjectAllocationsSafe(),
      fetchSemestersSafe(),
    ]);

    const firstErr = bRes.error || ttRes.error || clsRes.error || saRes.error || semRes.error;
    if (firstErr) {
      setError(
        bRes.error || semRes.error || sanitizeErrorMessage(ttRes.error || clsRes.error || saRes.error, 'Failed to load timetable data.')
      );
    } else {
      setBranches(bRes.data);
      setEntries(ttRes.data ?? []);
      setClassroomOpts(clsRes.data ?? []);
      setSubjectAllocs(saRes.data ?? []);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'TIME_TABLE_COORDINATOR') loadData();
  }, [role, loadData]);

  const branchScopedAllocs = useMemo(() => {
    return subjectAllocs.filter((a) => {
      const matched = resolveRecordBranch(
        { branch_id: a.branch_id, academic_level: a.academic_level, branchName: a.branch },
        branches
      );
      if (form.academic_level) {
        const allocLevel = a.academic_level ?? matched?.academic_level ?? null;
        if (allocLevel && allocLevel !== form.academic_level) return false;
        if (!allocLevel && branches.length > 0 && !matched) return false;
      }
      if (form.branch_id || form.branch) {
        return isSameCourseBranch(
          { branch_id: a.branch_id, academic_level: a.academic_level, branchName: a.branch },
          {
            branch_id: form.branch_id || null,
            academic_level: form.academic_level || null,
            branchName: form.branch || null,
          },
          branches
        );
      }
      return true;
    });
  }, [subjectAllocs, branches, form.academic_level, form.branch_id, form.branch]);

  // Cascading dropdowns scoped by Course Type -> Branch -> Year -> Semester -> Class -> Subject -> Faculty
  const yearOptions = useMemo(() => {
    const uniq = new Map<string, string>();
    branchScopedAllocs.forEach((a) => {
      const trimmed = (a.year ?? '').trim();
      if (!trimmed) return;
      const code = normalizeAcademicYear(trimmed) ?? trimmed;
      if (form.academic_level && !isYearValidForCourse(code, form.academic_level)) return;
      if (!uniq.has(code)) uniq.set(code, formatAcademicYearLabel(code, 'full'));
    });
    return Array.from(uniq.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => getAcademicYearSortKey(a.value) - getAcademicYearSortKey(b.value) || a.label.localeCompare(b.label));
  }, [branchScopedAllocs, form.academic_level]);

  const semesterOptions = useMemo(
    () => {
      const scopedMaster = getSemestersForAcademicYear(semesters, form.year, form.academic_level);
      const matchingCodes = branchScopedAllocs
        .filter((a) => !form.year || matchesYearFilter(a.year, form.year))
        .map((a) => a.semester);
      return buildSemesterFilterOptions(scopedMaster, matchingCodes, form.year, form.academic_level);
    },
    [semesters, branchScopedAllocs, form.year, form.academic_level]
  );

  const classOptions = useMemo(
    () =>
      [
        ...new Set(
          branchScopedAllocs
            .filter(
              (a) =>
                (!form.year || matchesYearFilter(a.year, form.year)) &&
                (!form.semester || matchesSemesterFilter(a.semester, form.semester))
            )
            .map((a) => a.class_name)
        ),
      ].sort(),
    [branchScopedAllocs, form.year, form.semester]
  );

  const subjectOptions = useMemo(() => {
    const map = new Map<string, string>();
    branchScopedAllocs
      .filter(
        (a) =>
          (!form.year || matchesYearFilter(a.year, form.year)) &&
          (!form.semester || matchesSemesterFilter(a.semester, form.semester)) &&
          (!form.class_name || a.class_name === form.class_name)
      )
      .forEach((a) => {
        if (!map.has(a.subject_name)) {
          map.set(
            a.subject_name,
            a.subject_code ? `${a.subject_name} (${a.subject_code})` : a.subject_name
          );
        }
      });
    return Array.from(map.entries())
      .map(([name, label]) => ({ name, label }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [branchScopedAllocs, form.year, form.semester, form.class_name]);

  const allocatedFacultyOptions = useMemo(() => {
    const matched = branchScopedAllocs.filter(
      (a) =>
        (!form.year || matchesYearFilter(a.year, form.year)) &&
        (!form.semester || matchesSemesterFilter(a.semester, form.semester)) &&
        (!form.class_name || a.class_name === form.class_name) &&
        (!form.subject_name || a.subject_name === form.subject_name)
    );
    const map = new Map<string, string>();
    matched.forEach((a) => {
      if (a.faculty_id) map.set(a.faculty_id, a.faculty?.name ?? 'Assigned Faculty');
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [branchScopedAllocs, form.year, form.semester, form.class_name, form.subject_name]);

const normKey = (v?: string | null) => String(v ?? '').trim().toLowerCase();

  const scopedClassroomOpts = useMemo(() => {
    if (!form.academic_level && !form.branch_id && !form.branch) return classroomOpts;
    const matched = classroomOpts.filter((c: any) => {
      if (form.branch_id && c.branch_id) return c.branch_id === form.branch_id;
      const resolved = resolveRecordBranch(
        { branch_id: c.branch_id, academic_level: c.academic_level, branchName: c.department },
        branches
      );
      if (form.branch_id && resolved) return resolved.id === form.branch_id;
      if (form.academic_level && resolved && resolved.academic_level !== form.academic_level) return false;
      if (form.branch && c.department) return normKey(c.department) === normKey(form.branch);
      return !c.department && !c.branch_id;
    });
    return matched.length > 0 ? matched : classroomOpts;
  }, [classroomOpts, branches, form.academic_level, form.branch_id, form.branch]);

  const displayBranchOptions = useMemo(
    () =>
      displayFilters.academic_level === 'ALL'
        ? branches
        : branches.filter((b) => b.academic_level === displayFilters.academic_level),
    [branches, displayFilters.academic_level]
  );

  const displayYearOptions = useMemo(
    () =>
      Array.from(new Set(entries.map((e) => String(e.year ?? '').trim()).filter(Boolean)))
        .sort((a, b) => getAcademicYearSortKey(a) - getAcademicYearSortKey(b) || a.localeCompare(b)),
    [entries]
  );

  const displaySemesterOptions = useMemo(
    () =>
      Array.from(new Set(entries.map((e) => String(e.semester ?? '').trim()).filter(Boolean)))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [entries]
  );

  const displayClassOptions = useMemo(
    () => Array.from(new Set(entries.map((e) => String(e.class_name ?? '').trim()).filter(Boolean))).sort(),
    [entries]
  );

  const displaySubjectOptions = useMemo(
    () => Array.from(new Set(entries.map((e) => String(e.subject_name ?? '').trim()).filter(Boolean))).sort(),
    [entries]
  );

  const displayFacultyOptions = useMemo(() => {
    const map = new Map<string, string>();
    entries.forEach((e) => {
      if (e.faculty_id && e.faculty?.name) map.set(e.faculty_id, e.faculty.name);
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [entries]);

  const hasActiveDisplayFilters = Boolean(
    displayFilters.academic_level !== 'ALL' ||
      displayFilters.branch_id ||
      displayFilters.year ||
      displayFilters.semester ||
      displayFilters.class_name ||
      displayFilters.faculty_id ||
      displayFilters.subject_name ||
      displayFilters.day_of_week
  );

  const filteredEntries = useMemo(() => {
    return entries.filter((e) => {
      const resolved = resolveRecordBranch(
        { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
        branches
      );
      if (displayFilters.academic_level !== 'ALL') {
        const lvl = e.academic_level ?? resolved?.academic_level ?? null;
        if (lvl !== displayFilters.academic_level) return false;
      }
      if (displayFilters.branch_id) {
        const target = branches.find((b) => b.id === displayFilters.branch_id);
        const matchesId = resolved?.id === displayFilters.branch_id || e.branch_id === displayFilters.branch_id;
        const matchesLegacyName =
          !e.branch_id &&
          !resolved &&
          target &&
          e.academic_level &&
          e.academic_level === target.academic_level &&
          normKey(e.branch) === normKey(target.branch_name);
        if (!matchesId && !matchesLegacyName) {
          return false;
        }
      }
      if (displayFilters.year && !matchesYearFilter(e.year, displayFilters.year)) return false;
      if (displayFilters.semester && !matchesSemesterFilter(e.semester, displayFilters.semester)) return false;
      if (displayFilters.class_name && normKey(e.class_name) !== normKey(displayFilters.class_name)) return false;
      if (displayFilters.faculty_id && e.faculty_id !== displayFilters.faculty_id) return false;
      if (displayFilters.subject_name && normKey(e.subject_name) !== normKey(displayFilters.subject_name)) return false;
      if (displayFilters.day_of_week && e.day_of_week !== displayFilters.day_of_week) return false;
      return true;
    });
  }, [entries, branches, displayFilters]);

  const displayBranchObj = useMemo(
    () => (displayFilters.branch_id ? branches.find((b) => b.id === displayFilters.branch_id) ?? null : null),
    [branches, displayFilters.branch_id]
  );

  const displayFilterSummary = useMemo(() => {
    const parts: string[] = ['Permanent Weekly (Mon–Sat)'];
    if (displayFilters.academic_level !== 'ALL') parts.push(`Level: ${displayFilters.academic_level}`);
    if (displayBranchObj) parts.push(`Branch: ${displayBranchObj.branch_name}`);
    if (displayFilters.year) parts.push(`Year: ${formatAcademicYearLabel(displayFilters.year, 'short')}`);
    if (displayFilters.semester) parts.push(`Sem: ${formatSemesterLabel(displayFilters.semester, semesters, 'short')}`);
    if (displayFilters.class_name) parts.push(`Class: ${displayFilters.class_name}`);
    if (displayFilters.faculty_id) {
      const fName = displayFacultyOptions.find((f) => f.id === displayFilters.faculty_id)?.name;
      if (fName) parts.push(`Faculty: ${fName}`);
    }
    if (displayFilters.subject_name) parts.push(`Subject: ${displayFilters.subject_name}`);
    if (displayFilters.day_of_week) parts.push(`Day: ${displayFilters.day_of_week}`);
    return parts.join(' | ');
  }, [displayFilters, displayBranchObj, semesters, displayFacultyOptions]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSuccess(null);

    if (!form.start_time || !form.end_time || form.end_time <= form.start_time) {
      setError('Lecture End Time must be after Start Time.');
      return;
    }

    const sameDay = entries.filter((item) => item.day_of_week === form.day_of_week);
    const overlapping = sameDay.filter((item) =>
      timesOverlap(form.start_time, form.end_time, item.start_time.slice(0, 5), item.end_time.slice(0, 5))
    );

    if (form.classroom_id) {
      const roomConflict = overlapping.find((item) => item.classroom_id === form.classroom_id);
      if (roomConflict) {
        setError(
          `Classroom conflict: ${roomConflict.classroom?.name ?? 'Selected classroom'} is already booked on ${form.day_of_week} (${roomConflict.start_time.slice(0, 5)} - ${roomConflict.end_time.slice(0, 5)}).`
        );
        return;
      }
    }

    if (form.faculty_id) {
      const facConflict = overlapping.find((item) => item.faculty_id === form.faculty_id);
      if (facConflict) {
        setError(
          `Faculty conflict: ${facConflict.faculty?.name ?? 'Selected faculty'} already has a lecture on ${form.day_of_week} (${facConflict.start_time.slice(0, 5)} - ${facConflict.end_time.slice(0, 5)}).`
        );
        return;
      }
    }

    const comboCheck = validateYearSemesterCombination(form.year, form.semester, semesters, {
      academicLevel: form.academic_level || undefined,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(comboCheck.error || 'Please select a valid Academic Year and matching Semester.');
      return;
    }

    const classConflict = overlapping.find(
      (item) =>
        matchesYearFilter(item.year, comboCheck.year!) &&
        isSameCourseBranch(
          { branch_id: item.branch_id, academic_level: item.academic_level, branchName: item.branch },
          {
            branch_id: form.branch_id || null,
            academic_level: form.academic_level || null,
            branchName: form.branch,
          },
          branches
        ) &&
        matchesSemesterFilter(item.semester, comboCheck.semester!) &&
        item.class_name === form.class_name
    );
    if (classConflict) {
      setError(
        `Class timetable conflict: ${comboCheck.year} ${form.branch} ${formatSemesterLabel(comboCheck.semester, semesters, 'short')} ${form.class_name} already has ${classConflict.subject_name} on ${form.day_of_week} (${classConflict.start_time.slice(0, 5)} - ${classConflict.end_time.slice(0, 5)}).`
      );
      return;
    }

    const matchedAlloc = branchScopedAllocs.find(
      (a) =>
        (!form.year || matchesYearFilter(a.year, form.year)) &&
        (!form.semester || matchesSemesterFilter(a.semester, form.semester)) &&
        (!form.class_name || a.class_name === form.class_name) &&
        a.subject_name === form.subject_name.trim()
    );

    setSaving(true);
    const { error: insErr } = await mutateWithOptionalScope(
      {
        class_name: form.class_name.trim(),
        branch: form.branch.trim(),
        semester: comboCheck.semester,
        year: comboCheck.year,
        subject_name: form.subject_name.trim(),
        faculty_id: form.faculty_id || null,
        classroom_id: form.classroom_id || null,
        day_of_week: form.day_of_week,
        start_time: form.start_time,
        end_time: form.end_time,
      },
      { branchId: form.branch_id || null, academicLevel: form.academic_level || null },
      async (finalPayload) =>
        await mutateWithOptionalFields(
          finalPayload,
          { subject_id: matchedAlloc?.subject_id ?? null },
          async (withSubPayload) => await supabase.from('timetables').insert(withSubPayload)
        )
    );
    setSaving(false);

    if (insErr) {
      setError(sanitizeErrorMessage(insErr, 'Failed to add timetable lecture.'));
      return;
    }

    setSuccess('Timetable lecture created and linked with faculty and classroom.');
    setForm({
      academic_level: '',
      branch_id: '',
      year: '',
      branch: '',
      semester: '',
      class_name: '',
      subject_name: '',
      faculty_id: '',
      classroom_id: '',
      day_of_week: 'Monday',
      start_time: '',
      end_time: '',
    });
    loadData();
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: delErr } = await supabase.from('timetables').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete timetable lecture.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Timetable lecture deleted.');
    loadData();
  };

  if (role !== 'TIME_TABLE_COORDINATOR') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Timetable Creation & Management"
        subtitle="Create master timetable lectures using allocated subjects, faculty, and classrooms."
        backTo="/timetable-coordinator"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title="Master Weekly Timetable"
            subtitle={displayFilterSummary}
            periodLabel="Permanent Weekly (Mon–Sat)"
            academicLevel={displayFilters.academic_level}
            department={displayBranchObj?.branch_name ?? null}
            branchId={displayFilters.branch_id || null}
            branches={branches}
            academicYear={displayFilters.year || null}
            semester={displayFilters.semester || null}
            reportClassName={displayFilters.class_name || null}
            columns={['Branch / Sem / Class', 'Day', 'Start Time', 'End Time', 'Subject', 'Assigned Faculty', 'Classroom']}
            rows={filteredEntries.map((e) => [
              `${e.branch} / Sem-${e.semester} / ${e.class_name}`,
              e.day_of_week,
              e.start_time?.slice(0, 5) ?? '-',
              e.end_time?.slice(0, 5) ?? '-',
              `${e.subject_name}${e.original_faculty_id || e.adjusted_at ? ' (Legacy Pre-042 Override)' : ''}`,
              e.faculty?.name ?? '-',
              e.classroom?.name ?? '-',
            ])}
            filename="master_timetable"
          />
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {subjectAllocs.length === 0 && !loading ? (
        <EmptyState
          icon={Calendar}
          title="No subject allocations available"
          message="HOD subject and faculty allocations must be added before scheduling lectures."
        />
      ) : (
        <div className="space-y-4">
          <div role="tablist" aria-label="Timetable creation mode" className="no-print flex flex-wrap gap-2">
            <button
              type="button"
              role="tab"
              aria-selected={createMode === 'SINGLE'}
              onClick={() => setCreateMode('SINGLE')}
              className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold transition ${
                createMode === 'SINGLE'
                  ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
                  : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
              }`}
            >
              Single Branch
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={createMode === 'MULTI'}
              onClick={() => setCreateMode('MULTI')}
              className={`min-h-[40px] rounded-lg px-4 py-2 text-xs font-semibold transition ${
                createMode === 'MULTI'
                  ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
                  : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
              }`}
            >
              Multi-Branch Bulk
            </button>
          </div>

          {createMode === 'MULTI' ? (
            <MultiBranchTimetableForm
              branches={branches}
              entries={entries}
              classroomOpts={classroomOpts}
              subjectAllocs={subjectAllocs}
              semesters={semesters}
              onSaved={loadData}
            />
          ) : (
        <form onSubmit={handleSubmit} className="no-print space-y-4 card-fintech">
          <h2 className="section-title">Schedule Master Timetable Lecture</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="ttm-level" className="form-label">Course Type *</label>
              <CourseTypeSelect
                id="ttm-level"
                required
                value={form.academic_level}
                onChange={(lvl) =>
                  setForm({
                    ...form,
                    academic_level: (lvl === 'ALL' ? '' : lvl) as '' | AcademicLevel,
                    branch_id: '',
                    branch: '',
                    year: '',
                    semester: '',
                    class_name: '',
                    subject_name: '',
                    faculty_id: '',
                  })
                }
              />
            </div>

            <div>
              <label htmlFor="ttm-branch" className="form-label">Branch *</label>
              <BranchSelect
                id="ttm-branch"
                required
                valueKey="id"
                value={form.branch_id}
                onChange={(bId, bRow) =>
                  setForm({
                    ...form,
                    branch_id: bId,
                    branch: bRow?.branch_name ?? '',
                    year: '',
                    semester: '',
                    class_name: '',
                    subject_name: '',
                    faculty_id: '',
                  })
                }
                branches={branches}
                academicLevel={form.academic_level}
              />
            </div>

            <div>
              <label htmlFor="ttm-year" className="form-label">Academic Year *</label>
              <select
                id="ttm-year"
                required
                disabled={!form.branch}
                value={form.year}
                onChange={(e) =>
                  setForm({
                    ...form,
                    year: e.target.value,
                    semester: '',
                    class_name: '',
                    subject_name: '',
                    faculty_id: '',
                  })
                }
                className="w-full disabled:opacity-50"
              >
                <option value="">
                  {form.branch && yearOptions.length === 0 ? 'No allocations for branch' : 'Select Year'}
                </option>
                {yearOptions.map((y) => (
                  <option key={y.value} value={y.value}>{y.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ttm-sem" className="form-label">Semester *</label>
              <select
                id="ttm-sem"
                required
                disabled={!form.year}
                value={form.semester}
                onChange={(e) =>
                  setForm({
                    ...form,
                    semester: e.target.value,
                    class_name: '',
                    subject_name: '',
                    faculty_id: '',
                  })
                }
                className="w-full disabled:opacity-50"
              >
                <option value="">Select Semester</option>
                {semesterOptions.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ttm-class" className="form-label">Class *</label>
              <select
                id="ttm-class"
                required
                disabled={!form.semester}
                value={form.class_name}
                onChange={(e) =>
                  setForm({
                    ...form,
                    class_name: e.target.value,
                    subject_name: '',
                    faculty_id: '',
                  })
                }
                className="w-full disabled:opacity-50"
              >
                <option value="">Select Class</option>
                {classOptions.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              {form.semester && classOptions.length === 0 && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                  No subject allocations exist for this semester yet. Allocate a subject first or choose another semester.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="ttm-sub" className="form-label">Subject *</label>
              <select
                id="ttm-sub"
                required
                disabled={!form.class_name}
                value={form.subject_name}
                onChange={(e) => {
                  const subj = e.target.value;
                  const matched = branchScopedAllocs.find(
                    (a) =>
                      (!form.year || matchesYearFilter(a.year, form.year)) &&
                      (!form.semester || matchesSemesterFilter(a.semester, form.semester)) &&
                      (!form.class_name || a.class_name === form.class_name) &&
                      a.subject_name === subj
                  );
                  setForm({
                    ...form,
                    subject_name: subj,
                    faculty_id: matched?.faculty_id ?? '',
                  });
                }}
                className="w-full disabled:opacity-50"
              >
                <option value="">{form.class_name && subjectOptions.length === 0 ? 'No subjects available for selection' : 'Select Subject'}</option>
                {subjectOptions.map((s) => (
                  <option key={s.name} value={s.name}>{s.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ttm-fac" className="form-label">Allocated Faculty *</label>
              <select
                id="ttm-fac"
                required
                disabled={!form.subject_name}
                value={form.faculty_id}
                onChange={(e) => setForm({ ...form, faculty_id: e.target.value })}
                className="w-full disabled:opacity-50"
              >
                <option value="">Select Faculty</option>
                {allocatedFacultyOptions.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ttm-cls" className="form-label">Classroom *</label>
              <select
                id="ttm-cls"
                required
                value={form.classroom_id}
                onChange={(e) => setForm({ ...form, classroom_id: e.target.value })}
                className="w-full"
              >
                <option value="">Select Classroom</option>
                {scopedClassroomOpts.map((c: any) => (
                  <option key={c.id} value={c.id}>
                    {c.name}{c.department ? ` (${c.academic_level ? `${c.academic_level} · ` : ''}${c.department})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="ttm-day" className="form-label">Day of Week *</label>
              <select
                id="ttm-day"
                value={form.day_of_week}
                onChange={(e) => setForm({ ...form, day_of_week: e.target.value })}
                className="w-full"
              >
                {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>

            <div>
              <label htmlFor="ttm-start" className="form-label">Start Time *</label>
              <input
                id="ttm-start"
                type="time"
                required
                value={form.start_time}
                onChange={(e) => setForm({ ...form, start_time: e.target.value })}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="ttm-end" className="form-label">End Time *</label>
              <input
                id="ttm-end"
                type="time"
                required
                value={form.end_time}
                onChange={(e) => setForm({ ...form, end_time: e.target.value })}
                className="w-full"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={saving} className="btn-fintech disabled:opacity-50">
              {saving ? 'Adding...' : 'Add Timetable Lecture'}
            </button>
          </div>
        </form>
          )}
        </div>
      )}

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={Calendar}
          title="No timetable lectures yet"
          message="Create master timetable lectures above once allocations exist."
        />
      ) : (
        <div className="space-y-3">
          <div className="no-print card-fintech space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                  Display Filters (Read-Only)
                </h2>
                <span className="badge-cyan tabular-nums">
                  {filteredEntries.length} / {entries.length} slots
                </span>
              </div>
              {hasActiveDisplayFilters && (
                <button
                  type="button"
                  onClick={() =>
                    setDisplayFilters({
                      academic_level: 'ALL',
                      branch_id: '',
                      year: '',
                      semester: '',
                      class_name: '',
                      faculty_id: '',
                      subject_name: '',
                      day_of_week: '',
                    })
                  }
                  className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]"
                >
                  Clear Filters
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="ttd-level" className="form-label text-[11px]">Course Type</label>
                <select
                  id="ttd-level"
                  value={displayFilters.academic_level}
                  onChange={(e) =>
                    setDisplayFilters((prev) => ({
                      ...prev,
                      academic_level: e.target.value as 'ALL' | AcademicLevel,
                      branch_id: '',
                    }))
                  }
                  className="w-full text-xs"
                >
                  <option value="ALL">All Levels</option>
                  <option value="DIPLOMA">Diploma</option>
                  <option value="DEGREE">Degree</option>
                </select>
              </div>
              <div>
                <label htmlFor="ttd-branch" className="form-label text-[11px]">Branch</label>
                <select
                  id="ttd-branch"
                  value={displayFilters.branch_id}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, branch_id: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Branches</option>
                  {displayBranchOptions.map((b) => (
                    <option key={b.id} value={b.id}>
                      {`${b.academic_level} · ${b.branch_name}`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ttd-year" className="form-label text-[11px]">Academic Year</label>
                <select
                  id="ttd-year"
                  value={displayFilters.year}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, year: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Years</option>
                  {displayYearOptions.map((y) => (
                    <option key={y} value={y}>{formatAcademicYearLabel(y, 'short')}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ttd-sem" className="form-label text-[11px]">Semester</label>
                <select
                  id="ttd-sem"
                  value={displayFilters.semester}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, semester: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Semesters</option>
                  {displaySemesterOptions.map((s) => (
                    <option key={s} value={s}>{formatSemesterLabel(s, semesters, 'short')}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="ttd-class" className="form-label text-[11px]">Class / Division</label>
                <select
                  id="ttd-class"
                  value={displayFilters.class_name}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, class_name: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Classes</option>
                  {displayClassOptions.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="ttd-fac" className="form-label text-[11px]">Faculty</label>
                <select
                  id="ttd-fac"
                  value={displayFilters.faculty_id}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, faculty_id: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Faculty</option>
                  {displayFacultyOptions.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="ttd-sub" className="form-label text-[11px]">Subject</label>
                <select
                  id="ttd-sub"
                  value={displayFilters.subject_name}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, subject_name: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Subjects</option>
                  {displaySubjectOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="ttd-day" className="form-label text-[11px]">Day</label>
                <select
                  id="ttd-day"
                  value={displayFilters.day_of_week}
                  onChange={(e) => setDisplayFilters((prev) => ({ ...prev, day_of_week: e.target.value }))}
                  className="w-full text-xs"
                >
                  <option value="">All Days</option>
                  {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
            </div>
          </div>

          {filteredEntries.length === 0 ? (
            <EmptyState
              icon={Calendar}
              title="No matching timetable lectures"
              message="Adjust the display filters above to view saved weekly lectures."
              compact
            />
          ) : (
            <div className="table-shell" role="region" aria-label="Master timetable lectures" tabIndex={0}>
              <table className="min-w-[780px]">
                <caption className="sr-only">Master weekly timetable lectures</caption>
                <thead>
                  <tr>
                    <th scope="col">Branch / Sem / Class</th>
                    <th scope="col">Day</th>
                    <th scope="col">Time</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Assigned Faculty</th>
                    <th scope="col">Classroom</th>
                    <th scope="col" className="no-print text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEntries.map((e) => (
                    <tr key={e.id}>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">
                        {(() => {
                          const mb = resolveRecordBranch(
                            { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
                            branches
                          );
                          const lvl = e.academic_level ?? mb?.academic_level;
                          return `${lvl ? `${lvl} · ` : ''}${e.branch} / Sem-${e.semester} / ${e.class_name}`;
                        })()}
                      </td>
                      <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{e.day_of_week}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{`${e.start_time?.slice(0, 5) ?? ''} - ${e.end_time?.slice(0, 5) ?? ''}`}</td>
                      <td>
                        <span className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{e.subject_name}</span>
                        {(e.original_faculty_id || e.adjusted_at) && (
                          <span className="ml-2 badge-amber">Legacy Pre-042 Override</span>
                        )}
                      </td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{e.faculty?.name ?? '-'}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{e.classroom?.name ?? '-'}</td>
                      <td className="no-print text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingEntry(e)}
                            className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget({
                                id: e.id,
                                label: `${e.subject_name} (${e.day_of_week} ${e.start_time?.slice(0, 5)}-${e.end_time?.slice(0, 5)})`,
                              });
                            }}
                            className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <EditWeeklyLectureModal
        open={Boolean(editingEntry)}
        entry={editingEntry}
        allEntries={entries}
        subjectAllocs={subjectAllocs}
        classroomOpts={classroomOpts}
        branches={branches}
        semesters={semesters}
        onClose={() => setEditingEntry(null)}
        onSaved={async (msg) => {
          setSuccess(msg);
          await loadData();
        }}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Timetable Lecture"
        message={`Are you sure you want to delete "${deleteTarget?.label ?? ''}"?`}
        confirmLabel="Delete Lecture"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default TimetableManagePage;
