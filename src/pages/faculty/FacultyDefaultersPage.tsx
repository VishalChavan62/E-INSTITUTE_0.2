// src/pages/faculty/FacultyDefaultersPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  AcademicLevel,
  fetchAllPages,
  fetchByIdsChunked,
  fetchCampusSettingsSafe,
  isMissingRpcError,
} from '../../lib/adminHelpers';
import { getCurrentFacultyContext } from '../../lib/facultyHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import { downloadTableExcel } from '../../lib/exportUtils';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterYearChange,
  SemesterRow,
} from '../../lib/semesterHelpers';

const FacultyDefaultersPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [facultyDepartment, setFacultyDepartment] = useState<string | null>(null);
  const [defaulters, setDefaulters] = useState<any[]>([]);
  const [activities, setActivities] = useState<any[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');

  const [studentId, setStudentId] = useState('');
  const [activityTitle, setActivityTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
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

    setFacultyId(ctx.facultyId);
    setFacultyLevel(ctx.academicLevel);
    setFacultyDepartment(ctx.department);

    const assignedBranchIds = ctx.assignedBranches.map((b) => b.id).filter(Boolean);
    const assignedBranchNames = Array.from(
      new Set([
        ...ctx.assignedBranches.map((b) => b.branch_name),
        ...ctx.allocations.map((a) => a.branch),
        ...(ctx.department ? [ctx.department] : []),
      ].filter(Boolean))
    );

    const [studRes, tallyRpcRes, actRes, semRes, settingsRes] = await Promise.all([
      fetchAllPages<any>((from, to) => {
        let q = supabase
          .from('students')
          .select('id,roll_no,name,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter')
          .order('roll_no')
          .order('id')
          .range(from, to);
        if (assignedBranchIds.length === 1 && assignedBranchNames.length <= 1) {
          q = q.eq('branch_id', assignedBranchIds[0]);
        } else if (assignedBranchIds.length > 0) {
          q = q.in('branch_id', assignedBranchIds);
        } else if (ctx.department && ctx.academicLevel) {
          q = q.ilike('branch', ctx.department).eq('academic_level', ctx.academicLevel);
        } else {
          q = q.eq('id', '00000000-0000-0000-0000-000000000000');
        }
        return q;
      }),
      supabase.rpc('get_faculty_defaulter_tally'),
      supabase
        .from('defaulter_activities')
        .select('id,activity_title,description,due_date,status,created_at,student:student_id(roll_no,name,year,branch,semester,class_name)')
        .eq('faculty_id', ctx.facultyId)
        .order('created_at', { ascending: false }),
      fetchSemestersSafe(),
      fetchCampusSettingsSafe(),
    ]);

    if (studRes.error || actRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(studRes.error || actRes.error, 'Failed to load defaulters.'));
    } else {
      const thresh = settingsRes.attendanceThreshold;
      const tallyMap = new Map<string, { present: number; total: number }>();
      if (tallyRpcRes.error && !isMissingRpcError(tallyRpcRes.error, 'get_faculty_defaulter_tally')) {
        setError(sanitizeErrorMessage(tallyRpcRes.error, 'Unable to load attendance tally. Showing stored student percentages.'));
      }
      if (!tallyRpcRes.error && Array.isArray(tallyRpcRes.data)) {
        tallyRpcRes.data.forEach((r: any) => {
          if (r?.student_id) {
            tallyMap.set(String(r.student_id), {
              present: Number(r.present_count ?? 0),
              total: Number(r.total_count ?? 0),
            });
          }
        });
      } else if (isMissingRpcError(tallyRpcRes.error, 'get_faculty_defaulter_tally')) {
        const sessRes = await supabase
          .from('theory_attendance_sessions')
          .select('id')
          .eq('faculty_id', ctx.facultyId);
        const sessIds = (sessRes.data ?? []).map((s: any) => s.id);
        const recRes = sessIds.length > 0
          ? await fetchByIdsChunked<{ student_id: string; status: string }>(
            sessIds,
            (ids, from, to) =>
              supabase
                .from('theory_attendance_records')
                .select('student_id,status')
                .in('session_id', ids)
                .range(from, to)
          )
          : { data: [], error: null };

        (recRes.data ?? []).forEach((r) => {
          const cur = tallyMap.get(r.student_id) ?? { present: 0, total: 0 };
          cur.total += 1;
          if (r.status === 'PRESENT') cur.present += 1;
          tallyMap.set(r.student_id, cur);
        });
      }

      const list = (studRes.data ?? [])
        .map((st: any) => {
          const stat = tallyMap.get(st.id);
          if (stat && stat.total > 0) {
            const pct = Number(((stat.present / stat.total) * 100).toFixed(1));
            return { ...st, attendance_percentage: pct, is_defaulter: pct < thresh || Boolean(st.is_defaulter) };
          }
          return st;
        })
        .filter((st: any) => st.is_defaulter || Number(st.attendance_percentage ?? 100) < thresh)
        .sort(
          (a: any, b: any) =>
            String(a.class_name ?? '').localeCompare(String(b.class_name ?? ''), undefined, { numeric: true, sensitivity: 'base' }) ||
            String(a.roll_no ?? '').localeCompare(String(b.roll_no ?? ''), undefined, { numeric: true, sensitivity: 'base' })
        );

      setDefaulters(list);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
      if (list.length > 0) {
        setStudentId((prev) => (list.some((x: any) => x.id === prev) ? prev : list[0].id));
      }
      setActivities(actRes.data ?? []);
    }
    setLoading(false);
  }, [user?.email]);

  useEffect(() => {
    if (role === 'FACULTY') loadData();
  }, [role, loadData]);

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSuccess(null);
    if (!facultyId || !studentId) {
      setError('Please select a defaulter student.');
      return;
    }

    setSaving(true);
    const { error: insErr } = await supabase.from('defaulter_activities').insert({
      faculty_id: facultyId,
      student_id: studentId,
      activity_title: activityTitle.trim(),
      description: description.trim() || null,
      due_date: dueDate || null,
    });
    setSaving(false);

    if (insErr) {
      setError(sanitizeErrorMessage(insErr, 'Failed to assign remedial activity.'));
      return;
    }

    setSuccess('Remedial activity assigned.');
    setActivityTitle('');
    setDescription('');
    setDueDate('');
    loadData();
  };

  const toggleStatus = async (id: string, current: string) => {
    setError(null);
    setSuccess(null);
    const next = current === 'ASSIGNED' ? 'COMPLETED' : 'ASSIGNED';
    setTogglingId(id);
    const { error: updErr } = await supabase
      .from('defaulter_activities')
      .update({ status: next })
      .eq('id', id);
    setTogglingId(null);
    if (updErr) setError(sanitizeErrorMessage(updErr, 'Failed to update status.'));
    else {
      setSuccess(`Marked activity as ${next.toLowerCase()}.`);
      loadData();
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: delErr } = await supabase.from('defaulter_activities').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete assigned activity.'));
      return;
    }
    setDeleteTarget(null);
    setSuccess('Assigned activity deleted.');
    loadData();
  };

  const filteredDefaulters = useMemo(
    () =>
      defaulters.filter(
        (s) =>
          matchesYearFilter(s.year, yearFilter) &&
          matchesSemesterFilter(s.semester, semesterFilter)
      ),
    [defaulters, yearFilter, semesterFilter]
  );

  const filteredActivities = useMemo(
    () =>
      activities.filter(
        (a) =>
          matchesYearFilter(a.student?.year, yearFilter) &&
          matchesSemesterFilter(a.student?.semester, semesterFilter)
      ),
    [activities, yearFilter, semesterFilter]
  );

  const downloadActivityReport = () => {
    setError(null);
    void downloadTableExcel({
      title: 'Defaulter Remedial Activity Report',
      columns: ['Roll No', 'Student', 'Semester', 'Class', 'Activity', 'Description', 'Due Date', 'Status'],
      rows: filteredActivities.map((a) => [
        a.student?.roll_no ?? '',
        a.student?.name ?? '',
        formatSemesterLabel(a.student?.semester, semesters),
        `${a.student?.year ?? ''} ${a.student?.branch ?? ''} ${a.student?.class_name ?? ''}`.trim(),
        a.activity_title ?? '',
        a.description ?? '',
        a.due_date ?? '',
        a.status ?? '',
      ]),
      filename: 'defaulter_activity_report',
      sheetName: 'Defaulter Activities',
    }).catch((err) => setError(sanitizeErrorMessage(err, 'Failed to export defaulter activity report.')));
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Defaulter Management"
        subtitle="Assign remedial activities to defaulter students and track completion."
        badge={<span className="badge-rose tabular-nums">{defaulters.length} defaulters</span>}
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {/* Assign Activity */}
      <form onSubmit={handleAssign} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Assign Remedial Activity</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="defaulter-student" className="form-label">Defaulter Student *</label>
            <select
              id="defaulter-student"
              required
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              className="w-full"
            >
              <option value="">Select Defaulter Student</option>
              {defaulters.map((s) => (
                <option key={s.id} value={s.id}>
                  {`${s.roll_no} - ${s.name} (${s.attendance_percentage}%)`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="defaulter-title" className="form-label">Activity Title *</label>
            <input
              id="defaulter-title"
              required
              placeholder="e.g. Solve Question Bank Units 1-3"
              value={activityTitle}
              onChange={(e) => setActivityTitle(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="defaulter-due" className="form-label">Due Date</label>
            <input
              id="defaulter-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="defaulter-desc" className="form-label">Description</label>
            <input
              id="defaulter-desc"
              placeholder="Remedial task notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={saving || defaulters.length === 0} className="btn-fintech disabled:opacity-50">
            {saving ? 'Assigning...' : 'Assign Activity to Defaulter'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div className="space-y-6">
          <div className="no-print card-fintech flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3 flex-1 min-w-0">
              <div className="w-full sm:w-56">
                <label htmlFor="defaulter-year-filter" className="form-label">Filter by Academic Year</label>
                <AcademicYearSelect
                  id="defaulter-year-filter"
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
                  existingValues={defaulters.map((s) => s.year)}
                />
              </div>
              <div className="w-full sm:w-64">
                <label htmlFor="defaulter-sem-filter" className="form-label">Filter by Semester</label>
                <SemesterSelect
                  id="defaulter-sem-filter"
                  mode="filter"
                  value={semesterFilter}
                  onChange={setSemesterFilter}
                  semesters={semesters}
                  academicYear={yearFilter}
                  academicLevel={facultyLevel}
                  existingValues={defaulters.filter((s) => matchesYearFilter(s.year, yearFilter)).map((s) => s.semester)}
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

          <div>
            <h2 className="section-title mb-3">Defaulter Students ({filteredDefaulters.length})</h2>
            {filteredDefaulters.length === 0 ? (
              <EmptyState
                icon={CheckCircle2}
                title="No defaulter students"
                message={
                  yearFilter || semesterFilter
                    ? 'No defaulter students found for the selected academic year and semester.'
                    : 'All students meet attendance requirements right now.'
                }
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Defaulter students" tabIndex={0}>
                <table className="min-w-[560px]">
                  <caption className="sr-only">Students with low attendance</caption>
                  <thead>
                    <tr>
                      <th scope="col">Roll No</th>
                      <th scope="col">Name</th>
                      <th scope="col">Class</th>
                      <th scope="col">Attendance %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDefaulters.map((s) => (
                      <tr key={s.id}>
                        <td className="font-semibold text-[#7038A5] dark:text-[#D6B6F5] tabular-nums">{s.roll_no}</td>
                        <td className="font-semibold text-[#160D24] dark:text-[#F8F4FF]">{s.name}</td>
                        <td className="text-[#524666] dark:text-[#C8B6E2]">{`${s.year} ${s.branch} ${formatSemesterLabel(s.semester, semesters, 'short')} ${s.class_name}`}</td>
                        <td>
                          <span className="badge-rose tabular-nums">
                            {s.attendance_percentage}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">Assigned Defaulter Activities ({filteredActivities.length})</h2>
              <div className="no-print flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={downloadActivityReport}
                  className="btn-fintech text-xs sm:text-sm"
                >
                  Download Activity Report
                </button>
                <PdfPrintButtons
                  title="Defaulter Activity Report"
                  academicLevel={facultyLevel}
                  department={facultyDepartment}
                  academicYear={yearFilter || null}
                  semester={semesterFilter || null}
                  subtitle={semesterFilter ? formatSemesterLabel(semesterFilter, semesters) : undefined}
                  columns={['Roll No', 'Student', 'Activity', 'Due Date', 'Status']}
                  rows={filteredActivities.map((a) => [
                    a.student?.roll_no ?? '-',
                    a.student?.name ?? '-',
                    a.activity_title,
                    a.due_date ?? '-',
                    a.status,
                  ])}
                  filename="defaulter_activity_report"
                />
              </div>
            </div>
            {filteredActivities.length === 0 ? (
              <EmptyState
                icon={AlertTriangle}
                title="No remedial activities found"
                message={
                  yearFilter || semesterFilter
                    ? 'No remedial activities match the selected academic year and semester filter.'
                    : 'Assign remedial tasks above to help low-attendance students recover.'
                }
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Assigned defaulter activities" tabIndex={0}>
                <table className="min-w-[680px]">
                  <caption className="sr-only">Assigned remedial activities for defaulters</caption>
                  <thead>
                    <tr>
                      <th scope="col">Student</th>
                      <th scope="col">Activity</th>
                      <th scope="col">Due Date</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="no-print text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredActivities.map((a) => (
                      <tr key={a.id}>
                        <td className="font-semibold text-[#160D24] dark:text-[#F8F4FF]">
                          <div>{`${a.student?.roll_no ?? ''} ${a.student?.name ?? '-'}`}</div>
                          {(a.student?.year || a.student?.semester || a.student?.class_name) && (
                            <div className="text-xs font-normal text-[#6E6282] dark:text-[#9B86B8]">
                              {[
                                a.student?.year,
                                a.student?.branch,
                                a.student?.semester ? formatSemesterLabel(a.student.semester, semesters, 'short') : null,
                                a.student?.class_name,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="font-semibold text-[#7038A5] dark:text-[#D6B6F5]">{a.activity_title}</td>
                        <td className="text-[#524666] dark:text-[#C8B6E2] tabular-nums">{a.due_date ?? '-'}</td>
                        <td>
                          <span className={a.status === 'COMPLETED' ? 'badge-green' : 'badge-amber'}>
                            {a.status}
                          </span>
                        </td>
                        <td className="no-print whitespace-nowrap text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              disabled={togglingId === a.id}
                              onClick={() => toggleStatus(a.id, a.status)}
                              className="btn-inline-action text-[#7038A5] hover:bg-[#F3E8FF] disabled:opacity-50 dark:text-[#D6B6F5] dark:hover:bg-[#2A1F44]"
                            >
                              Toggle Status
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(a);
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
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Assigned Activity"
        message={`Are you sure you want to delete "${deleteTarget?.activity_title ?? ''}"?`}
        confirmLabel="Delete Activity"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default FacultyDefaultersPage;
