// src/pages/faculty/FacultyDashboard.tsx
import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckSquare,
  FileQuestion,
  FileText,
  FlaskConical,
  FolderOpen,
  Megaphone,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { AcademicLevel, BranchRow, formatBranchLabel } from '../../lib/adminHelpers';
import { getCurrentFacultyContext } from '../../lib/facultyHelpers';
import {
  buildDailyEffectiveSchedule,
  FacultyAdjustmentRow,
  fetchFacultyAdjustmentsSafe,
  getLocalIsoToday,
  getNextDateForWeekdayIst,
  getSingleRel,
  isLectureDateTimePastIst,
} from '../../lib/adjustmentHelpers';
import {
  confirmPracticalConductedRpc,
  fetchPracticalCompletionsSafe,
  isPracticalComplianceEligible,
  PracticalCompletionRow,
} from '../../lib/complianceHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import FacultyAdjustmentsInbox from '../../components/faculty/FacultyAdjustmentsInbox';
import RequestAdjustmentModal, {
  RequestAdjustmentLectureInfo,
} from '../../components/faculty/RequestAdjustmentModal';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import { ActionTile, StatCard } from '../../components/ui/DashboardCard';
import { NeonHorizontalBarList, NeonVerticalBarChart } from '../../components/ui/NeonCharts';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterYearChange,
  SemesterRow,
} from '../../lib/semesterHelpers';
import {
  filterAllocationsBySection,
  formatSubjectTypeLabel,
  getSubjectTypeBadgeClass,
} from '../../lib/subjectHelpers';

const sections = [
  { name: 'Theory Attendance', desc: 'Roll number attendance, reports & corrections', path: '/faculty/attendance', icon: CheckSquare },
  { name: 'Practical Management', desc: 'Schedule practicals, grade & view reports', path: '/faculty/practicals', icon: FlaskConical },
  { name: 'Assignments', desc: 'Upload assignments and review submissions', path: '/faculty/assignments', icon: FileText },
  { name: 'Question Bank', desc: 'Upload and manage question banks', path: '/faculty/question-bank', icon: FileQuestion },
  { name: 'Notes', desc: 'Share and manage study notes', path: '/faculty/notes', icon: BookOpen },
  { name: 'Announcements', desc: 'Publish class announcements', path: '/faculty/announcements', icon: Megaphone },
  { name: 'Course File Management', desc: 'Lab documents & teaching plans', path: '/faculty/course-files', icon: FolderOpen },
  { name: 'Defaulter Management', desc: 'Assign activities and export reports', path: '/faculty/defaulters', icon: AlertTriangle },
];

const FacultyDashboard: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [facultyId, setFacultyId] = useState<string | null>(null);
  const [facultyLevel, setFacultyLevel] = useState<AcademicLevel | null>(null);
  const [facultyDepartment, setFacultyDepartment] = useState<string | null>(null);
  const [assignedBranches, setAssignedBranches] = useState<BranchRow[]>([]);
  const [timetable, setTimetable] = useState<any[]>([]);
  const [allocations, setAllocations] = useState<any[]>([]);
  const [scheduleDate, setScheduleDate] = useState<string>(() => getLocalIsoToday());
  const [dailyAdjustments, setDailyAdjustments] = useState<FacultyAdjustmentRow[]>([]);
  const [dailyCompletions, setDailyCompletions] = useState<PracticalCompletionRow[]>([]);
  const [dailyAdjReloadKey, setDailyAdjReloadKey] = useState(0);
  const [reqAdjLecture, setReqAdjLecture] = useState<RequestAdjustmentLectureInfo | null>(null);
  const [reqAdjInitialDate, setReqAdjInitialDate] = useState<string | null>(null);
  const [confirmingSlotKey, setConfirmingSlotKey] = useState<string | null>(null);
  const [compActionMsg, setCompActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [adjMigrationPending, setAdjMigrationPending] = useState(false);
  const [loadingDailyAdj, setLoadingDailyAdj] = useState(false);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [loadingTt, setLoadingTt] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'FACULTY') return;
    let cancelled = false;
    const loadTimetable = async () => {
      setLoadingTt(true);
      setError(null);
      const [ctx, semRes] = await Promise.all([
        getCurrentFacultyContext(user?.email),
        fetchSemestersSafe(),
      ]);
      if (cancelled) return;
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
      setFacultyLevel(ctx.academicLevel);
      setFacultyDepartment(ctx.department);
      setAssignedBranches(ctx.assignedBranches);
      if (ctx.error) {
        setError(sanitizeErrorMessage(ctx.error, 'Failed to load faculty context.'));
        setLoadingTt(false);
        return;
      }
      if (semRes.error) {
        setError(semRes.error);
      }
      if (ctx.facultyId) {
        setFacultyId(ctx.facultyId);
        let ttRes = await supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,subject_id,year,branch,branch_id,academic_level,semester,class_name,adjusted_at,original_faculty_id,classroom:classroom_id(id,name),subject:subject_id(id,subject_type)')
          .eq('faculty_id', ctx.facultyId)
          .order('day_of_week')
          .order('start_time');
        if (cancelled) return;
        if (ttRes.error && String(ttRes.error?.code ?? '') === 'PGRST200') {
          ttRes = (await supabase
            .from('timetables')
            .select('id,day_of_week,start_time,end_time,subject_name,subject_id,year,branch,branch_id,academic_level,semester,class_name,adjusted_at,original_faculty_id,classroom:classroom_id(id,name)')
            .eq('faculty_id', ctx.facultyId)
            .order('day_of_week')
            .order('start_time')) as any;
          if (cancelled) return;
        }
        if (ttRes.error) setError(sanitizeErrorMessage(ttRes.error, 'Failed to load schedule data.'));
        setTimetable(ttRes.data ?? []);
        setAllocations(ctx.allocations);
      }
      setLoadingTt(false);
    };
    loadTimetable();
    return () => {
      cancelled = true;
    };
  }, [role, user?.email]);

  useEffect(() => {
    if (role !== 'FACULTY' || !facultyId || !scheduleDate) return;
    let cancelled = false;
    const loadDailyAdj = async () => {
      setLoadingDailyAdj(true);
      const [res, compRes] = await Promise.all([
        fetchFacultyAdjustmentsSafe({
          facultyId,
          adjustmentDate: scheduleDate,
          statuses: ['ACCEPTED'],
        }),
        fetchPracticalCompletionsSafe({
          scheduledDate: scheduleDate,
          facultyId,
        }),
      ]);
      if (!cancelled) {
        setAdjMigrationPending(res.migrationPending || compRes.migrationPending);
        setDailyAdjustments(res.error ? [] : res.data);
        setDailyCompletions(compRes.error ? [] : compRes.data);
        setLoadingDailyAdj(false);
      }
    };
    loadDailyAdj();
    return () => {
      cancelled = true;
    };
  }, [role, facultyId, scheduleDate, dailyAdjReloadKey]);

  const completedTimetableIds = React.useMemo(
    () => new Set(dailyCompletions.map((c) => c.timetable_id)),
    [dailyCompletions]
  );

  const handleConfirmConducted = async (slotKey: string, timetableId: string) => {
    if (confirmingSlotKey) return;
    setConfirmingSlotKey(slotKey);
    setCompActionMsg(null);
    const res = await confirmPracticalConductedRpc({
      timetableId,
      scheduledDate: scheduleDate,
    });
    setConfirmingSlotKey(null);
    if (res.error) {
      setCompActionMsg({ type: 'err', text: res.error });
      return;
    }
    setCompActionMsg({ type: 'ok', text: `Practical completion confirmed for ${scheduleDate}.` });
    setDailyAdjReloadKey((k) => k + 1);
  };

  const dailySchedule = React.useMemo(
    () =>
      facultyId
        ? buildDailyEffectiveSchedule({
          selectedDate: scheduleDate,
          facultyId,
          weeklyTimetable: timetable,
          adjustments: dailyAdjustments,
        })
        : { weekday: null, effectiveSlots: [], adjustedOutSlots: [] },
    [facultyId, scheduleDate, timetable, dailyAdjustments]
  );

  const filteredTimetable = React.useMemo(
    () =>
      timetable.filter(
        (t) =>
          matchesYearFilter(t.year, yearFilter) &&
          matchesSemesterFilter(t.semester, semesterFilter)
      ),
    [timetable, yearFilter, semesterFilter]
  );

  const existingTtYears = React.useMemo(() => timetable.map((t) => t.year), [timetable]);
  const existingTtSemesters = React.useMemo(
    () => timetable.filter((t) => matchesYearFilter(t.year, yearFilter)).map((t) => t.semester),
    [timetable, yearFilter]
  );

  const theoryAllocations = React.useMemo(
    () => filterAllocationsBySection(allocations, 'THEORY'),
    [allocations]
  );

  const practicalAllocations = React.useMemo(
    () => filterAllocationsBySection(allocations, 'PRACTICAL'),
    [allocations]
  );

  const facMetrics = React.useMemo(() => {
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const todayName = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
      new Date().getDay()
    ];
    const dayCounts = new Map<string, number>();
    const subjectCounts = new Map<string, number>();
    let adjustedCount = 0;

    filteredTimetable.forEach((t) => {
      const d = String(t.day_of_week ?? '').trim();
      if (d) dayCounts.set(d, (dayCounts.get(d) ?? 0) + 1);
      const sub = String(t.subject_name ?? '').trim();
      if (sub) subjectCounts.set(sub, (subjectCounts.get(sub) ?? 0) + 1);
      if (t.adjusted_at || t.original_faculty_id) adjustedCount += 1;
    });

    const uniqueSubjects = new Set(allocations.map((a) => String(a.subject_name ?? '').trim()).filter(Boolean));
    const dayBars = days.map((d) => ({
      label: d,
      shortLabel: d.slice(0, 3),
      value: dayCounts.get(d) ?? 0,
      hint: `${d}: ${dayCounts.get(d) ?? 0} lectures`,
    }));

    const subjectRows = Array.from(subjectCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, cnt], idx) => ({
        id: name,
        label: name,
        value: cnt,
        maxValue: Math.max(1, filteredTimetable.length),
        rightText: `${cnt} / wk`,
        accent: (idx === 0 ? 'cyan' : idx === 1 ? 'blue' : 'purple') as 'cyan' | 'blue' | 'purple',
      }));

    return {
      subjectCount: uniqueSubjects.size,
      allocationCount: allocations.length,
      weeklyLectures: filteredTimetable.length,
      todayLectures: dayCounts.get(todayName) ?? 0,
      todayName,
      adjustedCount,
      dayBars,
      subjectRows,
    };
  }, [allocations, filteredTimetable]);

  if (role !== 'FACULTY') {
    return <p className="alert-error">Access denied. Faculty only.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty Dashboard"
        subtitle={
          assignedBranches.length > 0
            ? `Assigned Branches: ${assignedBranches.map((b) => formatBranchLabel(b, true)).join(' · ')}`
            : 'Manage lectures, practicals, course materials, and student progress.'
        }
      />

      <SemesterMigrationNotice show={semMigrationPending} />

      {error && <p role="alert" className="alert-error">{error}</p>}

      {!loadingTt && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard label="Allocated Subjects" value={facMetrics.subjectCount} accent="blue" hint={`${facMetrics.allocationCount} class batches`} />
          <StatCard label="Weekly Lectures" value={facMetrics.weeklyLectures} accent="cyan" hint="Filtered timetable slots" />
          <StatCard label={`Today (${facMetrics.todayName})`} value={facMetrics.todayLectures} accent="purple" hint="Scheduled today" />
          <StatCard
            label="Legacy Pre-042 Overrides"
            value={facMetrics.adjustedCount}
            accent={facMetrics.adjustedCount > 0 ? 'magenta' : 'emerald'}
            hint={facMetrics.adjustedCount > 0 ? 'Old 007 in-place marker (read-only)' : 'Standard weekly schedule'}
          />
        </div>
      )}

      {!loadingTt && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-6 min-w-0 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Weekly Lecture Schedule Load</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Mon–Sat lectures from your current timetable filter</p>
            </div>
            <NeonVerticalBarChart data={facMetrics.dayBars} primaryLabel="Lectures" emptyMessage="No scheduled lectures in filter." />
          </div>
          <div className="lg:col-span-6 min-w-0 card-fintech space-y-4">
            <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Weekly Lectures by Subject</h2>
              <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Active subject frequency in your timetable</p>
            </div>
            <NeonHorizontalBarList rows={facMetrics.subjectRows} emptyMessage="No lectures matched to subjects yet." />
          </div>
        </div>
      )}

      <div className="no-print grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {sections.map((sec, idx) => (
          <ActionTile
            key={sec.path}
            title={sec.name}
            description={sec.desc}
            to={sec.path}
            icon={sec.icon}
            accent={idx % 3 === 0 ? 'blue' : idx % 3 === 1 ? 'cyan' : 'purple'}
          />
        ))}
      </div>

      <div className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="section-title">Daily Schedule &amp; Date-Wise Adjustments</h2>
            <p className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
              {dailySchedule.weekday
                ? `${scheduleDate} · ${dailySchedule.weekday} — reflects accepted substitute adjustments without altering your weekly timetable.`
                : 'Select a date to view effective lectures and accepted substitute adjustments.'}
            </p>
          </div>
          <div className="no-print w-full sm:w-auto">
            <label htmlFor="fac-daily-date" className="sr-only">Select schedule date</label>
            <input
              id="fac-daily-date"
              type="date"
              value={scheduleDate}
              onChange={(e) => setScheduleDate(e.target.value)}
              className="w-full sm:w-auto"
            />
          </div>
        </div>

        {adjMigrationPending && (
          <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
            Adjustment approval and practical completion confirmation require Migration 042/043. Showing regular weekly slots only.
          </p>
        )}

        {compActionMsg && (
          <p role={compActionMsg.type === 'err' ? 'alert' : 'status'} className={compActionMsg.type === 'err' ? 'alert-error text-xs' : 'alert-success text-xs'}>
            {compActionMsg.text}
          </p>
        )}

        {loadingTt || loadingDailyAdj ? (
          <LoadingSkeleton rows={2} />
        ) : dailySchedule.weekday === 'Sunday' ? (
          <EmptyState message="Sunday — no lectures scheduled." compact />
        ) : dailySchedule.effectiveSlots.length === 0 && dailySchedule.adjustedOutSlots.length === 0 ? (
          <EmptyState message={`No lectures scheduled or substituted on ${scheduleDate} (${dailySchedule.weekday ?? ''}).`} compact />
        ) : (
          <div className="space-y-4">
            {dailySchedule.effectiveSlots.length > 0 && (
              <div className="space-y-2.5">
                {dailySchedule.effectiveSlots.map((slot) => (
                  <div
                    key={slot.key}
                    className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${slot.kind === 'SUBSTITUTE'
                      ? 'border-[#00E5FF]/50 bg-[#EFF6FF]/70 dark:border-[#00E5FF]/40 dark:bg-[#172554]/70'
                      : 'border-[#CBD5E1] bg-[#F8FAFC] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80'
                      }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold tabular-nums text-[#2563EB] dark:text-[#00E5FF]">
                          {`${slot.start_time.slice(0, 5)} – ${slot.end_time.slice(0, 5)}`}
                        </span>
                        <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                          {slot.subject_name}
                        </span>
                        {slot.kind === 'SUBSTITUTE' ? (
                          <span className="badge-cyan">Substitute Lecture</span>
                        ) : (
                          <span className="badge-neutral">Regular</span>
                        )}
                      </div>
                      <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {`${slot.year ? `${slot.year} · ` : ''}${slot.branch} / ${formatSemesterLabel(slot.semester, semesters, 'short')} / ${slot.class_name}${slot.classroomName ? ` · Room ${slot.classroomName}` : ''}`}
                      </div>
                      {slot.kind === 'SUBSTITUTE' && (
                        <div className="text-xs text-[#1D4ED8] dark:text-[#00E5FF]">
                          Covering for {slot.otherFacultyName ?? 'Original Faculty'}
                          {slot.reason ? ` · Reason: ${slot.reason}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="no-print flex flex-wrap items-center gap-2 max-w-full">
                      {slot.kind === 'REGULAR' && !isLectureDateTimePastIst(scheduleDate, slot.end_time) && (
                        <button
                          type="button"
                          onClick={() => {
                            setReqAdjInitialDate(scheduleDate);
                            setReqAdjLecture({
                              timetableId: slot.timetableId,
                              subjectName: slot.subject_name,
                              dayOfWeek: slot.day_of_week,
                              startTime: slot.start_time,
                              endTime: slot.end_time,
                              branch: slot.branch,
                              semester: slot.semester,
                              className: slot.class_name,
                              classroomName: slot.classroomName,
                            });
                          }}
                          className="inline-flex min-h-[38px] items-center rounded-lg border border-[#93C5FD] bg-[#EFF6FF] px-3 py-1.5 text-xs font-semibold text-[#1D4ED8] transition hover:border-[#2563EB] dark:border-[#00E5FF]/40 dark:bg-[#172554]/80 dark:text-[#00E5FF] dark:hover:border-[#00E5FF]"
                        >
                          Request Adjustment
                        </button>
                      )}
                      {isPracticalComplianceEligible(slot.subjectType) && (
                        completedTimetableIds.has(slot.timetableId) ? (
                          <span className="badge-green">Conducted Confirmed</span>
                        ) : (
                          <button
                            type="button"
                            disabled={confirmingSlotKey === slot.key || adjMigrationPending}
                            onClick={() => handleConfirmConducted(slot.key, slot.timetableId)}
                            className="inline-flex min-h-[38px] items-center rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-500/40 dark:bg-emerald-950/35 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
                          >
                            {confirmingSlotKey === slot.key ? 'Confirming...' : 'Confirm Conducted'}
                          </button>
                        )
                      )}
                      {slot.kind === 'SUBSTITUTE' && slot.adjustmentId && (
                        <Link
                          to={`/faculty/attendance?adjustmentId=${encodeURIComponent(slot.adjustmentId)}`}
                          className="btn-fintech text-xs shrink-0"
                        >
                          Mark Attendance
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {dailySchedule.adjustedOutSlots.length > 0 && (
              <div className="space-y-2 border-t border-[#E2E8F0] pt-3 dark:border-[#3B82F6]/20">
                <h3 className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  Adjusted Out on {scheduleDate} (Not Assigned to You)
                </h3>
                {dailySchedule.adjustedOutSlots.map((slot) => (
                  <div
                    key={slot.key}
                    className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-500/30 dark:bg-amber-950/25"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="badge-amber">Adjusted Out</span>
                      <span className="text-xs font-bold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">
                        {`${slot.start_time.slice(0, 5)} – ${slot.end_time.slice(0, 5)}`}
                      </span>
                      <span className="text-sm font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                        {slot.subject_name}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                      {`${slot.branch} / ${formatSemesterLabel(slot.semester, semesters, 'short')} / ${slot.class_name}${slot.classroomName ? ` · Room ${slot.classroomName}` : ''} · Covered by ${slot.otherFacultyName ?? 'Substitute Faculty'}`}
                      {slot.reason ? ` · Reason: ${slot.reason}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {facultyId && (
        <FacultyAdjustmentsInbox
          facultyId={facultyId}
          semesters={semesters}
          reloadKey={dailyAdjReloadKey}
          onChanged={() => setDailyAdjReloadKey((k) => k + 1)}
        />
      )}

      <RequestAdjustmentModal
        open={Boolean(reqAdjLecture)}
        onClose={() => setReqAdjLecture(null)}
        lecture={reqAdjLecture}
        initialDate={reqAdjInitialDate}
        semesters={semesters}
        onSuccess={() => {
          setCompActionMsg({
            type: 'ok',
            text: 'Adjustment request sent (PENDING). Track status in Sent Requests.',
          });
          setDailyAdjReloadKey((k) => k + 1);
        }}
      />

      <div className="card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="section-title">My Lecture Timetable</h2>
          <div className="no-print flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="w-full sm:w-auto sm:min-w-[165px]">
              <AcademicYearSelect
                id="fac-tt-year"
                ariaLabel="Filter timetable by academic year"
                mode="filter"
                value={yearFilter}
                onChange={(nextYear) => {
                  setYearFilter(nextYear);
                  setSemesterFilter((prev) =>
                    resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', facultyLevel)
                  );
                }}
                semesters={semesters}
                academicLevel={facultyLevel}
                existingValues={existingTtYears}
              />
            </div>
            <div className="w-full sm:w-auto sm:min-w-[165px]">
              <SemesterSelect
                id="fac-tt-sem"
                ariaLabel="Filter timetable by semester"
                mode="filter"
                value={semesterFilter}
                onChange={setSemesterFilter}
                semesters={semesters}
                academicYear={yearFilter}
                academicLevel={facultyLevel}
                existingValues={existingTtSemesters}
              />
            </div>
            <PdfPrintButtons
              title="Faculty Lecture Timetable"
              academicLevel={facultyLevel}
              department={facultyDepartment}
              academicYear={yearFilter || null}
              semester={semesterFilter || null}
              subtitle={
                [
                  user?.email ?? '',
                  yearFilter ? formatAcademicYearLabel(yearFilter, 'short') : '',
                  semesterFilter ? formatSemesterLabel(semesterFilter, semesters) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              }
              columns={['Day', 'Start Time', 'End Time', 'Subject', 'Year / Branch / Sem / Class']}
              rows={filteredTimetable.map((t) => [
                t.day_of_week,
                t.start_time?.slice(0, 5) ?? '-',
                t.end_time?.slice(0, 5) ?? '-',
                `${t.subject_name}${t.adjusted_at || t.original_faculty_id ? ' (Legacy Pre-042 Override)' : ''}`,
                `${t.year ? `${t.year} / ` : ''}${t.branch} / ${formatSemesterLabel(t.semester, semesters, 'short')} / ${t.class_name}`,
              ])}
              filename="faculty_timetable"
            />
          </div>
        </div>
        {loadingTt ? (
          <LoadingSkeleton rows={3} />
        ) : filteredTimetable.length === 0 ? (
          <EmptyState
            message={
              semesterFilter
                ? 'No lectures scheduled for the selected semester.'
                : 'No lectures assigned to your schedule yet.'
            }
            compact
          />
        ) : (
          <>
            <div className="space-y-2.5 md:hidden">
              {filteredTimetable.map((t) => (
                <div key={t.id} className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#00E5FF]">
                      {t.day_of_week}
                    </span>
                    <span className="text-xs font-semibold tabular-nums text-[#475569] dark:text-[#B8C7E8]">
                      {`${t.start_time?.slice(0, 5) ?? ''} - ${t.end_time?.slice(0, 5) ?? ''}`}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">{t.subject_name}</span>
                    {(t.adjusted_at || t.original_faculty_id) && <span className="badge-amber">Legacy Pre-042 Override</span>}
                  </div>
                  <div className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                    {`${t.year ? `${t.year} / ` : ''}${t.branch} / ${formatSemesterLabel(t.semester, semesters, 'short')} / ${t.class_name}`}
                  </div>
                  <div className="no-print mt-2 flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        const nextDate = getNextDateForWeekdayIst(t.day_of_week);
                        setReqAdjInitialDate(nextDate);
                        setReqAdjLecture({
                          timetableId: t.id,
                          subjectName: t.subject_name,
                          dayOfWeek: t.day_of_week,
                          startTime: t.start_time,
                          endTime: t.end_time,
                          branch: t.branch,
                          semester: t.semester,
                          className: t.class_name,
                          classroomName: getSingleRel(t.classroom)?.name ?? null,
                        });
                      }}
                      className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                    >
                      Request Adjustment
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div tabIndex={0} role="region" aria-label="Faculty lecture timetable" className="hidden md:block table-shell">
              <table className="min-w-[540px]">
                <caption className="sr-only">Faculty weekly lecture timetable</caption>
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col">Time</th>
                    <th scope="col">Subject</th>
                    <th scope="col">Year / Branch / Sem / Class</th>
                    <th scope="col" className="no-print text-right">Adjust</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTimetable.map((t) => (
                    <tr key={t.id}>
                      <td className="font-semibold">{t.day_of_week}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                        {`${t.start_time?.slice(0, 5) ?? ''} - ${t.end_time?.slice(0, 5) ?? ''}`}
                      </td>
                      <td>
                        <span className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{t.subject_name}</span>
                        {(t.adjusted_at || t.original_faculty_id) && (
                          <span className="ml-2 badge-amber">
                            Legacy Pre-042 Override
                          </span>
                        )}
                      </td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{`${t.year ? `${t.year} / ` : ''}${t.branch} / ${formatSemesterLabel(t.semester, semesters, 'short')} / ${t.class_name}`}</td>
                      <td className="no-print text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            const nextDate = getNextDateForWeekdayIst(t.day_of_week);
                            setReqAdjInitialDate(nextDate);
                            setReqAdjLecture({
                              timetableId: t.id,
                              subjectName: t.subject_name,
                              dayOfWeek: t.day_of_week,
                              startTime: t.start_time,
                              endTime: t.end_time,
                              branch: t.branch,
                              semester: t.semester,
                              className: t.class_name,
                              classroomName: getSingleRel(t.classroom)?.name ?? null,
                            });
                          }}
                          className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                        >
                          Request Adjustment
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="no-print card-fintech space-y-5">
        <div>
          <h2 className="section-title">My Allocated Classes &amp; Subjects</h2>
          <p className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">Grouped dynamically into Theory and Practical sections based on each subject&apos;s type.</p>
        </div>
        {loadingTt ? (
          <LoadingSkeleton rows={3} />
        ) : allocations.length === 0 ? (
          <EmptyState message="No classes or subjects allocated yet." compact />
        ) : (
          <div className="space-y-6">
            {([
              {
                key: 'THEORY',
                title: 'Theory Subjects',
                emptyText: 'No Theory or Both subjects allocated yet.',
                rows: theoryAllocations,
                badgeClass: 'badge-cyan',
              },
              {
                key: 'PRACTICAL',
                title: 'Practical Subjects',
                emptyText: 'No Practical or Both subjects allocated yet.',
                rows: practicalAllocations,
                badgeClass: 'badge-amber',
              },
            ] as const).map((sec) => (
              <section key={sec.key} aria-label={sec.title} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-2 dark:border-[#3B82F6]/20">
                  <h3 className="text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">{sec.title}</h3>
                  <span className={`${sec.badgeClass} tabular-nums`}>
                    {sec.rows.length} {sec.rows.length === 1 ? 'subject' : 'subjects'}
                  </span>
                </div>
                {sec.rows.length === 0 ? (
                  <EmptyState message={sec.emptyText} compact />
                ) : (
                  <>
                    <div className="space-y-2.5 md:hidden">
                      {sec.rows.map((a) => (
                        <div key={`${sec.key}-${a.id}`} className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="min-w-0 break-words text-sm font-bold text-[#2563EB] dark:text-[#00E5FF]">{a.subject_name}</span>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <span className={getSubjectTypeBadgeClass(a.subject_type)}>
                                {formatSubjectTypeLabel(a.subject_type)}
                              </span>
                              <span className="badge-cyan">{a.subject_code ?? '-'}</span>
                            </div>
                          </div>
                          <div className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                            {`${a.year} · ${a.branch} / ${formatSemesterLabel(a.semester, semesters, 'short')} / ${a.class_name}`}
                          </div>
                        </div>
                      ))}
                    </div>
                    <div tabIndex={0} role="region" aria-label={sec.title} className="hidden md:block table-shell">
                      <table className="min-w-[620px]">
                        <caption className="sr-only">{sec.title}</caption>
                        <thead>
                          <tr>
                            <th scope="col">Subject</th>
                            <th scope="col">Code</th>
                            <th scope="col">Type</th>
                            <th scope="col">Academic Year</th>
                            <th scope="col">Branch / Sem / Class</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sec.rows.map((a) => (
                            <tr key={`${sec.key}-${a.id}`}>
                              <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{a.subject_name}</td>
                              <td className="text-[#475569] dark:text-[#B8C7E8]">{a.subject_code ?? '-'}</td>
                              <td>
                                <span className={getSubjectTypeBadgeClass(a.subject_type)}>
                                  {formatSubjectTypeLabel(a.subject_type)}
                                </span>
                              </td>
                              <td className="text-[#475569] dark:text-[#B8C7E8]">{a.year}</td>
                              <td className="text-[#475569] dark:text-[#B8C7E8]">{`${a.branch} / ${formatSemesterLabel(a.semester, semesters, 'short')} / ${a.class_name}`}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default FacultyDashboard;
