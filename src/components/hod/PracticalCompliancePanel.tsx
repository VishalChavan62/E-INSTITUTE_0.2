// src/components/hod/PracticalCompliancePanel.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, PlayCircle, RefreshCw } from 'lucide-react';
import { fetchBranchesSafe } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import { getSingleRel } from '../../lib/adjustmentHelpers';
import {
  DefaulterReasonStatus,
  evaluateMissedPracticalsRpc,
  fetchPracticalCompletionsSafe,
  fetchPracticalDefaultersSafe,
  getNowInIst,
  PRACTICAL_GRACE_MINUTES,
  PracticalComplianceDefaulterRow,
  PracticalCompletionRow,
  reviewDefaulterReasonRpc,
} from '../../lib/complianceHelpers';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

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

const PracticalCompliancePanel: React.FC = () => {
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [defaulters, setDefaulters] = useState<PracticalComplianceDefaulterRow[]>([]);
  const [completions, setCompletions] = useState<PracticalCompletionRow[]>([]);
  const [migrationPending, setMigrationPending] = useState(false);

  const [checkDate, setCheckDate] = useState<string>(() => getNowInIst().dateIso);
  const [statusFilter, setStatusFilter] = useState<'ALL' | DefaulterReasonStatus>('ALL');
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const lockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    const branchRows = bRes.data;
    const scope = await getCurrentHodScope(branchRows);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchId && !scope.isGroupHod) || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'HOD branch scope could not be resolved.');
      setDefaulters([]);
      setCompletions([]);
      setLoading(false);
      return;
    }

    const [defRes, compRes] = await Promise.all([
      fetchPracticalDefaultersSafe({ branchId: scope.isGroupHod ? null : scope.branchId }),
      fetchPracticalCompletionsSafe({ scheduledDate: checkDate }),
    ]);

    setMigrationPending(defRes.migrationPending || compRes.migrationPending);
    if (bRes.error || defRes.error || compRes.error) {
      setError(bRes.error || defRes.error || compRes.error);
    }

    const scopedDef = defRes.data.filter((d) =>
      matchesHodRecordScope(
        {
          branch_id: d.branch_id,
          academic_level: d.academic_level,
          branch: d.branch,
        },
        scope,
        branchRows
      )
    );
    setDefaulters(scopedDef);
    setCompletions(compRes.data);
    setLoading(false);
  }, [checkDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunCheck = async () => {
    if (lockRef.current || evaluating) return;
    lockRef.current = true;
    setEvaluating(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await evaluateMissedPracticalsRpc(checkDate, PRACTICAL_GRACE_MINUTES);
      if (res.error) {
        setError(res.error);
        return;
      }
      setSuccess(
        `Compliance check complete for ${checkDate} (Asia/Kolkata, ≥${PRACTICAL_GRACE_MINUTES}m grace). New defaulter records: ${res.created}.`
      );
      await loadData();
    } finally {
      lockRef.current = false;
      setEvaluating(false);
    }
  };

  const handleMarkReviewed = async (row: PracticalComplianceDefaulterRow) => {
    if (lockRef.current || reviewingId) return;
    lockRef.current = true;
    setReviewingId(row.id);
    setError(null);
    setSuccess(null);

    try {
      const res = await reviewDefaulterReasonRpc(row.id, noteDrafts[row.id]);
      if (!res.ok) {
        setError(res.error || 'Failed to mark defaulter reason reviewed.');
        return;
      }
      setNoteDrafts((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setSuccess(`Defaulter record for ${row.subject_name} (${row.scheduled_date}) marked reviewed.`);
      await loadData();
      notifyBellRefresh();
    } finally {
      lockRef.current = false;
      setReviewingId(null);
    }
  };

  const filtered = useMemo(
    () => defaulters.filter((d) => statusFilter === 'ALL' || d.reason_status === statusFilter),
    [defaulters, statusFilter]
  );

  const counts = useMemo(
    () => ({
      total: defaulters.length,
      pending: defaulters.filter((d) => d.reason_status === 'REASON_PENDING').length,
      submitted: defaulters.filter((d) => d.reason_status === 'REASON_SUBMITTED').length,
      reviewed: defaulters.filter((d) => d.reason_status === 'REVIEWED_BY_HOD').length,
    }),
    [defaulters]
  );

  return (
    <div className="space-y-6">
      <div className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="section-title">Practical Lecture Compliance &amp; Defaulters</h2>
            <p className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
              {hodScope && !hodScope.invalid ? `${formatHodScopeLabel(hodScope)} · ` : ''}
              PRACTICAL subjects only (BOTH/THEORY skipped) · Asia/Kolkata · {PRACTICAL_GRACE_MINUTES}-min grace
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="comp-check-date" className="sr-only">Compliance check date</label>
            <input
              id="comp-check-date"
              type="date"
              value={checkDate}
              onChange={(e) => setCheckDate(e.target.value)}
              className="text-xs"
            />
            <button
              type="button"
              disabled={evaluating || migrationPending}
              onClick={handleRunCheck}
              className="btn-fintech text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <PlayCircle className="h-3.5 w-3.5" aria-hidden="true" />
              {evaluating ? 'Checking...' : 'Run Compliance Check'}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={loadData}
              aria-label="Refresh compliance data"
              className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <p className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
          Automatic background scheduling (`pg_cron`) is not enabled in this deployment yet. Run on demand after slot end + {PRACTICAL_GRACE_MINUTES} min (IST).
        </p>

        {migrationPending && (
          <div role="status" className="alert-warn text-xs sm:text-sm">
            <strong>Database Setup Pending:</strong> Migration 043 (`practical_compliance_defaulters` / `practical_lecture_completions`) is not applied yet.
          </div>
        )}

        {error && <p role="alert" className="alert-error text-xs">{error}</p>}
        {success && <p role="status" className="alert-success text-xs">{success}</p>}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
            <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Defaulters</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-rose-600 dark:text-rose-400">{counts.total}</div>
          </div>
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
            <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Reason Pending</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-amber-600 dark:text-amber-400">{counts.pending}</div>
          </div>
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
            <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Submitted</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-[#2563EB] dark:text-[#00E5FF]">{counts.submitted}</div>
          </div>
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
            <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Reviewed</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{counts.reviewed}</div>
          </div>
          <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40] col-span-2 sm:col-span-1">
            <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Confirmed ({checkDate})</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{completions.length}</div>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="section-title">Practical Defaulter Records ({filtered.length})</h3>
          <div>
            <label htmlFor="comp-status-filter" className="sr-only">Filter defaulter status</label>
            <select
              id="comp-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | DefaulterReasonStatus)}
              className="text-xs"
            >
              <option value="ALL">All Statuses</option>
              <option value="REASON_PENDING">Reason Pending</option>
              <option value="REASON_SUBMITTED">Reason Submitted</option>
              <option value="REVIEWED_BY_HOD">Reviewed by HOD</option>
            </select>
          </div>
        </div>

        {loading ? (
          <LoadingSkeleton rows={3} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="No practical defaulter records"
            message="Unconfirmed PRACTICAL-only slots past the 30-minute IST grace period appear here."
            compact
          />
        ) : (
          <div className="table-shell" role="region" aria-label="Practical compliance defaulters" tabIndex={0}>
            <table className="min-w-[960px]">
              <caption className="sr-only">Branch practical compliance defaulter records</caption>
              <thead>
                <tr>
                  <th scope="col">Date / Slot</th>
                  <th scope="col">Subject / Class</th>
                  <th scope="col">Responsible Faculty</th>
                  <th scope="col">Compliance</th>
                  <th scope="col">Faculty Reason</th>
                  <th scope="col">Review Status</th>
                  <th scope="col" className="text-right">HOD Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const respName = getSingleRel(row.responsible_faculty)?.name ?? 'Faculty';
                  const origName = getSingleRel(row.original_faculty)?.name ?? 'Original';
                  const isSub = Boolean(row.adjustment_id);
                  const canReview = row.reason_status === 'REASON_SUBMITTED';
                  const busy = reviewingId === row.id;
                  return (
                    <tr key={row.id}>
                      <td className="tabular-nums whitespace-nowrap text-xs">
                        <div className="font-semibold">{row.scheduled_date}</div>
                        <div className="text-[#475569] dark:text-[#B8C7E8]">
                          {row.start_time.slice(0, 5)}–{row.end_time.slice(0, 5)}
                        </div>
                      </td>
                      <td className="text-xs">
                        <div className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                          {row.subject_name}
                        </div>
                        <div className="text-[#475569] dark:text-[#B8C7E8]">
                          {row.class_name}{row.classroom_name ? ` · Room ${row.classroom_name}` : ''}
                        </div>
                      </td>
                      <td className="text-xs">
                        <div className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{respName}</div>
                        {isSub && (
                          <div className="text-[#64748B] dark:text-[#8294BC]">
                            Accepted sub (orig: {origName})
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge-rose">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          {row.defaulter_status}
                        </span>
                      </td>
                      <td className="max-w-[240px] break-words text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {row.reason ? (
                          <>
                            <div>{row.reason}</div>
                            <div className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#8294BC]">
                              {formatIst(row.reason_submitted_at)}
                            </div>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        <span
                          className={
                            row.reason_status === 'REVIEWED_BY_HOD'
                              ? 'badge-green'
                              : row.reason_status === 'REASON_SUBMITTED'
                                ? 'badge-cyan'
                                : 'badge-amber'
                          }
                        >
                          {row.reason_status.replace(/_/g, ' ')}
                        </span>
                        {row.reviewed_at && (
                          <div className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#8294BC]">
                            {formatIst(row.reviewed_at)}
                          </div>
                        )}
                      </td>
                      <td className="text-right min-w-[220px]">
                        {canReview ? (
                          <div className="flex flex-col gap-1.5 items-end">
                            <input
                              type="text"
                              maxLength={500}
                              aria-label={`Review note for ${row.subject_name}`}
                              placeholder="Optional review note"
                              value={noteDrafts[row.id] ?? ''}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))
                              }
                              className="w-full max-w-[220px] text-xs"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleMarkReviewed(row)}
                              className="btn-inline-action text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
                            >
                              {busy ? 'Saving...' : 'Mark Reviewed'}
                            </button>
                          </div>
                        ) : row.reason_status === 'REVIEWED_BY_HOD' ? (
                          <span className="text-xs text-[#64748B] dark:text-[#8294BC]">
                            {row.hod_review_note || 'Reviewed'}
                          </span>
                        ) : (
                          <span className="text-xs text-amber-700 dark:text-amber-300">
                            Awaiting reason
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default PracticalCompliancePanel;
