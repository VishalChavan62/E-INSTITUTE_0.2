// src/components/timetable/AdjustmentReportPanel.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Eye, RefreshCw } from 'lucide-react';
import { AcademicLevel, BranchRow, fetchBranchesSafe } from '../../lib/adminHelpers';
import { formatHodScopeLabel, getCurrentHodScope, HodBranchScope, matchesHodRecordScope } from '../../lib/hodHelpers';
import {
  FacultyAdjustmentRow,
  FacultyAdjustmentStatus,
  fetchFacultyAdjustmentsSafe,
  getSingleRel,
} from '../../lib/adjustmentHelpers';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  SemesterRow,
} from '../../lib/semesterHelpers';
import { BranchSelect } from '../common/BranchSubjectSelect';
import PdfPrintButtons from '../common/PdfPrintButtons';
import PageHeader from '../ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

type ReportTab = 'HISTORY' | 'BY_FACULTY' | 'BY_BRANCH' | 'BY_SUBJECT';

interface AdjustmentReportPanelProps {
  mode: 'HOD' | 'TTC' | 'ADMIN';
  embedded?: boolean;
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

export function summarizeAdjustments(rows: FacultyAdjustmentRow[]) {
  return {
    total: rows.length,
    pending: rows.filter((r) => r.status === 'PENDING').length,
    accepted: rows.filter((r) => r.status === 'ACCEPTED').length,
    rejected: rows.filter((r) => r.status === 'REJECTED').length,
    cancelled: rows.filter((r) => r.status === 'CANCELLED').length,
    legacyActive: rows.filter((r) => r.status === 'ACTIVE').length,
  };
}

export function groupAdjustments(
  rows: FacultyAdjustmentRow[],
  tab: Exclude<ReportTab, 'HISTORY'>
): { label: string; total: number; pending: number; accepted: number; rejected: number; cancelled: number }[] {
  const map = new Map<string, FacultyAdjustmentRow[]>();
  const add = (key: string, row: FacultyAdjustmentRow) => {
    const arr = map.get(key) ?? [];
    arr.push(row);
    map.set(key, arr);
  };

  for (const r of rows) {
    const tt = getSingleRel(r.timetable);
    if (tab === 'BY_FACULTY') {
      const orig = getSingleRel(r.original_faculty)?.name ?? 'Unknown';
      const repl = getSingleRel(r.replacement_faculty)?.name ?? 'Unknown';
      add(orig, r);
      if (repl !== orig) add(repl, r);
    } else if (tab === 'BY_BRANCH') {
      add(`${r.academic_level ?? tt?.academic_level ?? '—'} · ${tt?.branch ?? 'Unknown'}`, r);
    } else {
      add(tt?.subject_name ?? 'Unknown Subject', r);
    }
  }

  return Array.from(map.entries())
    .map(([label, grp]) => ({
      label,
      ...summarizeAdjustments(grp),
    }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}

const AdjustmentReportPanel: React.FC<AdjustmentReportPanelProps> = ({ mode, embedded = false }) => {
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [rows, setRows] = useState<FacultyAdjustmentRow[]>([]);
  const [migrationPending, setMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<ReportTab>('HISTORY');
  const [yearFilter, setYearFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [branchIdFilter, setBranchIdFilter] = useState('');
  const [facultyFilter, setFacultyFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | FacultyAdjustmentStatus>('ALL');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, semRes] = await Promise.all([fetchBranchesSafe(), fetchSemestersSafe()]);
    setBranches(bRes.data);
    setSemesters(semRes.data);

    let scope: HodBranchScope | null = null;
    if (mode === 'HOD') {
      scope = await getCurrentHodScope(bRes.data);
      setHodScope(scope);
      if (scope.invalid || (!scope.branchId && !scope.isGroupHod) || (!scope.branchName && !scope.isGroupHod)) {
        setError(scope.error || 'HOD branch scope could not be resolved.');
        setRows([]);
        setLoading(false);
        return;
      }
    }

    const adjRes = await fetchFacultyAdjustmentsSafe({
      branchId: mode === 'HOD' && scope && !scope.isGroupHod && scope.branchId ? scope.branchId : null,
      includeCancelled: true,
    });
    setMigrationPending(adjRes.migrationPending);
    if (bRes.error || semRes.error || adjRes.error) {
      setError(bRes.error || semRes.error || adjRes.error);
      setRows([]);
      setLoading(false);
      return;
    }

    const scoped =
      mode === 'HOD' && scope
        ? adjRes.data.filter((a) => {
            const tt = getSingleRel(a.timetable);
            if (scope!.isGroupHod) {
              return tt
                ? matchesHodRecordScope(tt, scope!, bRes.data)
                : matchesHodRecordScope({ branch_id: a.branch_id, academic_level: a.academic_level }, scope!, bRes.data);
            }
            if (a.branch_id && scope!.branchId) return a.branch_id === scope!.branchId;
            return tt ? matchesHodRecordScope(tt, scope!, bRes.data) : false;
          })
        : adjRes.data;

    setRows(scoped);
    setLoading(false);
  }, [mode]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const yearOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => getSingleRel(r.timetable)?.year ?? '').filter(Boolean))).sort(),
    [rows]
  );
  const semesterOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => getSingleRel(r.timetable)?.semester ?? '').filter(Boolean))).sort(),
    [rows]
  );
  const subjectOptions = useMemo(
    () => Array.from(new Set(rows.map((r) => getSingleRel(r.timetable)?.subject_name ?? '').filter(Boolean))).sort(),
    [rows]
  );
  const facultyOptions = useMemo(() => {
    const map = new Map<string, string>();
    rows.forEach((r) => {
      const o = getSingleRel(r.original_faculty);
      const rep = getSingleRel(r.replacement_faculty);
      if (o?.id && o.name) map.set(o.id, o.name);
      if (rep?.id && rep.name) map.set(rep.id, rep.name);
    });
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      const tt = getSingleRel(r.timetable);
      if (yearFilter && !matchesYearFilter(tt?.year ?? '', yearFilter)) return false;
      if (fromDate && r.adjustment_date < fromDate) return false;
      if (toDate && r.adjustment_date > toDate) return false;
      if (mode !== 'HOD' && branchIdFilter && r.branch_id !== branchIdFilter && tt?.branch_id !== branchIdFilter) return false;
      if (facultyFilter && r.original_faculty_id !== facultyFilter && r.replacement_faculty_id !== facultyFilter) return false;
      if (subjectFilter && (tt?.subject_name ?? '') !== subjectFilter) return false;
      if (semesterFilter && !matchesSemesterFilter(tt?.semester ?? '', semesterFilter)) return false;
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      return true;
    });
  }, [rows, mode, yearFilter, fromDate, toDate, branchIdFilter, facultyFilter, subjectFilter, semesterFilter, statusFilter]);

  const totals = useMemo(() => summarizeAdjustments(filtered), [filtered]);

  const grouped = useMemo(
    () => (tab === 'HISTORY' ? [] : groupAdjustments(filtered, tab)),
    [filtered, tab]
  );

  const filterSummary = useMemo(() => {
    const parts: string[] = [`View: ${tab.replace(/_/g, ' ')}`];
    if (mode === 'HOD' && hodScope && !hodScope.invalid) parts.push(formatHodScopeLabel(hodScope));
    if (yearFilter) parts.push(`Year: ${yearFilter}`);
    if (fromDate || toDate) parts.push(`Range: ${fromDate || '...'} to ${toDate || '...'}`);
    if (mode !== 'HOD' && branchIdFilter) {
      const b = branches.find((x) => x.id === branchIdFilter);
      if (b) parts.push(`Branch: ${b.academic_level} ${b.branch_name}`);
    }
    if (semesterFilter) parts.push(`Sem: ${formatSemesterLabel(semesterFilter, semesters, 'short')}`);
    if (facultyFilter) parts.push(`Faculty: ${facultyOptions.find((f) => f.id === facultyFilter)?.name ?? ''}`);
    if (subjectFilter) parts.push(`Subject: ${subjectFilter}`);
    if (statusFilter !== 'ALL') parts.push(`Status: ${statusFilter}`);
    return parts.join(' | ');
  }, [tab, mode, hodScope, yearFilter, fromDate, toDate, branchIdFilter, branches, semesterFilter, semesters, facultyFilter, facultyOptions, subjectFilter, statusFilter]);

  const exportColumns =
    tab === 'HISTORY'
      ? ['Date', 'Time', 'Subject', 'Branch / Sem / Class', 'Requesting Faculty', 'Receiving Faculty', 'Status', 'Created', 'Responded', 'Rejection Note']
      : [tab === 'BY_FACULTY' ? 'Faculty' : tab === 'BY_BRANCH' ? 'Branch' : 'Subject', 'Total', 'Pending', 'Accepted', 'Rejected', 'Cancelled'];

  const exportRows =
    tab === 'HISTORY'
      ? filtered.map((r) => {
          const tt = getSingleRel(r.timetable);
          return [
            r.adjustment_date,
            tt ? `${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)}` : '—',
            tt?.subject_name ?? '—',
            tt ? `${tt.branch} / Sem-${tt.semester} / ${tt.class_name}` : '—',
            getSingleRel(r.original_faculty)?.name ?? '—',
            getSingleRel(r.replacement_faculty)?.name ?? '—',
            r.status,
            formatIst(r.created_at),
            formatIst(r.responded_at),
            r.rejection_reason ?? '—',
          ];
        })
      : grouped.map((g) => [g.label, g.total, g.pending, g.accepted, g.rejected, g.cancelled]);

  const pdfTitle = `Faculty Adjustment Report (${tab.replace(/_/g, ' ')})`;
  const derivedLevel: AcademicLevel | 'ALL' =
    mode === 'HOD' && hodScope?.academicLevel ? hodScope.academicLevel : 'ALL';

  const summaryParagraph = `Total adjustment requests: ${totals.total} (Pending: ${totals.pending}, Accepted: ${totals.accepted}, Rejected: ${totals.rejected}, Cancelled: ${totals.cancelled}). Strict read-only report honoring role and branch isolation.`;

  return (
    <div className="space-y-6">
      {!embedded && (
        <PageHeader
          title="Faculty Adjustment Reports"
          subtitle={
            mode === 'HOD' && hodScope && !hodScope.invalid
              ? `${formatHodScopeLabel(hodScope)} · Read-only monitoring & reports.`
              : 'Read-only faculty-to-faculty adjustment monitoring, summaries, and PDF/print exports.'
          }
          badge={
            <span className="badge-cyan inline-flex items-center gap-1">
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Read-Only
            </span>
          }
          backTo={mode === 'HOD' ? '/hod' : mode === 'ADMIN' ? '/admin' : '/timetable-coordinator'}
          backLabel="Back to Dashboard"
          actions={
            <PdfPrintButtons
              title={pdfTitle}
              subtitle={filterSummary}
              summaryParagraph={summaryParagraph}
              academicLevel={derivedLevel}
              branchId={mode === 'HOD' ? hodScope?.branchId ?? null : branchIdFilter || null}
              branches={branches}
              academicYear={yearFilter || null}
              semester={semesterFilter || null}
              periodLabel={fromDate || toDate ? `${fromDate || '...'} to ${toDate || '...'}` : undefined}
              columns={exportColumns}
              rows={exportRows}
              filename={`faculty_adjustment_${tab.toLowerCase()}`}
              orientation="landscape"
            />
          }
        />
      )}

      {embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
            {pdfTitle}
            <span className="badge-cyan inline-flex items-center gap-1">
              <Eye className="h-3 w-3" aria-hidden="true" />
              Read-Only
            </span>
          </div>
          <PdfPrintButtons
            title={pdfTitle}
            subtitle={filterSummary}
            summaryParagraph={summaryParagraph}
            academicLevel={derivedLevel}
            branchId={mode === 'HOD' ? hodScope?.branchId ?? null : branchIdFilter || null}
            branches={branches}
            academicYear={yearFilter || null}
            semester={semesterFilter || null}
            periodLabel={fromDate || toDate ? `${fromDate || '...'} to ${toDate || '...'}` : undefined}
            columns={exportColumns}
            rows={exportRows}
            filename={`faculty_adjustment_${tab.toLowerCase()}`}
            orientation="landscape"
          />
        </div>
      )}

      {migrationPending && (
        <div role="status" className="alert-warn text-xs">
          Adjustment records require Migration 042/043/044/045 in Supabase.
        </div>
      )}
      {error && <p role="alert" className="alert-error text-xs">{error}</p>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Total</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{totals.total}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Pending</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-amber-600 dark:text-amber-400">{totals.pending}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Accepted</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">{totals.accepted}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40]">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Rejected</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-rose-600 dark:text-rose-400">{totals.rejected}</div>
        </div>
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-3 dark:border-[#3B82F6]/25 dark:bg-[#111B40] col-span-2 sm:col-span-1">
          <div className="text-[11px] font-semibold text-[#475569] dark:text-[#B8C7E8]">Cancelled</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-[#475569] dark:text-[#B8C7E8]">{totals.cancelled}</div>
        </div>
      </div>

      <div className="no-print card-fintech space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Adjustment report view">
            {(
              [
                ['HISTORY', 'History'],
                ['BY_FACULTY', 'Faculty-Wise'],
                ['BY_BRANCH', 'Branch-Wise'],
                ['BY_SUBJECT', 'Subject-Wise'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={`min-h-[36px] rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  tab === k
                    ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#0B122C]'
                    : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={loadData}
            aria-label="Refresh adjustment report"
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-semibold text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select aria-label="Academic year filter" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Academic Years</option>
            {yearOptions.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <input aria-label="From date" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-full min-w-0 text-xs" />
          <input aria-label="To date" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-full min-w-0 text-xs" />
          {mode !== 'HOD' && (
            <BranchSelect
              id="adjrep-branch"
              mode="filter"
              valueKey="id"
              value={branchIdFilter}
              onChange={setBranchIdFilter}
              branches={branches}
              academicLevel="ALL"
            />
          )}
          <select aria-label="Faculty filter" value={facultyFilter} onChange={(e) => setFacultyFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Faculty</option>
            {facultyOptions.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select aria-label="Subject filter" value={subjectFilter} onChange={(e) => setSubjectFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Subjects</option>
            {subjectOptions.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select aria-label="Semester filter" value={semesterFilter} onChange={(e) => setSemesterFilter(e.target.value)} className="w-full min-w-0 text-xs">
            <option value="">All Semesters</option>
            {semesterOptions.map((s) => <option key={s} value={s}>{formatSemesterLabel(s, semesters, 'short')}</option>)}
          </select>
          <select aria-label="Status filter" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as 'ALL' | FacultyAdjustmentStatus)} className="w-full min-w-0 text-xs">
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="ACCEPTED">Accepted</option>
            <option value="REJECTED">Rejected</option>
            <option value="CANCELLED">Cancelled</option>
            <option value="ACTIVE">Legacy Active</option>
          </select>
        </div>
      </div>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : exportRows.length === 0 ? (
        <EmptyState icon={BarChart3} title="No adjustment records found" message="Adjust filters or await faculty adjustment requests." compact />
      ) : (
        <div className="table-shell" role="region" aria-label={pdfTitle} tabIndex={0}>
          <table className="min-w-[820px]">
            <caption className="sr-only">{pdfTitle}</caption>
            <thead>
              <tr>{exportColumns.map((c) => <th key={c} scope="col">{c}</th>)}</tr>
            </thead>
            <tbody>
              {exportRows.map((r, i) => (
                <tr key={i}>
                  {r.map((cell, ci) => (
                    <td key={ci} className={ci === 0 ? 'font-semibold whitespace-nowrap text-xs' : 'text-xs'}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default AdjustmentReportPanel;
