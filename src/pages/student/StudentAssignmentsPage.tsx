// src/pages/student/StudentAssignmentsPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, FileText } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import { getCurrentStudentProfile, StudentProfile } from '../../lib/studentHelpers';
import { downloadStorageFile, openStorageFile, uploadToStorage } from '../../lib/facultyHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import ModalDialog from '../../components/ui/ModalDialog';

const PREVIEWABLE_EXTENSIONS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'txt']);

export const getAssignmentFileExtension = (pathOrUrl: string): string => {
  const cleaned = String(pathOrUrl ?? '').trim().split('?')[0].split('#')[0];
  let segment = cleaned.split('/').pop() ?? '';
  try {
    segment = decodeURIComponent(segment);
  } catch {
    // Keep raw segment if percent-encoding is malformed
  }
  const dotIndex = segment.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === segment.length - 1) return '';
  return segment.slice(dotIndex + 1).toLowerCase();
};

export const getUnsupportedPreviewMessage = (pathOrUrl: string): string | null => {
  const ext = getAssignmentFileExtension(pathOrUrl);
  if (ext && PREVIEWABLE_EXTENSIONS.has(ext)) return null;
  const label = ext ? `.${ext.toUpperCase()} files` : 'this file format';
  return `Preview is not available for ${label} in the browser. Click "Download" to open the original file.`;
};

const StudentAssignmentsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const submitLockRef = useRef(false);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [notesList, setNotesList] = useState<any[]>([]);
  const [submissionsMap, setSubmissionsMap] = useState<Record<string, any>>({});

  const [activeAssignmentId, setActiveAssignmentId] = useState<string | null>(null);
  const [notesText, setNotesText] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<{ title: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getCurrentStudentProfile(user?.email, user?.id);
    if (res.error || !res.student) {
      setError(sanitizeErrorMessage(res.error, 'Student profile not found.'));
      setLoading(false);
      return;
    }

    setStudent(res.student);

    const [asgRes, subRes, notesRes] = await Promise.all([
      (() => {
        let q = supabase
          .from('assignments')
          .select('id,title,description,subject_name,due_date,file_url')
          .eq('year', res.student.year)
          .eq('branch', res.student.branch)
          .eq('semester', res.student.semester)
          .eq('class_name', res.student.class_name)
          .order('created_at', { ascending: false });
        if (res.student.branch_id) {
          q = q.eq('branch_id', res.student.branch_id);
        } else if (res.student.academic_level) {
          q = q.eq('academic_level', res.student.academic_level);
        }
        return q;
      })(),
      supabase
        .from('assignment_submissions')
        .select('id,assignment_id,file_url,notes,submitted_at')
        .eq('student_id', res.student.id),
      (() => {
        let q = supabase
          .from('notes')
          .select('id,title,description,subject_name,file_url,created_at')
          .eq('year', res.student.year)
          .eq('branch', res.student.branch)
          .eq('semester', res.student.semester)
          .eq('class_name', res.student.class_name)
          .order('created_at', { ascending: false });
        if (res.student.branch_id) {
          q = q.eq('branch_id', res.student.branch_id);
        } else if (res.student.academic_level) {
          q = q.eq('academic_level', res.student.academic_level);
        }
        return q;
      })(),
    ]);

    if (asgRes.error || subRes.error || notesRes.error) {
      setError(sanitizeErrorMessage(asgRes.error || subRes.error || notesRes.error, 'Failed to load assignments.'));
    } else {
      setAssignments(asgRes.data ?? []);
      setNotesList(notesRes.data ?? []);
      const sMap: Record<string, any> = {};
      (subRes.data ?? []).forEach((s) => { sMap[s.assignment_id] = s; });
      setSubmissionsMap(sMap);
    }
    setLoading(false);
  }, [user?.email, user?.id]);

  useEffect(() => {
    if (role === 'STUDENT') loadData();
  }, [role, loadData]);

  const openAssignmentForm = (assignmentId: string | null) => {
    setActiveAssignmentId(assignmentId);
    setNotesText('');
    setFile(null);
    setError(null);
  };

  const handleViewStorageItem = (key: string, title: string, fileUrl: string, fallbackErr: string) => {
    setError(null);
    const unsupportedMessage = getUnsupportedPreviewMessage(fileUrl);
    if (unsupportedMessage) {
      setPreviewNotice({ title, message: unsupportedMessage });
      return;
    }
    setBusyFileKey(key);
    void openStorageFile(fileUrl, { mode: 'view' })
      .catch((err) => setError(sanitizeErrorMessage(err, fallbackErr)))
      .finally(() => setBusyFileKey(null));
  };

  const handleViewAssignment = (assignment: { id: string; title?: string; file_url: string }) => {
    setError(null);
    const unsupportedMessage = getUnsupportedPreviewMessage(assignment.file_url);
    if (unsupportedMessage) {
      setPreviewNotice({
        title: assignment.title || 'Assignment File',
        message: unsupportedMessage,
      });
      return;
    }
    setBusyFileKey(`asg-view:${assignment.id}`);
    void openStorageFile(assignment.file_url, { mode: 'view' })
      .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open assignment file.')))
      .finally(() => setBusyFileKey(null));
  };

  const handleSubmitAssignment = async (e: React.FormEvent, assignmentId: string) => {
    e.preventDefault();
    if (!student || submitLockRef.current || submitting) return;
    setError(null);
    setSuccess(null);

    if (submissionsMap[assignmentId]) {
      setError('You have already submitted this assignment.');
      return;
    }
    if (!file && !notesText.trim()) {
      setError('Please attach a file or enter submission notes.');
      return;
    }

    const ok = await confirm({
      title: 'Submit Assignment',
      message: 'Submit this assignment now? Submissions cannot be replaced after sending.',
      confirmLabel: 'Submit',
      variant: 'primary',
    });
    if (!ok) return;

    submitLockRef.current = true;
    setSubmitting(true);
    let uploadedFileUrl: string | null = null;
    try {
      uploadedFileUrl = file ? await uploadToStorage('assignment-submissions', file) : null;
      const { error: insErr } = await supabase.from('assignment_submissions').insert({
        assignment_id: assignmentId,
        student_id: student.id,
        file_url: uploadedFileUrl,
        notes: sanitizeText(notesText, 2000) || null,
      });
      if (insErr) throw insErr;
      uploadedFileUrl = null;

      setSuccess('Assignment submitted successfully.');
      setActiveAssignmentId(null);
      setNotesText('');
      setFile(null);
      await loadData();
    } catch (err: any) {
      if (uploadedFileUrl) {
        await supabase.storage.from('e-institute-files').remove([uploadedFileUrl]).catch(() => { });
      }
      setError(sanitizeErrorMessage(err, 'Failed to submit assignment.'));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  if (role !== 'STUDENT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Assignments & Study Notes"
        subtitle="Submit pending assignments and download course study notes."
        badge={<span className="badge-amethyst tabular-nums">{assignments.length} assignments</span>}
        backTo="/student"
        backLabel="Back to Dashboard"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div className="space-y-6">
          {/* Assignments */}
          <div className="space-y-3">
            <h2 className="section-title">Assignments ({assignments.length})</h2>
            {assignments.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No assignments available"
                message="Assignments posted for your class will appear here."
                compact
              />
            ) : (
              assignments.map((a) => {
                const sub = submissionsMap[a.id];
                const isOpen = activeAssignmentId === a.id;
                return (
                  <div key={a.id} className="card-fintech space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{a.title}</div>
                        <div className="text-xs text-[#475569] dark:text-[#B8C7E8] mt-0.5">
                          {`${a.subject_name}${a.due_date ? ` · Due: ${a.due_date}` : ''}`}
                        </div>
                        {a.description && <p className="mt-1.5 text-sm text-[#475569] dark:text-[#B8C7E8]">{a.description}</p>}
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        {a.file_url && (
                          <div className="no-print inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyFileKey !== null}
                              onClick={() => handleViewAssignment(a)}
                              className="btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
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
                                  .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download assignment brief.')))
                                  .finally(() => setBusyFileKey(null));
                              }}
                              className="btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                            >
                              {busyFileKey === `asg-dl:${a.id}` ? 'Downloading...' : 'Download'}
                            </button>
                          </div>
                        )}
                        {sub?.file_url && (
                          <button
                            type="button"
                            disabled={busyFileKey !== null}
                            onClick={() =>
                              handleViewStorageItem(
                                `sub-view:${sub.id}`,
                                `${a.title || 'Assignment'} — My Submission`,
                                sub.file_url,
                                'Unable to open your submission.'
                              )
                            }
                            className="no-print btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                          >
                            {busyFileKey === `sub-view:${sub.id}` ? 'Opening...' : 'View My File'}
                          </button>
                        )}
                        <span className={sub ? 'badge-green' : 'badge-amber'}>
                          {sub ? `Submitted (${new Date(sub.submitted_at).toLocaleDateString()})` : 'Pending'}
                        </span>
                      </div>
                    </div>

                    {!sub && (
                      <div className="no-print">
                        {!isOpen ? (
                          <button
                            type="button"
                            onClick={() => openAssignmentForm(a.id)}
                            className="btn-fintech text-xs sm:text-sm"
                          >
                            Submit Assignment
                          </button>
                        ) : (
                          <form onSubmit={(e) => handleSubmitAssignment(e, a.id)} className="space-y-3 border-t border-[#CBD5E1] dark:border-[#1E3A8A] pt-3">
                            <div>
                              <label htmlFor={`stu-asg-notes-${a.id}`} className="form-label">Submission Notes</label>
                              <textarea
                                id={`stu-asg-notes-${a.id}`}
                                maxLength={2000}
                                placeholder="Add optional notes or links..."
                                value={notesText}
                                onChange={(e) => setNotesText(e.target.value)}
                                className="w-full"
                                rows={2}
                              />
                            </div>
                            <div>
                              <label htmlFor={`stu-asg-file-${a.id}`} className="form-label">Submission File</label>
                              <input
                                id={`stu-asg-file-${a.id}`}
                                type="file"
                                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                                className="block w-full"
                              />
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="submit"
                                disabled={submitting}
                                className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
                              >
                                {submitting ? 'Submitting...' : 'Submit'}
                              </button>
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => openAssignmentForm(null)}
                                className="btn-fintech-secondary text-xs sm:text-sm disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Study Notes */}
          <div className="space-y-3">
            <h2 className="section-title">Study Notes ({notesList.length})</h2>
            {notesList.length === 0 ? (
              <EmptyState
                icon={BookOpen}
                title="No study notes yet"
                message="Course study notes uploaded by faculty will appear here."
                compact
              />
            ) : (
              <div className="table-shell" role="region" aria-label="Course study notes" tabIndex={0}>
                <table className="min-w-[540px]">
                  <caption className="sr-only">Course study notes</caption>
                  <thead>
                    <tr>
                      <th scope="col">Title</th>
                      <th scope="col">Subject</th>
                      <th scope="col">Description</th>
                      <th scope="col" className="no-print text-right">File</th>
                    </tr>
                  </thead>
                  <tbody>
                    {notesList.map((n) => (
                      <tr key={n.id}>
                        <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{n.title}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{n.subject_name}</td>
                        <td className="text-[#475569] dark:text-[#B8C7E8]">{n.description ?? '-'}</td>
                        <td className="no-print text-right">
                          {n.file_url ? (
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() =>
                                  handleViewStorageItem(
                                    `note-view:${n.id}`,
                                    n.title || 'Study Note',
                                    n.file_url,
                                    'Unable to open file.'
                                  )
                                }
                                className="btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                              >
                                {busyFileKey === `note-view:${n.id}` ? 'Opening...' : 'View'}
                              </button>
                              <button
                                type="button"
                                disabled={busyFileKey !== null}
                                onClick={() => {
                                  setError(null);
                                  setBusyFileKey(`note-dl:${n.id}`);
                                  void downloadStorageFile(n.file_url)
                                    .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download file.')))
                                    .finally(() => setBusyFileKey(null));
                                }}
                                className="btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                              >
                                {busyFileKey === `note-dl:${n.id}` ? 'Downloading...' : 'Download'}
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

      <ModalDialog
        open={Boolean(previewNotice)}
        onClose={() => setPreviewNotice(null)}
        title="Preview Unavailable"
        subtitle={previewNotice?.title}
        maxWidthClass="max-w-md"
      >
        <p className="text-sm text-[#475569] dark:text-[#B8C7E8]">
          {previewNotice?.message}
        </p>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setPreviewNotice(null)}
            className="btn-fintech-secondary text-xs sm:text-sm"
          >
            Close
          </button>
        </div>
      </ModalDialog>
    </div>
  );
};

export default StudentAssignmentsPage;
