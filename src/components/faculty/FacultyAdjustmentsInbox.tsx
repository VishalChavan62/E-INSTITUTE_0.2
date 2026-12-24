// src/components/faculty/FacultyAdjustmentsInbox.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Check, Clock, Inbox, X } from 'lucide-react';
import {
  cancelFacultyAdjustmentRpc,
  FacultyAdjustmentRow,
  fetchFacultyAdjustmentsSafe,
  getSingleRel,
  respondFacultyAdjustmentRpc,
} from '../../lib/adjustmentHelpers';
import {
  fetchPracticalDefaultersSafe,
  PracticalComplianceDefaulterRow,
  submitDefaulterReasonRpc,
} from '../../lib/complianceHelpers';
import { formatSemesterLabel, SemesterRow } from '../../lib/semesterHelpers';
import ConfirmDialog from '../ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

type InboxTab = 'PENDING' | 'SENT' | 'ACCEPTED' | 'REJECTED' | 'DEFAULTERS';

interface FacultyAdjustmentsInboxProps {
  facultyId: string;
  semesters: SemesterRow[];
  reloadKey?: number;
  onChanged?: () => void;
}

function formatIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return `${new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso))} IST`;
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function notifyBellRefresh() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('e-institute:notifications-updated'));
  }
}

const FacultyAdjustmentsInbox: React.FC<FacultyAdjustmentsInboxProps> = ({
  facultyId,
  semesters,
  reloadKey = 0,
  onChanged,
}) => {
  const [tab, setTab] = useState<InboxTab>('PENDING');
  const [adjustments, setAdjustments] = useState<FacultyAdjustmentRow[]>([]);
  const [defaulters, setDefaulters] = useState<PracticalComplianceDefaulterRow[]>([]);
  const [adjMigrationPending, setAdjMigrationPending] = useState(false);
  const [compMigrationPending, setCompMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [rejectDrafts, setRejectDrafts] = useState<Record<string, string>>({});
  const [rejectOpenId, setRejectOpenId] = useState<string | null>(null);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [acceptConfirmTarget, setAcceptConfirmTarget] = useState<FacultyAdjustmentRow | null>(null);
  const [cancelTarget, setCancelTarget] = useState<FacultyAdjustmentRow | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const [reasonDrafts, setReasonDrafts] = useState<Record<string, string>>({});
  const [submittingDefId, setSubmittingDefId] = useState<string | null>(null);

  const actionLockRef = useRef(false);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [adjRes, defRes] = await Promise.all([
      fetchFacultyAdjustmentsSafe({ facultyId, includeCancelled: true }),
      fetchPracticalDefaultersSafe({ facultyId }),
    ]);

    setAdjMigrationPending(adjRes.migrationPending);
    setCompMigrationPending(defRes.migrationPending);

    if (adjRes.error || defRes.error) {
      setError(adjRes.error || defRes.error);
    }

    setAdjustments(adjRes.data);
    setDefaulters(defRes.data);
    setReasonDrafts((prev) => {
      const next = { ...prev };
      for (const d of defRes.data) {
        if (next[d.id] === undefined && d.reason) {
          next[d.id] = d.reason;
        }
      }
      return next;
    });
    setLoading(false);
  }, [facultyId]);

  useEffect(() => {
    loadInbox();
  }, [loadInbox, reloadKey]);

  const incoming = useMemo(
    () => adjustments.filter((a) => a.replacement_faculty_id === facultyId),
    [adjustments, facultyId]
  );

  const sentList = useMemo(
    () => adjustments.filter((a) => a.original_faculty_id === facultyId),
    [adjustments, facultyId]
  );

  const pendingList = useMemo(
    () => incoming.filter((a) => a.status === 'PENDING'),
    [incoming]
  );
  const acceptedList = useMemo(
    () => incoming.filter((a) => a.status === 'ACCEPTED'),
    [incoming]
  );
  const rejectedList = useMemo(
    () => incoming.filter((a) => a.status === 'REJECTED'),
    [incoming]
  );
  const reasonPendingCount = useMemo(
    () => defaulters.filter((d) => d.reason_status === 'REASON_PENDING').length,
    [defaulters]
  );

  const handleDecision = async (adjId: string, decision: 'ACCEPTED' | 'REJECTED') => {
    if (actionLockRef.current || respondingId) return;
    actionLockRef.current = true;
    setRespondingId(adjId);
    setError(null);
    setSuccess(null);

    try {
      const note = decision === 'REJECTED' ? rejectDrafts[adjId]?.trim() || null : null;
      const res = await respondFacultyAdjustmentRpc(adjId, decision, note);
      if (!res.ok) {
        setError(res.error || 'Failed to record adjustment decision.');
        setAcceptConfirmTarget(null);
        return;
      }
      setAcceptConfirmTarget(null);
      setRejectOpenId(null);
      setRejectDrafts((prev) => {
        const next = { ...prev };
        delete next[adjId];
        return next;
      });
      setSuccess(
        decision === 'ACCEPTED'
          ? 'Adjustment accepted. Lecture responsibility and attendance access transferred for that date.'
          : 'Adjustment rejected. Original faculty remains assigned and notifications were sent.'
      );
      await loadInbox();
      notifyBellRefresh();
      onChanged?.();
    } finally {
      actionLockRef.current = false;
      setRespondingId(null);
    }
  };

  const handleConfirmCancelSent = async () => {
    if (actionLockRef.current || cancelling || !cancelTarget) return;
    actionLockRef.current = true;
    setCancelling(true);
    setCancelError(null);
    try {
      const res = await cancelFacultyAdjustmentRpc(cancelTarget.id);
      if (!res.ok) {
        setCancelError(res.error || 'Failed to cancel pending request.');
        return;
      }
      setCancelTarget(null);
      setSuccess('Pending adjustment request cancelled. History preserved.');
      await loadInbox();
      notifyBellRefresh();
      onChanged?.();
    } finally {
      actionLockRef.current = false;
      setCancelling(false);
    }
  };

  const handleSubmitDefaulterReason = async (defId: string) => {
    if (actionLockRef.current || submittingDefId) return;
    const text = (reasonDrafts[defId] ?? '').trim();
    if (!text) {
      setError('A non-empty reason is mandatory before submitting.');
      return;
    }

    actionLockRef.current = true;
    setSubmittingDefId(defId);
    setError(null);
    setSuccess(null);

    try {
      const res = await submitDefaulterReasonRpc(defId, text);
      if (!res.ok) {
        setError(res.error || 'Failed to submit reason.');
        return;
      }
      setSuccess('Reason submitted to HOD for review.');
      await loadInbox();
      notifyBellRefresh();
    } finally {
      actionLockRef.current = false;
      setSubmittingDefId(null);
    }
  };

  return (
    <div className="no-print card-fintech space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
        <div className="flex items-center gap-2">
          <Inbox className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
          <h2 className="section-title">Adjustment Requests &amp; Practical Defaulters</h2>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {pendingList.length > 0 && (
            <span className="badge-amber tabular-nums">{pendingList.length} pending</span>
          )}
          {reasonPendingCount > 0 && (
            <span className="badge-rose tabular-nums">{reasonPendingCount} reason pending</span>
          )}
        </div>
      </div>

      {(adjMigrationPending || compMigrationPending) && (
        <p role="status" className="alert-warn text-xs">
          Approval workflow and practical compliance tables require Migration 043.
        </p>
      )}

      {error && <p role="alert" className="alert-error text-xs">{error}</p>}
      {success && <p role="status" className="alert-success text-xs">{success}</p>}

      <div role="tablist" aria-label="Adjustment inbox tabs" className="flex flex-wrap gap-2">
        {(
          [
            { key: 'PENDING', label: `Incoming (${pendingList.length})` },
            { key: 'SENT', label: `Sent Requests (${sentList.length})` },
            { key: 'ACCEPTED', label: `Accepted (${acceptedList.length})` },
            { key: 'REJECTED', label: `Rejected (${rejectedList.length})` },
            { key: 'DEFAULTERS', label: `My Defaulters (${defaulters.length})` },
          ] as const
        ).map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === item.key
                ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
                : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] hover:text-[#1D4ED8] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:border-[#00E5FF]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingSkeleton rows={2} />
      ) : tab === 'PENDING' ? (
        pendingList.length === 0 ? (
          <EmptyState message="No pending adjustment requests." compact />
        ) : (
          <div className="space-y-3">
            {pendingList.map((adj) => {
              const tt = getSingleRel(adj.timetable);
              const origName = getSingleRel(adj.original_faculty)?.name ?? 'Original Faculty';
              const roomName = tt ? getSingleRel(tt.classroom)?.name : null;
              const isRejectOpen = rejectOpenId === adj.id;
              const busy = respondingId === adj.id;
              return (
                <div
                  key={adj.id}
                  className="rounded-xl border border-amber-300 bg-amber-50/60 p-3.5 space-y-3 dark:border-amber-500/35 dark:bg-amber-950/20"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="badge-amber">PENDING</span>
                        <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                          {tt?.subject_name ?? 'Scheduled Lecture'}
                        </span>
                        <span className="text-xs font-semibold tabular-nums text-[#2563EB] dark:text-[#00E5FF]">
                          {adj.adjustment_date}
                          {tt ? ` · ${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : ''}
                        </span>
                      </div>
                      <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {tt
                          ? `${tt.branch} / ${formatSemesterLabel(tt.semester, semesters, 'short')} / ${tt.class_name}${roomName ? ` · Room ${roomName}` : ''}`
                          : '—'}
                      </div>
                      <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                        Covering for <strong className="text-[#0B122C] dark:text-[#F4F7FF]">{origName}</strong>
                        {adj.created_by_role
                          ? ` · Requested by ${adj.created_by_role === 'TIME_TABLE_COORDINATOR' ? 'TTC' : 'HOD'}`
                          : ''}
                        {adj.reason ? ` · Reason: ${adj.reason}` : ''}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busy || Boolean(respondingId)}
                        onClick={() => setAcceptConfirmTarget(adj)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        {busy ? 'Processing...' : 'Accept'}
                      </button>
                      <button
                        type="button"
                        disabled={busy || Boolean(respondingId)}
                        onClick={() => setRejectOpenId(isRejectOpen ? null : adj.id)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-300 dark:hover:bg-rose-950/60"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        Reject
                      </button>
                    </div>
                  </div>

                  {isRejectOpen && (
                    <div className="flex flex-col gap-2 border-t border-amber-200 pt-2.5 sm:flex-row sm:items-end dark:border-amber-500/25">
                      <div className="flex-1">
                        <label htmlFor={`rej-note-${adj.id}`} className="form-label text-xs">
                          Rejection Note (Optional)
                        </label>
                        <input
                          id={`rej-note-${adj.id}`}
                          type="text"
                          maxLength={300}
                          placeholder="Reason for rejecting this request"
                          value={rejectDrafts[adj.id] ?? ''}
                          onChange={(e) =>
                            setRejectDrafts((prev) => ({ ...prev, [adj.id]: e.target.value }))
                          }
                          className="w-full text-xs"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDecision(adj.id, 'REJECTED')}
                        className="inline-flex min-h-[38px] items-center justify-center rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 shrink-0"
                      >
                        {busy ? 'Rejecting...' : 'Confirm Reject'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : tab === 'SENT' ? (
        sentList.length === 0 ? (
          <EmptyState message="No sent adjustment requests yet." compact />
        ) : (
          <div className="space-y-2.5">
            {sentList.map((adj) => {
              const tt = getSingleRel(adj.timetable);
              const origName = getSingleRel(adj.original_faculty)?.name ?? 'You';
              const replName = getSingleRel(adj.replacement_faculty)?.name ?? 'Faculty';
              const badgeCls =
                adj.status === 'ACCEPTED'
                  ? 'badge-green'
                  : adj.status === 'PENDING'
                    ? 'badge-amber'
                    : adj.status === 'REJECTED'
                      ? 'badge-rose'
                      : adj.status === 'ACTIVE'
                        ? 'badge-cyan'
                        : 'badge-neutral';
              return (
                <div
                  key={adj.id}
                  className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 flex flex-wrap items-start justify-between gap-2 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80"
                >
                  <div className="min-w-0 space-y-1 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={badgeCls}>
                        {adj.status === 'ACTIVE' ? 'ACTIVE (LEGACY)' : adj.status}
                      </span>
                      <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        {tt?.subject_name ?? 'Lecture'}
                      </span>
                      <span className="tabular-nums font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                        {adj.adjustment_date}
                        {tt ? ` · ${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : ''}
                      </span>
                    </div>
                    <div className="text-[#475569] dark:text-[#B8C7E8]">
                      Original: <strong>{origName}</strong> → Replacement: <strong>{replName}</strong>
                      {tt ? ` · ${tt.class_name}` : ''}
                    </div>
                    <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                      Created: {formatIst(adj.created_at)}
                      {adj.responded_at ? ` · Responded: ${formatIst(adj.responded_at)}` : ''}
                    </div>
                    {adj.rejection_reason && (
                      <div className="text-rose-600 dark:text-rose-400">
                        Rejection Reason: {adj.rejection_reason}
                      </div>
                    )}
                  </div>
                  {adj.status === 'PENDING' && (
                    <button
                      type="button"
                      disabled={cancelling}
                      onClick={() => {
                        setCancelError(null);
                        setCancelTarget(adj);
                      }}
                      className="btn-inline-action text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40 shrink-0"
                    >
                      Cancel Request
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : tab === 'ACCEPTED' ? (
        acceptedList.length === 0 ? (
          <EmptyState message="No accepted adjustments." compact />
        ) : (
          <div className="space-y-2.5">
            {acceptedList.map((adj) => {
              const tt = getSingleRel(adj.timetable);
              const origName = getSingleRel(adj.original_faculty)?.name ?? 'Original Faculty';
              return (
                <div
                  key={adj.id}
                  className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 flex flex-wrap items-center justify-between gap-2 dark:border-emerald-500/30 dark:bg-emerald-950/20"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge-green">ACCEPTED</span>
                      <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                        {tt?.subject_name ?? 'Lecture'}
                      </span>
                      <span className="text-xs tabular-nums text-[#2563EB] dark:text-[#00E5FF]">
                        {adj.adjustment_date}
                        {tt ? ` · ${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : ''}
                      </span>
                    </div>
                    <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                      Covering for {origName}
                      {tt ? ` · ${tt.branch} / ${formatSemesterLabel(tt.semester, semesters, 'short')} / ${tt.class_name}` : ''}
                      {adj.responded_at ? ` · Accepted ${formatIst(adj.responded_at)}` : ''}
                    </div>
                  </div>
                  <Link
                    to={`/faculty/attendance?adjustmentId=${encodeURIComponent(adj.id)}`}
                    className="btn-fintech text-xs shrink-0"
                  >
                    Mark Attendance
                  </Link>
                </div>
              );
            })}
          </div>
        )
      ) : tab === 'REJECTED' ? (
        rejectedList.length === 0 ? (
          <EmptyState message="No rejected adjustments." compact />
        ) : (
          <div className="space-y-2.5">
            {rejectedList.map((adj) => {
              const tt = getSingleRel(adj.timetable);
              const origName = getSingleRel(adj.original_faculty)?.name ?? 'Original Faculty';
              return (
                <div
                  key={adj.id}
                  className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 space-y-1 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/70"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="badge-rose">REJECTED</span>
                    <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                      {tt?.subject_name ?? 'Lecture'}
                    </span>
                    <span className="text-xs tabular-nums text-[#475569] dark:text-[#B8C7E8]">
                      {adj.adjustment_date}
                      {tt ? ` · ${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : ''}
                    </span>
                  </div>
                  <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                    Original faculty: {origName}
                    {adj.responded_at ? ` · Rejected ${formatIst(adj.responded_at)}` : ''}
                  </div>
                  {adj.rejection_reason && (
                    <div className="text-xs text-rose-700 dark:text-rose-300">
                      Note: {adj.rejection_reason}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : defaulters.length === 0 ? (
        <EmptyState message="No practical compliance defaulter records." compact />
      ) : (
        <div className="space-y-3">
          {defaulters.map((d) => {
            const reviewed = d.reason_status === 'REVIEWED_BY_HOD';
            const busy = submittingDefId === d.id;
            return (
              <div
                key={d.id}
                className="rounded-xl border border-rose-300 bg-rose-50/50 p-3.5 space-y-2.5 dark:border-rose-500/35 dark:bg-rose-950/20"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="badge-rose">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    {d.defaulter_status}
                  </span>
                  <span
                    className={
                      reviewed
                        ? 'badge-green'
                        : d.reason_status === 'REASON_SUBMITTED'
                          ? 'badge-cyan'
                          : 'badge-amber'
                    }
                  >
                    {d.reason_status.replace(/_/g, ' ')}
                  </span>
                  {d.adjustment_id && (
                    <span className="badge-neutral">Accepted Substitute</span>
                  )}
                  <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                    {d.subject_name}
                  </span>
                  <span className="text-xs tabular-nums text-[#475569] dark:text-[#B8C7E8]">
                    {d.scheduled_date} · {d.start_time.slice(0, 5)}–{d.end_time.slice(0, 5)}
                  </span>
                </div>

                <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                  {`${d.branch} / ${d.class_name}${d.classroom_name ? ` · Room ${d.classroom_name}` : ''}`}
                </div>

                {reviewed ? (
                  <div className="space-y-1 rounded-lg border border-emerald-200 bg-white/80 p-2.5 text-xs dark:border-emerald-500/30 dark:bg-[#0B122C]">
                    <div>
                      <strong className="text-[#0B122C] dark:text-[#F4F7FF]">Submitted Reason:</strong>{' '}
                      <span className="text-[#475569] dark:text-[#B8C7E8]">{d.reason ?? '—'}</span>
                    </div>
                    <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                      Submitted: {formatIst(d.reason_submitted_at)} · Reviewed: {formatIst(d.reviewed_at)}
                    </div>
                    {d.hod_review_note && (
                      <div className="text-emerald-700 dark:text-emerald-300">
                        <strong>HOD Note:</strong> {d.hod_review_note}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label htmlFor={`def-reason-${d.id}`} className="form-label text-xs">
                      Mandatory Reason for Missed Practical *
                    </label>
                    <textarea
                      id={`def-reason-${d.id}`}
                      rows={2}
                      maxLength={1000}
                      required
                      placeholder="Enter reason for missed/unconfirmed practical lecture"
                      value={reasonDrafts[d.id] ?? ''}
                      onChange={(e) =>
                        setReasonDrafts((prev) => ({ ...prev, [d.id]: e.target.value }))
                      }
                      className="w-full text-xs"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[11px] text-[#64748B] dark:text-[#8294BC]">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        {d.reason_submitted_at
                          ? `Last submitted: ${formatIst(d.reason_submitted_at)}`
                          : 'Waiting for your reason'}
                      </span>
                      <button
                        type="button"
                        disabled={busy || !(reasonDrafts[d.id] ?? '').trim()}
                        onClick={() => handleSubmitDefaulterReason(d.id)}
                        className="btn-fintech text-xs disabled:opacity-50"
                      >
                        {busy
                          ? 'Submitting...'
                          : d.reason_status === 'REASON_SUBMITTED'
                            ? 'Update Reason'
                            : 'Submit Reason'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(acceptConfirmTarget)}
        onClose={() => {
          if (!respondingId) setAcceptConfirmTarget(null);
        }}
        onConfirm={() => {
          if (acceptConfirmTarget) void handleDecision(acceptConfirmTarget.id, 'ACCEPTED');
        }}
        title="Accept Adjustment Request"
        message={`Accept responsibility for "${getSingleRel(acceptConfirmTarget?.timetable)?.subject_name ?? 'lecture'}" on ${acceptConfirmTarget?.adjustment_date ?? ''}? Conflict, subject allocation, and completion checks will run atomically.`}
        confirmLabel="Confirm Accept"
        variant="primary"
        loading={Boolean(acceptConfirmTarget && respondingId === acceptConfirmTarget.id)}
      />

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => {
          if (!cancelling) {
            setCancelTarget(null);
            setCancelError(null);
          }
        }}
        onConfirm={handleConfirmCancelSent}
        title="Cancel Pending Request"
        message={`Cancel your pending adjustment request for "${getSingleRel(cancelTarget?.timetable)?.subject_name ?? 'lecture'}" on ${cancelTarget?.adjustment_date ?? ''}? History will be preserved as CANCELLED.`}
        confirmLabel="Cancel Request"
        variant="warning"
        loading={cancelling}
        error={cancelError}
      />
    </div>
  );
};

export default FacultyAdjustmentsInbox;
