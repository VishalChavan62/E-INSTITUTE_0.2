// src/pages/hod/HodTimetablePage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import { fetchAllPages, fetchBranchesSafe, isSameCourseBranch } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  getHodAllowedBranches,
  HodBranchScope,
  matchesHodRecordScope,
  mutateWithOptionalScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import {
  fetchActiveSubjectAllocationsSafe,
  mutateWithOptionalFields,
  SubjectAllocationRecord,
} from '../../lib/subjectHelpers';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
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
  matchesSemesterFilter,
  matchesYearFilter,
  normalizeAcademicYear,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

type SubjectAlloc = SubjectAllocationRecord;

function timesOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  return s1 < e2 && s2 < e1;
}

const HodTimetablePage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [branches, setBranches] = useState<any[]>([]);
  const [entries, setEntries] = useState<any[]>([]);
  const [allTimetableSlots, setAllTimetableSlots] = useState<any[]>([]);
  const [allocs, setAllocs] = useState<SubjectAlloc[]>([]);
  const [classroomOpts, setClassroomOpts] = useState<{ id: string; name: string }[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [courseSemMigrationPending, setCourseSemMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);
  const [selectedFormBranchId, setSelectedFormBranchId] = useState('');
  const [filterBranchId, setFilterBranchId] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [editingEntry, setEditingEntry] = useState<EditableTimetableEntry | null>(null);

  const [form, setForm] = useState({
    day_of_week: 'Monday',
    start_time: '',
    end_time: '',
    year: '',
    branch: '',
    semester: '',
    class_name: '',
    subject_name: '',
    faculty_id: '',
    classroom_id: '',
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    setBranches(bRes.data);
    const scope = await getCurrentHodScope(bRes.data);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD account does not have a valid branch assignment.');
      setEntries([]);
      setAllocs([]);
      setClassroomOpts([]);
      setLoading(false);
      return;
    }

    const dept = scope.branchName ?? '';
    const allowedIds = getHodAllowedBranches(scope).map((b) => b.id);
    const isGrp = Boolean(scope.isGroupHod && allowedIds.length > 0);
    const [ttRes, allTtRes, saRes, clsRes, semRes] = await Promise.all([
      fetchAllPages<any>((from, to) => {
        let q = supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,subject_id,year,branch,branch_id,academic_level,semester,class_name,faculty_id,classroom_id,original_faculty_id,adjusted_at,faculty:faculty_id(name),classroom:classroom_id(name)');
        q = isGrp ? q.in('branch_id', allowedIds) : q.ilike('branch', dept);
        return q.order('day_of_week').order('start_time').order('id').range(from, to);
      }),
      (async () => {
        const busyRpc = await supabase.rpc('get_timetable_busy_slots', { p_day_of_week: null, p_exclude_id: null });
        if (!busyRpc.error && Array.isArray(busyRpc.data)) {
          return { data: busyRpc.data as any[], error: null };
        }
        return fetchAllPages<any>((from, to) =>
          supabase
            .from('timetables')
            .select('id,day_of_week,start_time,end_time,branch,branch_id,academic_level,faculty_id,classroom_id,faculty:faculty_id(name),classroom:classroom_id(name)')
            .order('id')
            .range(from, to)
        );
      })(),
      fetchActiveSubjectAllocationsSafe(isGrp ? undefined : { branchName: dept }),
      isGrp
        ? supabase.from('classrooms').select('id,name,department,branch_id').in('branch_id', allowedIds).order('name')
        : supabase.from('classrooms').select('id,name,department,branch_id').ilike('department', dept).order('name'),
      fetchSemestersSafe(),
    ]);

    const firstErr = ttRes.error || saRes.error || clsRes.error || semRes.error;
    if (firstErr) {
      setError(
        semRes.error || sanitizeErrorMessage(ttRes.error || saRes.error || clsRes.error, 'Failed to load timetable data.')
      );
    } else {
      const branchEntries = (ttRes.data ?? []).filter((e: any) => matchesHodRecordScope(e, scope, bRes.data));
      setEntries(branchEntries);
      setAllTimetableSlots(!allTtRes.error && allTtRes.data ? allTtRes.data : branchEntries);
      setAllocs((saRes.data ?? []).filter((a: any) => matchesHodRecordScope(a, scope, bRes.data)));
      setClassroomOpts((clsRes.data ?? []).filter((c: any) => matchesHodRecordScope(c, scope, bRes.data)));
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
      setCourseSemMigrationPending(semRes.courseMigrationPending);
      setForm((prev) => ({ ...prev, branch: isGrp ? prev.branch : dept }));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadData();
  }, [role, loadData]);

  // Cascading dropdown options: Year -> Branch -> Semester -> Class -> Subject -> Allocated Faculty
  const yearOptions = useMemo(() => {
    const uniq = new Map<string, string>();
    allocs.forEach((a) => {
      const trimmed = (a.year ?? '').trim();
      if (!trimmed) return;
      const code = normalizeAcademicYear(trimmed) ?? trimmed;
      if (!uniq.has(code)) uniq.set(code, formatAcademicYearLabel(code, 'full'));
    });
    return Array.from(uniq.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => getAcademicYearSortKey(a.value) - getAcademicYearSortKey(b.value) || a.label.localeCompare(b.label));
  }, [allocs]);

  const selectedFormBranch = useMemo(
    () => (hodScope ? resolveHodTargetBranch(hodScope, selectedFormBranchId || null) : null),
    [hodScope, selectedFormBranchId]
  );

  const matchAllocBranch = useCallback(
    (a: { branch_id?: string | null; branch?: string | null }) =>
      hodScope?.isGroupHod
        ? Boolean(selectedFormBranchId && a.branch_id === selectedFormBranchId)
        : !form.branch || a.branch === form.branch,
    [hodScope?.isGroupHod, selectedFormBranchId, form.branch]
  );

  const branchOptions = useMemo(
    () =>
      [...new Set(allocs.filter((a) => !form.year || matchesYearFilter(a.year, form.year)).map((a) => a.branch))].sort(),
    [allocs, form.year]
  );

  const semesterOptions = useMemo(
    () => {
      const effectiveLevel = selectedFormBranch?.academic_level ?? hodScope?.academicLevel;
      const scopedMaster = getSemestersForAcademicYear(semesters, form.year, effectiveLevel);
      const matchingCodes = allocs
        .filter((a) => (!form.year || matchesYearFilter(a.year, form.year)) && matchAllocBranch(a))
        .map((a) => a.semester);
      const raw = buildSemesterFilterOptions(scopedMaster, matchingCodes, form.year, effectiveLevel);
      if (hodScope?.firstYearOnly) {
        const maxSem = hodScope.maxSemester ?? 2;
        return raw.filter((o) => {
          const n = Number.parseInt(o.value, 10);
          return Number.isFinite(n) && n >= 1 && n <= maxSem;
        });
      }
      return raw;
    },
    [semesters, allocs, form.year, selectedFormBranch?.academic_level, hodScope?.academicLevel, hodScope?.firstYearOnly, hodScope?.maxSemester, matchAllocBranch]
  );

  const classOptions = useMemo(
    () =>
      [
        ...new Set(
          allocs
            .filter(
              (a) =>
                (!form.year || matchesYearFilter(a.year, form.year)) &&
                matchAllocBranch(a) &&
                (!form.semester || matchesSemesterFilter(a.semester, form.semester))
            )
            .map((a) => a.class_name)
        ),
      ].sort(),
    [allocs, form.year, form.semester, matchAllocBranch]
  );

  const subjectOptions = useMemo(() => {
    const map = new Map<string, string>();
    allocs
      .filter(
        (a) =>
          (!form.year || matchesYearFilter(a.year, form.year)) &&
          matchAllocBranch(a) &&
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
  }, [allocs, form.year, form.semester, form.class_name, matchAllocBranch]);

  const allocatedFacultyOptions = useMemo(() => {
    const matched = allocs.filter(
      (a) =>
        (!form.year || matchesYearFilter(a.year, form.year)) &&
        matchAllocBranch(a) &&
        (!form.semester || matchesSemesterFilter(a.semester, form.semester)) &&
        (!form.class_name || a.class_name === form.class_name) &&
        (!form.subject_name || a.subject_name === form.subject_name)
    );
    const map = new Map<string, string>();
    matched.forEach((a) => {
      const facName = Array.isArray(a.faculty) ? a.faculty[0]?.name : a.faculty?.name;
      if (a.faculty_id) map.set(a.faculty_id, facName ?? 'Assigned Faculty');
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [allocs, form.year, form.branch, form.semester, form.class_name, form.subject_name, matchAllocBranch]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSuccess(null);

    if (!form.start_time || !form.end_time || form.end_time <= form.start_time) {
      setError('End time must be after start time.');
      return;
    }

    // Conflict validation: cross-branch classroom/faculty clashes + own-branch class slots
    const globalSlots = allTimetableSlots.length > 0 ? allTimetableSlots : entries;
    const globalSameDay = globalSlots.filter((item) => item.day_of_week === form.day_of_week);
    const globalOverlapping = globalSameDay.filter((item) =>
      timesOverlap(form.start_time, form.end_time, item.start_time.slice(0, 5), item.end_time.slice(0, 5))
    );
    const sameDay = entries.filter((item) => item.day_of_week === form.day_of_week);
    const overlapping = sameDay.filter((item) =>
      timesOverlap(form.start_time, form.end_time, item.start_time.slice(0, 5), item.end_time.slice(0, 5))
    );

    if (form.classroom_id) {
      const roomConflict = globalOverlapping.find((item) => item.classroom_id === form.classroom_id);
      if (roomConflict) {
        setError(
          `Classroom conflict: ${roomConflict.classroom?.name ?? 'Selected classroom'} is already booked on ${form.day_of_week} (${roomConflict.start_time.slice(0, 5)} - ${roomConflict.end_time.slice(0, 5)}${roomConflict.branch ? ` · ${roomConflict.branch}` : ''}).`
        );
        return;
      }
    }

    if (form.faculty_id) {
      const facConflict = globalOverlapping.find((item) => item.faculty_id === form.faculty_id);
      if (facConflict) {
        setError(
          `Faculty conflict: ${facConflict.faculty?.name ?? 'Selected faculty'} already has a lecture on ${form.day_of_week} (${facConflict.start_time.slice(0, 5)} - ${facConflict.end_time.slice(0, 5)}${facConflict.branch ? ` · ${facConflict.branch}` : ''}).`
        );
        return;
      }
    }

    if (!hodScope || hodScope.invalid || (!hodScope.branchName && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Your HOD account has no valid branch assignment.');
      return;
    }

    const targetBranchRow = resolveHodTargetBranch(hodScope, selectedFormBranchId || null);
    if (!targetBranchRow) {
      setError('Select an actual branch from your assigned DESH group before saving this lecture.');
      return;
    }

    const comboCheck = validateYearSemesterCombination(form.year, form.semester, semesters, {
      academicLevel: targetBranchRow.academic_level,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(comboCheck.error || 'Please select a valid Academic Year and matching Semester.');
      return;
    }
    if (hodScope.firstYearOnly) {
      const semNum = Number.parseInt(comboCheck.semester, 10);
      if (comboCheck.year !== 'FY' || !Number.isFinite(semNum) || semNum < 1 || semNum > (hodScope.maxSemester ?? 2)) {
        setError(`DESH Group HOD can manage First Year (FY · Sem 1–${hodScope.maxSemester ?? 2}) timetables only.`);
        return;
      }
    }

    const lockedBranch = targetBranchRow.branch_name;
    const classConflict = overlapping.find(
      (item) =>
        matchesYearFilter(item.year, comboCheck.year!) &&
        isSameCourseBranch(
          { branch_id: item.branch_id, academic_level: item.academic_level, branchName: item.branch },
          { branch_id: targetBranchRow.id, academic_level: targetBranchRow.academic_level, branchName: lockedBranch },
          branches
        ) &&
        matchesSemesterFilter(item.semester, comboCheck.semester!) &&
        item.class_name === form.class_name
    );
    if (classConflict) {
      setError(
        `Class timetable conflict: ${comboCheck.year} ${lockedBranch} ${formatSemesterLabel(comboCheck.semester, semesters, 'short')} ${form.class_name} already has ${classConflict.subject_name} on ${form.day_of_week} (${classConflict.start_time.slice(0, 5)} - ${classConflict.end_time.slice(0, 5)}).`
      );
      return;
    }

    const matchedAlloc = allocs.find(
      (a) =>
        (a.branch_id
          ? a.branch_id === targetBranchRow.id
          : (a.academic_level ?? '').toUpperCase() === targetBranchRow.academic_level &&
            a.branch.trim().toLowerCase() === targetBranchRow.branch_name.trim().toLowerCase()) &&
        matchesYearFilter(a.year, comboCheck.year!) &&
        matchesSemesterFilter(a.semester, comboCheck.semester!) &&
        a.class_name === form.class_name &&
        a.subject_name === form.subject_name
    );

    setSaving(true);
    const { error: insertError } = await mutateWithOptionalScope(
      {
        ...form,
        branch: lockedBranch,
        year: comboCheck.year,
        semester: comboCheck.semester,
        faculty_id: form.faculty_id || null,
        classroom_id: form.classroom_id || null,
      },
      { branchId: targetBranchRow.id, academicLevel: targetBranchRow.academic_level },
      async (finalPayload) =>
        await mutateWithOptionalFields(
          finalPayload,
          { subject_id: matchedAlloc?.subject_id ?? null },
          async (withSubPayload) => await supabase.from('timetables').insert(withSubPayload)
        )
    );
    setSaving(false);

    if (insertError) {
      setError(sanitizeErrorMessage(insertError, 'Failed to add timetable slot.'));
      return;
    }

    setSuccess('Timetable slot added.');
    setForm({
      day_of_week: 'Monday',
      start_time: '',
      end_time: '',
      year: '',
      branch: lockedBranch,
      semester: '',
      class_name: '',
      subject_name: '',
      faculty_id: '',
      classroom_id: '',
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
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete timetable entry.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Timetable slot deleted.');
    loadData();
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Timetable Management"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title="HOD Timetable"
            academicLevel={
              hodScope?.isGroupHod
                ? resolveHodTargetBranch(hodScope, filterBranchId)?.academic_level ?? null
                : hodScope?.academicLevel ?? null
            }
            branchId={hodScope?.isGroupHod ? filterBranchId || null : hodScope?.branchId ?? null}
            department={
              hodScope?.isGroupHod
                ? resolveHodTargetBranch(hodScope, filterBranchId)?.branch_name ?? `${hodScope.groupCode || 'DESH'} (${hodScope.assignedBranches?.length || 11} Branches · FY)`
                : hodScope?.branchName ?? null
            }
            branches={branches}
            columns={['Day', 'Start Time', 'End Time', 'Level / Branch', 'Subject', 'Faculty', 'Classroom', 'Class']}
            rows={(filterBranchId ? entries.filter((e) => e.branch_id === filterBranchId) : entries).map((e) => [
              e.day_of_week,
              e.start_time?.slice(0, 5) ?? '-',
              e.end_time?.slice(0, 5) ?? '-',
              `${e.academic_level ? `${e.academic_level} · ` : ''}${e.branch}`,
              e.subject_name,
              e.faculty?.name ?? '-',
              e.classroom?.name ?? '-',
              `${e.year} ${e.branch} Sem-${e.semester} ${e.class_name}`,
            ])}
            filename="hod_timetable"
          />
        }
      />

      <SemesterMigrationNotice
        show={semMigrationPending}
        courseMigrationPending={courseSemMigrationPending && (Boolean(hodScope?.isGroupHod) || hodScope?.academicLevel === 'DEGREE')}
      />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {allocs.length === 0 && !loading ? (
        <EmptyState
          icon={Calendar}
          title="No subject allocations available"
          message="Allocate subjects to classes and faculty first before scheduling timetable slots."
        />
      ) : (
        <form onSubmit={handleSubmit} className="no-print card-fintech space-y-4">
          <h2 className="section-title">Schedule Lecture Slot</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <div>
              <label htmlFor="hod-tt-year" className="form-label">Academic Year *</label>
              <select
                id="hod-tt-year"
                required
                value={form.year}
                onChange={(e) =>
                  setForm({
                    ...form,
                    year: e.target.value,
                    branch: hodScope?.isGroupHod ? form.branch : (hodScope?.branchName ?? form.branch),
                    semester: '',
                    class_name: '',
                    subject_name: '',
                    faculty_id: '',
                  })
                }
                className="w-full"
              >
                <option value="">Select Year</option>
                {yearOptions.map((y) => (
                  <option key={y.value} value={y.value}>{y.label}</option>
                ))}
              </select>
            </div>

            <div>
              {hodScope ? (
                <LockedHodBranchField
                  id="hod-tt-branch"
                  scope={hodScope}
                  label="Branch *"
                  required={Boolean(hodScope.isGroupHod)}
                  selectedBranchId={selectedFormBranchId}
                  onBranchChange={(nextId) => {
                    setSelectedFormBranchId(nextId);
                    const br = resolveHodTargetBranch(hodScope, nextId);
                    setForm((prev) => ({
                      ...prev,
                      branch: br?.branch_name ?? '',
                      semester: '',
                      class_name: '',
                      subject_name: '',
                      faculty_id: '',
                    }));
                  }}
                />
              ) : (
                <>
                  <label htmlFor="hod-tt-branch" className="form-label">Branch *</label>
                  <select
                    id="hod-tt-branch"
                    required
                    disabled={!form.year}
                    value={form.branch}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        branch: e.target.value,
                        semester: '',
                        class_name: '',
                        subject_name: '',
                        faculty_id: '',
                      })
                    }
                    className="w-full disabled:opacity-50"
                  >
                    <option value="">Select Branch</option>
                    {branchOptions.map((b) => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </>
              )}
            </div>

            <div>
              <label htmlFor="hod-tt-sem" className="form-label">Semester *</label>
              <select
                id="hod-tt-sem"
                required
                disabled={!form.year || !form.branch}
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
              <label htmlFor="hod-tt-class" className="form-label">Class *</label>
              <select
                id="hod-tt-class"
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
              <label htmlFor="hod-tt-subject" className="form-label">Subject *</label>
              <select
                id="hod-tt-subject"
                required
                disabled={!form.class_name}
                value={form.subject_name}
                onChange={(e) => {
                  const subj = e.target.value;
                  const matchedFac = allocs.find(
                    (a) =>
                      (!form.year || matchesYearFilter(a.year, form.year)) &&
                      matchAllocBranch(a) &&
                      (!form.semester || matchesSemesterFilter(a.semester, form.semester)) &&
                      (!form.class_name || a.class_name === form.class_name) &&
                      a.subject_name === subj
                  );
                  setForm({
                    ...form,
                    subject_name: subj,
                    faculty_id: matchedFac?.faculty_id ?? '',
                  });
                }}
                className="w-full disabled:opacity-50"
              >
                <option value="">Select Subject</option>
                {subjectOptions.map((s) => (
                  <option key={s.name} value={s.name}>{s.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="hod-tt-faculty" className="form-label">Allocated Faculty *</label>
              <select
                id="hod-tt-faculty"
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
              <label htmlFor="hod-tt-classroom" className="form-label">Classroom *</label>
              <select
                id="hod-tt-classroom"
                required
                value={form.classroom_id}
                onChange={(e) => setForm({ ...form, classroom_id: e.target.value })}
                className="w-full"
              >
                <option value="">Select Classroom</option>
                {classroomOpts.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="hod-tt-day" className="form-label">Day of Week *</label>
              <select
                id="hod-tt-day"
                value={form.day_of_week}
                onChange={(e) => setForm({ ...form, day_of_week: e.target.value })}
                className="w-full"
              >
                {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>

            <div>
              <label htmlFor="hod-tt-start" className="form-label">Start Time *</label>
              <input
                id="hod-tt-start"
                type="time"
                required
                value={form.start_time}
                onChange={(e) => setForm({ ...form, start_time: e.target.value })}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="hod-tt-end" className="form-label">End Time *</label>
              <input
                id="hod-tt-end"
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
              {saving ? 'Scheduling...' : 'Add Timetable Slot'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={Calendar}
          title="No timetable entries yet"
          message="Schedule lecture slots above to populate the department timetable."
        />
      ) : (
        <div className="space-y-3">
          {hodScope?.isGroupHod && (
            <div className="no-print card-fintech max-w-sm">
              <LockedHodBranchField
                id="hod-tt-f-branch"
                scope={hodScope}
                label="Filter Timetable by Branch"
                includeAllOption
                selectedBranchId={filterBranchId}
                onBranchChange={setFilterBranchId}
              />
            </div>
          )}
        <div tabIndex={0} role="region" aria-label="Department timetable" className="table-shell">
          <table className="min-w-[780px]">
            <caption className="sr-only">Department timetable schedule</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Time</th>
                <th scope="col">Subject</th>
                <th scope="col">Faculty</th>
                <th scope="col">Classroom</th>
                <th scope="col">Year / Level / Branch / Sem / Class</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(hodScope?.isGroupHod && filterBranchId ? entries.filter((e) => e.branch_id === filterBranchId) : entries).map((e) => (
                <tr key={e.id}>
                  <td className="font-semibold">{e.day_of_week}</td>
                  <td className="tabular-nums text-[#475569] dark:text-[#B8C7E8]">
                    {`${e.start_time?.slice(0, 5) ?? ''} - ${e.end_time?.slice(0, 5) ?? ''}`}
                  </td>
                  <td>
                    <span className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{e.subject_name}</span>
                    {(e.original_faculty_id || e.adjusted_at) && (
                      <span className="ml-2 badge-amber">Legacy Pre-042 Override</span>
                    )}
                  </td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{e.faculty?.name ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{e.classroom?.name ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">
                    {`${e.year} / ${e.academic_level ? `${e.academic_level} · ` : ''}${e.branch} / ${e.semester} / ${e.class_name}`}
                  </td>
                  <td className="no-print whitespace-nowrap text-right">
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
                            label: `${e.subject_name} on ${e.day_of_week} (${e.start_time?.slice(0, 5)} - ${e.end_time?.slice(0, 5)})`,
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
        </div>
      )}

      <EditWeeklyLectureModal
        open={Boolean(editingEntry)}
        entry={editingEntry}
        allEntries={allTimetableSlots}
        classEntries={entries}
        subjectAllocs={allocs}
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
        title="Delete Timetable Slot"
        message={`Are you sure you want to remove "${deleteTarget?.label ?? ''}" from the timetable?`}
        confirmLabel="Delete Slot"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default HodTimetablePage;
