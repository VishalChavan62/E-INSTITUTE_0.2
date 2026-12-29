// src/components/hod/HodAdjustmentsReadOnlyView.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, RefreshCw, UserCog } from 'lucide-react';
import { fetchBranchesSafe } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import {
  FacultyAdjustmentRow,
  FacultyAdjustmentStatus,
  fetchFacultyAdjustmentsSafe,
  getSingleRel,
} from '../../lib/adjustmentHelpers';
import PageHeader from '../ui/PageHeader';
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

function statusBadgeClass(status: FacultyAdjustmentStatus): string {
  switch (status) {
    case 'ACCEPTED':
      return 'badge-green';
    case 'PENDING':
      return 'badge-amber';
    case 'REJECTED':
      return 'badge-rose';
    case 'ACTIVE':
      return 'badge-cyan';
    default:
      return 'badge-neutral';
  }
}

const HodAdjustmentsReadOnlyView: React.FC = () => {
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [rows, setRows] = useState<FacultyAdjustmentRow[]>([]);
  const [migrationPending, setMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [dateFilter, setDateFilter] = useState('');
  const [facultyFilter, setFacultyFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | FacultyAdjustmentStatus>('ALL');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    const branches = bRes.data;
    const scope = await getCurrentHodScope(branches);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchId && !scope.isGroupHod) || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'HOD branch scope could not be resolved.');
      setRows([]);
      setLoading(false);
      return;
    }

    const adjRes = await fetchFacultyAdjustmentsSafe({
      branchId: scope.isGroupHod ? null : scope.branchId,
      includeCancelled: true,
    });

    setMigrationPending(adjRes.migrationPending);
    if (bRes.error || adjRes.error) {
      setError(bRes.error || adjRes.error);
      setRows([]);
      setLoading(false);
      return;
    }

    const scoped = adjRes.data.filter((a) => {
      const tt = getSingleRel(a.timetable);
      if (scope.isGroupHod) {
        return tt
          ? matchesHodRecordScope(tt, scope, branches)
          : matchesHodRecordScope({ branch_id: a.branch_id, academic_level: a.academic_level }, scope, branches);
      }
      if (a.branch_id && scope.branchId) return a.branch_id === scope.branchId;
      return tt ? matchesHodRecordScope(tt, scope, branches) : false;
    });
    setRows(scoped);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const facultyOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows) {
      const orig = getSingleRel(r.original_faculty);
      const repl = getSingleRel(r.replacement_faculty);
      if (orig?.id && orig.name) map.set(orig.id, orig.name);
      if (repl?.id && repl.name) map.set(repl.id, repl.name);
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const subjectOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      const sub = getSingleRel(r.timetable)?.subject_name;
      if (sub) set.add(sub);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [rows]);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (dateFilter && r.adjustment_date !== dateFilter) return false;
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (
        facultyFilter &&
        r.original_faculty_id !== facultyFilter &&
        r.replacement_faculty_id !== facultyFilter
      ) {
        return false;
      }
      if (subjectFilter) {
        const sub = getSingleRel(r.timetable)?.subject_name ?? '';
        if (sub !== subjectFilter) return false;
      }
      return true;
    });
  }, [rows, dateFilter, facultyFilter, subjectFilter, statusFilter]);

  const counts = useMemo(
    () => ({
      pending: rows.filter((r) => r.status === 'PENDING').length,
      accepted: rows.filter((r) => r.status === 'ACCEPTED').length,
      rejected: rows.filter((r) => r.status === 'REJECTED').length,
      cancelled: rows.filter((r) => r.status === 'CANCELLED').length,
    }),
    [rows]
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty Adjustment Monitoring"
        subtitle={
          hodScope && !hodScope.invalid
            ? `${formatHodScopeLabel(hodScope)} · Read-only branch adjustment history.`
            : 'Read-only view of faculty-to-faculty timetable adjustments in your assigned branch.'
        }
        badge={
          <span className="badge-cyan inline-flex items-center gap-1">
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Read-Only
          </span>
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
      />

      {migrationPending && (
        <div role="status" className="alert-warn text-xs sm:text-sm">
          Adjustment records require Migration 042/043/044 in Supabase.
        </div>
      )}

      {error && <p role="alert" className="alert-error text-xs">{error}</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Pending</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-amber-600 dark:text-amber-400">{counts.pending}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Accepted</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{counts.accepted}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Rejected</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-rose-600 dark:text-rose-400">{counts.rejected}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Cancelled</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#475569] dark:text-[#B8C7E8]">{counts.cancelled}</div>
        </div>
      </div>

      <div className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">Filters ({filtered.length} records)</h2>
          <button
            type="button"
            disabled={loading}
            onClick={loadData}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-semibold text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="hod-adj-date" className="form-label">Adjustment Date</label>
            <input
              id="hod-adj-date"
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="w-full text-xs"
            />
          </div>
          <div>
            <label htmlFor="hod-adj-faculty" className="form-label">Faculty</label>
            <select
              id="hod-adj-faculty"
              value={facultyFilter}
              onChange={(e) => setFacultyFilter(e.target.value)}
              className="w-full text-xs"
            >
              <option value="">All Branch Faculty</option>
              {facultyOptions.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="hod-adj-subject" className="form-label">Subject</label>
            <select
              id="hod-adj-subject"
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="w-full text-xs"
            >
              <option value="">All Subjects</option>
              {subjectOptions.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="hod-adj-status" className="form-label">Status</label>
            <select
              id="hod-adj-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | FacultyAdjustmentStatus)}
              className="w-full text-xs"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending</option>
              <option value="ACCEPTED">Accepted</option>
              <option value="REJECTED">Rejected</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="ACTIVE">Legacy Active</option>
            </select>
          </div>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={UserCog}
          title="No adjustments found"
          message="Faculty-to-faculty adjustment records in your assigned branch will appear here."
          compact
        />
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {filtered.map((r) => {
              const tt = getSingleRel(r.timetable);
              const origName = getSingleRel(r.original_faculty)?.name ?? '—';
              const replName = getSingleRel(r.replacement_faculty)?.name ?? '—';
              return (
                <div
                  key={r.id}
                  className="rounded-xl border border-[#CBD5E1] bg-white p-3.5 space-y-1.5 text-xs dark:border-[#3B82F6]/25 dark:bg-[#111B40]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#2563EB] dark:text-[#00E5FF]">
                      {tt?.subject_name ?? '—'}
                    </span>
                    <span className={statusBadgeClass(r.status)}>
                      {r.status === 'ACTIVE' ? 'ACTIVE (LEGACY)' : r.status}
                    </span>
                  </div>
                  <div className="tabular-nums text-[#0B122C] dark:text-[#F4F7FF] font-semibold">
                    {r.adjustment_date}
                    {tt ? ` · ${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : ''}
                  </div>
                  <div className="text-[#475569] dark:text-[#B8C7E8]">
                    {origName} → <strong>{replName}</strong>
                  </div>
                  <div className="text-[#475569] dark:text-[#B8C7E8]">
                    {tt ? `${tt.branch} · Sem-${tt.semester} · ${tt.class_name}` : '—'}
                  </div>
                  <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                    Created: {formatIst(r.created_at)}
                    {r.responded_at ? ` · Responded: ${formatIst(r.responded_at)}` : ''}
                  </div>
                  {r.rejection_reason && (
                    <div className="text-rose-600 dark:text-rose-400">
                      Rejection: {r.rejection_reason}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="hidden md:block table-shell" role="region" aria-label="Branch faculty adjustment history" tabIndex={0}>
            <table className="min-w-[1160px]">
              <caption className="sr-only">Read-only branch faculty adjustment monitoring records</caption>
              <thead>
                <tr>
                  <th scope="col">Original Faculty</th>
                  <th scope="col">Adjusted Faculty</th>
                  <th scope="col">Subject</th>
                  <th scope="col">Branch / Sem / Class</th>
                  <th scope="col">Adjustment Date</th>
                  <th scope="col">Lecture Time</th>
                  <th scope="col">Created Date</th>
                  <th scope="col">Status</th>
                  <th scope="col">Responded Date</th>
                  <th scope="col">Rejection Reason</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const tt = getSingleRel(r.timetable);
                  const origName = getSingleRel(r.original_faculty)?.name ?? '—';
                  const replName = getSingleRel(r.replacement_faculty)?.name ?? '—';
                  return (
                    <tr key={r.id}>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{origName}</td>
                      <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{replName}</td>
                      <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{tt?.subject_name ?? '—'}</td>
                      <td className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {tt ? `${tt.branch} · Sem-${tt.semester} · ${tt.class_name}` : '—'}
                      </td>
                      <td className="tabular-nums whitespace-nowrap font-semibold">{r.adjustment_date}</td>
                      <td className="tabular-nums whitespace-nowrap text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {tt ? `${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : '—'}
                      </td>
                      <td className="tabular-nums whitespace-nowrap text-[11px] text-[#64748B] dark:text-[#8294BC]">
                        {formatIst(r.created_at)}
                      </td>
                      <td>
                        <span className={statusBadgeClass(r.status)}>
                          {r.status === 'ACTIVE' ? 'ACTIVE (LEGACY)' : r.status}
                        </span>
                      </td>
                      <td className="tabular-nums whitespace-nowrap text-[11px] text-[#64748B] dark:text-[#8294BC]">
                        {formatIst(r.responded_at)}
                      </td>
                      <td className="max-w-[200px] break-words text-xs text-rose-600 dark:text-rose-400">
                        {r.rejection_reason ?? '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

export default HodAdjustmentsReadOnlyView;
