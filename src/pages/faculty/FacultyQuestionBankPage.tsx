// src/pages/faculty/FacultyQuestionBankPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileQuestion } from 'lucide-react';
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
import { getUnsupportedPreviewMessage } from '../../lib/filePreviewHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { formatSubjectOptionLabel } from '../../lib/subjectHelpers';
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
import ModalDialog from '../../components/ui/ModalDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const FacultyQuestionBankPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [allocations, setAllocations] = useState<FacultyAllocation[]>([]);
  const [selectedAllocId, setSelectedAllocId] = useState('');
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [questionBanks, setQuestionBanks] = useState<any[]>([]);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<{ title: string; message: string } | null>(null);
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

    const [qbRes, semRes] = await Promise.all([
      supabase
        .from('question_banks')
        .select('id,title,description,subject_name,year,branch,semester,class_name,academic_level,file_url,is_published,created_at')
        .eq('faculty_id', ctx.facultyId)
        .order('created_at', { ascending: false }),
      fetchSemestersSafe(),
    ]);

    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    if (qbRes.error || semRes.error) {
      setError(
        semRes.error || sanitizeErrorMessage(qbRes.error, 'Failed to load question banks.')
      );
    } else {
      setQuestionBanks(qbRes.data ?? []);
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

    const cleanTitle = sanitizeText(title, 150);
    if (!cleanTitle) {
      setError('Question Bank title is required.');
      return;
    }
    if (!file) {
      setError('Please attach a question paper or document.');
      return;
    }
    if (!alloc.branch_id || !alloc.academic_level) {
      setError('Selected class allocation is missing branch or academic level metadata. Contact your HOD or Admin.');
      return;
    }

    const comboCheck = validateYearSemesterCombination(alloc.year, alloc.semester, semesters, {
      academicLevel: alloc.academic_level ?? facultyLevel,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(
        comboCheck.error ||
          'Selected class allocation does not have a valid Academic Year and Semester.'
      );
      return;
    }

    setSaving(true);
    let uploadedFileUrl: string | null = null;
    try {
      uploadedFileUrl = await uploadToStorage('question-banks', file);
      const { error: insErr } = await supabase.from('question_banks').insert({
        faculty_id: facultyId,
        subject_id: alloc.subject_id ?? null,
        title: cleanTitle,
        description: sanitizeText(description, 2000) || null,
        subject_name: alloc.subject_name,
        year: comboCheck.year,
        branch: alloc.branch,
        branch_id: alloc.branch_id,
        academic_level: alloc.academic_level,
        semester: comboCheck.semester,
        class_name: alloc.class_name,
        file_url: uploadedFileUrl,
        is_published: true,
      });
      if (insErr) throw insErr;
      uploadedFileUrl = null;

      setSuccess('Question Bank published successfully.');
      setTitle('');
      setDescription('');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadData();
    } catch (err: any) {
      if (uploadedFileUrl) {
        await supabase.storage
          .from('e-institute-files')
          .remove([uploadedFileUrl])
          .catch(() => {});
      }
      setError(sanitizeErrorMessage(err, 'Failed to publish Question Bank.'));
    } finally {
      setSaving(false);
    }
  };

  const handleViewFile = (item: { id: string; title?: string; file_url: string }) => {
    setError(null);
    const unsupportedMessage = getUnsupportedPreviewMessage(item.file_url);
    if (unsupportedMessage) {
      setPreviewNotice({
        title: item.title || 'Question Bank File',
        message: unsupportedMessage,
      });
      return;
    }
    setBusyFileKey(`qb-view:${item.id}`);
    void openStorageFile(item.file_url, { mode: 'view' })
      .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open file.')))
      .finally(() => setBusyFileKey(null));
  };

  const confirmDelete = async () => {
    if (deleting || !deleteTarget || !facultyId) return;
    setDeleting(true);
    setDeleteError(null);
    const fileToRemove = deleteTarget.file_url;
    const { error: delErr } = await supabase
      .from('question_banks')
      .delete()
      .eq('id', deleteTarget.id)
      .eq('faculty_id', facultyId);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete Question Bank.'));
      return;
    }
    let storageWarn: string | null = null;
    if (fileToRemove && !String(fileToRemove).startsWith('http')) {
      const { error: rmErr } = await supabase.storage
        .from('e-institute-files')
        .remove([fileToRemove]);
      if (rmErr) {
        storageWarn = 'Question Bank deleted, but storage file cleanup reported an error.';
      }
    }
    setDeleteTarget(null);
    setSuccess(storageWarn || 'Question Bank deleted.');
    loadData();
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Question Bank"
        subtitle="Upload and publish question banks for your classes."
        badge={<span className="badge-amethyst tabular-nums">{questionBanks.length} question banks</span>}
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleCreate} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Upload Question Bank</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="faculty-qb-alloc" className="form-label">Subject / Class *</label>
            <select
              id="faculty-qb-alloc"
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
            <label htmlFor="faculty-qb-title" className="form-label">Question Bank Title *</label>
            <input
              id="faculty-qb-title"
              required
              maxLength={150}
              placeholder="e.g. Unit 1-3 Important Questions"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="faculty-qb-file" className="form-label">Question Paper / Document *</label>
            <input
              ref={fileInputRef}
              id="faculty-qb-file"
              type="file"
              required
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="w-full"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="faculty-qb-desc" className="form-label">Description</label>
            <textarea
              id="faculty-qb-desc"
              maxLength={2000}
              placeholder="Optional instructions or syllabus coverage..."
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
            {saving ? 'Publishing...' : 'Save & Publish'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div>
          <h2 className="section-title mb-3">Published Question Banks ({questionBanks.length})</h2>
          {questionBanks.length === 0 ? (
            <EmptyState
              icon={FileQuestion}
              title="No question banks uploaded"
              message="Upload a question bank above for one of your allocated subjects."
              compact
            />
          ) : (
            <div className="table-shell" role="region" aria-label="Published question banks" tabIndex={0}>
              <table className="min-w-[680px]">
                <caption className="sr-only">Faculty uploaded question banks</caption>
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Subject / Class</th>
                    <th scope="col">Published</th>
                    <th scope="col">File</th>
                    <th scope="col" className="no-print text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {questionBanks.map((qb) => (
                    <tr key={qb.id}>
                      <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{qb.title}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">
                        {`${qb.subject_name} (${qb.academic_level ? `${qb.academic_level === 'DEGREE' ? 'Deg' : 'Dip'} · ` : ''}${qb.year} ${qb.branch} ${formatSemesterLabel(qb.semester, semesters, 'short')} ${qb.class_name})`}
                      </td>
                      <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                        {qb.created_at ? new Date(qb.created_at).toLocaleDateString() : '-'}
                      </td>
                      <td>
                        {qb.file_url ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busyFileKey !== null}
                              onClick={() => handleViewFile(qb)}
                              className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                            >
                              {busyFileKey === `qb-view:${qb.id}` ? 'Opening...' : 'View'}
                            </button>
                            <button
                              type="button"
                              disabled={busyFileKey !== null}
                              onClick={() => {
                                setError(null);
                                setBusyFileKey(`qb-dl:${qb.id}`);
                                void downloadStorageFile(qb.file_url)
                                  .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download file.')))
                                  .finally(() => setBusyFileKey(null));
                              }}
                              className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                            >
                              {busyFileKey === `qb-dl:${qb.id}` ? 'Downloading...' : 'Download'}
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
                            setDeleteTarget(qb);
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

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Question Bank"
        message={`Are you sure you want to delete "${deleteTarget?.title ?? ''}"?`}
        confirmLabel="Delete Question Bank"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default FacultyQuestionBankPage;
