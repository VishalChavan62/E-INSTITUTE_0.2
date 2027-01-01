// src/pages/hod/HodAttendanceCorrectionsPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { fetchAllPages, fetchBranchesSafe, fetchKeysetPage, KeysetCursor } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import ModalDialog from '../../components/ui/ModalDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

type StatusFilter = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';

const HodAttendanceCorrectionsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const actionLockRef = useRef(false);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [requests, setRequests] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('PENDING');
  const [rejectTarget, setRejectTarget] = useState<any | null>(null);
  const [remarks, setRemarks] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<KeysetCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [keysetActive, setKeysetActive] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    if (bRes.error) {
      setError(bRes.error);
      setRequests([]);
      setNextCursor(null);
      setHasMore(false);
      setLoading(false);
      return;
    }
    const branches = bRes.data;
    const scope = await getCurrentHodScope(branches);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD account has no valid branch assignment.');
      setRequests([]);
      setNextCursor(null);
      setHasMore(false);
      setLoading(false);
      return;
    }

    const ksRes = scope.isGroupHod
      ? { items: [], nextCursor: null, hasMore: false, error: null, rpcMissing: true }
      : await fetchKeysetPage<any>({
        kind: 'attendance_corrections',
        limit: 100,
        branchId: scope.branchId ?? null,
        academicLevel: scope.academicLevel ?? null,
      });

    if (!ksRes.error && !ksRes.rpcMissing) {
      const scoped = ksRes.items.filter((r: any) => {
        const ref = r.session ?? r.student;
        return ref ? matchesHodRecordScope(ref, scope, branches) : false;
      });
      setRequests(scoped);
      setNextCursor(ksRes.nextCursor);
      setHasMore(ksRes.hasMore);
      setKeysetActive(true);
      setLoading(false);
      return;
    }

    const { data, error: fetchErr } = await fetchAllPages<any>((from, to) =>
      supabase
        .from('attendance_correction_requests')
        .select(
          'id,original_status,requested_status,reason,status,rejection_remarks,reviewed_at,created_at,faculty:faculty_id(name,department,branch_id,academic_level),student:student_id(roll_no,branch,branch_id,academic_level),reviewer:reviewed_by(email),session:session_id(year,branch,branch_id,academic_level,semester,class_name,subject_name,lecture_date,start_time,end_time)'
        )
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    );

    if (fetchErr) {
      setError(sanitizeErrorMessage(fetchErr, 'Failed to load correction requests.'));
    } else {
      const scoped = (data ?? []).filter((r: any) => {
        const ref = r.session ?? r.student;
        return ref ? matchesHodRecordScope(ref, scope, branches) : false;
      });
      setRequests(scoped);
      setNextCursor(null);
      setHasMore(false);
      setKeysetActive(false);
    }
    setLoading(false);
  }, []);

  const loadMoreRequests = useCallback(async () => {
    if (!hodScope || loadingMore || !nextCursor || !keysetActive) return;
    setLoadingMore(true);
    const bRes = await fetchBranchesSafe();
    const ksRes = await fetchKeysetPage<any>({
      kind: 'attendance_corrections',
      limit: 100,
      cursor: nextCursor,
      branchId: hodScope.branchId ?? null,
      academicLevel: hodScope.academicLevel ?? null,
    });
    if (ksRes.error) {
      setError(sanitizeErrorMessage(ksRes.error, 'Failed to load older correction requests.'));
    } else {
      const scoped = ksRes.items.filter((r: any) => {
        const ref = r.session ?? r.student;
        return ref ? matchesHodRecordScope(ref, hodScope, bRes.data) : false;
      });
      setRequests((prev) => {
        const seen = new Set(prev.map((x: any) => x.id));
        return [...prev, ...scoped.filter((x: any) => !seen.has(x.id))];
      });
      setNextCursor(ksRes.nextCursor);
      setHasMore(ksRes.hasMore);
    }
    setLoadingMore(false);
  }, [hodScope, loadingMore, nextCursor, keysetActive]);

  const loadAllRequestsForExport = useCallback(async () => {
    if (!hodScope || loadingMore) return;
    setLoadingMore(true);
    const bRes = await fetchBranchesSafe();
    const { data, error: fetchErr } = await fetchAllPages<any>((from, to) =>
      supabase
        .from('attendance_correction_requests')
        .select(
          'id,original_status,requested_status,reason,status,rejection_remarks,reviewed_at,created_at,faculty:faculty_id(name,department,branch_id,academic_level),student:student_id(roll_no,branch,branch_id,academic_level),reviewer:reviewed_by(email),session:session_id(year,branch,branch_id,academic_level,semester,class_name,subject_name,lecture_date,start_time,end_time)'
        )
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    );
    if (fetchErr) {
      setError(sanitizeErrorMessage(fetchErr, 'Failed to load full correction history.'));
    } else {
      const scoped = (data ?? []).filter((r: any) => {
        const ref = r.session ?? r.student;
        return ref ? matchesHodRecordScope(ref, hodScope, bRes.data) : false;
      });
      setRequests(scoped);
      setNextCursor(null);
      setHasMore(false);
    }
    setLoadingMore(false);
  }, [hodScope, loadingMore]);

  useEffect(() => {
    if (role === 'HOD') loadRequests();
  }, [role, loadRequests]);

  const statusCounts = useMemo(
    () => ({
      PENDING: requests.filter((r) => r.status === 'PENDING').length,
      APPROVED: requests.filter((r) => r.status === 'APPROVED').length,
      REJECTED: requests.filter((r) => r.status === 'REJECTED').length,
      ALL: requests.length,
    }),
    [requests]
  );

  const filtered = useMemo(() => {
    if (statusFilter === 'ALL') return requests;
    return requests.filter((r) => r.status === statusFilter);
  }, [requests, statusFilter]);

  const handleApprove = async (id: string) => {
    if (actionLockRef.current || processingId !== null) return;
    const ok = await confirm({
      title: 'Approve Attendance Correction',
      message: 'Approve this correction request and update the student attendance record?',
      confirmLabel: 'Approve',
      variant: 'primary',
    });
    if (!ok) return;
    actionLockRef.current = true;
    setError(null);
    setSuccess(null);
    setProcessingId(id);
    try {
      const { error: rpcErr } = await supabase.rpc('review_attendance_correction', {
        p_request_id: id,
        p_decision: 'APPROVED',
        p_remarks: null,
      });

      if (rpcErr) {
        setError(sanitizeErrorMessage(rpcErr, 'Failed to approve correction request.'));
        return;
      }

      setSuccess('Correction request approved and attendance record updated.');
      await loadRequests();
    } finally {
      actionLockRef.current = false;
      setProcessingId(null);
    }
  };

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actionLockRef.current || processingId !== null || !rejectTarget) return;
    setModalError(null);
    setError(null);
    setSuccess(null);
    const cleanRemarks = sanitizeText(remarks, 500);
    if (!cleanRemarks) {
      setModalError('Please enter rejection remarks.');
      return;
    }

    actionLockRef.current = true;
    setProcessingId(rejectTarget.id);
    try {
      const { error: rpcErr } = await supabase.rpc('review_attendance_correction', {
        p_request_id: rejectTarget.id,
        p_decision: 'REJECTED',
        p_remarks: cleanRemarks,
      });

      if (rpcErr) {
        setModalError(sanitizeErrorMessage(rpcErr, 'Failed to reject correction request.'));
        return;
      }

      setSuccess('Correction request rejected. Original attendance preserved.');
      setRejectTarget(null);
      setRemarks('');
      await loadRequests();
    } finally {
      actionLockRef.current = false;
      setProcessingId(null);
    }
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Attendance Corrections"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title={`Attendance Correction Requests (${statusFilter})`}
            academicLevel={hodScope?.academicLevel ?? null}
            branchId={hodScope?.isGroupHod ? null : hodScope?.branchId ?? null}
            branches={hodScope?.assignedBranches ?? []}
            department={
              hodScope?.isGroupHod
                ? `${hodScope.groupCode || 'DESH'} (${hodScope.assignedBranches?.length || 11} Branches · FY)`
                : hodScope?.branchName ?? null
            }
            periodLabel={statusFilter !== 'ALL' ? `Status: ${statusFilter}` : undefined}
            columns={[
              'Faculty',
              'Branch',
              'Class',
              'Subject',
              'Lecture Date & Time',
              'Roll No',
              'Existing',
              'Requested',
              'Reason',
              'Request Date',
              'Status',
            ]}
            rows={filtered.map((r) => [
              r.faculty?.name ?? '-',
              r.session?.branch ?? '-',
              r.session?.class_name ?? '-',
              r.session?.subject_name ?? '-',
              r.session
                ? `${r.session.lecture_date} ${r.session.start_time?.slice(0, 5)}-${r.session.end_time?.slice(0, 5)}`
                : '-',
              r.student?.roll_no ?? '-',
              r.original_status,
              r.requested_status,
              r.reason,
              new Date(r.created_at).toLocaleDateString(),
              r.status,
            ])}
            filename={`attendance_corrections_${statusFilter.toLowerCase()}`}
          />
        }
      />

      {error && (
        <p role="alert" className="no-print alert-error">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="no-print alert-success">
          {success}
        </p>
      )}

      <div role="tablist" aria-label="Correction request status filter" className="no-print flex flex-wrap gap-2">
        {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as StatusFilter[]).map((st) => (
          <button
            key={st}
            type="button"
            role="tab"
            aria-selected={statusFilter === st}
            onClick={() => {
              setStatusFilter(st);
              setRejectTarget(null);
              setRemarks('');
              setModalError(null);
            }}
            className={`rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold transition ${statusFilter === st
              ? 'bg-[#2563EB] text-white'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#1D4ED8] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-white'
              }`}
          >
            {st} ({statusCounts[st]})
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          title="No correction requests"
          message={`No ${statusFilter === 'ALL' ? '' : `${statusFilter.toLowerCase()} `}correction requests found.`}
        />
      ) : (
        <>
          <div className="md:hidden space-y-3" aria-label="Attendance correction requests mobile list">
            {filtered.map((r) => (
              <div key={r.id} className="card-fintech !p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">
                      Roll {r.student?.roll_no ?? '-'} · {r.session?.subject_name ?? '-'}
                    </div>
                    <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                      By {r.faculty?.name ?? '-'} · {r.session?.branch ?? '-'} / {r.session?.class_name ?? '-'}
                    </div>
                  </div>
                  <span className={r.status === 'APPROVED' ? 'badge-green shrink-0' : r.status === 'REJECTED' ? 'badge-rose shrink-0' : 'badge-amber shrink-0'}>
                    {r.status}
                  </span>
                </div>
                <div className="text-xs text-[#475569] dark:text-[#B8C7E8] space-y-1">
                  <div>
                    <strong>Change:</strong> {r.original_status} → <span className="font-bold text-[#2563EB] dark:text-[#00E5FF]">{r.requested_status}</span>
                  </div>
                  <div>
                    <strong>Lecture:</strong>{' '}
                    {r.session ? `${r.session.lecture_date} ${r.session.start_time?.slice(0, 5)}-${r.session.end_time?.slice(0, 5)}` : '-'}
                  </div>
                  <div><strong>Reason:</strong> {r.reason}</div>
                  {r.rejection_remarks && (
                    <div className="text-rose-600 dark:text-rose-400">Remarks: {r.rejection_remarks}</div>
                  )}
                </div>
                <div className="no-print flex flex-wrap items-center justify-end gap-2 border-t border-[#E2E8F0] pt-2 dark:border-[#3B82F6]/20">
                  {r.status === 'PENDING' ? (
                    <>
                      <button
                        type="button"
                        disabled={processingId !== null}
                        onClick={() => handleApprove(r.id)}
                        className="btn-inline-action flex-1 border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={processingId !== null}
                        onClick={() => {
                          setRejectTarget(r);
                          setRemarks('');
                          setModalError(null);
                        }}
                        className="btn-inline-action flex-1 border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        Reject
                      </button>
                    </>
                  ) : (
                    <span className="text-xs text-[#64748B] dark:text-[#8294BC]">
                      {r.reviewed_at ? new Date(r.reviewed_at).toLocaleString() : '-'}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div tabIndex={0} role="region" aria-label="Attendance correction requests" className="hidden md:block table-shell">
            <table className="min-w-[960px]">
              <caption className="sr-only">Faculty attendance correction requests</caption>
              <thead>
                <tr>
                  <th scope="col">Faculty</th>
                  <th scope="col">Branch / Class</th>
                  <th scope="col">Subject</th>
                  <th scope="col">Lecture Date &amp; Time</th>
                  <th scope="col">Roll No</th>
                  <th scope="col">Existing</th>
                  <th scope="col">Requested</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Request Date</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="no-print text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id}>
                    <td className="font-semibold">{r.faculty?.name ?? '-'}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">
                      {`${r.session?.year ? `${r.session.year} · ` : ''}${r.session?.branch ?? '-'}${r.session?.semester ? ` Sem ${r.session.semester}` : ''} / ${r.session?.class_name ?? '-'}`}
                    </td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{r.session?.subject_name ?? '-'}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                      {r.session
                        ? `${r.session.lecture_date} ${r.session.start_time?.slice(0, 5)}-${r.session.end_time?.slice(0, 5)}`
                        : '-'}
                    </td>
                    <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">{r.student?.roll_no ?? '-'}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{r.original_status}</td>
                    <td className="font-semibold">{r.requested_status}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{r.reason}</td>
                    <td className="text-[#64748B] dark:text-[#8294BC] tabular-nums">{new Date(r.created_at).toLocaleDateString()}</td>
                    <td>
                      <span className={
                        r.status === 'APPROVED'
                          ? 'badge-green'
                          : r.status === 'REJECTED'
                            ? 'badge-rose'
                            : 'badge-amber'
                      }>
                        {r.status}
                      </span>
                      {r.rejection_remarks && (
                        <div className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                          {`Remarks: ${r.rejection_remarks}`}
                        </div>
                      )}
                    </td>
                    <td className="no-print whitespace-nowrap text-right">
                      {r.status === 'PENDING' ? (
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={processingId !== null}
                            onClick={() => handleApprove(r.id)}
                            className="btn-inline-action border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={processingId !== null}
                            onClick={() => {
                              setRejectTarget(r);
                              setRemarks('');
                              setModalError(null);
                            }}
                            className="btn-inline-action border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-[#64748B] dark:text-[#8294BC]">
                          {r.reviewed_at ? new Date(r.reviewed_at).toLocaleString() : '-'}
                          {r.reviewer?.email ? ` (${r.reviewer.email})` : ''}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] px-4 py-3 text-xs dark:border-[#3B82F6]/20">
              <span className="text-[#475569] dark:text-[#B8C7E8]">
                Showing {requests.length} most recent correction requests.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={loadMoreRequests}
                  className="btn-fintech-secondary text-xs"
                >
                  {loadingMore ? 'Loading...' : 'Load Next 100'}
                </button>
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={loadAllRequestsForExport}
                  className="btn-fintech text-xs"
                >
                  Load All History
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <ModalDialog
        open={!!rejectTarget}
        onClose={() => {
          setRejectTarget(null);
          setRemarks('');
          setModalError(null);
        }}
        title="Reject Attendance Correction"
        subtitle={
          rejectTarget
            ? `Roll ${rejectTarget.student?.roll_no ?? '-'} · ${rejectTarget.session?.subject_name ?? 'Session'} (${rejectTarget.original_status} → ${rejectTarget.requested_status})`
            : undefined
        }
        maxWidthClass="max-w-lg"
        preventClose={!!rejectTarget && processingId === rejectTarget.id}
      >
        <form onSubmit={handleReject} className="space-y-4">
          {modalError && <p role="alert" className="alert-error">{modalError}</p>}
          <div>
            <label htmlFor="hod-reject-remarks" className="form-label">Rejection Remarks *</label>
            <textarea
              id="hod-reject-remarks"
              rows={3}
              required
              maxLength={500}
              placeholder="Explain why this correction request is rejected..."
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className="w-full"
            />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={!!rejectTarget && processingId === rejectTarget.id}
              onClick={() => {
                setRejectTarget(null);
                setRemarks('');
                setModalError(null);
              }}
              className="btn-fintech-secondary disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!!rejectTarget && processingId === rejectTarget.id}
              className="btn-danger disabled:opacity-50"
            >
              {rejectTarget && processingId === rejectTarget.id ? 'Rejecting...' : 'Confirm Reject'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
};

export default HodAttendanceCorrectionsPage;
