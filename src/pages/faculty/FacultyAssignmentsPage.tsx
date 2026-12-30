// src/pages/faculty/FacultyAssignmentsPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  downloadStorageFile,
  FacultyAllocation,
  getCurrentFacultyContext,
  openStorageFile,
  uploadToStorage,
} from '../../lib/facultyHelpers';
import { AcademicLevel } from '../../lib/adminHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { mutateWithOptionalScope } from '../../lib/hodHelpers';
import { formatSubjectOptionLabel, mutateWithOptionalFields } from '../../lib/subjectHelpers';
import { SemesterMigrationNotice } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const FacultyAssignmentsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [allocations, setAllocations] = useState<FacultyAllocation[]>([]);
  const [selectedAllocId, setSelectedAllocId] = useState('');
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [submissions, setSubmissions] = useState<any[]>([]);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

    setFacultyId(ctx.facultyId);
    setFacultyLevel(ctx.academicLevel);
    setAllocations(ctx.allocations);
    if (ctx.allocations.length > 0) {
      setSelectedAllocId((prev) => prev || ctx.allocations[0].id);
    }

    const [asgRes, subRes, semRes] = await Promise.all([
      supabase
        .from('assignments')
        .select('id,title,description,subject_name,year,branch,semester,class_name,due_date,file_url')
        .eq('faculty_id', ctx.facultyId)
        .order('created_at', { ascending: false }),
      supabase
        .from('assignment_submissions')
        .select('id,file_url,notes,submitted_at,assignment:assignment_id(title),student:student_id(roll_no,name)')
        .order('submitted_at', { ascending: false }),
      fetchSemestersSafe(),
    ]);

    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    if (asgRes.error || subRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(asgRes.error || subRes.error, 'Failed to load assignments.'));
    } else {
      setAssignments(asgRes.data ?? []);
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

    setSaving(true);
    let uploadedFileUrl: string | null = null;
    try {
      const cleanTitle = sanitizeText(title, 150);
      if (!cleanTitle) {
        setError('Assignment title is required.');
        setSaving(false);
        return;
      }
      const comboCheck = validateYearSemesterCombination(alloc.year, alloc.semester, semesters, {
        academicLevel: alloc.academic_level ?? facultyLevel,
      });
      if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
        setError(comboCheck.error || 'Selected class allocation does not have a valid Academic Year and Semester.');
        setSaving(false);
        return;
      }
      uploadedFileUrl = file ? await uploadToStorage('assignments', file) : null;
      const { error: insErr } = await mutateWithOptionalScope(
        {
          faculty_id: facultyId,
          title: cleanTitle,
          description: sanitizeText(description, 2000) || null,
          subject_name: alloc.subject_name,
          year: comboCheck.year,
          branch: alloc.branch,
          semester: comboCheck.semester,
          class_name: alloc.class_name,
          due_date: dueDate || null,
          file_url: uploadedFileUrl,
        },
        { branchId: alloc.branch_id, academicLevel: alloc.academic_level },
        async (payload) =>
          await mutateWithOptionalFields(
            payload,
            { subject_id: alloc.subject_id ?? null },
            async (withSubPayload) => await supabase.from('assignments').insert(withSubPayload)
          )
      );
      if (insErr) throw insErr;
      uploadedFileUrl = null;

      setSuccess('Assignment created successfully.');
      setTitle('');
      setDescription('');
      setDueDate('');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadData();
    } catch (err: any) {
      if (uploadedFileUrl) {
        await supabase.storage.from('e-institute-files').remove([uploadedFileUrl]).catch(() => { });
      }
      setError(sanitizeErrorMessage(err, 'Failed to create assignment.'));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (deleting || !deleteTarget || !facultyId) return;
    setDeleting(true);
    setDeleteError(null);
    const fileToRemove = deleteTarget.file_url;
    const { error: delErr } = await supabase
      .from('assignments')
      .delete()
      .eq('id', deleteTarget.id)
      .eq('faculty_id', facultyId);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete assignment.'));
      return;
    }
    let storageWarn: string | null = null;
    if (fileToRemove && !String(fileToRemove).startsWith('http')) {
      const { error: rmErr } = await supabase.storage.from('e-institute-files').remove([fileToRemove]);
      if (rmErr) storageWarn = 'Assignment deleted, but storage file cleanup reported an error.';
    }
    setDeleteTarget(null);
    setSuccess(storageWarn || 'Assignment deleted.');
    loadData();
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Assignments & Submissions"
        subtitle="Publish assignments and review student submissions."
        badge={<span className="badge-amethyst tabular-nums">{assignments.length} assignments</span>}
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleCreate} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Create Assignment</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="faculty-assign-alloc" className="form-label">Subject / Class *</label>
            <select
              id="faculty-assign-alloc"
              required
              value={selectedAllocId}
              onChange={(e) => setSelectedAllocId(e.target.value)}
              className="w-full"
            >
              <option value="">Select Assigned Subject / Class</option>
              {allocations.map((a) => (
                <option key={a.id} value={a.id}>
                  {formatSubjectOptionLabel(a.subject_name, a.subject_code, a.subject_type)} · {`${a.academic_level ? `[${a.academic_level === 'DEGREE' ? 'Deg' : 'Dip'}] ` : ''}${formatAcademicYearLabel(a.year, 'short')} ${a.branch} ${formatSemesterLabel(a.semester, semesters, 'short')} ${a.class_name}`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="faculty-assign-title" className="form-label">Assignment Title *</label>
            <input
              id="faculty-assign-title"
              required
              placeholder="e.g. Assignment 1: Trees & Graphs"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="faculty-assign-due" className="form-label">Due Date</label>
            <input
              id="faculty-assign-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="faculty-assign-file" className="form-label">Attachment (Optional)</label>
            <input
              ref={fileInputRef}
              id="faculty-assign-file"
              type="file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="w-full"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="faculty-assign-desc" className="form-label">Description</label>
            <textarea
              id="faculty-assign-desc"
              placeholder="Assignment instructions or details..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full"
              rows={2}
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="btn-fintech disabled:opacity-50"
          >
            {saving ? 'Uploading...' : 'Create Assignment'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div className="space-y-6">
          <div>
            <h2 className="section-title mb-3">Created Assignments ({assignments.length})</h2>
            {assignments.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No assignments created"
                message="Create an assignment above for one of your allocated subjects."
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Created assignments" tabIndex={0}>
                <table className="min-w-[680px]">
                  <caption className="sr-only">Faculty created assignments</caption>
                  <thead>
                    <tr>
                      <th scope="col">Title</th>
                      <th scope="col">Subject / Class</th>
                      <th scope="col">Due Date</th>
                      <th scope="col">File</th>
                      <th scope="col" className="no-print text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assignments.map((a) => (
                      <tr key={a.id}>
                        <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{a.title}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{`${a.subject_name} (${a.year} ${a.branch} ${a.class_name})`}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{a.due_date ?? '-'}</td>
                        <td>
                          {a.file_url ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`asg-view:${a.id}`);
                                  void openStorageFile(a.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                              >
                                {busyFileKey === `asg-view:${a.id}` ? 'Opening...' : 'View'}
                              </button>
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`asg-dl:${a.id}`);
                                  void downloadStorageFile(a.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                              >
                                {busyFileKey === `asg-dl:${a.id}` ? 'Downloading...' : 'Download'}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[#64748B] dark:text-[#8294BC]">-</span>
                          )}
                        </td>
                        <td className="no-print text-right">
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
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <h2 className="section-title mb-3">Student Submissions ({submissions.length})</h2>
            {submissions.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No submissions received"
                message="Student assignment submissions will appear here once submitted."
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Student submissions" tabIndex={0}>
                <table className="min-w-[680px]">
                  <caption className="sr-only">Student assignment submissions</caption>
                  <thead>
                    <tr>
                      <th scope="col">Assignment</th>
                      <th scope="col">Student</th>
                      <th scope="col">Notes</th>
                      <th scope="col">Submitted At</th>
                      <th scope="col" className="no-print text-right">File</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submissions.map((s) => (
                      <tr key={s.id}>
                        <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{s.assignment?.title ?? '-'}</td>
                        <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{`${s.student?.roll_no ?? ''} ${s.student?.name ?? '-'}`}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{s.notes ?? '-'}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">{new Date(s.submitted_at).toLocaleString()}</td>
                        <td className="no-print text-right">
                          {s.file_url ? (
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`sub-view:${s.id}`);
                                  void openStorageFile(s.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                              >
                                {busyFileKey === `sub-view:${s.id}` ? 'Opening...' : 'View File'}
                              </button>
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`sub-dl:${s.id}`);
                                  void downloadStorageFile(s.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                              >
                                {busyFileKey === `sub-dl:${s.id}` ? 'Downloading...' : 'Download'}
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
        title="Delete Assignment"
        message={`Are you sure you want to delete "${deleteTarget?.title ?? ''}"?`}
        confirmLabel="Delete Assignment"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default FacultyAssignmentsPage;
