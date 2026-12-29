// src/pages/admin/AdminDashboard.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Building2,
  CalendarClock,
  CheckCircle2,
  FlaskConical,
  GitBranch,
  GraduationCap,
  Layers,
  MapPin,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  UserCog,
  Users,
  UserX,
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import { sanitizeErrorMessage } from '../../lib/security';
import { matchesSemesterFilter, matchesYearFilter } from '../../lib/semesterHelpers';
import PageHeader from '../../components/ui/PageHeader';
import MfaEnrollmentPanel from '../../components/common/MfaEnrollmentPanel';
import { NeonDonutCard, NeonVerticalBarChart } from '../../components/ui/NeonCharts';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import {
  AcademicLevel,
  AdminFacultyBranchRow,
  AdminFacultyRow,
  AdminHodRow,
  AdminPracticalRow,
  AdminStudentRow,
  AdminTheorySessionRow,
  AdminTimetableRow,
  BranchRow,
  buildFacultyBranchAssignmentsMap,
  fetchAllPages,
  fetchBranchesSafe,
  fetchFacultyBranchesSafe,
  fetchFacultySafe,
  fetchHodsSafe,
  fetchInstituteName,
  fetchStudentsSafe,
  formatDateShort,
  getCurrentHHMM,
  getLocalTodayIso,
  inferAcademicLevel,
  isMissingRpcError,
  isSameCourseBranch,
  normKey,
  resolveRecordBranch,
} from '../../lib/adminHelpers';

interface AdminDashboardSummaryPayload {
  metrics?: {
    totalBranches?: number;
    diplomaBranchesCount?: number;
    degreeBranchesCount?: number;
    totalStudents?: number;
    diplomaStudents?: number;
    degreeStudents?: number;
    unassignedLevelStudents?: number;
    totalFaculty?: number;
    totalHods?: number;
    activeHods?: number;
    disabledHods?: number;
    todayTotalLectures?: number;
    todayTheoryCount?: number;
    todayTheoryLogged?: number;
    todayPracticalCount?: number;
    ongoingSessions?: number;
    upcomingSessions?: number;
    unassignedBranchesCount?: number;
  };
  branch_counts?: Array<{
    branch_id: string;
    fac_count: number;
    stu_count: number;
    today_sessions: number;
  }>;
}

const AdminDashboard: React.FC = () => {
  const { role } = React.useContext(AuthContext);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [migrationPending, setMigrationPending] = useState(false);

  const [instituteName, setInstituteName] = useState('E-Institute');
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [students, setStudents] = useState<AdminStudentRow[]>([]);
  const [faculty, setFaculty] = useState<AdminFacultyRow[]>([]);
  const [facultyBranchRows, setFacultyBranchRows] = useState<AdminFacultyBranchRow[]>([]);
  const [hods, setHods] = useState<AdminHodRow[]>([]);
  const [theorySessions, setTheorySessions] = useState<AdminTheorySessionRow[]>([]);
  const [practicals, setPracticals] = useState<AdminPracticalRow[]>([]);
  const [timetables, setTimetables] = useState<AdminTimetableRow[]>([]);
  const [serverSummary, setServerSummary] = useState<AdminDashboardSummaryPayload | null>(null);

  const [levelFilter, setLevelFilter] = useState<'ALL' | 'DIPLOMA' | 'DEGREE'>('ALL');

  const todayIso = useMemo(() => getLocalTodayIso(), []);
  const todayWeekday = useMemo(
    () => new Date().toLocaleDateString('en-US', { weekday: 'long' }),
    []
  );
  const loadSeqRef = useRef(0);

  const loadDashboard = useCallback(async (manual = false) => {
    const seq = ++loadSeqRef.current;
    const nowHHMM = getCurrentHHMM();
    if (manual) setRefreshing(true);
    else setLoading(true);
    setError(null);

    const [
      instName,
      branchRes,
      hodRes,
      summaryRpcRes,
    ] = await Promise.all([
      fetchInstituteName(),
      fetchBranchesSafe(),
      fetchHodsSafe(),
      supabase.rpc('get_admin_dashboard_summary', {
        p_today: todayIso,
        p_weekday: todayWeekday,
        p_now_hhmm: nowHHMM,
      }),
    ]);
    if (seq !== loadSeqRef.current) return;

    setInstituteName(instName);
    setMigrationPending(branchRes.migrationPending);
    setBranches(branchRes.data);
    setHods(hodRes.data);

    if (
      !summaryRpcRes.error &&
      summaryRpcRes.data &&
      typeof summaryRpcRes.data === 'object'
    ) {
      setServerSummary(summaryRpcRes.data as AdminDashboardSummaryPayload);
      setStudents([]);
      setFaculty([]);
      setFacultyBranchRows([]);
      setTheorySessions([]);
      setPracticals([]);
      setTimetables([]);

      const firstErr = branchRes.error || hodRes.error;
      if (firstErr) setError(firstErr);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    setServerSummary(null);
    if (!isMissingRpcError(summaryRpcRes.error, 'get_admin_dashboard_summary')) {
      const rpcErr = branchRes.error || hodRes.error || sanitizeErrorMessage(summaryRpcRes.error, 'Unable to load dashboard summary.');
      setError(rpcErr);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    const [
      stuRes,
      facRes,
      facBranchesRes,
      sessRes,
      pracRes,
      ttRes,
    ] = await Promise.all([
      fetchStudentsSafe(),
      fetchFacultySafe(),
      fetchFacultyBranchesSafe(),
      fetchAllPages<AdminTheorySessionRow>((from, to) =>
        supabase
          .from('theory_attendance_sessions')
          .select('id,faculty_id,subject_name,year,branch,branch_id,academic_level,semester,class_name,lecture_date,start_time,end_time')
          .order('lecture_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
      fetchAllPages<AdminPracticalRow>((from, to) =>
        supabase
          .from('practicals')
          .select('id,faculty_id,title,subject_name,year,branch,branch_id,academic_level,semester,class_name,practical_date,practical_time,max_marks')
          .order('practical_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      ),
      fetchAllPages<AdminTimetableRow>((from, to) =>
        supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,faculty_id,classroom_id,year,branch,branch_id,academic_level,semester,class_name')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
    ]);
    if (seq !== loadSeqRef.current) return;

    const firstErr =
      branchRes.error ||
      stuRes.error ||
      facRes.error ||
      hodRes.error ||
      (sessRes.error ? sanitizeErrorMessage(sessRes.error, 'Unable to load lecture sessions.') : null) ||
      (pracRes.error ? sanitizeErrorMessage(pracRes.error, 'Unable to load practical sessions.') : null) ||
      (ttRes.error ? sanitizeErrorMessage(ttRes.error, 'Unable to load timetables.') : null);

    if (firstErr) setError(firstErr);

    setStudents(stuRes.data);
    setFaculty(facRes.data);
    setFacultyBranchRows(facBranchesRes.data);
    setTheorySessions(sessRes.error ? [] : sessRes.data);
    setPracticals(pracRes.error ? [] : pracRes.data);
    setTimetables(ttRes.error ? [] : ttRes.data);

    setLoading(false);
    setRefreshing(false);
  }, [todayIso, todayWeekday]);

  useEffect(() => {
    if (role === 'ADMIN') loadDashboard(false);
  }, [role, loadDashboard]);

  // 12 Institute-Wide KPI Calculations (strictly backed by live database rows)
  const metrics = useMemo(() => {
    const activeBranches = branches.filter((b) => b.status === 'ACTIVE');
    const diplomaBranches = branches.filter((b) => b.academic_level === 'DIPLOMA');
    const degreeBranches = branches.filter((b) => b.academic_level === 'DEGREE');
    const activeHodsList = hods.filter((h) => (h.account_status ?? 'ACTIVE') === 'ACTIVE');
    const disabledHodsList = hods.filter((h) => h.account_status === 'DISABLED');
    const unassignedBranches = activeBranches.filter(
      (b) => !activeHodsList.some((h) => h.branch_id === b.id || (!h.branch_id && normKey(h.department) !== 'desh' && normKey(h.department) === normKey(b.branch_name) && (h.academic_level === b.academic_level || !h.academic_level)))
    );

    if (serverSummary?.metrics) {
      const m = serverSummary.metrics;
      return {
        totalBranches: branches.length || Number(m.totalBranches ?? 0),
        activeBranchesCount: activeBranches.length,
        diplomaBranchesCount: branches.length ? diplomaBranches.length : Number(m.diplomaBranchesCount ?? 0),
        degreeBranchesCount: branches.length ? degreeBranches.length : Number(m.degreeBranchesCount ?? 0),
        diplomaStudents: Number(m.diplomaStudents ?? 0),
        degreeStudents: Number(m.degreeStudents ?? 0),
        unassignedLevelStudents: Number(m.unassignedLevelStudents ?? 0),
        totalStudents: Number(m.totalStudents ?? 0),
        totalFaculty: Number(m.totalFaculty ?? 0),
        totalHods: hods.length || Number(m.totalHods ?? 0),
        activeHods: hods.length ? activeHodsList.length : Number(m.activeHods ?? 0),
        disabledHods: hods.length ? disabledHodsList.length : Number(m.disabledHods ?? 0),
        todayTotalLectures: Number(m.todayTotalLectures ?? 0),
        todayTheoryCount: Number(m.todayTheoryCount ?? 0),
        todayTheoryLogged: Number(m.todayTheoryLogged ?? 0),
        todayPracticalCount: Number(m.todayPracticalCount ?? 0),
        upcomingSessions: Number(m.upcomingSessions ?? 0),
        unassignedBranchesCount: branches.length ? unassignedBranches.length : Number(m.unassignedBranchesCount ?? 0),
      };
    }

    let diplomaStudents = 0;
    let degreeStudents = 0;
    let unassignedLevelStudents = 0;

    students.forEach((s) => {
      const lvl = inferAcademicLevel(
        { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
        branches
      );
      if (lvl === 'DIPLOMA') diplomaStudents += 1;
      else if (lvl === 'DEGREE') degreeStudents += 1;
      else unassignedLevelStudents += 1;
    });

    // Today's Theory Sessions (logged in theory_attendance_sessions)
    const todayTheory = theorySessions.filter((s) => s.lecture_date === todayIso);

    // Match today's scheduled timetable slots against logged theory sessions 1-to-1 so nothing is duplicated
    const todayTimetable = timetables.filter((t) => normKey(t.day_of_week) === normKey(todayWeekday));
    const usedSessionIds = new Set<string>();
    const unloggedTodaySlots: AdminTimetableRow[] = [];

    todayTimetable.forEach((slot) => {
      const match = todayTheory.find(
        (sess) =>
          !usedSessionIds.has(sess.id) &&
          isSameCourseBranch(
            { branch_id: sess.branch_id, academic_level: sess.academic_level, branchName: sess.branch },
            { branch_id: slot.branch_id, academic_level: slot.academic_level, branchName: slot.branch },
            branches
          ) &&
          (!slot.year || !sess.year || matchesYearFilter(sess.year, slot.year)) &&
          matchesSemesterFilter(sess.semester, slot.semester) &&
          normKey(sess.class_name) === normKey(slot.class_name) &&
          normKey(sess.subject_name) === normKey(slot.subject_name)
      );
      if (match) {
        usedSessionIds.add(match.id);
      } else {
        unloggedTodaySlots.push(slot);
      }
    });

    const todayPracticals = practicals.filter((p) => p.practical_date === todayIso);
    const todayTotalTheory = todayTheory.length + unloggedTodaySlots.length;
    const todayTotalLectures = todayTotalTheory + todayPracticals.length;

    // Upcoming Sessions: unlogged scheduled slots later today + future logged/scheduled dates
    const currentHHMM = getCurrentHHMM();
    const upcomingTodaySlots = unloggedTodaySlots.filter(
      (slot) => (slot.start_time ?? '').slice(0, 5) > currentHHMM
    );
    const futureTheory = theorySessions.filter((s) => s.lecture_date > todayIso);
    const futurePracticals = practicals.filter((p) => p.practical_date > todayIso);
    const upcomingCount = upcomingTodaySlots.length + futureTheory.length + futurePracticals.length;

    return {
      totalBranches: branches.length,
      activeBranchesCount: activeBranches.length,
      diplomaBranchesCount: diplomaBranches.length,
      degreeBranchesCount: degreeBranches.length,
      diplomaStudents,
      degreeStudents,
      unassignedLevelStudents,
      totalStudents: students.length,
      totalFaculty: faculty.length,
      totalHods: hods.length,
      activeHods: activeHodsList.length,
      disabledHods: disabledHodsList.length,
      todayTotalLectures,
      todayTheoryCount: todayTotalTheory,
      todayTheoryLogged: todayTheory.length,
      todayPracticalCount: todayPracticals.length,
      upcomingSessions: upcomingCount,
      unassignedBranchesCount: unassignedBranches.length,
    };
  }, [serverSummary, branches, students, faculty, hods, theorySessions, practicals, timetables, todayIso, todayWeekday]);

  // Single-pass O(F + S + T + P) Branch Comparison Matrix across Diploma & Degree
  const branchComparison = useMemo(() => {
    const serverBranchMap = new Map<
      string,
      { fac_count: number; stu_count: number; today_sessions: number }
    >();
    if (serverSummary?.branch_counts) {
      serverSummary.branch_counts.forEach((bc) => {
        if (bc.branch_id) serverBranchMap.set(bc.branch_id, bc);
      });
    }

    const facCounts = new Map<string, number>();
    const stuCounts = new Map<string, number>();
    const todayCounts = new Map<string, number>();

    if (serverSummary?.branch_counts) {
      serverBranchMap.forEach((bc, bId) => {
        facCounts.set(bId, Number(bc.fac_count ?? 0));
        stuCounts.set(bId, Number(bc.stu_count ?? 0));
        todayCounts.set(bId, Number(bc.today_sessions ?? 0));
      });
    } else {
      const assignmentsMap = buildFacultyBranchAssignmentsMap(faculty, facultyBranchRows, branches);
      faculty.forEach((f) => {
        const assigned = assignmentsMap.get(f.id) ?? [];
        assigned.forEach((matched) => {
          facCounts.set(matched.id, (facCounts.get(matched.id) ?? 0) + 1);
        });
      });

      students.forEach((s) => {
        const matched = resolveRecordBranch(
          { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
          branches
        );
        if (matched) stuCounts.set(matched.id, (stuCounts.get(matched.id) ?? 0) + 1);
      });

      theorySessions.forEach((s) => {
        if (s.lecture_date !== todayIso) return;
        const matched = resolveRecordBranch(
          { branch_id: s.branch_id, academic_level: s.academic_level, branchName: s.branch },
          branches
        );
        if (matched) todayCounts.set(matched.id, (todayCounts.get(matched.id) ?? 0) + 1);
      });
      practicals.forEach((p) => {
        if (p.practical_date !== todayIso) return;
        const matched = resolveRecordBranch(
          { branch_id: p.branch_id, academic_level: p.academic_level, branchName: p.branch },
          branches
        );
        if (matched) todayCounts.set(matched.id, (todayCounts.get(matched.id) ?? 0) + 1);
      });
    }

    return branches
      .filter((b) => levelFilter === 'ALL' || b.academic_level === levelFilter)
      .map((branch) => {
        const assignedHod = hods.find(
          (h) =>
            (h.account_status ?? 'ACTIVE') === 'ACTIVE' &&
            (h.branch_id === branch.id ||
              (!h.branch_id &&
                normKey(h.department) !== 'desh' &&
                normKey(h.department) === normKey(branch.branch_name) &&
                (!h.academic_level || h.academic_level === branch.academic_level)))
        );

        return {
          branch,
          facCount: facCounts.get(branch.id) ?? 0,
          stuCount: stuCounts.get(branch.id) ?? 0,
          assignedHodName: assignedHod?.name ?? null,
          todayBranchSessions: todayCounts.get(branch.id) ?? 0,
        };
      });
  }, [serverSummary, branches, levelFilter, faculty, facultyBranchRows, students, hods, theorySessions, practicals, todayIso]);

  if (role !== 'ADMIN') {
    return <p role="alert" className="alert-error">Access denied. Admins only.</p>;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin Dashboard"
        badge={
          <>
            <span className="badge-amethyst max-w-full">
              <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{instituteName}</span>
            </span>
            <span className="badge-neutral">
              {todayWeekday}, {formatDateShort(todayIso)}
            </span>
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => loadDashboard(true)}
              disabled={refreshing || loading}
              className="btn-fintech-secondary text-xs sm:text-sm"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh Data</span>
            </button>
            <Link to="/admin/hods/create" className="btn-fintech text-xs sm:text-sm">
              <UserCog className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Provision HOD</span>
            </Link>
          </>
        }
      />

      {migrationPending && (
        <div role="alert" className="alert-warn text-xs sm:text-sm">
          <strong>Branch Setup Incomplete:</strong> Branch directory records are not initialized yet. Contact your administrator.
        </div>
      )}

      {error && (
        <div role="alert" className="alert-error">
          {error}
        </div>
      )}

      {/* 12 Real Institute-Wide Statistics KPI Cards */}
      {loading ? (
        <LoadingSkeleton cardGrid rows={12} columns={4} />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
            {/* 1. Total Branches */}
            <Link to="/admin/branches" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#93C5FD] bg-[#EFF6FF] text-[#2563EB] dark:border-[#2979FF]/40 dark:bg-[#111B40] dark:text-[#00E5FF]">
                  <GitBranch className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Branches</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.totalBranches}</span>
                  <span className="badge-cyan">
                    {metrics.diplomaBranchesCount} Dip · {metrics.degreeBranchesCount} Deg
                  </span>
                </div>
              </div>
            </Link>

            {/* 2. Total Diploma Students */}
            <Link to="/admin/students?level=DIPLOMA" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-200 bg-cyan-50 text-cyan-700 dark:border-[#00E5FF]/35 dark:bg-[#00E5FF]/10 dark:text-[#00E5FF]">
                  <Layers className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Diploma Students</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.diplomaStudents}</span>
                  <span className="text-[11px] font-medium text-[#475569] dark:text-[#B8C7E8]">Diploma Wing</span>
                </div>
              </div>
            </Link>

            {/* 3. Total Degree Students */}
            <Link to="/admin/students?level=DEGREE" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#2979FF]/40 dark:bg-[#2979FF]/15 dark:text-[#60A5FA]">
                  <GraduationCap className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Degree Students</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.degreeStudents}</span>
                  <span className="text-[11px] font-medium text-[#475569] dark:text-[#B8C7E8]">Degree Wing</span>
                </div>
              </div>
            </Link>

            {/* 4. Total Students */}
            <Link to="/admin/students" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <Users className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Students</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.totalStudents}</span>
                  {metrics.unassignedLevelStudents > 0 && (
                    <span className="badge-amber">{metrics.unassignedLevelStudents} unassigned</span>
                  )}
                </div>
              </div>
            </Link>

            {/* 5. Total Faculty */}
            <Link to="/admin/faculty" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-violet-200 bg-violet-50 text-violet-700 dark:border-[#8B5CF6]/40 dark:bg-[#8B5CF6]/15 dark:text-[#C4B5FD]">
                  <BookOpen className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total Faculty</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.totalFaculty}</span>
                  <span className="text-[11px] font-medium text-[#475569] dark:text-[#B8C7E8]">Unique Members</span>
                </div>
              </div>
            </Link>

            {/* 6. Total HODs */}
            <Link to="/admin/hods" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#93C5FD] bg-[#EFF6FF] text-[#2563EB] dark:border-[#2979FF]/40 dark:bg-[#111B40] dark:text-[#00E5FF]">
                  <UserCog className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Total HODs</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.totalHods}</span>
                  <span className="badge-amethyst">
                    {metrics.unassignedBranchesCount} open branches
                  </span>
                </div>
              </div>
            </Link>

            {/* 7. Active HODs */}
            <Link to="/admin/hods?status=ACTIVE" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <UserCheck className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Active HODs</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
                    {metrics.activeHods}
                  </span>
                  <span className="badge-green">Enabled</span>
                </div>
              </div>
            </Link>

            {/* 8. Disabled HODs */}
            <Link to="/admin/hods?status=DISABLED" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span
                  className={`flex h-10 w-10 items-center justify-center rounded-lg border ${metrics.disabledHods > 0
                    ? 'border-pink-200 bg-pink-50 text-pink-700 dark:border-[#FF2E93]/40 dark:bg-[#FF2E93]/15 dark:text-[#FF7AC0]'
                    : 'border-[#93C5FD] bg-[#EFF6FF] text-[#2563EB] dark:border-[#2979FF]/40 dark:bg-[#111B40] dark:text-[#00E5FF]'
                    }`}
                >
                  <UserX className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Disabled HODs</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.disabledHods}</span>
                  <span className={metrics.disabledHods > 0 ? 'badge-rose' : 'badge-green'}>
                    {metrics.disabledHods > 0 ? 'Restricted' : 'None Disabled'}
                  </span>
                </div>
              </div>
            </Link>

            {/* 9. Today's Total Lecture Sessions */}
            <Link to="/admin/sessions?range=TODAY" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-cyan-200 bg-cyan-50 text-cyan-700 dark:border-[#00E5FF]/35 dark:bg-[#00E5FF]/10 dark:text-[#00E5FF]">
                  <CalendarClock className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Today&apos;s Total Lecture Sessions</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.todayTotalLectures}</span>
                  <span className="text-[11px] font-medium text-[#475569] dark:text-[#B8C7E8]">Theory + Practical</span>
                </div>
              </div>
            </Link>

            {/* 10. Today's Theory Sessions */}
            <Link to="/admin/sessions?range=TODAY&type=THEORY" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#2979FF]/40 dark:bg-[#2979FF]/15 dark:text-[#60A5FA]">
                  <Activity className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Today&apos;s Theory Sessions</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.todayTheoryCount}</span>
                  <span className="text-[11px] font-medium text-[#475569] dark:text-[#B8C7E8]">
                    {metrics.todayTheoryLogged} logged
                  </span>
                </div>
              </div>
            </Link>

            {/* 11. Today's Practical Sessions */}
            <Link to="/admin/sessions?range=TODAY&type=PRACTICAL" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <FlaskConical className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Today&apos;s Practical Sessions</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.todayPracticalCount}</span>
                  <span className="text-[11px] font-medium text-[#475569] dark:text-[#B8C7E8]">Lab Sessions</span>
                </div>
              </div>
            </Link>

            {/* 12. Upcoming Sessions */}
            <Link to="/admin/sessions?status=UPCOMING" className="card-fintech-interactive group flex flex-col justify-between">
              <div className="flex items-start justify-between">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-950/50 dark:text-amber-300">
                  <CalendarClock className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <ArrowUpRight className="h-4 w-4 text-[#64748B] group-hover:text-[#2563EB] dark:text-[#8294BC] dark:group-hover:text-[#00E5FF]" aria-hidden="true" />
              </div>
              <div className="mt-3">
                <div className="text-xs font-semibold text-[#475569] dark:text-[#B8C7E8]">Upcoming Sessions</div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-2xl font-extrabold tabular-nums text-[#0B122C] dark:text-[#F4F7FF]">{metrics.upcomingSessions}</span>
                  <span className="badge-amber">Scheduled</span>
                </div>
              </div>
            </Link>
          </div>

          {/* Neon Analytics Bento Row: 3 Donuts + Branch Enrollment Bar Graph */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <div className="min-w-0">
              <NeonDonutCard
                title="Student Wing Distribution"
                centerValue={metrics.totalStudents}
                centerCaption="Enrolled"
                badgeText={`${metrics.totalBranches} Branches`}
                badgeAccent="cyan"
                segments={[
                  { label: 'Diploma Students', value: metrics.diplomaStudents, accent: 'cyan' },
                  { label: 'Degree Students', value: metrics.degreeStudents, accent: 'blue' },
                  ...(metrics.unassignedLevelStudents > 0
                    ? [{ label: 'Untagged Wing', value: metrics.unassignedLevelStudents, accent: 'magenta' as const }]
                    : []),
                ]}
              />
            </div>
            <div className="min-w-0">
              <NeonDonutCard
                title="HOD Leadership Coverage"
                centerValue={metrics.totalHods}
                centerCaption="HODs"
                badgeText={metrics.unassignedBranchesCount > 0 ? `${metrics.unassignedBranchesCount} Open` : 'Full Cover'}
                badgeAccent={metrics.unassignedBranchesCount > 0 ? 'amber' : 'cyan'}
                segments={[
                  { label: 'Active HODs', value: metrics.activeHods, accent: 'cyan' },
                  { label: 'Disabled HODs', value: metrics.disabledHods, accent: 'magenta' },
                  { label: 'Open Branches', value: metrics.unassignedBranchesCount, accent: 'amber' },
                ]}
              />
            </div>
            <div className="min-w-0 md:col-span-2 xl:col-span-1">
              <NeonDonutCard
                title="Today's Campus Sessions"
                centerValue={metrics.todayTotalLectures}
                centerCaption="Today"
                badgeText={`${metrics.upcomingSessions} Upcoming`}
                badgeAccent="blue"
                segments={[
                  { label: 'Theory Logged', value: metrics.todayTheoryLogged, accent: 'cyan' },
                  {
                    label: 'Theory Scheduled',
                    value: Math.max(0, metrics.todayTheoryCount - metrics.todayTheoryLogged),
                    accent: 'blue',
                  },
                  { label: 'Lab Practicals', value: metrics.todayPracticalCount, accent: 'purple' },
                ]}
              />
            </div>
          </div>

          <section className="card-fintech min-w-0 space-y-4" aria-label="Branch enrollment and faculty bar chart">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Branch Student &amp; Faculty Load</h2>
              <span className="badge-cyan">Top {Math.min(10, branchComparison.length)} Branches</span>
            </div>
            <NeonVerticalBarChart
              primaryLabel="Students"
              emptyMessage="No branch enrollment data available for the active filter."
              data={branchComparison.slice(0, 10).map((row) => ({
                label: `${row.branch.branch_name} (${row.branch.academic_level})`,
                shortLabel: `${row.branch.branch_code}`,
                value: row.stuCount,
                secondaryValue: row.facCount,
                secondaryLabel: 'Faculty',
                hint: `${row.branch.branch_name} (${row.branch.academic_level}): ${row.stuCount} students, ${row.facCount} faculty`,
              }))}
            />
          </section>
        </div>
      )}

      {/* Main ERP Workspace: Branch Comparison Matrix & Admin Modules */}
      {!loading && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* Left 8 Cols: Branch Comparison Matrix */}
          <section className="xl:col-span-8 min-w-0 card-fintech space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] pb-4 dark:border-[#3B82F6]/20">
              <h2 className="section-title">Diploma &amp; Degree Branches</h2>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter branches by academic level">
                {(['ALL', 'DIPLOMA', 'DEGREE'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    aria-pressed={levelFilter === lvl}
                    onClick={() => setLevelFilter(lvl)}
                    className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${levelFilter === lvl
                      ? 'bg-gradient-to-r from-[#2563EB] to-[#2979FF] text-white shadow-glass-sm dark:shadow-[0_0_16px_rgba(41,121,255,0.35)]'
                      : 'border border-[#CBD5E1] bg-white text-[#475569] hover:border-[#2563EB]/50 hover:text-[#2563EB] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-[#00E5FF]'
                      }`}
                  >
                    {lvl === 'ALL' ? 'All Levels' : lvl === 'DIPLOMA' ? 'Diploma' : 'Degree'}
                  </button>
                ))}
              </div>
            </div>

            {branchComparison.length === 0 ? (
              <EmptyState
                compact
                title="No branches in selected academic level"
                message="Configure Diploma or Degree branches to populate the comparison matrix."
                action={
                  <Link to="/admin/branches" className="btn-fintech text-xs">
                    Manage Branches
                  </Link>
                }
              />
            ) : (
              <>
                <div className="space-y-2.5 md:hidden">
                  {branchComparison.map((row) => (
                    <div key={row.branch.id} className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                          <span className={row.branch.academic_level === 'DIPLOMA' ? 'badge-cyan' : 'badge-amethyst'}>
                            {row.branch.academic_level}
                          </span>
                          <span className="break-words font-bold text-sm text-[#0B122C] dark:text-[#F4F7FF]">
                            {row.branch.branch_name} ({row.branch.branch_code})
                          </span>
                        </div>
                        <span className={`shrink-0 ${row.branch.status === 'ACTIVE' ? 'badge-green' : 'badge-rose'}`}>
                          {row.branch.status}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] dark:text-[#B8C7E8]">
                        <span>HOD: {row.assignedHodName || 'Unassigned'}</span>
                        <span className="tabular-nums font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                          {row.facCount} Fac · {row.stuCount} Stu · {row.todayBranchSessions} Today
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
                <div tabIndex={0} role="region" aria-label="Branch comparison table" className="hidden md:block table-shell">
                  <table className="min-w-[680px]">
                    <caption className="sr-only">Diploma and Degree Branch Comparison Matrix</caption>
                    <thead>
                      <tr>
                        <th scope="col">Level</th>
                        <th scope="col">Branch (Code)</th>
                        <th scope="col">Assigned HOD</th>
                        <th scope="col">Faculty</th>
                        <th scope="col">Students</th>
                        <th scope="col">Today Sessions</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {branchComparison.map((row) => (
                        <tr key={row.branch.id}>
                          <td>
                            <span className={row.branch.academic_level === 'DIPLOMA' ? 'badge-cyan' : 'badge-amethyst'}>
                              {row.branch.academic_level}
                            </span>
                          </td>
                          <td className="font-semibold">
                            {row.branch.branch_name}{' '}
                            <span className="text-[11px] font-normal text-[#64748B] dark:text-[#8294BC]">
                              ({row.branch.branch_code})
                            </span>
                          </td>
                          <td>
                            {row.assignedHodName ? (
                              <span className="font-medium">{row.assignedHodName}</span>
                            ) : (
                              <span className="badge-amber">Unassigned</span>
                            )}
                          </td>
                          <td className="tabular-nums font-bold text-[#2563EB] dark:text-[#00E5FF]">{row.facCount}</td>
                          <td className="tabular-nums font-bold">{row.stuCount}</td>
                          <td className="tabular-nums">{row.todayBranchSessions}</td>
                          <td>
                            <span className={row.branch.status === 'ACTIVE' ? 'badge-green' : 'badge-rose'}>
                              {row.branch.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Right 4 Cols: Governance Alerts & Direct Navigation */}
          <div className="xl:col-span-4 min-w-0 space-y-6">
            <section className="card-fintech space-y-3">
              <h2 className="section-title">Institute Status</h2>
              {metrics.unassignedBranchesCount === 0 && metrics.disabledHods === 0 && metrics.unassignedLevelStudents === 0 ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-950/35 dark:text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>All active Diploma &amp; Degree branches have an assigned HOD and synchronized records.</div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {metrics.unassignedBranchesCount > 0 && (
                    <Link
                      to="/admin/hods"
                      className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 transition hover:bg-amber-100/80 dark:border-amber-500/30 dark:bg-amber-950/40 dark:text-amber-200"
                    >
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <div className="font-bold">{metrics.unassignedBranchesCount} Branch(es) Without Active HOD</div>
                        <div>Assign or reassign HOD leadership in HOD Management.</div>
                      </div>
                    </Link>
                  )}
                  {metrics.disabledHods > 0 && (
                    <Link
                      to="/admin/hods?status=DISABLED"
                      className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 transition hover:bg-rose-100/80 dark:border-rose-500/30 dark:bg-rose-950/40 dark:text-rose-200"
                    >
                      <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <div className="font-bold">{metrics.disabledHods} Disabled HOD Account(s)</div>
                        <div>Historical records preserved; portal access restricted.</div>
                      </div>
                    </Link>
                  )}
                  {metrics.unassignedLevelStudents > 0 && (
                    <Link
                      to="/admin/students"
                      className="flex items-start gap-2.5 rounded-xl border border-[#93C5FD] bg-[#EFF6FF] p-3 text-xs text-[#1D4ED8] transition hover:bg-[#DBEAFE] dark:border-[#00E5FF]/35 dark:bg-[#111B40] dark:text-[#00E5FF]"
                    >
                      <Layers className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <div>
                        <div className="font-bold">{metrics.unassignedLevelStudents} Unassigned Student Record(s)</div>
                        <div>Review course level assignments in Student Overview.</div>
                      </div>
                    </Link>
                  )}
                </div>
              )}
            </section>

            <MfaEnrollmentPanel />

            <section className="card-fintech space-y-3">
              <h2 className="section-title">Administration Modules</h2>
              <div className="grid grid-cols-1 gap-2">
                {[
                  { label: 'Branch Management (Diploma & Degree)', to: '/admin/branches', icon: GitBranch },
                  { label: 'HOD Management & Status Control', to: '/admin/hods', icon: UserCog },
                  { label: 'Branch-Wise Faculty Directory', to: '/admin/faculty', icon: GraduationCap },
                  { label: 'Branch-Wise Student Overview', to: '/admin/students', icon: Users },
                  { label: 'Institute Academic Sessions', to: '/admin/sessions', icon: CalendarClock },
                  { label: 'Institute Reports & Exports', to: '/admin/reports', icon: BarChart3 },
                  { label: 'User Accounts & Roles', to: '/admin/users', icon: Users },
                  { label: 'Classrooms & Labs', to: '/admin/classrooms', icon: Building2 },
                  { label: 'Campus & Geofence Settings', to: '/admin/campus-settings', icon: MapPin },
                ].map((nav) => {
                  const Icon = nav.icon;
                  return (
                    <Link
                      key={nav.to}
                      to={nav.to}
                      className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#0B122C] transition hover:border-[#2563EB]/60 hover:bg-[#EFF6FF] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#F4F7FF] dark:hover:border-[#00E5FF]/50 dark:hover:bg-[#172554]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="h-4 w-4 shrink-0 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
                        <span className="leading-snug break-words">{nav.label}</span>
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
                    </Link>
                  );
                })}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminDashboard;
