// src/components/hod/EventReportPanel.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, Eye, KeyRound, Printer, RefreshCw } from 'lucide-react';
import { BranchRow } from '../../lib/adminHelpers';
import {
  ConsolidatedEventNaacReport,
  EVENT_CATEGORIES,
  EventNaacAnalytics,
  EventRecord,
  EventReportSummary,
  EventStudentReportRow,
  fetchIndividualFeedbackResponse,
  getConsolidatedEventNaacReportRpc,
  getEventNaacAnalyticsRpc,
  getEventReportSummaryRpc,
  getEventStudentReportRpc,
  hodVerifyEventAttendanceRpc,
  NAAC_FORMULA_NOTE,
  NAAC_TEMPLATE_DISCLAIMER,
  retryEventAttendanceSyncRpc,
  setEventVerificationOtpRpc,
} from '../../lib/eventManagementHelpers';
import {
  exportConsolidatedNaacPdf,
  exportEventNaacExcel,
  exportEventNaacPdf,
  NAAC_REPORT_TYPES,
  NaacReportType,
  printEventNaacHtml,
} from '../../lib/eventNaacReports';
import { sanitizeErrorMessage } from '../../lib/security';
import { StatCard } from '../ui/DashboardCard';
import ModalDialog from '../ui/ModalDialog';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

interface EventReportPanelProps {
  event: EventRecord;
  branches: BranchRow[];
  onClose: () => void;
  onEventUpdated: () => void;
}

const PAGE_SIZE = 25;

const EventReportPanel: React.FC<EventReportPanelProps> = ({ event, branches, onClose, onEventUpdated }) => {
  const [tab, setTab] = useState<'analytics' | 'students' | 'consolidated' | 'otp'>('analytics');
  const [summary, setSummary] = useState<EventReportSummary | null>(null);
  const [analytics, setAnalytics] = useState<EventNaacAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [reportType, setReportType] = useState<NaacReportType>('EVENT_FEEDBACK');

  // Student-wise paginated state
  const [stuRows, setStuRows] = useState<EventStudentReportRow[]>([]);
  const [stuTotal, setStuTotal] = useState(0);
  const [stuOffset, setStuOffset] = useState(0);
  const [stuLoading, setStuLoading] = useState(false);
  const [fbFilter, setFbFilter] = useState('');
  const [attFilter, setAttFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [verifying, setVerifying] = useState(false);

  // Individual feedback modal
  const [indResp, setIndResp] = useState<{ student: string; submittedAt: string; items: any[] } | null>(null);

  // OTP configuration
  const [otpValue, setOtpValue] = useState('');
  const [otpExpiry, setOtpExpiry] = useState('');
  const [otpMaxAttempts, setOtpMaxAttempts] = useState('5');
  const [savingOtp, setSavingOtp] = useState(false);

  // Consolidated reports
  const [consFrom, setConsFrom] = useState('');
  const [consTo, setConsTo] = useState('');
  const [consCat, setConsCat] = useState('');
  const [consYear, setConsYear] = useState('');
  const [consData, setConsData] = useState<ConsolidatedEventNaacReport | null>(null);
  const [consLoading, setConsLoading] = useState(false);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [sumRes, anaRes] = await Promise.all([
      getEventReportSummaryRpc(event.id),
      getEventNaacAnalyticsRpc(event.id),
    ]);
    if (sumRes.error || anaRes.error) {
      setError(sanitizeErrorMessage(sumRes.error || anaRes.error, 'Failed to load event analytics.'));
    } else {
      setSummary(sumRes.data);
      setAnalytics(anaRes.data);
    }
    setLoading(false);
  }, [event.id]);

  const loadStudents = useCallback(async (offset = stuOffset) => {
    setStuLoading(true);
    setError(null);
    const { data, error: stErr } = await getEventStudentReportRpc({
      activityId: event.id,
      className: classFilter.trim() || null,
      feedbackStatus: fbFilter || null,
      attendanceStatus: attFilter || null,
      limit: PAGE_SIZE,
      offset,
    });
    if (stErr) {
      setError(sanitizeErrorMessage(stErr, 'Failed to load student-wise report.'));
    } else if (data) {
      setStuRows(data.rows ?? []);
      setStuTotal(data.total_count ?? 0);
      setStuOffset(offset);
      setSelectedIds(new Set());
    }
    setStuLoading(false);
  }, [event.id, classFilter, fbFilter, attFilter, stuOffset]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => {
    if (tab === 'students') {
      void loadStudents(0);
    }
  }, [tab, fbFilter, attFilter, classFilter]);

  const handleBatchVerify = async (ids: string[]) => {
    if (ids.length === 0 || verifying) return;
    setVerifying(true);
    setError(null);
    setSuccess(null);
    const { error: vErr } = await hodVerifyEventAttendanceRpc(event.id, ids);
    setVerifying(false);
    if (vErr) {
      setError(sanitizeErrorMessage(vErr, 'Failed to verify attendance.'));
      return;
    }
    setSuccess(`Verified physical attendance for ${ids.length} student(s).`);
    await Promise.all([loadAnalytics(), loadStudents(stuOffset)]);
  };

  const handleRetrySync = async (responseId: string) => {
    setError(null);
    const { error: rErr } = await retryEventAttendanceSyncRpc(responseId);
    if (rErr) {
      setError(sanitizeErrorMessage(rErr, 'Failed to retry attendance sync.'));
      return;
    }
    setSuccess('Attendance synchronization retried successfully.');
    await Promise.all([loadAnalytics(), loadStudents(stuOffset)]);
  };

  const handleViewResponse = async (row: EventStudentReportRow) => {
    if (!row.response_id) return;
    setError(null);
    const { data, error: rErr } = await fetchIndividualFeedbackResponse(row.response_id);
    if (rErr || !data) {
      setError(sanitizeErrorMessage(rErr, 'Unable to load student feedback response.'));
      return;
    }
    setIndResp({
      student: `${row.roll_no} — ${row.name}`,
      submittedAt: new Date(data.submitted_at).toLocaleString(),
      items: data.items,
    });
  };

  const handleSetOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpValue.trim() || !otpExpiry) {
      setError('OTP value and expiry date/time are required.');
      return;
    }
    setSavingOtp(true);
    setError(null);
    setSuccess(null);
    const { error: oErr } = await setEventVerificationOtpRpc(
      event.id,
      otpValue.trim(),
      new Date(otpExpiry).toISOString(),
      Number(otpMaxAttempts) || 5
    );
    setSavingOtp(false);
    if (oErr) {
      setError(sanitizeErrorMessage(oErr, 'Failed to configure event OTP.'));
      return;
    }
    setOtpValue('');
    setSuccess('Event OTP saved securely (hashed). Share the code verbally/on-screen with physically present students.');
    onEventUpdated();
  };

  const handleLoadConsolidated = async () => {
    setConsLoading(true);
    setError(null);
    const { data, error: cErr } = await getConsolidatedEventNaacReportRpc({
      academicYear: consYear.trim() || null,
      fromDate: consFrom || null,
      toDate: consTo || null,
      category: consCat || null,
    });
    if (cErr) {
      setError(sanitizeErrorMessage(cErr, 'Failed to load consolidated report.'));
    } else {
      setConsData(data);
    }
    setConsLoading(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#CBD5E1] pb-3 dark:border-[#3B82F6]/20">
        <div>
          <h2 className="section-title">Event Attendance &amp; Feedback — {event.title}</h2>
          <p className="text-xs text-[#64748B] dark:text-[#8294BC]">
            {event.activity_date} · Mode: {event.event_mode || 'Offline'} · Verification: {event.attendance_verification_mode || 'FEEDBACK_ONLY'}
          </p>
        </div>
        <button type="button" onClick={onClose} className="btn-inline-action text-xs">Close Report</button>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-[#E2E8F0] pb-2 dark:border-[#3B82F6]/20">
        {[
          { key: 'analytics', label: 'Summary & NAAC Analytics' },
          { key: 'students', label: 'Student-Wise Report' },
          { key: 'otp', label: 'Attendance OTP' },
          { key: 'consolidated', label: 'Consolidated NAAC Report' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key as any)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === t.key
                ? 'bg-[#2563EB] text-white dark:bg-[#00E5FF] dark:text-[#040715]'
                : 'bg-[#F2F6FC] text-[#475569] hover:bg-[#EFF6FF] dark:bg-[#111B40] dark:text-[#B8C7E8]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {tab === 'analytics' && (
        loading ? <LoadingSkeleton rows={4} /> : summary && analytics ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <StatCard label="Eligible" value={summary.total_eligible} accent="blue" />
              <StatCard label="Feedback" value={summary.total_feedback} hint={summary.feedback_pct !== null ? `${summary.feedback_pct}%` : undefined} accent="cyan" />
              <StatCard label="Att. Recorded" value={summary.total_attendance_recorded} hint={summary.attendance_recorded_pct !== null ? `${summary.attendance_recorded_pct}%` : undefined} accent="blue" />
              <StatCard label="Att. Verified" value={summary.total_attendance_verified} hint={summary.attendance_verified_pct !== null ? `${summary.attendance_verified_pct}%` : undefined} accent="cyan" />
              <StatCard label="Pending FB" value={summary.pending_feedback} accent="magenta" />
            </div>

            <div className="card-fintech space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-sm text-[#0B122C] dark:text-[#F4F7FF]">NAAC-Oriented Dimension Averages</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="Select NAAC report type" value={reportType} onChange={(e) => setReportType(e.target.value as NaacReportType)} className="text-xs">
                    {NAAC_REPORT_TYPES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                  </select>
                  <button type="button" onClick={() => void exportEventNaacPdf(reportType, event, summary, analytics, branches).catch((err) => setError(sanitizeErrorMessage(err, 'PDF export failed.')))} className="btn-fintech text-xs">
                    <Download className="h-3.5 w-3.5" aria-hidden="true" /> PDF
                  </button>
                  <button type="button" onClick={() => void exportEventNaacExcel(reportType, event, summary, analytics).catch((err) => setError(sanitizeErrorMessage(err, 'Excel export failed.')))} className="btn-fintech-secondary text-xs">
                    Excel
                  </button>
                  <button type="button" onClick={() => void printEventNaacHtml(reportType, event, summary, analytics, branches).catch((err) => setError(sanitizeErrorMessage(err, 'HTML export failed.')))} className="btn-fintech-secondary text-xs">
                    <Printer className="h-3.5 w-3.5" aria-hidden="true" /> Print HTML
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {(['SPEAKER', 'CONTENT', 'ORGANIZATION', 'OVERALL'] as const).map((dim) => {
                  const d = analytics.dimensions[dim];
                  return (
                    <div key={dim} className="rounded-xl border border-[#CBD5E1] p-3 dark:border-[#3B82F6]/25">
                      <div className="text-[11px] font-bold uppercase text-[#64748B] dark:text-[#8294BC]">{dim}</div>
                      <div className="mt-1 text-lg font-bold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                        {d ? `${d.avg_rating.toFixed(2)} / 5` : '—'}
                      </div>
                      <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                        {d ? `n=${d.valid_count} · ${d.score_pct}%` : 'No numeric responses'}
                      </div>
                    </div>
                  );
                })}
                <div className="rounded-xl border border-[#CBD5E1] p-3 dark:border-[#3B82F6]/25">
                  <div className="text-[11px] font-bold uppercase text-[#64748B] dark:text-[#8294BC]">Recommend</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                    {analytics.recommendation.recommendation_pct !== null ? `${analytics.recommendation.recommendation_pct}%` : '—'}
                  </div>
                  <div className="text-[11px] text-[#64748B] dark:text-[#8294BC]">
                    {analytics.recommendation.yes_count}/{analytics.recommendation.valid_count} Yes
                  </div>
                </div>
              </div>

              <p className="text-[11px] text-[#64748B] dark:text-[#8294BC]">{NAAC_FORMULA_NOTE}</p>
              <p className="text-[11px] italic text-amber-700 dark:text-amber-300">{NAAC_TEMPLATE_DISCLAIMER}</p>
            </div>

            <div className="table-shell" role="region" aria-label="Question-wise feedback analytics" tabIndex={0}>
              <table className="min-w-[640px]">
                <thead>
                  <tr>
                    <th scope="col">Section</th>
                    <th scope="col">Question</th>
                    <th scope="col">Valid (n)</th>
                    <th scope="col">Blank</th>
                    <th scope="col">Avg (/5)</th>
                    <th scope="col">Score %</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.questions.length === 0 ? (
                    <tr><td colSpan={6} className="text-center text-sm text-[#64748B]">No questions or dynamic responses yet.</td></tr>
                  ) : analytics.questions.map((q) => (
                    <tr key={q.question_id}>
                      <td className="text-xs text-[#64748B] dark:text-[#8294BC]">{q.section_title}</td>
                      <td className="text-sm">{q.question_text}</td>
                      <td className="tabular-nums">{q.valid_count}</td>
                      <td className="tabular-nums">{q.blank_count}</td>
                      <td className="tabular-nums font-semibold">{q.avg_rating !== null ? q.avg_rating.toFixed(2) : '-'}</td>
                      <td className="tabular-nums">{q.score_pct !== null ? `${q.score_pct}%` : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {analytics.comments.length > 0 && (
              <div className="card-fintech space-y-2">
                <h3 className="font-bold text-sm">Student Suggestions &amp; Comments ({analytics.comments.length})</h3>
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {analytics.comments.map((c, idx) => (
                    <div key={idx} className="rounded-lg border border-[#E2E8F0] p-2.5 text-xs dark:border-[#3B82F6]/20">
                      <div className="font-semibold text-[#475569] dark:text-[#B8C7E8]">{c.question_text}</div>
                      <div className="mt-1 text-[#0B122C] dark:text-[#F4F7FF]">{c.comment}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : <EmptyState icon={Eye} title="No analytics available" message="Publish the event and collect responses to view analytics." compact />
      )}

      {tab === 'students' && (
        <div className="space-y-4">
          <div className="card-fintech flex flex-wrap items-center gap-2">
            <select aria-label="Filter feedback status" value={fbFilter} onChange={(e) => setFbFilter(e.target.value)} className="text-xs">
              <option value="">All Feedback Status</option>
              <option value="SUBMITTED">Submitted (Dynamic)</option>
              <option value="SUBMITTED_LEGACY">Submitted (Legacy)</option>
              <option value="PENDING">Pending</option>
            </select>
            <select aria-label="Filter attendance status" value={attFilter} onChange={(e) => setAttFilter(e.target.value)} className="text-xs">
              <option value="">All Attendance Status</option>
              <option value="VERIFIED">Verified</option>
              <option value="RECORDED_UNVERIFIED">Recorded (Unverified)</option>
              <option value="NOT_RECORDED">Not Recorded</option>
            </select>
            <input placeholder="Filter class (e.g. A)" value={classFilter} onChange={(e) => setClassFilter(e.target.value)} className="w-36 text-xs" />
            <button type="button" disabled={selectedIds.size === 0 || verifying} onClick={() => void handleBatchVerify(Array.from(selectedIds))} className="btn-fintech text-xs disabled:opacity-50 ml-auto">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> Verify Selected ({selectedIds.size})
            </button>
          </div>

          {stuLoading ? <LoadingSkeleton rows={5} /> : (
            <div className="table-shell" role="region" aria-label="Student-wise event report" tabIndex={0}>
              <table className="min-w-[760px]">
                <thead>
                  <tr>
                    <th scope="col"><span className="sr-only">Select</span></th>
                    <th scope="col">Student Name</th>
                    <th scope="col">Roll Number</th>
                    <th scope="col">Branch</th>
                    <th scope="col">Class</th>
                    <th scope="col">Feedback</th>
                    <th scope="col">Attendance</th>
                    <th scope="col" className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {stuRows.length === 0 ? (
                    <tr><td colSpan={8} className="text-center text-sm text-[#64748B]">No matching students found.</td></tr>
                  ) : stuRows.map((r) => (
                    <tr key={r.student_id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${r.name}`}
                          checked={selectedIds.has(r.student_id)}
                          onChange={(e) => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(r.student_id);
                              else next.delete(r.student_id);
                              return next;
                            });
                          }}
                        />
                      </td>
                      <td className="font-semibold">{r.name}</td>
                      <td className="tabular-nums">{r.roll_no}</td>
                      <td>{`${r.academic_level === 'DEGREE' ? 'Deg' : 'Dip'} · ${r.branch}`}</td>
                      <td>{`${r.year} ${r.semester} ${r.class_name}`}</td>
                      <td>
                        <span className={r.feedback_status === 'PENDING' ? 'badge-amber' : 'badge-green'}>
                          {r.feedback_status === 'SUBMITTED_LEGACY' ? 'Submitted (Legacy)' : r.feedback_status === 'SUBMITTED' ? 'Submitted' : 'Pending'}
                        </span>
                      </td>
                      <td>
                        <span className={r.attendance_status === 'VERIFIED' ? 'badge-green' : r.attendance_status === 'RECORDED_UNVERIFIED' ? 'badge-amethyst' : 'badge-amber'}>
                          {r.attendance_status === 'VERIFIED' ? 'Verified' : r.attendance_status === 'RECORDED_UNVERIFIED' ? 'Recorded (Unverified)' : 'Not Recorded'}
                        </span>
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {r.response_id && (
                          <button type="button" onClick={() => void handleViewResponse(r)} className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]">View Feedback</button>
                        )}
                        {r.response_id && r.attendance_sync_status === 'FAILED' && (
                          <button type="button" onClick={() => void handleRetrySync(r.response_id!)} className="btn-inline-action text-xs text-amber-600">
                            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Retry Sync
                          </button>
                        )}
                        {r.attendance_status !== 'VERIFIED' && (
                          <button type="button" disabled={verifying} onClick={() => void handleBatchVerify([r.student_id])} className="btn-inline-action text-xs text-emerald-600">Verify</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-[#64748B] dark:text-[#8294BC]">
            <span>Showing {stuTotal === 0 ? 0 : stuOffset + 1}–{Math.min(stuOffset + PAGE_SIZE, stuTotal)} of {stuTotal}</span>
            <div className="flex gap-2">
              <button type="button" disabled={stuOffset === 0} onClick={() => void loadStudents(Math.max(0, stuOffset - PAGE_SIZE))} className="btn-fintech-secondary text-xs disabled:opacity-40">Previous</button>
              <button type="button" disabled={stuOffset + PAGE_SIZE >= stuTotal} onClick={() => void loadStudents(stuOffset + PAGE_SIZE)} className="btn-fintech-secondary text-xs disabled:opacity-40">Next</button>
            </div>
          </div>
        </div>
      )}

      {tab === 'otp' && (
        <form onSubmit={handleSetOtp} className="card-fintech space-y-4 max-w-lg">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
            <h3 className="font-bold text-sm">Configure Physical Attendance OTP</h3>
          </div>
          <p className="text-xs text-[#64748B] dark:text-[#8294BC]">
            Stored exclusively as a bcrypt hash inside protected table <code>event_attendance_otps</code>. Never exposed to students. Rate limited to 3 attempts/minute.
          </p>
          <div>
            <label htmlFor="ev-otp-val" className="form-label">Event OTP (4–12 chars) *</label>
            <input id="ev-otp-val" required minLength={4} maxLength={12} placeholder="e.g. 482910" value={otpValue} onChange={(e) => setOtpValue(e.target.value)} className="w-full" />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ev-otp-exp" className="form-label">Expires At *</label>
              <input id="ev-otp-exp" type="datetime-local" required value={otpExpiry} onChange={(e) => setOtpExpiry(e.target.value)} className="w-full" />
            </div>
            <div>
              <label htmlFor="ev-otp-max" className="form-label">Max Attempts</label>
              <input id="ev-otp-max" type="number" min={1} max={20} value={otpMaxAttempts} onChange={(e) => setOtpMaxAttempts(e.target.value)} className="w-full" />
            </div>
          </div>
          <button type="submit" disabled={savingOtp} className="btn-fintech text-xs sm:text-sm disabled:opacity-50">
            {savingOtp ? 'Saving...' : 'Save & Activate OTP'}
          </button>
        </form>
      )}

      {tab === 'consolidated' && (
        <div className="space-y-4">
          <div className="card-fintech flex flex-wrap items-end gap-3">
            <div>
              <label className="form-label text-xs">From Date</label>
              <input type="date" value={consFrom} onChange={(e) => setConsFrom(e.target.value)} className="text-xs" />
            </div>
            <div>
              <label className="form-label text-xs">To Date</label>
              <input type="date" value={consTo} onChange={(e) => setConsTo(e.target.value)} className="text-xs" />
            </div>
            <div>
              <label className="form-label text-xs">Category</label>
              <select value={consCat} onChange={(e) => setConsCat(e.target.value)} className="text-xs">
                <option value="">All Categories</option>
                {EVENT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="form-label text-xs">Academic Year</label>
              <input placeholder="e.g. 2026-27" value={consYear} onChange={(e) => setConsYear(e.target.value)} className="w-32 text-xs" />
            </div>
            <button type="button" onClick={() => void handleLoadConsolidated()} className="btn-fintech text-xs">Load Consolidated</button>
            {consData && (
              <button
                type="button"
                onClick={() => void exportConsolidatedNaacPdf(consData, `${consFrom || 'All'} to ${consTo || 'Present'}`, branches, event.branch_id).catch((err) => setError(sanitizeErrorMessage(err, 'Consolidated PDF failed.')))}
                className="btn-fintech-secondary text-xs"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export PDF
              </button>
            )}
          </div>
          {consLoading ? <LoadingSkeleton rows={4} /> : consData && (
            <div className="table-shell" role="region" aria-label="Consolidated NAAC event report" tabIndex={0}>
              <table className="min-w-[780px]">
                <thead>
                  <tr>
                    <th scope="col">Event</th>
                    <th scope="col">Category</th>
                    <th scope="col">Date</th>
                    <th scope="col">Eligible</th>
                    <th scope="col">Att. Rec.</th>
                    <th scope="col">Att. Ver.</th>
                    <th scope="col">Responses</th>
                    <th scope="col">Overall /5</th>
                    <th scope="col">Rec %</th>
                  </tr>
                </thead>
                <tbody>
                  {consData.events.map((e) => (
                    <tr key={e.activity_id}>
                      <td className="font-semibold">{e.title}</td>
                      <td>{e.event_category}</td>
                      <td className="tabular-nums">{e.activity_date}</td>
                      <td className="tabular-nums">{e.summary.total_eligible}</td>
                      <td className="tabular-nums">{e.summary.total_attendance_recorded}</td>
                      <td className="tabular-nums">{e.summary.total_attendance_verified}</td>
                      <td className="tabular-nums">{e.analytics.total_responses}</td>
                      <td className="tabular-nums">{e.analytics.dimensions.OVERALL ? e.analytics.dimensions.OVERALL.avg_rating.toFixed(2) : '-'}</td>
                      <td className="tabular-nums">{e.analytics.recommendation.recommendation_pct !== null ? `${e.analytics.recommendation.recommendation_pct}%` : '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ModalDialog open={Boolean(indResp)} onClose={() => setIndResp(null)} title={`Feedback — ${indResp?.student ?? ''}`} subtitle={indResp?.submittedAt} maxWidthClass="max-w-2xl">
        <div className="space-y-3">
          {(indResp?.items ?? []).map((item, idx) => (
            <div key={idx} className="rounded-lg border border-[#E2E8F0] p-3 text-sm dark:border-[#3B82F6]/20">
              <div className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{idx + 1}. {item.question_text}</div>
              <div className="mt-1 text-[#475569] dark:text-[#B8C7E8]">
                {item.answer_text ?? (item.answer_numeric !== null && item.answer_numeric !== undefined ? String(item.answer_numeric) : '— (blank)')}
              </div>
            </div>
          ))}
        </div>
      </ModalDialog>
    </div>
  );
};

export default EventReportPanel;
