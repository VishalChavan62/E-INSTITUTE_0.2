// src/pages/faculty/FacultyCourseFilesPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  downloadStorageFile,
  FacultyAllocation,
  getCurrentFacultyContext,
  openStorageFile,
  uploadToStorage,
} from '../../lib/facultyHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { formatSubjectOptionLabel } from '../../lib/subjectHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const FacultyCourseFilesPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [allocations, setAllocations] = useState<FacultyAllocation[]>([]);
  const [files, setFiles] = useState<any[]>([]);

  const [title, setTitle] = useState('');
  const [documentType, setDocumentType] = useState<'LAB_DOCUMENT' | 'TEACHING_PLAN' | 'OTHER'>('LAB_DOCUMENT');
  const [subjectName, setSubjectName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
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
    setAllocations(ctx.allocations);
    if (ctx.allocations.length > 0) {
      setSubjectName((prev) => prev || ctx.allocations[0].subject_name);
    }

    const { data, error: fetchErr } = await supabase
      .from('course_files')
      .select('id,title,document_type,subject_name,file_url,created_at')
      .eq('faculty_id', ctx.facultyId)
      .order('created_at', { ascending: false });

    if (fetchErr) setError(sanitizeErrorMessage(fetchErr, 'Failed to load course documents.'));
    else setFiles(data ?? []);
    setLoading(false);
  }, [user?.email]);

  useEffect(() => {
    if (role === 'FACULTY') loadData();
  }, [role, loadData]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!facultyId || !file || !subjectName) {
      setError('Title, subject, and file are required.');
      return;
    }

    setUploading(true);
    setError(null);
    setSuccess(null);
    let uploadedFileUrl: string | null = null;
    try {
      const cleanTitle = sanitizeText(title, 150);
      if (!cleanTitle) {
        setError('Document title is required.');
        setUploading(false);
        return;
      }
      uploadedFileUrl = await uploadToStorage('course-files', file);
      const { error: insErr } = await supabase.from('course_files').insert({
        faculty_id: facultyId,
        title: cleanTitle,
        document_type: documentType,
        subject_name: subjectName,
        file_url: uploadedFileUrl,
      });
      if (insErr) throw insErr;
      uploadedFileUrl = null;

      setSuccess('Course document uploaded successfully.');
      setTitle('');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadData();
    } catch (err: any) {
      if (uploadedFileUrl) {
        await supabase.storage.from('e-institute-files').remove([uploadedFileUrl]).catch(() => { });
      }
      setError(sanitizeErrorMessage(err, 'Failed to upload course file.'));
    } finally {
      setUploading(false);
    }
  };

  const confirmDelete = async () => {
    if (deleting || !deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const fileToRemove = deleteTarget.file_url;
    const { error: delErr } = await supabase.from('course_files').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (delErr) {
      setDeleteError(sanitizeErrorMessage(delErr, 'Failed to delete course document.'));
      return;
    }
    if (fileToRemove && !String(fileToRemove).startsWith('http')) {
      await supabase.storage.from('e-institute-files').remove([fileToRemove]).catch(() => { });
    }
    setDeleteTarget(null);
    setSuccess('Course document deleted.');
    loadData();
  };

  if (role !== 'FACULTY') return <p className="alert-error">Access denied.</p>;

  const uniqueSubjects = Array.from(
    allocations.reduce((map, a) => {
      if (!map.has(a.subject_name)) {
        map.set(
          a.subject_name,
          formatSubjectOptionLabel(a.subject_name, a.subject_code, a.subject_type)
        );
      }
      return map;
    }, new Map<string, string>()).entries()
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Course File Management"
        subtitle="Upload lab documents, teaching plans, and course files."
        badge={<span className="badge-amethyst tabular-nums">{files.length} files</span>}
        backTo="/faculty"
        backLabel="Back to Dashboard"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleUpload} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Upload Course Document</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="course-file-title" className="form-label">Document Title *</label>
            <input
              id="course-file-title"
              required
              placeholder="e.g. Lab Manual Unit 1-4"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="course-file-type" className="form-label">Document Type</label>
            <select
              id="course-file-type"
              value={documentType}
              onChange={(e) => setDocumentType(e.target.value as any)}
              className="w-full"
            >
              <option value="LAB_DOCUMENT">Lab Document</option>
              <option value="TEACHING_PLAN">Teaching Plan</option>
              <option value="OTHER">Other Course Document</option>
            </select>
          </div>
          <div>
            <label htmlFor="course-file-subject" className="form-label">Subject *</label>
            <select
              id="course-file-subject"
              required
              value={subjectName}
              onChange={(e) => setSubjectName(e.target.value)}
              className="w-full"
            >
              <option value="">Select Subject</option>
              {uniqueSubjects.map(([name, label]) => (
                <option key={name} value={name}>{label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="course-file-upload" className="form-label">Course Document File *</label>
            <input
              ref={fileInputRef}
              id="course-file-upload"
              type="file"
              required
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="w-full"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={uploading}
            className="btn-fintech disabled:opacity-50"
          >
            {uploading ? 'Uploading...' : 'Upload Course Document'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : files.length === 0 ? (
        <EmptyState
          icon={FolderOpen}
          title="No course documents uploaded"
          message="Upload lab manuals or teaching plans above for your allocated subjects."
        />
      ) : (
        <div className="table-shell" role="region" aria-label="Uploaded course documents" tabIndex={0}>
          <table className="min-w-[580px]">
            <caption className="sr-only">Faculty course documents</caption>
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Type</th>
                <th scope="col">Subject</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {files.map((f) => (
                <tr key={f.id}>
                  <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{f.title}</td>
                  <td>
                    <span className="badge-amethyst">{f.document_type.replace('_', ' ')}</span>
                  </td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{f.subject_name}</td>
                  <td className="no-print space-x-3 whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={busyFileKey !== null}
                        onClick={() => {
                          setError(null);
                          setBusyFileKey(`view:${f.id}`);
                          void openStorageFile(f.file_url)
                            .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open file.')))
                            .finally(() => setBusyFileKey(null));
                        }}
                        className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                      >
                        {busyFileKey === `view:${f.id}` ? 'Opening...' : 'View'}
                      </button>
                      <button
                        type="button"
                        disabled={busyFileKey !== null}
                        onClick={() => {
                          setError(null);
                          setBusyFileKey(`dl:${f.id}`);
                          void downloadStorageFile(f.file_url)
                            .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download file.')))
                            .finally(() => setBusyFileKey(null));
                        }}
                        className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                      >
                        {busyFileKey === `dl:${f.id}` ? 'Downloading...' : 'Download'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(f);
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

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Course Document"
        message={`Are you sure you want to delete "${deleteTarget?.title ?? ''}"?`}
        confirmLabel="Delete Document"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default FacultyCourseFilesPage;
