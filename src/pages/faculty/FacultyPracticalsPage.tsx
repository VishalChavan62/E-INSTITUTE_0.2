// src/pages/faculty/FacultyPracticalsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlaskConical } from 'lucide-react';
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
import { AcademicLevel, fetchAllPages, fetchByIdsChunked } from '../../lib/adminHelpers';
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
  const [selectedAllocId, setSelectedAllocId] = useState('');
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');

  const [practicals, setPracticals] = useState<any[]>([]);
  const [attendanceList, setAttendanceList] = useState<any[]>([]);
  const [submissions, setSubmissions] = useState<any[]>([]);

  const [form, setForm] = useState({
    title: '',
    description: '',
    practical_date: '',
    practical_time: '',
    max_marks: '25',
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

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
    setSelectedAllocId((prev) =>
      prev && practicalAllocations.some((a) => a.id === prev)
        ? prev
        : practicalAllocations[0]?.id ?? ''
    );

    const [pracRes, semRes] = await Promise.all([
      fetchAllPages<any>((from, to) =>
        supabase
          .from('practicals')
          .select('id,title,description,subject_name,year,branch,semester,class_name,practical_date,practical_time,max_marks')
          .eq('faculty_id', ctx.facultyId!)
          .order('practical_date', { ascending: false })
          .order('id')
          .range(from, to)
      ),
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    const alloc = allocations.find((a) => a.id === selectedAllocId);
    if (!facultyId || !alloc) {
      setError('Please select an assigned subject / class.');
      return;
    }
    if (!isSubjectAllowedInSection(alloc.subject_type, 'PRACTICAL')) {
      setError('Selected subject is not assigned for Practicals.');
      return;
    }

    const marks = Number(form.max_marks);
    if (Number.isNaN(marks) || marks <= 0) {
      setError('Practical marks must be greater than 0.');
      return;
    }

    const comboCheck = validateYearSemesterCombination(alloc.year, alloc.semester, semesters, {
      academicLevel: alloc.academic_level ?? facultyLevel,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(comboCheck.error || 'Selected allocation does not have a valid Academic Year and Semester.');
      return;
    }

    setSaving(true);
    const { error: insErr } = await mutateWithOptionalScope(
      {
        faculty_id: facultyId,
        title: form.title.trim(),
        description: form.description.trim() || null,
        subject_name: alloc.subject_name,
        year: comboCheck.year,
        branch: alloc.branch,
        semester: comboCheck.semester,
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
    setSaving(false);

    if (insErr) {
      setError(sanitizeErrorMessage(insErr, 'Failed to create practical.'));
      return;
    }

    setSuccess('Practical scheduled successfully.');
    setForm({ title: '', description: '', practical_date: '', practical_time: '', max_marks: '25' });
    loadData();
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

  const filteredPracticals = useMemo(
    () =>
      practicals.filter(
        (p) =>
          matchesYearFilter(p.year, yearFilter) &&
          matchesSemesterFilter(p.semester, semesterFilter)
      ),
    [practicals, yearFilter, semesterFilter]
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

      {/* Create Practical */}
      <form onSubmit={handleCreate} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Schedule Practical</h2>
        {!loading && allocations.length === 0 && (
          <p role="status" className="alert-warn text-xs sm:text-sm">
            No Practical or Both subjects are currently allocated to you.
          </p>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="prac-alloc" className="form-label">Subject / Class *</label>
            <select
              id="prac-alloc"
              required
              disabled={allocations.length === 0}
              value={selectedAllocId}
              onChange={(e) => setSelectedAllocId(e.target.value)}
              className="w-full disabled:opacity-65"
            >
              <option value="">
                {allocations.length === 0
                  ? 'No Practical or Both subjects allocated'
                  : 'Select Assigned Subject / Class'}
              </option>
              {allocations.map((a) => (
                <option key={a.id} value={a.id}>
                  {formatSubjectOptionLabel(a.subject_name, a.subject_code, a.subject_type)} · {`${formatAcademicYearLabel(a.year, 'short')} ${a.branch} ${formatSemesterLabel(a.semester, semesters, 'short')} ${a.class_name}`}
                </option>
              ))}
            </select>
          </div>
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
            disabled={saving || allocations.length === 0}
            className="btn-fintech disabled:opacity-50"
          >
            {saving ? 'Scheduling...' : 'Create Practical'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div className="space-y-6">
          <div className="no-print card-fintech flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3 flex-1">
              <div className="w-full sm:w-56">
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
              <div className="w-full sm:w-64">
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
            {(yearFilter || semesterFilter) && (
              <button
                type="button"
                onClick={() => {
                  setYearFilter('');
                  setSemesterFilter('');
                }}
                className="btn-inline-action text-xs"
              >
                Clear Filter
              </button>
            )}
          </div>

          {/* Practicals List */}
          <div>
            <h2 className="section-title mb-3">Scheduled Practicals ({filteredPracticals.length})</h2>
            {filteredPracticals.length === 0 ? (
              <EmptyState
                icon={FlaskConical}
                title="No practicals scheduled"
                message={
                  semesterFilter
                    ? 'No practicals found for the selected semester.'
                    : 'Schedule a practical above for your allocated lab classes.'
                }
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Scheduled practicals" tabIndex={0}>
                <table className="min-w-[660px]">
                  <caption className="sr-only">Scheduled faculty practicals</caption>
                  <thead>
                    <tr>
                      <th scope="col">Title</th>
                      <th scope="col">Subject / Class</th>
                      <th scope="col">Date &amp; Time</th>
                      <th scope="col">Marks</th>
                      <th scope="col" className="no-print text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPracticals.map((p) => (
                      <tr key={p.id}>
                        <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{p.title}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{`${p.subject_name} (${p.year} ${p.branch} ${formatSemesterLabel(p.semester, semesters, 'short')} ${p.class_name})`}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{`${p.practical_date} ${p.practical_time?.slice(0, 5) ?? ''}`}</td>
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
