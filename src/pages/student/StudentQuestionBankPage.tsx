// src/pages/student/StudentQuestionBankPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { FileQuestion } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { getCurrentStudentProfile } from '../../lib/studentHelpers';
import { downloadStorageFile, openStorageFile } from '../../lib/facultyHelpers';
import { getUnsupportedPreviewMessage } from '../../lib/filePreviewHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import ModalDialog from '../../components/ui/ModalDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const StudentQuestionBankPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [questionBanks, setQuestionBanks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<{ title: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getCurrentStudentProfile(user?.email, user?.id);
    if (res.error || !res.student) {
      setError(sanitizeErrorMessage(res.error, 'Student profile not found.'));
      setLoading(false);
      return;
    }

    const st = res.student;
    if (
      !st.branch_id ||
      !st.academic_level ||
      !st.branch ||
      !st.year ||
      !st.semester ||
      !st.class_name
    ) {
      setQuestionBanks([]);
      setError('Your student profile is missing branch, academic level, or class assignment metadata. Contact your HOD or Admin.');
      setLoading(false);
      return;
    }

    const qbRes = await supabase
      .from('question_banks')
      .select('id,title,description,subject_name,file_url,created_at')
      .eq('branch_id', st.branch_id)
      .eq('academic_level', st.academic_level)
      .eq('branch', st.branch)
      .eq('year', st.year)
      .eq('semester', st.semester)
      .eq('class_name', st.class_name)
      .eq('is_published', true)
      .order('created_at', { ascending: false });

    if (qbRes.error) {
      setError(sanitizeErrorMessage(qbRes.error, 'Failed to load question banks.'));
    } else {
      setQuestionBanks(qbRes.data ?? []);
    }
    setLoading(false);
  }, [user?.email, user?.id]);

  useEffect(() => {
    if (role === 'STUDENT') loadData();
  }, [role, loadData]);

  const handleViewQuestionBank = (qb: { id: string; title?: string; file_url: string }) => {
    setError(null);
    const unsupportedMessage = getUnsupportedPreviewMessage(qb.file_url);
    if (unsupportedMessage) {
      setPreviewNotice({
        title: qb.title || 'Question Bank File',
        message: unsupportedMessage,
      });
      return;
    }
    setBusyFileKey(`qb-view:${qb.id}`);
    void openStorageFile(qb.file_url, { mode: 'view' })
      .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open question bank file.')))
      .finally(() => setBusyFileKey(null));
  };

  if (role !== 'STUDENT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Question Bank"
        subtitle="View and download question banks for your class."
        badge={<span className="badge-amethyst tabular-nums">{questionBanks.length} question banks</span>}
        backTo="/student"
        backLabel="Back to Dashboard"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <div className="space-y-3">
          <h2 className="section-title">Question Banks ({questionBanks.length})</h2>
          {questionBanks.length === 0 ? (
            <EmptyState
              icon={FileQuestion}
              title="No question banks available"
              message="Question banks published for your class will appear here."
              compact
            />
          ) : (
            <div className="table-shell" role="region" aria-label="Class question banks" tabIndex={0}>
              <table className="min-w-[540px]">
                <caption className="sr-only">Class question banks</caption>
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Description</th>
                    <th scope="col">Published</th>
                    <th scope="col" className="no-print text-right">File</th>
                  </tr>
                </thead>
                <tbody>
                  {questionBanks.map((qb) => (
                    <tr key={qb.id}>
                      <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{qb.title}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{qb.subject_name}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{qb.description ?? '-'}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                        {qb.created_at ? new Date(qb.created_at).toLocaleDateString() : '-'}
                      </td>
                      <td className="no-print text-right">
                        {qb.file_url ? (
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              disabled={busyFileKey !== null}
                              onClick={() => handleViewQuestionBank(qb)}
                              className="btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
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
                                  .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to download question bank file.')))
                                  .finally(() => setBusyFileKey(null));
                              }}
                              className="btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                            >
                              {busyFileKey === `qb-dl:${qb.id}` ? 'Downloading...' : 'Download'}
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

export default StudentQuestionBankPage;
