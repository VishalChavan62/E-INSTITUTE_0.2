// src/pages/faculty/FacultyPracticalsPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, FlaskConical } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  downloadStorageFile,
  FacultyAllocation,
  getCurrentFacultyContext,
  openStorageFile,
} from '../../lib/facultyHelpers';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import {
  filterAllocationsBySection,
  formatSubjectOptionLabel,
  isSubjectAllowedInSection,
  mutateWithOptionalFields,
} from '../../lib/subjectHelpers';
import { downloadTableExcel } from '../../lib/exportUtils';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import { sanitizeErrorMessage } from '../../lib/security';
import { AcademicLevel, fetchAllPages, fetchByIdsChunked, isMissingColumnError, normKey } from '../../lib/adminHelpers';
import {
  filterPracticalsCombined,
  formatAllocationTargetLabel,
  formatPracticalDateBadge,
  getLocalIsoDate,
  getPracticalBranchKey,
  getPracticalSubjectKey,
  groupPracticalsByDate,
  partitionBulkPracticalTargets,
  PracticalRecord,
} from '../../lib/practicalHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterYearChange,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';

const FacultyPracticalsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [facultyDepartment, setFacultyDepartment] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<FacultyAllocation[]>([]);
  const [selectedAllocIds, setSelectedAllocIds] = useState<string[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [dateFilter, setDateFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');

  const [practicals, setPracticals] = useState<PracticalRecord[]>([]);
  const [attendanceList, setAttendanceList] = useState<any[]>([]);
  const [submissions, setSubmissions] = useState<any[]>([]);

  const [form, setForm] = useState(() => ({
    title: '',
    description: '',
    practical_date: getLocalIsoDate(0),
    practical_time: '',
    max_marks: '25',
  }));

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const createLockRef = useRef(false);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [bulkSummary, setBulkSummary] = useState<{
    created: string[];
    skipped: string[];
    failed: string[];
  } | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const ctx = await getCurrentFacultyContext(user?.email);
    if (ctx.error || !ctx.facultyId) {
      setError(sanitizeErrorMessage(ctx.error, 'Faculty profile not found.'));
      setLoading(false);
      return;
    }

    const practicalAllocations = filterAllocationsBySection(ctx.allocations, 'PRACTICAL');
    setFacultyId(ctx.facultyId);
    setFacultyLevel(ctx.academicLevel);
    setFacultyDepartment(ctx.department);
    setAllocations(practicalAllocations);
    setSelectedAllocIds((prev) => {
      const validPrev = prev.filter((id) => practicalAllocations.some((a) => a.id === id));
      return validPrev.length > 0 ? validPrev : practicalAllocations[0] ? [practicalAllocations[0].id] : [];
    });

    const fetchPracticalsList = async () => {
      let res = await fetchAllPages<PracticalRecord>((from, to) =>
        supabase
          .from('practicals')
          .select('id,faculty_id,title,description,subject_id,subject_name,year,branch,branch_id,academic_level,semester,class_name,practical_date,practical_time,max_marks')
          .eq('faculty_id', ctx.facultyId!)
          .order('practical_date', { ascending: false })
          .order('id')
          .range(from, to)
      );
      if (res.error && isMissingColumnError(res.error)) {
        res = await fetchAllPages<PracticalRecord>((from, to) =>
          supabase
            .from('practicals')
            .select('id,faculty_id,title,description,subject_name,year,branch,semester,class_name,practical_date,practical_time,max_marks')
            .eq('faculty_id', ctx.facultyId!)
            .order('practical_date', { ascending: false })
            .order('id')
            .range(from, to)
        );
      }
      return res;
    };

    const [pracRes, semRes] = await Promise.all([
      fetchPracticalsList(),
      fetchSemestersSafe(),
    ]);

    const pracIds = (pracRes.data ?? []).map((p: any) => p.id).filter(Boolean);
    const [attRes, subRes] = await Promise.all([
      fetchByIdsChunked<any>(pracIds, (chunk, from, to) =>
        supabase
          .from('practical_attendance')
          .select('id,status,recorded_at,practical:practical_id(title,practical_date,subject_name,year,semester),student:student_id(roll_no,name)')
          .in('practical_id', chunk)
          .order('recorded_at', { ascending: false })
          .order('id')
          .range(from, to)
      ),
      fetchByIdsChunked<any>(pracIds, (chunk, from, to) =>
        supabase
          .from('practical_submissions')
          .select('id,status,marks_obtained,file_url,submitted_at,practical:practical_id(title,max_marks,year,semester),student:student_id(roll_no,name)')
          .in('practical_id', chunk)
          .order('submitted_at', { ascending: false })
          .order('id')
          .range(from, to)
      ),
    ]);

    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);

    const firstErr = pracRes.error || attRes.error || subRes.error || semRes.error;
    if (firstErr) {
      setError(semRes.error || sanitizeErrorMessage(pracRes.error || attRes.error || subRes.error, 'Failed to load practicals data.'));
    } else {
      setPracticals(pracRes.data ?? []);
      setAttendanceList(attRes.data ?? []);
      setSubmissions(subRes.data ?? []);
    }
    setLoading(false);
  }, [user?.email]);

  useEffect(() => {
    if (role === 'FACULTY') loadData();
  }, [role, loadData]);

  const toggleAllocSelection = (id: string) => {
    setSelectedAllocIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createLockRef.current || saving) return;
    setError(null);
    setSuccess(null);
    setBulkSummary(null);

    const selectedAllocs = allocations.filter((a) => selectedAllocIds.includes(a.id));
    if (!facultyId || selectedAllocs.length === 0) {
      setError('Please select at least one assigned class / subject.');
      return;
    }

    const cleanTitle = form.title.trim();
    if (!cleanTitle) {
      setError('Practical title is required.');
      return;
    }
    if (!form.practical_date) {
      setError('Please select a practical date.');
      return;
    }
    if (!form.practical_time) {
      setError('Please select a practical time.');
      return;
    }

    const marks = Number(form.max_marks);
    if (Number.isNaN(marks) || marks <= 0) {
      setError('Practical marks must be greater than 0.');
      return;
    }

    // Validate each selected class-subject allocation individually
    const invalidAllocErrors: string[] = [];
    const validComboMap = new Map<string, { year: string; semester: string }>();
    for (const alloc of selectedAllocs) {
      if (!isSubjectAllowedInSection(alloc.subject_type, 'PRACTICAL')) {
        invalidAllocErrors.push(`${formatAllocationTargetLabel(alloc)}: not a Practical/Both subject.`);
        continue;
      }
      const comboCheck = validateYearSemesterCombination(alloc.year, alloc.semester, semesters, {
        academicLevel: alloc.academic_level ?? facultyLevel,
      });
      if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
        invalidAllocErrors.push(
          `${formatAllocationTargetLabel(alloc)}: ${comboCheck.error || 'invalid Year/Semester.'}`
        );
        continue;
      }
      validComboMap.set(alloc.id, { year: comboCheck.year, semester: comboCheck.semester });
    }
    if (invalidAllocErrors.length > 0) {
      setError(invalidAllocErrors.join(' '));
      return;
    }

    createLockRef.current = true;
    setSaving(true);
    try {
      // Fresh server-side query for this faculty & date before inserting (avoids stale-tab duplicates)
      let freshRes = await fetchAllPages<PracticalRecord>((from, to) =>
        supabase
          .from('practicals')
          .select('id,faculty_id,title,subject_id,subject_name,year,branch,branch_id,academic_level,semester,class_name,practical_date,practical_time,max_marks')
          .eq('faculty_id', facultyId)
          .eq('practical_date', form.practical_date)
          .order('id')
          .range(from, to)
      );
      if (freshRes.error && isMissingColumnError(freshRes.error)) {
        freshRes = await fetchAllPages<PracticalRecord>((from, to) =>
          supabase
            .from('practicals')
            .select('id,faculty_id,title,subject_name,year,branch,semester,class_name,practical_date,practical_time,max_marks')
            .eq('faculty_id', facultyId)
            .eq('practical_date', form.practical_date)
            .order('id')
            .range(from, to)
        );
      }

      if (freshRes.error) {
        setError(sanitizeErrorMessage(freshRes.error, 'Unable to verify existing practicals before saving.'));
        return;
      }

      const { toCreate, skippedDuplicates } = partitionBulkPracticalTargets({
        selectedAllocations: selectedAllocs,
        existingPracticals: freshRes.data ?? practicals,
        title: cleanTitle,
        practicalDate: form.practical_date,
      });

      const created: string[] = [];
      const skipped: string[] = skippedDuplicates.map(
        ({ alloc, existingTitle }) =>
          `${formatAllocationTargetLabel(alloc)} (duplicate "${existingTitle}" on ${form.practical_date})`
      );
      const failed: string[] = [];

      for (const alloc of toCreate) {
        const combo = validComboMap.get(alloc.id)!;
        const { error: insErr } = await mutateWithOptionalScope(
          {
            faculty_id: facultyId,
            title: cleanTitle,
            description: form.description.trim() || null,
            subject_name: alloc.subject_name,
            year: combo.year,
            branch: alloc.branch,
            semester: combo.semester,
            class_name: alloc.class_name,
            practical_date: form.practical_date,
            practical_time: form.practical_time,
            max_marks: marks,
          },
          { branchId: alloc.branch_id, academicLevel: alloc.academic_level },
          async (payload) =>
            await mutateWithOptionalFields(
              payload,
              { subject_id: alloc.subject_id ?? null },
              async (withSubPayload) => await supabase.from('practicals').insert(withSubPayload)
            )
        );

        if (insErr) {
          failed.push(
            `${formatAllocationTargetLabel(alloc)}: ${sanitizeErrorMessage(insErr, 'Failed to create practical.')}`
          );
        } else {
          created.push(formatAllocationTargetLabel(alloc));
        }
      }

      setBulkSummary({ created, skipped, failed });

      if (created.length > 0 && skipped.length === 0 && failed.length === 0) {
        setSuccess(
          created.length === 1
            ? `Practical scheduled for ${created[0]} on ${form.practical_date}.`
            : `Practical scheduled for ${created.length} assigned classes on ${form.practical_date}.`
        );
      } else if (created.length > 0) {
        setSuccess(
          `Created for ${created.length} class(es)${skipped.length > 0 ? `, skipped ${skipped.length} duplicate(s)` : ''}${failed.length > 0 ? `, ${failed.length} failed` : ''}.`
        );
      } else if (skipped.length > 0 && failed.length === 0) {
        setError(
          `No practical created: duplicate already exists for all selected class(es) on ${form.practical_date}.`
        );
      } else if (failed.length > 0) {
        setError(`Failed to create practical: ${failed.join(' | ')}`);
      }

      if (created.length > 0 && failed.length === 0) {
        setForm((prev) => ({
          ...prev,
          title: '',
          description: '',
          practical_time: '',
          max_marks: '25',
        }));
      }

      if (created.length > 0) {
        await loadData();
      }
    } finally {
      createLockRef.current = false;
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: delErr } = await supabase.from('practicals').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete practical.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Practical removed.');
    loadData();
  };

  const handleGrade = async (sub: any, marksStr: string) => {
    if (marksStr.trim() === '') return;
    const maxMarks = Number(sub.practical?.max_marks ?? 100);
    const marks = Number(marksStr);
    if (Number.isNaN(marks) || marks < 0 || marks > maxMarks) {
      setError(`Marks must be between 0 and ${maxMarks} for "${sub.practical?.title ?? 'practical'}".`);
      return;
    }
    if (sub.marks_obtained !== null && Number(sub.marks_obtained) === marks && sub.status === 'EVALUATED') {
      return;
    }
    setError(null);
    const { error: updErr } = await supabase
      .from('practical_submissions')
      .update({ marks_obtained: marks, status: 'EVALUATED' })
      .eq('id', sub.id);
    if (updErr) {
      setError(sanitizeErrorMessage(updErr, 'Failed to save marks.'));
      return;
    }
    setSubmissions((prev) =>
      prev.map((item) => (item.id === sub.id ? { ...item, marks_obtained: marks, status: 'EVALUATED' } : item))
    );
    setSuccess(`Saved ${marks}/${maxMarks} marks for ${sub.student?.name ?? 'student'}.`);
  };

  const branchFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    [...practicals, ...allocations].forEach((item) => {
      const key = getPracticalBranchKey(item);
      if (!map.has(key)) {
        const lvl = item.academic_level
          ? `${item.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree'} · `
          : '';
        map.set(key, `${lvl}${item.branch}`);
      }
    });
    return Array.from(map.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [practicals, allocations]);

  const classFilterOptions = useMemo(() => {
    const list = [...practicals, ...allocations]
      .filter((item) => !branchFilter || getPracticalBranchKey(item) === branchFilter)
      .map((item) => String(item.class_name ?? '').trim())
      .filter(Boolean);
    return [...new Set(list)].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [practicals, allocations, branchFilter]);

  const subjectFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    [...practicals, ...allocations]
      .filter(
        (item) =>
          (!branchFilter || getPracticalBranchKey(item) === branchFilter) &&
          (!classFilter || normKey(item.class_name) === normKey(classFilter))
      )
      .forEach((item) => {
        const key = getPracticalSubjectKey(item);
        if (!map.has(key)) {
          map.set(key, item.subject_name);
        }
      });
    return Array.from(map.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [practicals, allocations, branchFilter, classFilter]);

  const filteredPracticals = useMemo(
    () =>
      filterPracticalsCombined(
        practicals,
        {
          date: dateFilter,
          branchKey: branchFilter,
          className: classFilter,
          subjectKey: subjectFilter,
          year: yearFilter,
          semester: semesterFilter,
        },
        {
          matchesYear: matchesYearFilter,
          matchesSemester: matchesSemesterFilter,
        }
      ),
    [practicals, dateFilter, branchFilter, classFilter, subjectFilter, yearFilter, semesterFilter]
  );

  const practicalGroupsByDate = useMemo(
    () => groupPracticalsByDate(filteredPracticals),
    [filteredPracticals]
  );

  const hasAnyFilter = Boolean(
    dateFilter || branchFilter || classFilter || subjectFilter || yearFilter || semesterFilter
  );

  const filteredAttendance = useMemo(
    () =>
      attendanceList.filter(
        (a) =>
          matchesYearFilter(a.practical?.year, yearFilter) &&
          matchesSemesterFilter(a.practical?.semester, semesterFilter)
      ),
    [attendanceList, yearFilter, semesterFilter]
  );

  const filteredSubmissions = useMemo(
    () =>
      submissions.filter(
        (s) =>
          matchesYearFilter(s.practical?.year, yearFilter) &&
          matchesSemesterFilter(s.practical?.semester, semesterFilter)
      ),
    [submissions, yearFilter, semesterFilter]
  );

  const exportAttendanceReport = () => {
    setError(null);
    void downloadTableExcel({
      title: 'Practical Attendance Report',
      columns: ['Practical', 'Subject', 'Semester', 'Date', 'Roll No', 'Student', 'Status', 'Recorded At'],
      rows: filteredAttendance.map((a) => [
        a.practical?.title ?? '',
        a.practical?.subject_name ?? '',
        formatSemesterLabel(a.practical?.semester, semesters),
        a.practical?.practical_date ?? '',
        a.student?.roll_no ?? '',
        a.student?.name ?? '',
        a.status ?? '',
        a.recorded_at ?? '',
      ]),
      filename: 'practical_attendance_report',
      sheetName: 'Practical Attendance',
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export practical attendance report.')));
  };

  const exportStatusReport = () => {
    setError(null);
    void downloadTableExcel({
      title: 'Practical Submissions Status Report',
      columns: ['Practical', 'Semester', 'Roll No', 'Student', 'Status', 'Marks Obtained', 'Max Marks', 'Submitted At'],
      rows: filteredSubmissions.map((s) => [
        s.practical?.title ?? '',
        formatSemesterLabel(s.practical?.semester, semesters),
        s.student?.roll_no ?? '',
        s.student?.name ?? '',
        s.status ?? '',
        s.marks_obtained ?? '',
        s.practical?.max_marks ?? '',
        s.submitted_at ?? '',
      ]),
      filename: 'practical_status_report',
      sheetName: 'Practical Status',
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export practical status report.')));
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Practical Management & Reports"
        subtitle="Schedule practicals, evaluate submissions, and export reports."
        badge={<span className="badge-amethyst tabular-nums">{practicals.length} practicals</span>}
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}
      {bulkSummary && (bulkSummary.created.length > 0 || bulkSummary.skipped.length > 0 || bulkSummary.failed.length > 0) && (
        <div
          role="status"
          className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 text-xs space-y-2 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80"
        >
          {bulkSummary.created.length > 0 && (
            <p className="text-emerald-700 dark:text-emerald-300">
              <strong>Created ({bulkSummary.created.length}):</strong> {bulkSummary.created.join(' · ')}
            </p>
          )}
          {bulkSummary.skipped.length > 0 && (
            <p className="text-amber-700 dark:text-amber-300">
              <strong>Skipped Duplicates ({bulkSummary.skipped.length}):</strong> {bulkSummary.skipped.join(' · ')}
            </p>
          )}
          {bulkSummary.failed.length > 0 && (
            <p className="text-rose-700 dark:text-rose-300">
              <strong>Failed ({bulkSummary.failed.length}):</strong> {bulkSummary.failed.join(' · ')}
            </p>
          )}
        </div>
      )}

      {/* Create Practical */}
      <form onSubmit={handleCreate} className="no-print card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">Schedule Practical (Single or Multiple Assigned Classes)</h2>
          <span className="badge-cyan tabular-nums">
            {selectedAllocIds.length} class{selectedAllocIds.length === 1 ? '' : 'es'} selected
          </span>
        </div>
        {!loading && allocations.length === 0 && (
          <p role="status" className="alert-warn text-xs sm:text-sm">
            No Practical or Both subjects are currently allocated to you.
          </p>
        )}

        {/* Assigned Classes Multi-Select Checklist */}
        {allocations.length > 0 && (
          <fieldset className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <legend className="form-label !mb-0">1. Select Assigned Subject / Class(es) *</legend>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedAllocIds(allocations.map((a) => a.id))}
                  className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedAllocIds([])}
                  className="btn-inline-action text-xs"
                >
                  Clear
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {allocations.map((a) => {
                const checked = selectedAllocIds.includes(a.id);
                return (
                  <label
                    key={a.id}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs transition ${
                      checked
                        ? 'border-[#2563EB] bg-[#EFF6FF]/80 text-[#0B122C] dark:border-[#00E5FF]/60 dark:bg-[#172554]/80 dark:text-[#F4F7FF]'
                        : 'border-[#CBD5E1] bg-[#F8FAFC] text-[#475569] hover:border-[#93C5FD] dark:border-[#3B82F6]/20 dark:bg-[#111B40]/60 dark:text-[#B8C7E8]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAllocSelection(a.id)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#2563EB]"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block font-semibold text-[#0B122C] dark:text-[#F4F7FF] break-words">
                        {formatSubjectOptionLabel(a.subject_name, a.subject_code, a.subject_type)}
                      </span>
                      <span className="block text-[11px] text-[#475569] dark:text-[#B8C7E8]">
                        {a.academic_level ? `${a.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree'} · ` : ''}
                        {`${a.branch} · ${formatAcademicYearLabel(a.year, 'short')} ${formatSemesterLabel(a.semester, semesters, 'short')} · ${a.class_name}`}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="prac-title" className="form-label">Practical Title *</label>
            <input
              id="prac-title"
              required
              placeholder="e.g. Exp 1: Binary Search Tree"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="prac-date" className="form-label">Practical Date *</label>
            <input
              id="prac-date"
              type="date"
              required
              value={form.practical_date}
              onChange={(e) => setForm({ ...form, practical_date: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="prac-time" className="form-label">Practical Time *</label>
            <input
              id="prac-time"
              type="time"
              required
              value={form.practical_time}
              onChange={(e) => setForm({ ...form, practical_time: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="prac-marks" className="form-label">Practical Marks *</label>
            <input
              id="prac-marks"
              type="number"
              required
              min={1}
              placeholder="Max Marks"
              value={form.max_marks}
              onChange={(e) => setForm({ ...form, max_marks: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="prac-desc" className="form-label">Description</label>
            <input
              id="prac-desc"
              placeholder="Aim or lab instructions"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || allocations.length === 0 || selectedAllocIds.length === 0}
            className="btn-fintech disabled:opacity-50"
          >
            {saving
              ? 'Scheduling...'
              : selectedAllocIds.length > 1
                ? `Create Practical (${selectedAllocIds.length} Classes)`
                : 'Create Practical'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div className="space-y-6">
          <div className="no-print card-fintech space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDateFilter(getLocalIsoDate(0))}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    dateFilter === getLocalIsoDate(0)
                      ? 'bg-[#2563EB] text-white'
                      : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                  }`}
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => setDateFilter(getLocalIsoDate(1))}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    dateFilter === getLocalIsoDate(1)
                      ? 'bg-[#2563EB] text-white'
                      : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                  }`}
                >
                  Tomorrow
                </button>
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    !dateFilter
                      ? 'bg-[#2563EB] text-white'
                      : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                  }`}
                >
                  All Dates
                </button>
              </div>
              {hasAnyFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setDateFilter('');
                    setBranchFilter('');
                    setClassFilter('');
                    setSubjectFilter('');
                    setYearFilter('');
                    setSemesterFilter('');
                  }}
                  className="btn-inline-action text-xs"
                >
                  Clear All Filters
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label htmlFor="prac-date-filter" className="form-label">Filter by Date</label>
                <input
                  id="prac-date-filter"
                  type="date"
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                  className="w-full"
                />
              </div>
              <div>
                <label htmlFor="prac-branch-filter" className="form-label">Filter by Branch</label>
                <select
                  id="prac-branch-filter"
                  value={branchFilter}
                  onChange={(e) => {
                    setBranchFilter(e.target.value);
                    setClassFilter('');
                    setSubjectFilter('');
                  }}
                  className="w-full"
                >
                  <option value="">All Assigned Branches</option>
                  {branchFilterOptions.map((b) => (
                    <option key={b.value} value={b.value}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prac-class-filter" className="form-label">Filter by Class</label>
                <select
                  id="prac-class-filter"
                  value={classFilter}
                  onChange={(e) => {
                    setClassFilter(e.target.value);
                    setSubjectFilter('');
                  }}
                  className="w-full"
                >
                  <option value="">All Classes</option>
                  {classFilterOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prac-subject-filter" className="form-label">Filter by Subject</label>
                <select
                  id="prac-subject-filter"
                  value={subjectFilter}
                  onChange={(e) => setSubjectFilter(e.target.value)}
                  className="w-full"
                >
                  <option value="">All Subjects</option>
                  {subjectFilterOptions.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prac-year-filter" className="form-label">Filter by Academic Year</label>
                <AcademicYearSelect
                  id="prac-year-filter"
                  mode="filter"
                  value={yearFilter}
                  onChange={(nextYear) => {
                    setYearFilter(nextYear);
                    setSemesterFilter((prev) =>
                      resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', facultyLevel)
                    );
                  }}
                  semesters={semesters}
                  academicLevel={facultyLevel}
                  existingValues={practicals.map((p) => p.year)}
                />
              </div>
              <div>
                <label htmlFor="prac-sem-filter" className="form-label">Filter Practicals &amp; Reports by Semester</label>
                <SemesterSelect
                  id="prac-sem-filter"
                  mode="filter"
                  value={semesterFilter}
                  onChange={setSemesterFilter}
                  semesters={semesters}
                  academicYear={yearFilter}
                  academicLevel={facultyLevel}
                  existingValues={practicals.filter((p) => matchesYearFilter(p.year, yearFilter)).map((p) => p.semester)}
                />
              </div>
            </div>
          </div>

          {/* Date-Wise Practicals List */}
          <div className="space-y-4">
            <h2 className="section-title">Scheduled Practicals ({filteredPracticals.length})</h2>
            {practicalGroupsByDate.length === 0 ? (
              <EmptyState
                icon={FlaskConical}
                title="No practicals scheduled"
                message={
                  hasAnyFilter
                    ? 'No practicals match your selected date, branch, class, subject, or semester filters.'
                    : 'Schedule a practical above for your allocated lab classes.'
                }
                compact
              />
            ) : (
              practicalGroupsByDate.map((group) => (
                <section
                  key={group.date}
                  aria-label={`Practicals on ${group.date}`}
                  className="space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="inline-flex items-center gap-2 text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                      <Calendar className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
                      <span className="tabular-nums">{formatPracticalDateBadge(group.date)}</span>
                    </h3>
                    <span className="badge-cyan tabular-nums">
                      {group.items.length} practical{group.items.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="table-shell" role="region" aria-label={`Scheduled practicals for ${group.date}`} tabIndex={0}>
                    <table className="min-w-[660px]">
                      <caption className="sr-only">Scheduled faculty practicals for {group.date}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Title</th>
                          <th scope="col">Subject / Class</th>
                          <th scope="col">Time</th>
                          <th scope="col">Marks</th>
                          <th scope="col" className="no-print text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((p) => (
                          <tr key={p.id}>
                            <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{p.title}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8]">{`${p.subject_name} (${p.academic_level ? `${p.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree'} · ` : ''}${p.year} ${p.branch} ${formatSemesterLabel(p.semester, semesters, 'short')} ${p.class_name})`}</td>
                            <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{p.practical_time?.slice(0, 5) ?? '—'}</td>
                            <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF] tabular-nums">{p.max_marks}</td>
                            <td className="no-print text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteError(null);
                                  setDeleteTarget(p);
                                }}
                                className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))
            )}
          </div>

          {/* Practical Attendance Report */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">Practical Attendance Report ({filteredAttendance.length})</h2>
              <div className="no-print flex flex-wrap gap-2">
                <button type="button" onClick={exportAttendanceReport} className="btn-fintech text-xs sm:text-sm">
                  Download Attendance Report
                </button>
                <PdfPrintButtons
                  title="Practical Attendance Report"
                  academicLevel={facultyLevel}
                  department={facultyDepartment}
                  academicYear={yearFilter || null}
                  semester={semesterFilter || null}
                  subtitle={semesterFilter ? formatSemesterLabel(semesterFilter, semesters) : undefined}
                  columns={['Practical', 'Subject', 'Date', 'Roll No', 'Student', 'Status']}
                  rows={filteredAttendance.map((a) => [
                    a.practical?.title ?? '-',
                    a.practical?.subject_name ?? '-',
                    a.practical?.practical_date ?? '-',
                    a.student?.roll_no ?? '-',
                    a.student?.name ?? '-',
                    a.status,
                  ])}
                  filename="practical_attendance_report"
                />
              </div>
            </div>
            {filteredAttendance.length === 0 ? (
              <EmptyState
                icon={FlaskConical}
                title="No practical attendance logged"
                message="Practical attendance records will appear here once recorded."
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Practical attendance report" tabIndex={0}>
                <table className="min-w-[540px]">
                  <caption className="sr-only">Practical attendance report</caption>
                  <thead>
                    <tr>
                      <th scope="col">Practical</th>
                      <th scope="col">Roll No</th>
                      <th scope="col">Student</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAttendance.map((a) => (
                      <tr key={a.id}>
                        <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{a.practical?.title ?? '-'}</td>
                        <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">{a.student?.roll_no ?? '-'}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{a.student?.name ?? '-'}</td>
                        <td>
                          <span className={a.status === 'PRESENT' ? 'badge-green' : 'badge-rose'}>
                            {a.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Practical Status Report */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">Practical Status &amp; Submissions Report ({filteredSubmissions.length})</h2>
              <div className="no-print flex flex-wrap gap-2">
                <button type="button" onClick={exportStatusReport} className="btn-fintech text-xs sm:text-sm">
                  Download Status Report
                </button>
                <PdfPrintButtons
                  title="Practical Status & Submissions Report"
                  academicLevel={facultyLevel}
                  department={facultyDepartment}
                  academicYear={yearFilter || null}
                  semester={semesterFilter || null}
                  subtitle={semesterFilter ? formatSemesterLabel(semesterFilter, semesters) : undefined}
                  columns={['Practical', 'Roll No', 'Student', 'Status', 'Marks']}
                  rows={filteredSubmissions.map((s) => [
                    s.practical?.title ?? '-',
                    s.student?.roll_no ?? '-',
                    s.student?.name ?? '-',
                    s.status,
                    `${s.marks_obtained ?? '-'} / ${s.practical?.max_marks ?? '-'}`,
                  ])}
                  filename="practical_status_report"
                />
              </div>
            </div>
            {filteredSubmissions.length === 0 ? (
              <EmptyState
                icon={FlaskConical}
                title="No practical submissions yet"
                message="Student practical submissions will appear here for grading."
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Practical submissions report" tabIndex={0}>
                <table className="min-w-[680px]">
                  <caption className="sr-only">Practical submissions and evaluation status</caption>
                  <thead>
                    <tr>
                      <th scope="col">Practical</th>
                      <th scope="col">Student</th>
                      <th scope="col">Status</th>
                      <th scope="col">Marks</th>
                      <th scope="col" className="no-print text-right">File</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSubmissions.map((s) => (
                      <tr key={s.id}>
                        <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{s.practical?.title ?? '-'}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{`${s.student?.roll_no ?? ''} ${s.student?.name ?? '-'}`}</td>
                        <td>
                          <span className={s.status === 'EVALUATED' ? 'badge-green' : 'badge-amber'}>
                            {s.status}
                          </span>
                        </td>
                        <td>
                          <input
                            type="number"
                            min={0}
                            max={s.practical?.max_marks ?? 100}
                            aria-label={`Marks for ${s.student?.name ?? 'student'}`}
                            defaultValue={s.marks_obtained ?? ''}
                            onBlur={(e) => handleGrade(s, e.target.value)}
                            className="no-print w-20 !min-h-[44px] !py-1.5 text-sm font-semibold tabular-nums"
                          />
                          <span className="hidden print:inline tabular-nums font-semibold">
                            {s.marks_obtained ?? '-'}
                          </span>
                          <span className="text-[#64748B] dark:text-[#8294BC] text-xs ml-1.5">{` / ${s.practical?.max_marks ?? ''}`}</span>
                        </td>
                        <td className="no-print text-right">
                          {s.file_url ? (
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`prac-view:${s.id}`);
                                  void openStorageFile(s.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-xs sm:text-sm disabled:opacity-50"
                              >
                                {busyFileKey === `prac-view:${s.id}` ? 'Opening...' : 'View'}
                              </button>
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`prac-dl:${s.id}`);
                                  void downloadStorageFile(s.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-xs sm:text-sm disabled:opacity-50"
                              >
                                {busyFileKey === `prac-dl:${s.id}` ? 'Downloading...' : 'Download'}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[#64748B] dark:text-[#8294BC]">-</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Practical"
        message={`Are you sure you want to delete "${deleteTarget?.title ?? ''}"?`}
        confirmLabel="Delete Practical"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default FacultyPracticalsPage;
